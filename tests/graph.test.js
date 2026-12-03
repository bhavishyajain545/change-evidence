import test from 'node:test';
import assert from 'node:assert/strict';

import { linkedDevInfo, workItemAri, cloudIdOf, withoutDuplicates, pullRequestFrom, deploymentFrom } from '../src/services/graph.js';
import { buildRecord } from '../src/services/jira.js';
import { evaluateChange } from '../src/engine/evaluate.js';

const CLOUD = 'a436116f-02ce-4520-8fbb-7301462a1674';
const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const issue = { id: '10042', key: 'CHG-1', self: `https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3/issue/10042`, fields: {} };

const prNode = (over = {}) => ({
  __typename: 'ExternalPullRequest', id: 'ari:pr/7', displayId: '7', title: 'Raise limit', url: 'https://git.example.com/pr/7',
  status: 'MERGED', createdAt: '2026-11-01T10:00:00Z', lastUpdatedAt: '2026-11-02T10:00:00Z',
  author: { id: 'u1', name: 'Bob Builder', accountId: 'acc-bob' },
  reviewers: [{ approvalStatus: 'APPROVED', user: { id: 'u2', name: 'Carol Reviewer', accountId: 'acc-carol' } }, { approvalStatus: 'UNAPPROVED', user: { id: 'u3', name: 'Dan' } }],
  provider: { name: 'GitHub' }, ...over,
});
const depNode = (over = {}) => ({
  __typename: 'ExternalDeployment', id: 'ari:dep/1', displayName: 'release 482', url: 'https://ci.example.com/482', state: 'SUCCESSFUL',
  createdAt: '2026-11-03T09:00:00Z', lastUpdatedAt: '2026-11-03T09:05:00Z',
  environment: { displayName: 'prod-eu', type: 'PRODUCTION' }, pipeline: { displayName: 'payments-cd' }, provider: { name: 'GitHub' }, ...over,
});
const page = (prs, deps, more = {}) => json({ data: {
  jiraWorkItemLinkedExternalPullRequests: { edges: prs.map((node) => ({ node })), pageInfo: { hasNextPage: Boolean(more.pr), endCursor: more.pr ?? null } },
  jiraWorkItemLinkedExternalDeployments: { edges: deps.map((node) => ({ node })), pageInfo: { hasNextPage: Boolean(more.dep), endCursor: more.dep ?? null } },
} });

test('the work item id is an ARI built only from a site id and a numeric issue id', () => {
  assert.equal(workItemAri(CLOUD, '10042'), `ari:cloud:jira:${CLOUD}:issue/10042`);
  assert.equal(workItemAri(CLOUD, 'CHG-1'), null);
  assert.equal(workItemAri('x" } evil', '1'), null);
  assert.equal(cloudIdOf(issue, null), CLOUD);
  assert.equal(cloudIdOf(issue, { cloudId: () => 'from-runtime' }), 'from-runtime');
  assert.equal(cloudIdOf({ self: 'https://site.atlassian.net/rest/api/3/issue/1' }, { cloudId: () => { throw new Error('no context'); } }), null);
});

test('pull requests and deployments are read and normalised', async () => {
  const calls = [];
  const graph = { request: async (q, v, op) => { calls.push({ q, v, op }); return page([prNode()], [depNode()]); } };
  const out = await linkedDevInfo(graph, issue);
  assert.equal(out.read, true);
  assert.deepEqual(out.dataGaps, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].v.id, `ari:cloud:jira:${CLOUD}:issue/10042`);
  assert.match(calls[0].op, /^[a-zA-Z]{3,}_[a-zA-Z]{4,}$/);
  const [pr] = out.pullRequests;
  assert.deepEqual(pr.author, { id: 'acc-bob', name: 'Bob Builder' });
  assert.equal(pr.status, 'MERGED');
  assert.equal(pr.mergedAt, '2026-11-02T10:00:00Z');
  assert.deepEqual(pr.reviewers.map((r) => [r.name, r.approved]), [['Carol Reviewer', true], ['Dan', false]]);
  assert.equal(pr.source, 'graph');
  const [dep] = out.deployments;
  assert.deepEqual(dep.environment, { name: 'prod-eu', type: 'production' });
  assert.equal(dep.state, 'successful');
  assert.equal(dep.pipeline, 'payments-cd');
});

