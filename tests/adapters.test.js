import test from 'node:test';
import assert from 'node:assert/strict';

import { fromJiraIssue, approvalsFrom } from '../src/engine/normalise.js';
import { validateEvidence, upsertEvidence, secretsMatch, isIssueKey, MAX_EVIDENCE_PER_ISSUE } from '../src/engine/evidence.js';
import { buildReport, escapeXml, formatUtc } from '../src/engine/report.js';
import { evaluateChange, summarisePortfolio, VERDICTS } from '../src/engine/evaluate.js';
import { cleanChange, description } from './fixtures.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');

const jiraIssue = () => ({
  id: '10042',
  key: 'CHG-7',
  names: { customfield_10050: 'Risk level' },
  fields: {
    summary: 'Upgrade Postgres to 16',
    issuetype: { name: 'Change' },
    status: { name: 'Done', statusCategory: { key: 'done' } },
    resolution: { name: 'Done' },
    created: '2026-11-01T08:00:00.000+0000',
    resolutiondate: '2026-11-06T08:00:00.000+0000',
    reporter: { accountId: 'r1', displayName: 'Rita' },
    assignee: { accountId: 'b1', displayName: 'Bob' },
    labels: ['database'],
    description: description({ 'Rollback plan': 'Restore from the pre-upgrade snapshot taken at 07:55.' }),
    customfield_10050: { value: 'High' },
    customfield_10099: null,
    issuelinks: [
      { type: { name: 'Test', inward: 'is tested by', outward: 'tests' }, inwardIssue: { key: 'QA-3', fields: { summary: 'Regression', issuetype: { name: 'Test' }, status: { statusCategory: { key: 'done' } } } } },
      { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'OPS-9', fields: { summary: 'Decommission 15', issuetype: { name: 'Task' }, status: { statusCategory: { key: 'new' } } } } },
      { type: { name: 'Broken' } },
    ],
    attachment: [{ filename: 'plan.pdf', created: '2026-11-01T09:00:00.000+0000', author: { accountId: 'r1', displayName: 'Rita' } }],
  },
  changelog: {
    histories: [
      { created: '2026-11-03T10:00:00.000+0000', author: { accountId: 'a1', displayName: 'Asha' }, items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }] },
      { created: '2026-11-02T10:00:00.000+0000', author: { accountId: 'b1', displayName: 'Bob' }, items: [{ field: 'status', fromString: 'Open', toString: 'In Review' }, { field: 'labels', fromString: '', toString: 'database' }] },
    ],
  },
});

test('fromJiraIssue maps a Jira issue to a change record', () => {
  const record = fromJiraIssue(jiraIssue());
  assert.equal(record.key, 'CHG-7');
  assert.deepEqual(record.status, { name: 'Done', category: 'done' });
  assert.deepEqual(record.assignee, { id: 'b1', name: 'Bob' });
  assert.equal(record.resolution, 'Done');
  assert.deepEqual(record.transitions.map((t) => t.to), ['In Review', 'Approved'], 'sorted oldest first, non-status items dropped');
  assert.deepEqual(record.links.map((l) => [l.key, l.type, l.statusCategory]), [['QA-3', 'is tested by', 'done'], ['OPS-9', 'blocks', 'new']]);
  assert.deepEqual(record.fields['Risk level'], { value: 'High' });
  assert.ok(!('customfield_10099' in record.fields));
  assert.equal(record.attachments[0].filename, 'plan.pdf');
});

test('a record built from Jira data evaluates end to end', () => {
  const record = fromJiraIssue(jiraIssue(), {
    evidence: [
      { kind: 'deployment', id: 'd1', environment: { name: 'prod', type: 'unmapped' }, state: 'successful', at: '2026-11-05T10:00:00Z' },
    ],
  });
  const a = evaluateChange(record, { riskFields: ['Risk level'] }, { now: NOW });
  const by = Object.fromEntries(a.findings.map((f) => [f.id, f.status]));
  assert.equal(by.approval, 'pass');
  assert.equal(by.segregation, 'pass');
  assert.equal(by.testing, 'pass');
  assert.equal(by.deployment, 'pass');
  assert.equal(by['authorized-deploy'], 'pass');
  assert.equal(by.risk, 'pass');
  assert.equal(by.rollback, 'pass');
  assert.equal(a.verdict, VERDICTS.READY);
  assert.equal(a.evaluatedAt, '2026-12-01T12:00:00.000Z');
});

test('fromJiraIssue tolerates an issue with almost no fields', () => {
  const record = fromJiraIssue({ key: 'X-1' });
  assert.equal(record.status.category, 'indeterminate');
  assert.deepEqual(record.approvals, []);
  assert.doesNotThrow(() => evaluateChange(record));
});

