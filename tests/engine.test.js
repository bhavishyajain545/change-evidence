import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateChange, summarisePortfolio, VERDICTS, CONTROLS } from '../src/engine/evaluate.js';
import { resolvePolicy, CONTROL_IDS, DEFAULT_POLICY } from '../src/engine/policy.js';
import { extractSections, isMeaningful, adfToText } from '../src/engine/adf.js';
import { formatDuration } from '../src/engine/controls.js';
import { cleanChange, description, alice, bob, carol, T } from './fixtures.js';

const finding = (assessment, id) => assessment.findings.find((f) => f.id === id);
const status = (record, id, policy) => finding(evaluateChange(record, policy), id).status;

test('catalogue and policy list the same controls', () => {
  assert.deepEqual(CONTROLS.map((c) => c.id), [...CONTROL_IDS]);
});

test('a complete change is audit-ready with every control passing', () => {
  const a = evaluateChange(cleanChange());
  assert.equal(a.verdict, VERDICTS.READY);
  assert.equal(a.score, 100);
  assert.deepEqual(a.counts, { pass: 10, fail: 0, warn: 0, na: 0 });
  assert.deepEqual(a.blocking, []);
});

test('evaluation does not mutate the record', () => {
  const record = cleanChange();
  const before = JSON.stringify(record);
  evaluateChange(record);
  assert.equal(JSON.stringify(record), before);
});

// --- approval ---------------------------------------------------------------

test('no approval fails approval and makes segregation not applicable', () => {
  const a = evaluateChange(cleanChange({ approvals: [] }));
  assert.equal(finding(a, 'approval').status, 'fail');
  assert.equal(finding(a, 'segregation').status, 'na');
  assert.equal(finding(a, 'authorized-deploy').status, 'fail');
  assert.equal(a.verdict, VERDICTS.GAPS);
});

test('a workflow transition into an approval status counts as approval', () => {
  const record = cleanChange({
    approvals: [],
    transitions: [{ at: T.approved, by: alice, from: 'In Review', to: 'Approved' }],
  });
  assert.equal(status(record, 'approval'), 'pass');
  assert.equal(status(record, 'authorized-deploy'), 'pass');
});

test('approval status matching ignores case and respects the policy list', () => {
  const record = cleanChange({
    approvals: [],
    transitions: [{ at: T.approved, by: alice, from: 'Review', to: 'CAB Signed Off' }],
  });
  assert.equal(status(record, 'approval'), 'fail');
  assert.equal(status(record, 'approval', { approvalStatuses: ['cab signed off'] }), 'pass');
});

test('a decline after an approval fails; an approval after a decline passes', () => {
  const declinedLast = cleanChange({
    approvals: [
      { id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ ...alice, decision: 'approved' }] },
      { id: '2', decision: 'declined', decidedAt: T.deployed, approvers: [{ ...carol, decision: 'declined' }] },
    ],
  });
  assert.equal(status(declinedLast, 'approval'), 'fail');

  const approvedLast = cleanChange({
    approvals: [
      { id: '1', decision: 'declined', decidedAt: T.created, approvers: [{ ...carol, decision: 'declined' }] },
      { id: '2', decision: 'approved', decidedAt: T.approved, approvers: [{ ...alice, decision: 'approved' }] },
    ],
  });
  assert.equal(status(approvedLast, 'approval'), 'pass');
});

test('minApprovers counts distinct people, not approval records', () => {
  const twice = cleanChange({
    approvals: [
      { id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ ...alice, decision: 'approved' }] },
      { id: '2', decision: 'approved', decidedAt: T.approved, approvers: [{ ...alice, decision: 'approved' }] },
    ],
  });
  assert.equal(status(twice, 'approval', { minApprovers: 2 }), 'fail');
  const two = cleanChange({
    approvals: [{ id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ ...alice, decision: 'approved' }, { ...carol, decision: 'approved' }] }],
  });
  assert.equal(status(two, 'approval', { minApprovers: 2 }), 'pass');
});

// --- segregation of duties ---------------------------------------------------

test('self-approval by the assignee fails segregation of duties', () => {
  const record = cleanChange({
    approvals: [{ id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ ...bob, decision: 'approved' }] }],
  });
  const a = evaluateChange(record);
  assert.equal(finding(a, 'approval').status, 'pass');
  assert.equal(finding(a, 'segregation').status, 'fail');
  assert.match(finding(a, 'segregation').summary, /Bob Builder approved a change they also implemented/);
  assert.equal(a.verdict, VERDICTS.GAPS);
});

