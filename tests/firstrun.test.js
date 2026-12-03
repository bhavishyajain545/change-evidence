import test from 'node:test';
import assert from 'node:assert/strict';

import { sampleChanges } from '../src/engine/samples.js';
import { setupChecklist } from '../src/engine/setup.js';
import { evaluateChange, VERDICTS } from '../src/engine/evaluate.js';
import { resolvePolicy } from '../src/engine/policy.js';
import { projectWorkflow } from '../src/services/jira.js';

const route = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(values[i]) : ''), '');
const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const finding = (a, id) => a.findings.find((f) => f.id === id);

// --- samples: the tour must show what it says it shows ---------------------------

const EXPECTED = {
  clean: VERDICTS.READY,
  unauthorised: VERDICTS.GAPS,
  'self-approved': VERDICTS.GAPS,
  emergency: VERDICTS.REVIEW,
  attested: VERDICTS.REVIEW,
  'in-progress': VERDICTS.IN_PROGRESS,
};

test('each sample produces the verdict its story describes, whenever it is run', () => {
  for (const now of [Date.parse('2026-12-03T00:00:00Z'), Date.parse('2027-02-28T23:59:00Z'), Date.now()]) {
    const samples = sampleChanges(now);
    assert.deepEqual(samples.map((s) => s.id), Object.keys(EXPECTED));
    for (const sample of samples) {
      const a = evaluateChange(sample.record, undefined, { now });
      assert.equal(a.verdict, EXPECTED[sample.id], `${sample.id}: ${a.headline}`);
    }
  }
});

test('the samples show the specific finding each one is about', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  const by = Object.fromEntries(sampleChanges(now).map((s) => [s.id, evaluateChange(s.record, undefined, { now })]));

  assert.deepEqual(by.clean.counts, { pass: 10, fail: 0, warn: 0, na: 0 });
  assert.match(finding(by.clean, 'deployment').evidence[0].detail, /reported by pipeline/);

  assert.match(finding(by.unauthorised, 'authorized-deploy').summary, /Deployed to production 3 days before it was approved/);
  assert.equal(by.unauthorised.blocking.length, 1);

  assert.equal(finding(by['self-approved'], 'approval').status, 'pass');
  assert.match(finding(by['self-approved'], 'segregation').summary, /Dev Malik \(engineer\) approved a change they also implemented/);
  assert.match(finding(by['self-approved'], 'authorized-deploy').summary, /no independent approval/);

  assert.equal(by.emergency.emergency, true);
  assert.match(finding(by.emergency, 'authorized-deploy').summary, /approved 9 hours after deployment, inside the 72h window/);

  assert.match(finding(by.attested, 'deployment').evidence[0].detail, /recorded by hand by Dev Malik/);
  assert.ok(by.attested.reviewPoints.length >= 2);

  assert.equal(finding(by['in-progress'], 'approval').status, 'fail');
  assert.match(finding(by['in-progress'], 'approval').summary, /still pending/);
  assert.equal(finding(by['in-progress'], 'rollback').status, 'fail');
  assert.match(by['in-progress'].headline, /^In progress: 2 controls still need evidence before release/);
});

test('samples are plain data: serialisable, unique keys, no real-looking links', () => {
  const samples = sampleChanges(0 + 400 * 24 * 3600 * 1000);
  assert.doesNotThrow(() => JSON.stringify(samples));
  assert.equal(new Set(samples.map((s) => s.record.key)).size, samples.length);
  assert.ok(samples.every((s) => s.record.key.startsWith('SAMPLE-')));
  assert.ok(!JSON.stringify(samples).includes('http'));
});

// --- setup checklist ----------------------------------------------------------------

const defaults = resolvePolicy(null).policy;
const setup = (overrides) =>
  setupChecklist({ policy: defaults, workflowStatuses: ['To Do', 'In Progress', 'Done'], issueTypes: ['Task', 'Bug'], isServiceProject: false, hasToken: false, confluenceAvailable: false, ...overrides });
const step = (result, id) => result.steps.find((s) => s.id === id);