test('approvalsFrom maps Jira Service Management approvals', () => {
  const approvals = approvalsFrom({
    values: [{
      id: 5, name: 'CAB', finalDecision: 'approved', completedDate: { iso8601: '2026-11-03T10:00:00+0000' },
      approvers: [{ approver: { accountId: 'a1', displayName: 'Asha' }, approverDecision: 'approved' }, { approver: { accountId: 'c1', displayName: 'Chen' }, approverDecision: 'pending' }],
    }],
  });
  assert.deepEqual(approvals[0].approvers, [{ id: 'a1', name: 'Asha', decision: 'approved' }, { id: 'c1', name: 'Chen', decision: 'pending' }]);
  assert.equal(approvals[0].decidedAt, '2026-11-03T10:00:00+0000');
  assert.deepEqual(approvalsFrom(undefined), []);
});

// --- evidence validation -------------------------------------------------------

test('a valid deployment is accepted and normalised', () => {
  const r = validateEvidence(
    { kind: 'deployment', id: 'run-91', pipeline: 'api-cd', environment: 'Production', state: 'SUCCESSFUL', at: '2026-11-30T10:00:00+05:30', url: 'https://ci.example.com/run/91', extra: 'dropped' },
    { now: NOW, source: 'webtrigger' },
  );
  assert.equal(r.ok, true);
  assert.equal(r.item.state, 'successful');
  assert.equal(r.item.at, '2026-11-30T04:30:00.000Z');
  assert.deepEqual(r.item.environment, { name: 'Production', type: 'unmapped' });
  assert.equal(r.item.source, 'webtrigger');
  assert.ok(!('extra' in r.item), 'unknown properties are not stored');
});