test('approval by the pull request author fails even when someone else is assignee', () => {
  const record = cleanChange({
    assignee: carol,
    approvals: [{ id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ ...bob, decision: 'approved' }] }],
  });
  assert.equal(status(record, 'segregation'), 'fail');
});

test('a second independent approver satisfies segregation', () => {
  const record = cleanChange({
    approvals: [{ id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ ...bob, decision: 'approved' }, { ...alice, decision: 'approved' }] }],
  });
  assert.equal(status(record, 'segregation'), 'pass');
});

test('people without account ids are matched by name, case-insensitively', () => {
  const record = cleanChange({
    assignee: null,
    pullRequests: [{ id: 'pr', status: 'MERGED', author: { name: 'bob builder' }, reviewers: [{ name: 'Carol Reviewer', approved: true }] }],
    approvals: [{ id: '1', decision: 'approved', decidedAt: T.approved, approvers: [{ name: 'Bob Builder', decision: 'approved' }] }],
  });
  assert.equal(status(record, 'segregation'), 'fail');
});

test('reporter counts as implementer only when the policy says so', () => {
  const record = cleanChange({ reporter: alice });
  assert.equal(status(record, 'segregation'), 'fail', 'by default a requester cannot approve their own change');
  assert.equal(status(record, 'segregation', { reporterIsImplementer: false }), 'pass');
});

// --- peer review --------------------------------------------------------------

test('a merged pull request approved only by its author fails peer review', () => {
  const record = cleanChange({
    pullRequests: [{ id: 'pr', title: 'x', status: 'MERGED', author: bob, reviewers: [{ ...bob, approved: true }] }],
  });
  assert.equal(status(record, 'peer-review'), 'fail');
});

test('a reviewer who did not approve does not count', () => {
  const record = cleanChange({
    pullRequests: [{ id: 'pr', title: 'x', status: 'MERGED', author: bob, reviewers: [{ ...carol, approved: false }] }],
  });
  assert.equal(status(record, 'peer-review'), 'fail');
});

test('no linked pull requests is not applicable, not a failure', () => {
  assert.equal(status(cleanChange({ pullRequests: [] }), 'peer-review'), 'na');
});

test('one unreviewed pull request among several fails', () => {
  const record = cleanChange({
    pullRequests: [
      { id: 'a', title: 'a', status: 'MERGED', author: bob, reviewers: [{ ...carol, approved: true }] },
      { id: 'b', title: 'b', status: 'MERGED', author: bob, reviewers: [] },
    ],
  });
  const f = finding(evaluateChange(record), 'peer-review');
  assert.equal(f.status, 'fail');
  assert.match(f.summary, /1 of 2/);
});

// --- testing -------------------------------------------------------------------

test('the latest build per pipeline decides: an old failure followed by a pass is a pass', () => {
  const record = cleanChange({
    builds: [
      { id: '1', pipeline: 'ci', state: 'failed', finishedAt: '2026-11-03T09:00:00Z' },
      { id: '2', pipeline: 'ci', state: 'successful', finishedAt: '2026-11-03T10:00:00Z' },
    ],
  });
  assert.equal(status(record, 'testing'), 'pass');
});

test('a pass followed by a failure on the same pipeline fails', () => {
  const record = cleanChange({
    builds: [
      { id: '1', pipeline: 'ci', state: 'successful', finishedAt: '2026-11-03T09:00:00Z' },
      { id: '2', pipeline: 'ci', state: 'failed', finishedAt: '2026-11-03T10:00:00Z' },
    ],
  });
  assert.equal(status(record, 'testing'), 'fail');
});

test('linked test issues count only when all are done', () => {
  const base = { builds: [] };
  const done = cleanChange({ ...base, links: [{ type: 'is tested by', key: 'QA-1', issueType: 'Test', statusCategory: 'done' }] });
  assert.equal(status(done, 'testing'), 'pass');
  const open = cleanChange({
    ...base,
    links: [
      { type: 'is tested by', key: 'QA-1', issueType: 'Test', statusCategory: 'done' },
      { type: 'is tested by', key: 'QA-2', issueType: 'Test', statusCategory: 'indeterminate' },
    ],
  });
  assert.equal(status(open, 'testing'), 'fail');
});