test('a stock software project is told that nothing counts as approval', () => {
  const result = setup();
  assert.equal(result.complete, false);
  assert.equal(step(result, 'approval').done, false);
  assert.match(step(result, 'approval').detail, /No status in this project's workflow counts as approval/);
  assert.equal(step(result, 'approval').action, 'policy');
});

test('a workflow status that looks like an approval is suggested, not assumed', () => {
  const result = setup({ workflowStatuses: ['Open', 'CAB Signed Off', 'Done'] });
  assert.equal(step(result, 'approval').done, false);
  assert.deepEqual(result.suggestedApprovalStatuses, ['CAB Signed Off']);
  assert.match(step(result, 'approval').detail, /CAB Signed Off looks like one/);
});

test('approval is recognised from a matching status or from a service project', () => {
  const matched = setup({ workflowStatuses: ['Open', 'APPROVED', 'Done'] });
  assert.equal(step(matched, 'approval').done, true);
  assert.deepEqual(matched.approvalMatches, ['APPROVED']);
  assert.deepEqual(matched.suggestedApprovalStatuses, []);
  const service = setup({ isServiceProject: true });
  assert.equal(step(service, 'approval').done, true);
  assert.match(step(service, 'approval').detail, /Jira Service Management approvals are read automatically/);
});

test('setup is complete once approvals work and a pipeline token exists; optional steps do not block', () => {
  const result = setup({ workflowStatuses: ['Approved'], hasToken: true });
  assert.equal(result.complete, true);
  assert.equal(step(result, 'scope').done, false);
  assert.equal(step(result, 'report').done, false);
  assert.equal(setup({ workflowStatuses: ['Approved'] }).complete, false, 'no pipeline token');
});

test('scope warns about issue types the project does not have', () => {
  const { policy } = resolvePolicy({ changeIssueTypes: ['Change', 'Task'] });
  const result = setup({ policy });
  assert.equal(step(result, 'scope').done, false);
  assert.match(step(result, 'scope').detail, /does not have: Change/);
  assert.equal(step(setup({ policy: resolvePolicy({ changeIssueTypes: ['task'] }).policy }), 'scope').done, true);
});

test('an unreadable workflow is reported as unknown rather than as a failure of the project', () => {
  const result = setup({ workflowStatuses: [] });
  assert.match(step(result, 'approval').detail, /could not be read/);
});

// --- reading the workflow -------------------------------------------------------------

test('projectWorkflow lists distinct statuses and non-subtask issue types', async () => {
  const jira = {
    request: async (path) =>
      path.endsWith('/statuses')
        ? json([
            { name: 'Task', subtask: false, statuses: [{ name: 'To Do' }, { name: 'Approved' }, { name: 'Done' }] },
            { name: 'Bug', subtask: false, statuses: [{ name: 'To Do' }, { name: 'approved' }, { name: 'Rejected' }] },
            { name: 'Sub-task', subtask: true, statuses: [{ name: 'Done' }] },
          ])
        : json({ projectTypeKey: 'service_desk' }),
  };
  assert.deepEqual(await projectWorkflow({ jira, route }, 'CHG'), {
    statuses: ['Approved', 'Done', 'Rejected', 'To Do'],
    issueTypes: ['Bug', 'Task'],
    isServiceProject: true,
    readable: true,
  });
});

test('projectWorkflow degrades to empty lists when Jira refuses, and lets the consent error through', async () => {
  const refused = { request: async () => json({}, 403) };
  assert.deepEqual(await projectWorkflow({ jira: refused, route }, 'CHG'), { statuses: [], issueTypes: [], isServiceProject: false, readable: false });
  const consent = Object.assign(new Error('needs auth'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  await assert.rejects(projectWorkflow({ jira: { request: async () => { throw consent; } }, route }, 'CHG'), /needs auth/);
});

test('issue types that are plainly changes are offered as the scope', () => {
  const result = setup({ issueTypes: ['[System] Incident', '[System] Change', 'Emergency change', 'Task', 'Exchange request'] });
  assert.deepEqual(result.suggestedChangeTypes, ['[System] Change', 'Emergency change']);
  assert.match(step(result, 'scope').detail, /assess only those\?/);
  const scoped = setup({ policy: resolvePolicy({ changeIssueTypes: ['[System] Change'] }).policy, issueTypes: ['[System] Change', 'Task'] });
  assert.deepEqual(scoped.suggestedChangeTypes, []);
  assert.equal(step(scoped, 'scope').done, true);
});