test('an open pull request has no merge time, and odd values are kept harmless', () => {
  assert.equal(pullRequestFrom(prNode({ status: 'OPEN' })).mergedAt, null);
  assert.deepEqual(pullRequestFrom(prNode({ author: { id: 'x', name: null } })).author, { id: null, name: 'GitHub author (name not shared)' });
  assert.equal(pullRequestFrom(prNode({ author: null, reviewers: null })).author, null);
  assert.equal(pullRequestFrom(prNode({ url: 'javascript:alert(1)' })).url, undefined);
  assert.equal(deploymentFrom(depNode({ environment: { displayName: 'blue', type: 'UNMAPPED' } })).environment.type, 'unmapped');
  assert.equal(deploymentFrom(depNode({ state: 'ROLLED_BACK' })).state, 'rolled_back');
});

test('further pages are followed only for the list that has more', async () => {
  const seen = [];
  const graph = { request: async (q, v) => {
    seen.push(v);
    return seen.length === 1
      ? page([prNode()], [depNode()], { dep: 'c1' })
      : json({ data: { jiraWorkItemLinkedExternalDeployments: { edges: [{ node: depNode({ id: 'ari:dep/2' }) }], pageInfo: { hasNextPage: false } } } });
  } };
  const out = await linkedDevInfo(graph, issue);
  assert.equal(seen.length, 2);
  assert.deepEqual([seen[1].withPrs, seen[1].withDeps, seen[1].depAfter], [false, true, 'c1']);
  assert.equal(out.pullRequests.length, 1);
  assert.equal(out.deployments.length, 2);
});

test('errors inside a successful response, and HTTP errors, are data gaps and never an empty pass', async () => {
  const inBody = await linkedDevInfo({ request: async () => json({ data: null, errors: [{ message: 'nope' }] }) }, issue);
  assert.equal(inBody.dataGaps.length, 1);
  assert.equal(inBody.read, false);
  const http = await linkedDevInfo({ request: async () => json({}, 500) }, issue);
  assert.match(http.dataGaps[0], /HTTP 500/);
  const thrown = await linkedDevInfo({ request: async () => { throw new Error('network'); } }, issue);
  assert.equal(thrown.dataGaps.length, 1);
});

test('the consent error reaches the platform', async () => {
  const error = Object.assign(new Error('auth'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  await assert.rejects(linkedDevInfo({ request: async () => { throw error; } }, issue), (e) => e === error);
});

test('with no graph client or no site id nothing is asked and nothing is reported missing', async () => {
  assert.deepEqual(await linkedDevInfo(undefined, issue), { pullRequests: [], deployments: [], dataGaps: [], read: false });
  let asked = false;
  const out = await linkedDevInfo({ request: async () => { asked = true; return page([], []); } }, { id: '1', self: 'https://x/rest' });
  assert.equal(asked, false);
  assert.equal(out.read, false);
});

test('an item the pipeline already reported is not counted twice', () => {
  const kept = withoutDuplicates(
    [deploymentFrom(depNode()), deploymentFrom(depNode({ id: 'x', url: 'https://ci.example.com/483' }))],
    [{ url: 'https://ci.example.com/482' }],
  );
  assert.deepEqual(kept.map((d) => d.url), ['https://ci.example.com/483']);
});

test('graph evidence flows into the record and the controls, labelled with where it came from', async () => {
  const deps = {
    route: (s, ...v) => s.reduce((o, part, i) => o + part + (i < v.length ? encodeURIComponent(v[i]) : ''), ''),
    jira: { request: async () => json({}, 404) },
    store: { getEvidence: async () => [] },
    graph: { request: async () => page([prNode()], [depNode()]) },
  };
  const raw = {
    ...issue,
    fields: { summary: 'Raise limit', status: { name: 'Done', statusCategory: { key: 'done' } }, created: '2026-11-01T08:00:00Z' },
    changelog: { histories: [], total: 0 },
  };
  const record = await buildRecord(deps, raw);
  assert.equal(record.pullRequests.length, 1);
  assert.equal(record.deployments.length, 1);
  assert.equal(record.linked.read, true);
  const a = evaluateChange(record);
  const review = a.findings.find((f) => f.id === 'peer-review');
  assert.equal(review.status, 'pass');
  assert.match(review.evidence[0].detail, /GitHub, read from the Teamwork Graph/);
  assert.equal(a.findings.find((f) => f.id === 'deployment').status, 'pass');
  // Nobody approved it, so the deployment the graph reported is flagged.
  assert.equal(a.findings.find((f) => f.id === 'authorized-deploy').status, 'fail');
  assert.ok(a.timeline.some((e) => e.kind === 'production' && e.flag));
});
