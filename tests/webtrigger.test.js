import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { handleIngest } from '../src/webtrigger.js';
import { buildReport } from '../src/engine/report.js';
import { evaluateChange, summarisePortfolio } from '../src/engine/evaluate.js';
import { resolvePolicy } from '../src/engine/policy.js';
import { rethrowIfConsentNeeded, hasProjectPermission, projectOfIssue, JiraError } from '../src/services/jira.js';
import { cleanChange } from './fixtures.js';

const route = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(values[i]) : ''), '');
const TOKEN = `ce_500_${'a'.repeat(43)}`;
const hash = (t) => createHash('sha256').update(t).digest('hex');

function deps({ tokens = { 500: hash(TOKEN) }, issues = { 'CHG-1': { id: '10001', key: 'CHG-1', fields: { project: { id: '500' } } } }, jiraStatus } = {}) {
  const state = { stored: [], tokenReads: 0, jiraCalls: 0 };
  return {
    state,
    route,
    jira: {
      request: async (path) => {
        state.jiraCalls += 1;
        if (jiraStatus) return { ok: false, status: jiraStatus, json: async () => ({}) };
        const key = /issue\/([^?]+)/.exec(path)[1];
        return issues[key] ? { ok: true, status: 200, json: async () => issues[key] } : { ok: false, status: 404, json: async () => ({}) };
      },
    },
    store: {
      getIngestTokenHash: async (projectId) => { state.tokenReads += 1; return tokens[projectId] ?? null; },
      addEvidence: async (issueId, item) => {
        const replaced = state.stored.some((s) => s.issueId === issueId && s.item.id === item.id && s.item.kind === item.kind);
        state.stored.push({ issueId, item });
        return { replaced };
      },
    },
  };
}