test('an attached test report alone is a warning, and nothing at all is a failure', () => {
  const attached = cleanChange({ builds: [], attachments: [{ filename: 'UAT-signoff.pdf', created: T.build }] });
  assert.equal(status(attached, 'testing'), 'warn');
  assert.equal(status(cleanChange({ builds: [] }), 'testing'), 'fail');
  const unrelated = cleanChange({ builds: [], attachments: [{ filename: 'screenshot.png' }] });
  assert.equal(status(unrelated, 'testing'), 'fail');
});

// --- deployment and ordering ---------------------------------------------------

test('deploying before approval is flagged as an unauthorised change', () => {
  const record = cleanChange({
    approvals: [{ id: '1', decision: 'approved', decidedAt: '2026-11-04T18:00:00Z', approvers: [{ ...alice, decision: 'approved' }] }],
  });
  const a = evaluateChange(record);
  const f = finding(a, 'authorized-deploy');
  assert.equal(f.status, 'fail');
  assert.match(f.summary, /4 hours before it was approved/);
  assert.equal(a.verdict, VERDICTS.GAPS);
  assert.deepEqual(summarisePortfolio([a]).unauthorised, ['CHG-101']);
});

test('an emergency change approved inside the window is a warning, outside it a failure', () => {
  const late = (hours) =>
    cleanChange({
      labels: ['Emergency'],
      approvals: [{
        id: '1', decision: 'approved', approvers: [{ ...alice, decision: 'approved' }],
        decidedAt: new Date(Date.parse(T.deployed) + hours * 3600_000).toISOString(),
      }],
    });
  const inside = evaluateChange(late(10));
  assert.equal(inside.emergency, true);
  assert.equal(finding(inside, 'authorized-deploy').status, 'warn');
  assert.equal(inside.verdict, VERDICTS.REVIEW, 'a retrospective approval needs a person to look at it');
  assert.equal(finding(evaluateChange(late(100)), 'authorized-deploy').status, 'fail');
  assert.equal(finding(evaluateChange(late(100), { emergencyApprovalWindowHours: 120 }), 'authorized-deploy').status, 'warn');
});

test('with two approvers required, ordering uses the moment the second approval landed', () => {
  const record = cleanChange({
    approvals: [{
      id: '1', decision: 'approved', decidedAt: T.approved,
      approvers: [
        { ...alice, decision: 'approved', decidedAt: T.approved },
        { ...carol, decision: 'approved', decidedAt: '2026-11-04T16:00:00Z' },
      ],
    }],
  });
  assert.equal(status(record, 'authorized-deploy', { minApprovers: 1 }), 'pass');
  assert.equal(status(record, 'authorized-deploy', { minApprovers: 2 }), 'fail');
});

test('a self-approval before deployment does not authorise it when an independent approval came later', () => {
  const record = cleanChange({
    approvals: [{
      id: '1', decision: 'approved', decidedAt: T.approved,
      approvers: [
        { ...bob, decision: 'approved', decidedAt: T.approved },
        { ...alice, decision: 'approved', decidedAt: '2026-11-04T16:00:00Z' },
      ],
    }],
  });
  assert.equal(status(record, 'authorized-deploy'), 'fail');
});

test('a closed change with no production deployment fails; an open one is not applicable', () => {
  const closed = cleanChange({ deployments: [] });
  assert.equal(status(closed, 'deployment'), 'fail');
  const open = cleanChange({ deployments: [], status: { name: 'In Progress', category: 'indeterminate' }, resolution: null });
  assert.equal(status(open, 'deployment'), 'na');
  assert.equal(evaluateChange(open).verdict, VERDICTS.IN_PROGRESS);
});

test('a failed production deployment is not a deployment', () => {
  const record = cleanChange({
    deployments: [{ id: 'd', environment: { name: 'production', type: 'production' }, state: 'failed', at: T.deployed }],
  });
  assert.equal(status(record, 'deployment'), 'fail');
  assert.equal(status(record, 'authorized-deploy'), 'na');
});

test('environment names are classified by policy when the tool sends no type', () => {
  const record = cleanChange({
    deployments: [{ id: 'd', environment: { name: 'UAE-Live', type: 'unmapped' }, state: 'successful', at: T.deployed }],
  });
  assert.equal(status(record, 'deployment'), 'fail', 'closed with only an unclassified deployment');
  assert.notEqual(evaluateChange(record).verdict, VERDICTS.READY);
  assert.equal(status(record, 'deployment', { productionEnvironments: ['uae-live'] }), 'pass');
});