test('invalid evidence is rejected with every problem listed', () => {
  const r = validateEvidence({ kind: 'deployment', environment: { name: 'prod', type: 'moon' }, state: 'done', at: 'yesterday', url: 'javascript:alert(1)' }, { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 5);
  for (const junk of [null, 'x', 7, [], undefined]) assert.equal(validateEvidence(junk).ok, false);
  assert.equal(validateEvidence({ kind: 'approval', id: '1' }).ok, false, 'approvals cannot be injected as evidence');
});

test('future timestamps are rejected; a missing timestamp defaults to now', () => {
  const future = validateEvidence({ kind: 'build', id: 'b', pipeline: 'ci', state: 'successful', finishedAt: '2027-01-01T00:00:00Z' }, { now: NOW });
  assert.equal(future.ok, false);
  const missing = validateEvidence({ kind: 'build', id: 'b', pipeline: 'ci', state: 'successful' }, { now: NOW });
  assert.equal(missing.item.finishedAt, '2026-12-01T12:00:00.000Z');
});

test('pull request evidence needs an author and keeps only approving reviewers as approved', () => {
  const bad = validateEvidence({ kind: 'pull-request', id: '7', status: 'MERGED' }, { now: NOW });
  assert.equal(bad.ok, false);
  const ok = validateEvidence(
    { kind: 'pull-request', id: '7', status: 'merged', author: 'bob', reviewers: [{ name: 'carol', approved: true }, { name: 'dan', approved: 'yes' }, 'erin'], mergedAt: '2026-11-30T00:00:00Z' },
    { now: NOW },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.item.status, 'MERGED');
  assert.deepEqual(ok.item.reviewers.map((r) => [r.name, r.approved]), [['carol', true], ['dan', false], ['erin', false]]);
});

test('over-long and control-character text is rejected or cleaned', () => {
  const long = validateEvidence({ kind: 'build', id: 'x'.repeat(201), pipeline: 'ci', state: 'failed' }, { now: NOW });
  assert.equal(long.ok, false);
  const cleaned = validateEvidence({ kind: 'build', id: 'b1', pipeline: 'ci\u0000\n', state: 'failed' }, { now: NOW });
  assert.equal(cleaned.item.pipeline, 'ci');
});

test('upsertEvidence replaces by kind and id and enforces the per-issue cap', () => {
  const a = { kind: 'deployment', id: '1', state: 'in_progress' };
  const b = { kind: 'deployment', id: '1', state: 'successful' };
  const c = { kind: 'build', id: '1', state: 'successful' };
  let { list, replaced } = upsertEvidence(undefined, a);
  assert.equal(replaced, false);
  ({ list, replaced } = upsertEvidence(list, b));
  assert.equal(replaced, true);
  assert.equal(list.length, 1);
  assert.equal(list[0].state, 'successful');
  ({ list } = upsertEvidence(list, c));
  assert.equal(list.length, 2);
  const full = Array.from({ length: MAX_EVIDENCE_PER_ISSUE }, (_, i) => ({ kind: 'build', id: String(i) }));
  assert.throws(() => upsertEvidence(full, { kind: 'build', id: 'new' }), RangeError);
  assert.doesNotThrow(() => upsertEvidence(full, { kind: 'build', id: '5' }), 'replacing at the cap is allowed');
});

test('secretsMatch and isIssueKey', () => {
  assert.equal(secretsMatch('abc123', 'abc123'), true);
  assert.equal(secretsMatch('abc123', 'abc124'), false);
  assert.equal(secretsMatch('abc', 'abcd'), false);
  assert.equal(secretsMatch('', ''), false);
  assert.equal(secretsMatch(undefined, 'x'), false);
  for (const ok of ['CHG-1', 'AB-123456', 'A1_B-9']) assert.equal(isIssueKey(ok), true, ok);
  for (const bad of ['chg-1', 'CHG-0', 'CHG-', '-1', 'CHG-1 OR 1=1', 'C-1', '', null, 'CHG-1/../x']) assert.equal(isIssueKey(bad), false, String(bad));
});

// --- report ----------------------------------------------------------------------

test('report escapes hostile text and drops non-web links', () => {
  const hostile = cleanChange({
    key: 'CHG-9',
    summary: '<script>alert("x")</script> & </ac:structured-macro>',
    builds: [{ id: 'b', pipeline: 'ci', name: '<img src=x onerror=1>', state: 'successful', finishedAt: '2026-11-03T10:20:00Z', url: 'javascript:alert(1)' }],
  });
  const assessments = [evaluateChange(hostile, undefined, { now: NOW })];
  const { body } = buildReport({ title: 'Q4', assessments, portfolio: summarisePortfolio(assessments), baseUrl: 'https://acme.atlassian.net', now: NOW });
  assert.ok(!body.includes('<script>'));
  assert.ok(!body.includes('<img'));
  assert.ok(!body.includes('javascript:'));
  assert.ok(body.includes('&lt;script&gt;'));
  assert.ok(body.includes('href="https://acme.atlassian.net/browse/CHG-9"'));
  assert.equal((body.match(/<ac:structured-macro/g) ?? []).length, (body.match(/<\/ac:structured-macro>/g) ?? []).length, 'macros balanced');
});

test('report lists exceptions for changes with gaps and says so when there are none', () => {
  const ready = evaluateChange(cleanChange({ key: 'CHG-1' }), undefined, { now: NOW });
  const gap = evaluateChange(cleanChange({ key: 'CHG-2', approvals: [] }), undefined, { now: NOW });
  const withGap = buildReport({ title: 't', assessments: [ready, gap], portfolio: summarisePortfolio([ready, gap]), scope: 'project = CHG', now: NOW });
  assert.match(withGap.body, /<h1>Exceptions<\/h1><table>/);
  assert.match(withGap.body, /Deployed to production with no approval on record/);
  assert.match(withGap.body, /project = CHG/);
  const clean = buildReport({ title: 't', assessments: [ready], portfolio: summarisePortfolio([ready]), now: NOW });
  assert.match(clean.body, /No released change has a blocking gap/);
  const empty = buildReport({ title: 't', assessments: [], portfolio: summarisePortfolio([]), now: NOW });
  assert.match(empty.body, /No changes in scope/);
});

test('report body is well-formed XML', () => {
  const assessments = [evaluateChange(cleanChange(), undefined, { now: NOW }), evaluateChange(cleanChange({ key: 'CHG-2', approvals: [], description: null }), undefined, { now: NOW })];
  const { body } = buildReport({ title: 't', assessments, portfolio: summarisePortfolio(assessments), baseUrl: 'https://acme.atlassian.net', now: NOW });
  const stack = [];
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g)) {
    const [, closing, name, , selfClosing] = m;
    if (selfClosing) continue;
    if (closing) assert.equal(stack.pop(), name, `unexpected </${name}>`);
    else stack.push(name);
  }
  assert.deepEqual(stack, []);
  assert.ok(!/<(?![\/a-zA-Z])/.test(body), 'no stray < characters');
});

test('escapeXml and formatUtc handle edge values', () => {
  assert.equal(escapeXml(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(escapeXml(null), '');
  assert.equal(escapeXml('a\u0000b'), 'ab');
  assert.equal(formatUtc(NOW), '2026-12-01 12:00 UTC');
  assert.equal(formatUtc('nope'), '');
  assert.equal(formatUtc(null), '');
});

test('fromJiraIssue marks automation and app accounts so they are never treated as people', () => {
  const issue = jiraIssue();
  issue.changelog.histories.push({ created: '2026-11-04T10:00:00.000+0000', author: { accountId: 'bot', displayName: 'Automation for Jira', accountType: 'app' }, items: [{ field: 'status', fromString: 'Approved', toString: 'Implementing' }] });
  const record = fromJiraIssue(issue);
  assert.deepEqual(record.transitions.at(-1).by, { id: 'bot', name: 'Automation for Jira', automated: true });
  assert.equal(record.transitions[0].by.automated, undefined);
});