const deployment = { kind: 'deployment', id: 'rel-1', environment: { name: 'production', type: 'production' }, state: 'successful' };
const post = (body, headers = { 'X-Evidence-Token': [TOKEN] }) => ({ method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const parse = (response) => JSON.parse(response.body);

test('a valid request stores pipeline evidence against the issue', async () => {
  const d = deps();
  const response = await handleIngest(post({ issueKey: 'chg-1', evidence: deployment }), d);
  assert.equal(response.statusCode, 201);
  assert.deepEqual(response.headers['Content-Type'], ['application/json']);
  assert.equal(parse(response).issueKey, 'CHG-1');
  assert.equal(d.state.stored[0].issueId, '10001');
  assert.equal(d.state.stored[0].item.source, 'pipeline');
  const again = await handleIngest(post({ issueKey: 'CHG-1', evidence: deployment }), d);
  assert.equal(again.statusCode, 200);
  assert.equal(parse(again).replaced, true);
});

test('requests without a valid token are refused before anything else is read', async () => {
  for (const headers of [{}, { 'x-evidence-token': ['nope'] }, { 'x-evidence-token': [`ce_500_${'b'.repeat(43)}`] }, { 'x-evidence-token': [`ce_999_${'a'.repeat(43)}`] }, { 'X-Evidence-Token': TOKEN.slice(0, -1) + '!' }]) {
    const d = deps();
    const response = await handleIngest(post({ issueKey: 'CHG-1', evidence: deployment }, headers), d);
    assert.equal(response.statusCode, 401, JSON.stringify(headers));
    assert.equal(d.state.stored.length, 0);
    assert.equal(d.state.jiraCalls, 0, 'Jira is not consulted for unauthenticated requests');
  }
  const malformed = deps();
  await handleIngest(post({}, { 'x-evidence-token': ['garbage'] }), malformed);
  assert.equal(malformed.state.tokenReads, 0, 'a malformed token costs no storage read');
});

test('the header is found whatever its case and whether or not it is an array', async () => {
  assert.equal((await handleIngest(post({ issueKey: 'CHG-1', evidence: deployment }, { 'x-EVIDENCE-token': TOKEN }), deps())).statusCode, 201);
});

test('a token cannot write to an issue in another project, and cannot tell it exists', async () => {
  const d = deps({ issues: { 'SEC-9': { id: '777', key: 'SEC-9', fields: { project: { id: '600' } } } } });
  const other = await handleIngest(post({ issueKey: 'SEC-9', evidence: deployment }), d);
  const missing = await handleIngest(post({ issueKey: 'SEC-10', evidence: deployment }), d);
  assert.equal(other.statusCode, 404);
  assert.equal(missing.statusCode, 404);
  assert.equal(parse(other).error.replace('SEC-9', 'X'), parse(missing).error.replace('SEC-10', 'X'));
  assert.equal(d.state.stored.length, 0);
});

test('bad requests get specific errors and store nothing', async () => {
  const cases = [
    [{ method: 'GET', headers: { 'x-evidence-token': [TOKEN] }, body: '' }, 405],
    [post('{not json'), 400],
    [post('[1,2]'), 400],
    [post({ issueKey: 'CHG-1; DROP', evidence: deployment }), 400],
    [post({ issueKey: 'CHG-1', evidence: { kind: 'approval', id: 'x' } }), 422],
    [post({ issueKey: 'CHG-1', evidence: { ...deployment, at: -1e20 } }), 422],
    [post({ issueKey: 'CHG-1', evidence: { ...deployment, at: '1' } }), 422],
    [post(JSON.stringify({ issueKey: 'CHG-1', evidence: deployment, pad: 'x'.repeat(17000) })), 413],
    [{ method: 'POST', headers: { 'x-evidence-token': [TOKEN] }, body: undefined }, 413],
  ];
  for (const [request, expected] of cases) {
    const d = deps();
    const response = await handleIngest(request, d);
    assert.equal(response.statusCode, expected, request.body?.slice?.(0, 60));
    assert.equal(d.state.stored.length, 0);
    assert.ok(parse(response).error);
  }
});

test('the body limit counts bytes, not characters', async () => {
  const response = await handleIngest(post(JSON.stringify({ issueKey: 'CHG-1', evidence: deployment, pad: '€'.repeat(6000) })), deps());
  assert.equal(response.statusCode, 413);
});

test('Jira being unavailable is a 502, and a full issue is a 409', async () => {
  assert.equal((await handleIngest(post({ issueKey: 'CHG-1', evidence: deployment }), deps({ jiraStatus: 503 }))).statusCode, 502);
  const full = deps();
  full.store.addEvidence = async () => { throw new RangeError('An issue can hold at most 200 evidence items.'); };
  assert.equal((await handleIngest(post({ issueKey: 'CHG-1', evidence: deployment }), full)).statusCode, 409);
  const broken = deps();
  broken.store.addEvidence = async () => { throw new Error('kvs'); };
  const response = await handleIngest(post({ issueKey: 'CHG-1', evidence: deployment }), broken);
  assert.equal(response.statusCode, 500);
  assert.ok(!/kvs/.test(response.body), 'internal errors are not leaked');
});

// --- consent ----------------------------------------------------------------------

test('the consent error is never swallowed', async () => {
  const consent = Object.assign(new Error('needs auth'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  assert.throws(() => rethrowIfConsentNeeded(consent), /needs auth/);
  assert.doesNotThrow(() => rethrowIfConsentNeeded(new Error('other')));
  assert.doesNotThrow(() => rethrowIfConsentNeeded(undefined));
  const jira = { request: async () => { throw consent; } };
  await assert.rejects(hasProjectPermission({ jira, route }, 'CHG', 'BROWSE_PROJECTS'), /needs auth/);
});

test('projectOfIssue reads the project from the issue, so a moved issue gets the right policy', async () => {
  const jira = { request: async () => ({ ok: true, status: 200, json: async () => ({ id: '9', key: 'NEW-4', fields: { project: { id: '77', key: 'NEW', name: 'New home' } } }) }) };
  assert.deepEqual(await projectOfIssue({ jira, route }, 'OLD-12'), { id: '77', key: 'NEW', name: 'New home', issueId: '9', issueKey: 'NEW-4' });
  await assert.rejects(projectOfIssue({ jira, route }, '../x'), JiraError);
});

// --- report -------------------------------------------------------------------------

test('the report states the policy applied and warns when controls are switched off', () => {
  const stored = { disabledControls: ['risk', 'rollback'], minApprovers: 2 };
  const { policy } = resolvePolicy(stored);
  const assessments = [evaluateChange(cleanChange(), stored)];
  const { body } = buildReport({ title: 't', assessments, portfolio: summarisePortfolio(assessments), policy, generatedBy: 'Asha <Auditor>', notes: ['Only 25 changes.'] });
  assert.match(body, /<h1>Policy applied<\/h1>/);
  assert.match(body, /Some controls are switched off/);
  assert.match(body, /<th>Approvers required<\/th><td>2<\/td>/);
  assert.match(body, /by Asha &lt;Auditor&gt;/);
  assert.match(body, /Limits of this report/);
});

test('the report separates gaps, review points and tickets where nothing changed', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const tag = (list) => list.map((x) => ({ ...x, source: 'pipeline' }));
  const base = cleanChange();
  const ready = evaluateChange({ ...base, key: 'CHG-1', builds: tag(base.builds), deployments: tag(base.deployments), pullRequests: tag(base.pullRequests) }, undefined, { now });
  const review = evaluateChange(cleanChange({ key: 'CHG-2', dataGaps: ['Recorded evidence could not be read.'] }), undefined, { now });
  const gaps = evaluateChange(cleanChange({ key: 'CHG-3', approvals: [] }), undefined, { now });
  const none = evaluateChange(cleanChange({ key: 'CHG-4', resolution: 'Duplicate', deployments: [] }), undefined, { now });
  const all = [ready, review, gaps, none];
  const portfolio = summarisePortfolio(all);
  assert.deepEqual([portfolio.auditReady, portfolio.needsReview, portfolio.withGaps, portfolio.noChange, portfolio.readiness], [1, 1, 1, 1, 33]);
  const { body } = buildReport({ title: 't', assessments: all, portfolio, now });
  assert.match(body, /<h1>For review<\/h1><table>/);
  assert.match(body, /NEEDS REVIEW/);
  assert.match(body, /NO CHANGE MADE/);
  assert.match(body, /nothing was changed, so there is nothing to audit/);
  const tags = [...body.matchAll(/<(\/?)([a-zA-Z][\w:-]*)(?:\s[^<>]*?)?(\/?)>/g)];
  const stack = [];
  for (const [, closing, name, selfClosing] of tags) {
    if (selfClosing) continue;
    if (closing) assert.equal(stack.pop(), name);
    else stack.push(name);
  }
  assert.deepEqual(stack, []);
});