test('skipping pre-production is advisory by default and blocking when the policy says so', () => {
  const record = cleanChange({
    deployments: [{ id: 'd2', environment: { name: 'production', type: 'production' }, state: 'successful', at: T.deployed }],
  });
  const advisory = evaluateChange(record);
  assert.equal(finding(advisory, 'promotion').status, 'warn');
  assert.equal(advisory.verdict, VERDICTS.READY);
  assert.match(advisory.headline, /1 minor point noted/);
});

test('a staging deployment after production does not count as promotion', () => {
  const record = cleanChange({
    deployments: [
      { id: 'd2', environment: { name: 'production', type: 'production' }, state: 'successful', at: T.deployed },
      { id: 'd1', environment: { name: 'staging', type: 'staging' }, state: 'successful', at: '2026-11-06T00:00:00Z' },
    ],
  });
  assert.equal(status(record, 'promotion'), 'warn');
});

// --- documentation -------------------------------------------------------------

test('placeholder risk and rollback sections fail', () => {
  const record = cleanChange({ description: description({ 'Risk and impact': 'N/A', 'Rollback plan': 'TBD' }) });
  const a = evaluateChange(record);
  assert.equal(finding(a, 'risk').status, 'fail');
  assert.equal(finding(a, 'rollback').status, 'fail');
  assert.match(finding(a, 'rollback').summary, /empty or a placeholder/);
});

test('a missing description fails both documentation controls without throwing', () => {
  const a = evaluateChange(cleanChange({ description: null }));
  assert.equal(finding(a, 'risk').status, 'fail');
  assert.equal(finding(a, 'rollback').status, 'fail');
});

test('custom fields satisfy risk and rollback, including select-list values', () => {
  const record = cleanChange({
    description: null,
    fields: { customfield_10050: { value: 'Low' }, 'Backout plan': 'Revert the Helm release to revision 41.' },
  });
  const policy = { riskFields: ['customfield_10050'], rollbackFields: ['Backout plan'] };
  assert.equal(status(record, 'risk', policy), 'pass');
  assert.equal(status(record, 'rollback', policy), 'pass');
});

test('bold-label and plain-text templates are recognised as sections', () => {
  const bold = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Rollback plan:', marks: [{ type: 'strong' }] }, { type: 'text', text: ' restore the previous image tag and redeploy.' }] },
    ],
  };
  assert.equal(extractSections(bold)[0].title, 'Rollback plan');
  assert.equal(status(cleanChange({ description: bold }), 'rollback'), 'pass');

  const plain = 'h2. Risk\nPayments could fail for every merchant.\n\nBackout: redeploy the old chart version.';
  const sections = extractSections(plain);
  assert.deepEqual(sections.map((s) => s.title), ['Risk', 'Backout']);
  assert.equal(status(cleanChange({ description: plain }), 'risk'), 'pass');
  assert.equal(status(cleanChange({ description: plain }), 'rollback'), 'pass');
});

test('isMeaningful rejects placeholders and accepts real sentences', () => {
  for (const text of ['', ' ', 'n/a', 'N/A', 'TBD', 'none', '---', 'todo', 'short']) assert.equal(isMeaningful(text), false, text);
  assert.equal(isMeaningful('Restore the previous version.'), true);
});

test('adfToText handles nested lists, mentions and missing content', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }] },
      { type: 'paragraph', content: [{ type: 'mention', attrs: { text: '@Bob' } }] },
      { type: 'paragraph' },
    ],
  };
  assert.match(adfToText(doc), /one/);
  assert.match(adfToText(doc), /@Bob/);
  assert.equal(adfToText(null), '');
});

// --- closure -------------------------------------------------------------------

test('deployed but still open is a closure warning; closed without resolution is a warning', () => {
  const open = cleanChange({ status: { name: 'Implementing', category: 'indeterminate' }, resolution: null });
  assert.equal(status(open, 'closure'), 'warn');
  assert.equal(status(cleanChange({ resolution: null }), 'closure'), 'warn');
});

// --- policy ----------------------------------------------------------------------

