/**
 * Regression tests for false assurance: every case here once produced a
 * green result on evidence that was missing, late, self-supplied or
 * withdrawn. An audit tool that says "pass" wrongly is worse than no tool.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateChange, summarisePortfolio, VERDICTS } from '../src/engine/evaluate.js';
import { validateEvidence, upsertEvidence } from '../src/engine/evidence.js';
import { extractSections } from '../src/engine/adf.js';
import { cleanChange, description, alice, bob, carol, rita, T } from './fixtures.js';

const finding = (a, id) => a.findings.find((f) => f.id === id);
const run = (overrides, policy) => evaluateChange(cleanChange(overrides), policy, { now: Date.parse('2026-12-01T00:00:00Z') });
const approvedBy = (...people) => [{ id: '1', name: 'CAB', decision: 'approved', decidedAt: T.approved, approvers: people.map((p) => ({ ...p, decision: 'approved' })) }];

// --- self-approval ---------------------------------------------------------------

test('reporter approves their own unassigned change: not audit-ready', () => {
  const a = run({ reporter: alice, assignee: null, pullRequests: [], approvals: approvedBy(alice) });
  assert.equal(finding(a, 'segregation').status, 'fail');
  assert.equal(a.verdict, VERDICTS.GAPS);
});

test('a released change with nobody recorded as implementer fails segregation', () => {
  const a = run({ assignee: null, pullRequests: [] }, { reporterIsImplementer: false });
  assert.equal(finding(a, 'segregation').status, 'fail');
  assert.match(finding(a, 'segregation').summary, /Nobody is recorded as implementing/);
  const open = run({ assignee: null, pullRequests: [], deployments: [], status: { name: 'Open', category: 'new' }, resolution: null }, { reporterIsImplementer: false });
  assert.equal(finding(open, 'segregation').status, 'warn');
});

test('a pull request author known only by a pipeline username cannot be shown independent', () => {
  const a = run({
    assignee: null,
    approvals: approvedBy({ id: '5b10', name: 'Mia Krystof' }),
    pullRequests: [{ id: '7', title: 'x', status: 'MERGED', author: { id: null, name: 'mkrystof' }, reviewers: [{ id: null, name: 'Mia Krystof', approved: true }], source: 'pipeline' }],
  });
  const f = finding(a, 'segregation');
  assert.equal(f.status, 'warn');
  assert.match(f.summary, /mkrystof could not be matched to a Jira account/);
  assert.equal(a.verdict, VERDICTS.REVIEW);
});

test('the segregation message does not accuse an independent approver', () => {
  const a = run({ approvals: approvedBy(alice) }, { minApprovers: 2 });
  const f = finding(a, 'segregation');
  assert.equal(f.status, 'fail');
  assert.equal(f.summary, '1 of 2 required independent approvals.');
  assert.ok(!/Alice/.test(f.summary));
});

// --- withdrawn and incomplete approvals -------------------------------------------

test('an approval withdrawn by a later rejection transition does not count', () => {
  const a = run({
    approvals: [],
    transitions: [
      { at: '2026-11-04T09:00:00Z', by: alice, from: 'Review', to: 'Approved' },
      { at: '2026-11-04T09:05:00Z', by: carol, from: 'Approved', to: 'Rejected' },
    ],
  });
  assert.equal(finding(a, 'approval').status, 'fail');
  assert.match(finding(a, 'approval').summary, /1 earlier approval voided/);
  assert.equal(finding(a, 'authorized-deploy').status, 'fail');
});

test('a fresh approval after a rejection counts, from the later time', () => {
  const a = run({
    approvals: [],
    transitions: [
      { at: '2026-11-03T09:00:00Z', by: alice, from: 'Review', to: 'Approved' },
      { at: '2026-11-03T10:00:00Z', by: carol, from: 'Approved', to: 'Rejected' },
      { at: '2026-11-04T16:00:00Z', by: alice, from: 'Review', to: 'Approved' },
    ],
  });
  assert.equal(finding(a, 'approval').status, 'pass');
  assert.equal(finding(a, 'authorized-deploy').status, 'fail', 'the standing approval came two hours after the deployment');
});

test('a Jira Service Management approval still pending does not count, even with one approver in', () => {
  const a = run({
    approvals: [{ id: '1', name: 'CAB', decision: 'pending', decidedAt: null, approvers: [{ ...alice, decision: 'approved' }, { ...carol, decision: 'pending' }] }],
  });
  assert.equal(finding(a, 'approval').status, 'fail');
  assert.match(finding(a, 'approval').summary, /1 approval request still pending/);
});

test('an approval transition made by automation is not a person approving', () => {
  const a = run({ approvals: [], transitions: [{ at: T.approved, by: null, from: 'Review', to: 'Approved' }] });
  assert.equal(finding(a, 'approval').status, 'fail');
  assert.match(finding(a, 'approval').summary, /automation/);
  assert.equal(finding(a, 'authorized-deploy').status, 'fail');
});

// --- approved before deployment ---------------------------------------------------

test('fewer approvals than the policy requires never authorises a deployment', () => {
  const a = run({}, { minApprovers: 2 });
  const f = finding(a, 'authorized-deploy');
  assert.equal(f.status, 'fail');
  assert.match(f.summary, /1 of 2 required independent approvals/);
});

test('the same person approving twice is one approval', () => {
  const a = run({
    approvals: [
      { id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ ...alice, decision: 'approved' }] },
      { id: '2', decision: 'approved', decidedAt: T.approved, approvers: [{ ...alice, decision: 'approved' }] },
    ],
  }, { minApprovers: 2 });
  assert.equal(finding(a, 'authorized-deploy').status, 'fail');
  assert.equal(finding(a, 'approval').status, 'fail');
});

test('approved, then declined, then deployed is an unauthorised deployment', () => {
  const a = run({
    approvals: [
      { id: '1', decision: 'approved', decidedAt: '2026-11-04T10:00:00Z', approvers: [{ ...alice, decision: 'approved' }] },
      { id: '2', decision: 'declined', decidedAt: '2026-11-04T10:30:00Z', approvers: [{ ...carol, decision: 'declined' }] },
    ],
  });
  assert.equal(finding(a, 'authorized-deploy').status, 'fail');
  assert.match(finding(a, 'authorized-deploy').summary, /no approval on record/);
});

// --- testing ----------------------------------------------------------------------

test('a build that passed after the release is not evidence of testing before it', () => {
  const a = run({ builds: [{ id: 'b', pipeline: 'ci', state: 'successful', finishedAt: '2026-11-08T10:00:00Z', source: 'pipeline' }] });
  const f = finding(a, 'testing');
  assert.equal(f.status, 'fail');
  assert.match(f.summary, /finished after the release/);
});

test('a cancelled latest run is not a pass, even beside an old success on another pipeline', () => {
  const a = run({
    builds: [
      { id: '1', pipeline: 'lint', state: 'successful', finishedAt: '2026-11-03T09:00:00Z', source: 'pipeline' },
      { id: '2', pipeline: 'e2e', state: 'cancelled', finishedAt: '2026-11-03T10:00:00Z', source: 'pipeline' },
    ],
  });
  assert.equal(finding(a, 'testing').status, 'warn');
  assert.equal(a.verdict, VERDICTS.REVIEW);
});

test('an open linked test issue fails testing even when a build passed', () => {
  const a = run({ links: [{ type: 'is tested by', key: 'QA-9', issueType: 'Test', statusCategory: 'indeterminate' }] });
  assert.equal(finding(a, 'testing').status, 'fail');
});

// --- hand-recorded evidence ---------------------------------------------------------

test('evidence recorded only by hand never yields audit-ready', () => {
  const by = { id: bob.id, name: bob.name };
  const a = run({
    builds: [{ id: 'b', pipeline: 'ci', state: 'successful', finishedAt: T.build, source: 'manual', recordedBy: by }],
    deployments: [{ id: 'd', environment: { name: 'production', type: 'production' }, state: 'successful', at: T.deployed, source: 'manual', recordedBy: by }],
    pullRequests: [{ id: 'p', title: 'x', status: 'MERGED', author: bob, reviewers: [{ ...carol, approved: true }], mergedAt: T.prMerged, source: 'manual', recordedBy: by }],
  });
  for (const id of ['testing', 'deployment', 'peer-review', 'authorized-deploy']) {
    assert.equal(finding(a, id).status, 'warn', id);
  }
  assert.match(finding(a, 'deployment').evidence[0].detail, /recorded by hand by Bob Builder/);
  assert.equal(a.verdict, VERDICTS.REVIEW);
  assert.ok(a.reviewPoints.length >= 3);
});

test('pipeline-reported evidence passes and says where it came from', () => {
  const tag = (list) => list.map((x) => ({ ...x, source: 'pipeline' }));
  const base = cleanChange();
  const a = evaluateChange({ ...base, builds: tag(base.builds), deployments: tag(base.deployments), pullRequests: tag(base.pullRequests) });
  assert.equal(a.verdict, VERDICTS.READY);
  assert.match(finding(a, 'deployment').evidence[0].detail, /reported by pipeline/);
});

test('a hand entry cannot replace or remove what a pipeline reported', () => {
  const pipeline = { kind: 'build', id: '42', state: 'failed', source: 'pipeline' };
  const manual = { kind: 'build', id: '42', state: 'successful', source: 'manual' };
  const { list, replaced } = upsertEvidence([pipeline], manual);
  assert.equal(replaced, false);
  assert.deepEqual(list.map((e) => `${e.source}:${e.state}`), ['pipeline:failed', 'manual:successful']);
  const again = upsertEvidence(list, { ...pipeline, state: 'successful' });
  assert.equal(again.replaced, true);
  assert.equal(again.list.length, 2);
});

// --- other routes to a green verdict ------------------------------------------------

test('an unclassified environment cannot hide a deployment before approval', () => {
  const a = run({
    approvals: [{ id: '1', decision: 'approved', decidedAt: '2026-11-04T18:00:00Z', approvers: [{ ...alice, decision: 'approved' }] }],
    deployments: [{ id: 'd', environment: { name: 'prd', type: 'unmapped' }, state: 'successful', at: T.deployed, source: 'pipeline' }],
  });
  assert.equal(finding(a, 'deployment').status, 'fail');
  assert.equal(a.verdict, VERDICTS.GAPS);
  const mapped = run({
    approvals: [{ id: '1', decision: 'approved', decidedAt: '2026-11-04T18:00:00Z', approvers: [{ ...alice, decision: 'approved' }] }],
    deployments: [{ id: 'd', environment: { name: 'prd', type: 'unmapped' }, state: 'successful', at: T.deployed, source: 'pipeline' }],
  }, { productionEnvironments: ['prd'] });
  assert.equal(finding(mapped, 'authorized-deploy').status, 'fail');
});

test('an emergency label turns a late approval into a review point, not a clean pass', () => {
  const a = run({
    labels: ['hotfix'],
    approvals: [{ id: '1', decision: 'approved', decidedAt: '2026-11-04T18:00:00Z', approvers: [{ ...alice, decision: 'approved' }] }],
  });
  assert.equal(a.verdict, VERDICTS.REVIEW);
  assert.ok(a.reviewPoints.some((p) => /Emergency change approved/.test(p)));
});

test('placeholder text in a custom field fails; a select option and a multi-select pass', () => {
  const policy = { riskFields: ['Risk'], rollbackFields: ['Backout'] };
  const tbd = run({ description: null, fields: { Risk: 'TBD', Backout: 'n/a' } }, policy);
  assert.equal(finding(tbd, 'risk').status, 'fail');
  assert.match(finding(tbd, 'risk').summary, /holds a placeholder/);
  assert.equal(finding(tbd, 'rollback').status, 'fail');
  const chosen = run({ description: null, fields: { Risk: [{ value: 'Customer-facing' }, { value: 'Data' }], Backout: 'Redeploy tag v41 from the release page.' } }, policy);
  assert.equal(finding(chosen, 'risk').status, 'pass');
  assert.match(finding(chosen, 'risk').evidence[0].detail, /Customer-facing, Data/);
  assert.equal(finding(chosen, 'rollback').status, 'pass');
});

test('with every control switched off nothing is called audit-ready', () => {
  const all = ['approval', 'segregation', 'peer-review', 'testing', 'promotion', 'deployment', 'authorized-deploy', 'risk', 'rollback', 'closure'];
  const a = run({}, { disabledControls: all });
  assert.equal(a.verdict, VERDICTS.REVIEW);
  assert.equal(a.disabledControls.length, 10);
  assert.match(a.headline, /Needs review/);
});

test('evidence the app could not read prevents an audit-ready verdict', () => {
  const a = run({ dataGaps: ['Recorded build and deployment evidence could not be read.'] });
  assert.equal(a.verdict, VERDICTS.REVIEW);
  assert.deepEqual(a.reviewPoints, ['Recorded build and deployment evidence could not be read.']);
});

// --- changes that never happened ------------------------------------------------------

test("a ticket closed as won't do is not reported as a change with gaps", () => {
  const a = run({ resolution: "Won't Do", approvals: [], deployments: [], builds: [], pullRequests: [], description: null });
  assert.equal(a.verdict, VERDICTS.NO_CHANGE);
  assert.equal(a.findings.length, 0);
  const s = summarisePortfolio([a, run({ key: 'CHG-2' })]);
  assert.equal(s.noChange, 1);
  assert.equal(s.shipped, 1);
  assert.equal(s.readiness, 100);
});

test('cancelled but actually deployed to production is still assessed', () => {
  const a = run({ resolution: 'Cancelled', approvals: [] });
  assert.equal(a.verdict, VERDICTS.GAPS);
});

// --- description parsing ----------------------------------------------------------------

test('bold emphasis at the start of a paragraph is body text, not a new heading', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', content: [{ type: 'text', text: 'Risk' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Low', marks: [{ type: 'strong' }] }, { type: 'text', text: ' because only the reporting replica is touched.' }] },
    ],
  };
  const sections = extractSections(doc);
  assert.deepEqual(sections.map((s) => s.title), ['Risk']);
  assert.match(sections[0].text, /Low because only the reporting replica/);
  assert.equal(finding(run({ description: doc }), 'risk').status, 'pass');
});

test('sections inside panels, expands and tables are found', () => {
  const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = {
    type: 'doc',
    content: [
      { type: 'panel', content: [{ type: 'heading', content: [{ type: 'text', text: 'Risk and impact' }] }, para('Card payments fail for all merchants if the chain is wrong.')] },
      { type: 'expand', attrs: { title: 'Rollback plan' }, content: [para('Restore the previous secret version and restart the pods.')] },
      { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [para('Owner')] }, { type: 'tableCell', content: [para('Payments platform team')] }] }] },
    ],
  };
  assert.deepEqual(extractSections(doc).map((s) => s.title), ['Risk and impact', 'Rollback plan', 'Owner']);
  const a = run({ description: doc });
  assert.equal(finding(a, 'risk').status, 'pass');
  assert.equal(finding(a, 'rollback').status, 'pass');
});

// --- evidence input -------------------------------------------------------------------------

test('timestamps must be strict ISO-8601 with a zone and in a sane range', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const build = (finishedAt) => validateEvidence({ kind: 'build', id: 'b', pipeline: 'ci', state: 'successful', finishedAt }, { now });
  for (const bad of ['1', '2026-11-30', '2026-11-30T10:00:00', 'yesterday', -1e20, 0, 1e12, '1999-12-31T23:59:59Z']) {
    const result = build(bad);
    assert.equal(result.ok, false, String(bad));
  }
  assert.equal(build('2026-11-30T10:00:00Z').ok, true);
  assert.equal(build('2026-11-30T10:00:00+05:30').item.finishedAt, '2026-11-30T04:30:00.000Z');
});

test('closure age uses the evaluation time, so results are reproducible', () => {
  const open = cleanChange({ status: { name: 'Implementing', category: 'indeterminate' }, resolution: null });
  const a = evaluateChange(open, undefined, { now: Date.parse('2026-11-06T14:00:00Z') });
  assert.match(finding(a, 'closure').summary, /2 days ago/);
});

// --- found on a real Jira Service Management site --------------------------------

const automation = { id: 'acc-automation', name: 'Automation for Jira', automated: true };

test('an approval transition made by Automation for Jira is not a person approving', () => {
  const a = run({ approvals: [], transitions: [{ at: T.approved, by: automation, from: 'Authorize', to: 'Awaiting implementation' }] });
  assert.equal(finding(a, 'approval').status, 'fail');
  assert.match(finding(a, 'approval').summary, /made by automation was not counted/);
  assert.equal(finding(a, 'segregation').status, 'na');
});

test('an automation account is never listed as an implementer', () => {
  const a = run({ assignee: automation, pullRequests: [] });
  assert.ok(!finding(a, 'segregation').evidence.some((e) => /Automation/.test(e.label)));
});

test('Jira change fields are read by name: Change risk and Backout plan', () => {
  const a = run({ description: null, fields: { 'Change risk': { value: 'Low' }, 'Backout plan': 'No backout plan required. This does not impact production work.' } });
  assert.equal(finding(a, 'risk').status, 'pass');
  assert.match(finding(a, 'risk').summary, /recorded in field "Change risk"/);
  assert.equal(finding(a, 'rollback').status, 'pass');
});

test('a written test plan with no result is a point to review, not a pass and not a blank', () => {
  const a = run({ builds: [], fields: { 'Test plan': 'Test plan can be found in the ITO Wiki' } });
  const f = finding(a, 'testing');
  assert.equal(f.status, 'warn');
  assert.match(f.summary, /test plan is written in "Test plan", but no test result is recorded/);
});

test('a standard change is pre-approved: approval controls do not apply', () => {
  const a = run({ approvals: [], fields: { 'Change type': { value: 'Standard' } } });
  for (const id of ['approval', 'segregation', 'authorized-deploy']) {
    assert.equal(finding(a, id).status, 'na', id);
    assert.match(finding(a, id).summary, /standard change, which the policy treats as pre-approved/);
  }
  assert.equal(a.verdict, VERDICTS.READY);
  const strict = run({ approvals: [], fields: { 'Change type': { value: 'Standard' } } }, { preApprovedChangeTypes: [] });
  assert.equal(finding(strict, 'approval').status, 'fail', 'a project can require approval for standard changes too');
  assert.equal(finding(run({ approvals: [], fields: { 'Change type': { value: 'Normal' } } }), 'approval').status, 'fail');
});

test('the Change type field marks an emergency change', () => {
  assert.equal(run({ fields: { 'Change type': { value: 'Emergency' } } }).emergency, true);
});

test('with no pipeline, the workflow move into Implementing is the implementation record', () => {
  const transitions = [
    { at: '2026-11-04T09:00:00Z', by: alice, from: 'Authorize', to: 'Awaiting implementation' },
    { at: '2026-11-04T14:00:00Z', by: bob, from: 'Awaiting implementation', to: 'Implementing' },
  ];
  const a = run({ approvals: [], deployments: [], transitions });
  const d = finding(a, 'deployment');
  assert.equal(d.status, 'pass');
  assert.match(d.summary, /Implementation is recorded in the Jira workflow/);
  assert.match(d.evidence[0].detail, /Jira workflow history, moved by Bob Builder/);
  assert.equal(finding(a, 'authorized-deploy').status, 'pass');
  assert.match(finding(a, 'authorized-deploy').summary, /Approved 5 hours before/);
});

test('implementing before approval is caught from the workflow alone', () => {
  const a = run({
    approvals: [],
    deployments: [],
    transitions: [
      { at: '2026-11-04T08:00:00Z', by: bob, from: 'Planning', to: 'Implementing' },
      { at: '2026-11-04T12:00:00Z', by: alice, from: 'Implementing', to: 'Awaiting implementation' },
    ],
  });
  assert.equal(finding(a, 'authorized-deploy').status, 'fail');
  assert.match(finding(a, 'authorized-deploy').summary, /4 hours before it was approved/);
});

test('whoever moved the change into implementation cannot be its approver', () => {
  const a = run({
    assignee: null,
    pullRequests: [],
    approvals: [],
    deployments: [],
    transitions: [
      { at: '2026-11-04T09:00:00Z', by: carol, from: 'Authorize', to: 'Awaiting implementation' },
      { at: '2026-11-04T10:00:00Z', by: carol, from: 'Awaiting implementation', to: 'Implementing' },
    ],
  });
  assert.equal(finding(a, 'segregation').status, 'fail');
  assert.match(finding(a, 'segregation').summary, /Carol Reviewer approved a change they also implemented/);
});

test('a pipeline-reported deployment takes precedence over the workflow step', () => {
  const a = run({ transitions: [{ at: '2026-11-01T00:00:00Z', by: bob, from: 'x', to: 'Implementing' }] });
  assert.match(finding(a, 'deployment').summary, /1 successful production deployment on record/);
});

test('a change whose status is Canceled is not audited, even with a generic Done resolution', () => {
  const a = run({ status: { name: 'Canceled', category: 'done' }, resolution: 'Done', approvals: [], deployments: [], builds: [] });
  assert.equal(a.verdict, VERDICTS.NO_CHANGE);
  assert.match(a.headline, /Closed as "Canceled" without being implemented/);
  const stillOpen = run({ status: { name: 'Canceled', category: 'indeterminate' }, resolution: null, approvals: [], deployments: [] });
  assert.notEqual(stillOpen.verdict, VERDICTS.NO_CHANGE, 'only a closed status counts');
});

test('findings from the workflow say "implemented", not "deployed to production"', () => {
  const a = run({ approvals: [], deployments: [], transitions: [{ at: '2026-11-04T08:00:00Z', by: bob, from: 'Planning', to: 'Implementing' }] });
  assert.equal(finding(a, 'authorized-deploy').summary, 'Implemented with no approval on record.');
});