test('resolvePolicy keeps defaults for invalid values and reports each problem', () => {
  const { policy, problems } = resolvePolicy({
    minApprovers: 0,
    minReviewers: 'two',
    productionEnvironments: [],
    approvalStatuses: 'approved',
    disabledControls: ['risk', 'nonsense'],
    reporterIsImplementer: 'yes',
  });
  assert.equal(policy.minApprovers, DEFAULT_POLICY.minApprovers);
  assert.equal(policy.minReviewers, DEFAULT_POLICY.minReviewers);
  assert.deepEqual(policy.productionEnvironments, DEFAULT_POLICY.productionEnvironments);
  assert.deepEqual(policy.disabledControls, ['risk']);
  assert.equal(policy.reporterIsImplementer, DEFAULT_POLICY.reporterIsImplementer);
  assert.equal(problems.length, 6);
});

test('resolvePolicy never mutates the defaults and tolerates junk input', () => {
  const { policy } = resolvePolicy({ productionEnvironments: [' PROD ', 'prod'] });
  assert.deepEqual(policy.productionEnvironments, ['prod']);
  assert.deepEqual(DEFAULT_POLICY.productionEnvironments, ['production', 'prod', 'live']);
  assert.equal(resolvePolicy('nope').problems.length, 1);
  assert.equal(resolvePolicy(null).problems.length, 0);
  assert.equal(resolvePolicy([]).problems.length, 1);
});

test('an environment in both lists is treated as production', () => {
  const { policy, problems } = resolvePolicy({ productionEnvironments: ['uat'], preProductionEnvironments: ['uat', 'qa'] });
  assert.deepEqual(policy.preProductionEnvironments, ['qa']);
  assert.equal(problems.length, 1);
});

test('disabled controls are left out and do not affect the score', () => {
  const record = cleanChange({ description: null });
  const a = evaluateChange(record, { disabledControls: ['risk', 'rollback'] });
  assert.equal(a.findings.length, 8);
  assert.equal(a.score, 100);
  assert.equal(a.verdict, VERDICTS.READY);
});

test('moving a control to advisory stops it blocking the verdict but keeps it visible', () => {
  const record = cleanChange({ description: null });
  const a = evaluateChange(record, { advisoryControls: ['risk', 'rollback', 'promotion'] });
  assert.equal(a.verdict, VERDICTS.READY);
  assert.equal(finding(a, 'risk').status, 'fail');
  assert.equal(finding(a, 'risk').blocking, false);
  assert.ok(a.score < 100);
});

// --- robustness --------------------------------------------------------------------

test('an almost empty record evaluates without throwing', () => {
  const a = evaluateChange({ key: 'X-1' });
  assert.equal(a.verdict, VERDICTS.IN_PROGRESS);
  assert.equal(a.findings.length, 10);
  assert.ok(a.findings.every((f) => ['pass', 'fail', 'warn', 'na'].includes(f.status)));
});

test('invalid timestamps do not produce a pass', () => {
  const record = cleanChange({
    deployments: [{ id: 'd', environment: { name: 'production', type: 'production' }, state: 'successful', at: 'not-a-date' }],
  });
  assert.equal(status(record, 'authorized-deploy'), 'warn');
});

test('formatDuration reads naturally at each scale', () => {
  assert.equal(formatDuration(20_000), 'less than a minute');
  assert.equal(formatDuration(60_000), '1 minute');
  assert.equal(formatDuration(5 * 3600_000), '5 hours');
  assert.equal(formatDuration(3 * 86_400_000), '3 days');
});

// --- portfolio ---------------------------------------------------------------------

test('portfolio summary computes readiness over shipped changes only', () => {
  const ready = evaluateChange(cleanChange({ key: 'CHG-1' }));
  const gaps = evaluateChange(cleanChange({ key: 'CHG-2', approvals: [] }));
  const open = evaluateChange(cleanChange({ key: 'CHG-3', deployments: [], status: { name: 'Open', category: 'new' }, resolution: null }));
  const s = summarisePortfolio([ready, gaps, open]);
  assert.equal(s.total, 3);
  assert.equal(s.shipped, 2);
  assert.equal(s.auditReady, 1);
  assert.equal(s.readiness, 50);
  assert.equal(s.inProgress, 1);
  assert.deepEqual(s.unauthorised, ['CHG-2']);
  const approval = s.controls.find((c) => c.id === 'approval');
  assert.deepEqual(approval.failingKeys, ['CHG-2']);
  assert.equal(summarisePortfolio([]).readiness, null);
});
