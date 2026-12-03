import test from 'node:test';
import assert from 'node:assert/strict';

import { loadChange, changesJql, jqlQuote, searchKeys, mapLimit, hasProjectPermission, canEditIssue, JiraError } from '../src/services/jira.js';
import { assessIssue, assessProject, assessmentForAgent, controlCatalogue } from '../src/services/assess.js';
import { publishReport, listSpaces } from '../src/services/confluence.js';
import { resolvePolicy } from '../src/engine/policy.js';
import { description } from './fixtures.js';

/** Stand-in for @forge/api's route: encodes interpolated values like the real one. */
const route = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(values[i]) : ''), '');

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

function issue(key, overrides = {}) {
  return {
    id: String(10000 + Number(key.split('-')[1])),
    key,
    names: {},
    fields: {
      summary: `Change ${key}`,
      project: { id: '500', key: key.split('-')[0], name: `Project ${key.split('-')[0]}` },
      issuetype: { name: 'Change' },
      status: { name: 'Done', statusCategory: { key: 'done' } },
      resolution: { name: 'Done' },
      reporter: { accountId: 'r', displayName: 'Rita' },
      assignee: { accountId: 'b', displayName: 'Bob' },
      labels: [],
      description: description({ Risk: 'Low. Only the reporting replica is touched.', 'Rollback plan': 'Re-point the replica to the previous snapshot.' }),
      issuelinks: [],
      attachment: [],
      ...overrides.fields,
    },
    changelog: overrides.changelog ?? {
      total: 1,
      histories: [{ created: '2026-11-03T10:00:00.000+0000', author: { accountId: 'a', displayName: 'Asha' }, items: [{ field: 'status', fromString: 'Review', toString: 'Approved' }] }],
    },
  };
}

/** A fake Jira that serves a fixed set of issues and records every request. */
function fakeJira(issues, extra = {}) {
  const calls = [];
  const byKey = Object.fromEntries(issues.map((i) => [i.key, i]));
  return {
    calls,
    request: async (path, options) => {
      calls.push({ path, options });
      if (extra.handler) {
        const handled = await extra.handler(path, options);
        if (handled) return handled;
      }
      let m;
      if ((m = /^\/rest\/api\/3\/project\/([^/?]+)/.exec(path))) return json({ id: '500', key: m[1], name: `Project ${m[1]}` });
      if ((m = /^\/rest\/servicedeskapi\/request\/([^/]+)\/approval/.exec(path))) return json({}, 404);
      if ((m = /^\/rest\/api\/3\/issue\/([^/?]+)\/changelog/.exec(path))) return json({ values: [], isLast: true });
      if ((m = /^\/rest\/api\/3\/issue\/([^/?]+)/.exec(path))) return byKey[m[1]] ? json(byKey[m[1]]) : json({}, 404);
      if (path.startsWith('/rest/api/3/search/jql')) return json({ issues: issues.map((i) => ({ key: i.key })) });
      return json({}, 404);
    },
  };
}

function fakeStore(evidence = {}, policy = null) {
  return {
    getEvidence: async (issueId) => evidence[issueId] ?? [],
    getPolicy: async () => policy,
  };
}

const prodDeploy = { kind: 'deployment', id: 'd1', environment: { name: 'production', type: 'production' }, state: 'successful', at: '2026-11-04T10:00:00Z' };
const passingBuild = { kind: 'build', id: 'b1', pipeline: 'ci', state: 'successful', finishedAt: '2026-11-03T09:00:00Z' };

test('loadChange reads the issue, tolerates a non-service-desk project and merges stored evidence', async () => {
  const jira = fakeJira([issue('CHG-1')]);
  const store = fakeStore({ 10001: [prodDeploy, passingBuild] });
  const record = await loadChange({ jira, route, store }, 'CHG-1', resolvePolicy(null).policy);
  assert.equal(record.key, 'CHG-1');
  assert.equal(record.deployments.length, 1);
  assert.equal(record.builds.length, 1);
  assert.deepEqual(record.dataGaps, []);
  assert.ok(jira.calls[0].path.includes('expand=changelog,names'));
});

test('loadChange rejects anything that is not an issue key before calling Jira', async () => {
  const jira = fakeJira([]);
  for (const bad of ['CHG-1/../../admin', 'chg-1', '', null, 'CHG-1?x=1']) {
    await assert.rejects(loadChange({ jira, route, store: fakeStore() }, bad, resolvePolicy(null).policy), JiraError);
  }
  assert.equal(jira.calls.length, 0);
});

test('loadChange maps HTTP failures to messages a person can act on', async () => {
  const deps = (status) => ({ jira: { request: async () => json({}, status) }, route, store: fakeStore() });
  const policy = resolvePolicy(null).policy;
  await assert.rejects(loadChange(deps(404), 'CHG-1', policy), /not found, or you do not have permission/);
  await assert.rejects(loadChange(deps(403), 'CHG-1', policy), /do not have permission/);
  await assert.rejects(loadChange(deps(429), 'CHG-1', policy), /rate-limiting/);
  await assert.rejects(loadChange(deps(500), 'CHG-1', policy), /HTTP 500/);
});

test('loadChange fetches the full history when the embedded changelog is truncated', async () => {
  const truncated = issue('CHG-2', { changelog: { total: 150, histories: [] } });
  const jira = fakeJira([truncated], {
    handler: async (path) =>
      path.includes('/changelog')
        ? json({ isLast: true, values: [{ created: '2026-11-03T10:00:00.000+0000', author: { accountId: 'a', displayName: 'Asha' }, items: [{ field: 'status', fromString: 'Review', toString: 'Approved' }] }] })
        : null,
  });
  const record = await loadChange({ jira, route, store: fakeStore() }, 'CHG-2', resolvePolicy(null).policy);
  assert.equal(record.transitions.length, 1);
  assert.equal(record.transitions[0].to, 'Approved');
});

test('unreadable sources are reported as data gaps, not hidden and not fatal', async () => {
  const jira = fakeJira([issue('CHG-3')], { handler: async (path) => (path.includes('/approval') ? json({}, 500) : null) });
  const store = { getEvidence: async () => { throw new Error('kvs down'); }, getPolicy: async () => null };
  const record = await loadChange({ jira, route, store }, 'CHG-3', resolvePolicy(null).policy);
  assert.equal(record.dataGaps.length, 2);
});

test('a policy that names fields by display name asks Jira for all fields', async () => {
  const jira = fakeJira([issue('CHG-4')]);
  const { policy } = resolvePolicy({ riskFields: ['Risk level'] });
  await loadChange({ jira, route, store: fakeStore() }, 'CHG-4', policy);
  assert.ok(jira.calls[0].path.includes('fields=*all') || jira.calls[0].path.includes('fields=%2Aall'));
  const byId = fakeJira([issue('CHG-4')]);
  await loadChange({ jira: byId, route, store: fakeStore() }, 'CHG-4', resolvePolicy({ riskFields: ['customfield_10050'], rollbackFields: [], testPlanFields: [], changeTypeFields: [] }).policy);
  assert.ok(byId.calls[0].path.includes('customfield_10050'));
});

test('changesJql quotes values and validates the project key and window', () => {
  const { policy } = resolvePolicy({ changeIssueTypes: ['Change', 'Emergency "hot" fix', 'a\\b'] });
  const jql = changesJql('CHG', policy, { days: 90 });
  assert.equal(jql, 'project = "CHG" AND updated >= -90d AND issuetype in ("Change", "Emergency \\"hot\\" fix", "a\\\\b") ORDER BY updated DESC');
  assert.equal(changesJql('CHG', resolvePolicy(null).policy), 'project = "CHG" AND updated >= -30d ORDER BY updated DESC');
  assert.match(changesJql('CHG', resolvePolicy(null).policy, { days: 99999 }), /-30d/);
  assert.match(changesJql('CHG', resolvePolicy(null).policy, { days: '7; DROP' }), /-30d/);
  for (const bad of ['CHG" OR project = "SECRET', 'chg', '', undefined]) assert.throws(() => changesJql(bad, policy), JiraError);
  assert.equal(jqlQuote('a"b'), '"a\\"b"');
});

test('searchKeys posts JQL in the body and drops anything that is not an issue key', async () => {
  const jira = {
    calls: [],
    request: async (path, options) => {
      jira.calls.push({ path, options });
      return json({ issues: [{ key: 'CHG-1' }, { key: 'bogus' }, { key: 'CHG-2' }], nextPageToken: 'abc' });
    },
  };
  const result = await searchKeys({ jira, route }, 'project = "CHG"', 10);
  assert.deepEqual(result, { keys: ['CHG-1', 'CHG-2'], more: true });
  assert.equal(jira.calls[0].options.method, 'POST');
  assert.equal(JSON.parse(jira.calls[0].options.body).maxResults, 10);
});

test('mapLimit keeps order, bounds concurrency and isolates failures', async () => {
  let inFlight = 0;
  let peak = 0;
  const results = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    if (n === 4) throw new Error('boom');
    return n * 2;
  });
  assert.equal(peak, 3);
  assert.deepEqual(results.map((r) => (r.ok ? r.value : 'err')), [2, 4, 6, 'err', 10, 12, 14]);
  assert.deepEqual(await mapLimit([], 3, async () => 1), []);
});

test('permission checks fail closed', async () => {
  const granted = { request: async () => json({ permissions: { ADMINISTER_PROJECTS: { havePermission: true }, EDIT_ISSUES: { havePermission: true } } }) };
  const denied = { request: async () => json({ permissions: { ADMINISTER_PROJECTS: { havePermission: false }, EDIT_ISSUES: { havePermission: false } } }) };
  const broken = { request: async () => { throw new Error('network'); } };
  const error = { request: async () => json({}, 500) };
  const odd = { request: async () => json({ permissions: {} }) };
  assert.equal(await hasProjectPermission({ jira: granted, route }, 'CHG', 'ADMINISTER_PROJECTS'), true);
  assert.equal(await canEditIssue({ jira: granted, route }, 'CHG-1'), true);
  for (const jira of [denied, broken, error, odd]) {
    assert.equal(await hasProjectPermission({ jira, route }, 'CHG', 'ADMINISTER_PROJECTS'), false);
    assert.equal(await canEditIssue({ jira, route }, 'CHG-1'), false);
  }
});

test('assessIssue applies the stored project policy', async () => {
  const jira = fakeJira([issue('CHG-5')]);
  const evidence = { 10005: [prodDeploy, passingBuild] };
  const lenient = await assessIssue({ jira, route, store: fakeStore(evidence) }, 'CHG-5');
  assert.equal(lenient.assessment.verdict, 'audit-ready');
  const strict = await assessIssue({ jira, route, store: fakeStore(evidence, { minApprovers: 2 }) }, 'CHG-5');
  assert.equal(strict.assessment.verdict, 'gaps');
  assert.equal(strict.project.key, 'CHG');
});

test('an unreadable policy falls back to defaults and says so', async () => {
  const jira = fakeJira([issue('CHG-5')]);
  const store = { getEvidence: async () => [prodDeploy, passingBuild], getPolicy: async () => { throw new Error('kvs'); } };
  const { assessment } = await assessIssue({ jira, route, store }, 'CHG-5');
  assert.equal(assessment.policyProblems.length, 1);
  assert.match(assessment.policyProblems[0], /default rules were applied/);
});

test('assessProject assesses each change, reports unreadable ones and summarises', async () => {
  const issues = [issue('CHG-1'), issue('CHG-2'), issue('CHG-3')];
  const jira = fakeJira(issues, {
    handler: async (path) => (/\/issue\/CHG-2\?/.test(path) ? json({}, 500) : null),
  });
  const store = fakeStore({ 10001: [prodDeploy, passingBuild], 10003: [passingBuild] });
  const result = await assessProject({ jira, route, store }, 'CHG', { days: 30 });
  assert.deepEqual(result.unreadableKeys, ['CHG-2']);
  assert.equal(result.assessments.length, 2);
  assert.equal(result.portfolio.total, 2);
  assert.equal(result.portfolio.auditReady, 1);
  assert.equal(result.portfolio.withGaps, 1, 'CHG-3 is closed with no production deployment');
  assert.match(result.jql, /^project = "CHG"/);
});

test('assessmentForAgent is compact and carries the steps to close each gap', async () => {
  const jira = fakeJira([issue('CHG-6')]);
  const { assessment } = await assessIssue({ jira, route, store: fakeStore() }, 'CHG-6');
  const out = assessmentForAgent(assessment);
  assert.equal(out.issue, 'CHG-6');
  assert.equal(out.verdict, 'gaps');
  const deployment = out.controls.find((c) => c.control === 'deployment');
  assert.equal(deployment.result, 'fail');
  assert.ok(deployment.toClose.length > 10);
  assert.ok(!('toClose' in out.controls.find((c) => c.control === 'approval')));
  assert.ok(JSON.stringify(out).length < 6000);
  assert.equal(controlCatalogue().length, 10);
});

test('publishReport creates a page and retries with a time suffix when the title is taken', async () => {
  const titles = [];
  const confluence = {
    request: async (path, options) => {
      const body = JSON.parse(options.body);
      titles.push(body.title);
      if (titles.length === 1) return { ok: false, status: 400, text: async () => 'A page with this title already exists', json: async () => ({}) };
      return json({ id: 77, title: body.title, _links: { base: 'https://acme.atlassian.net/wiki', webui: '/spaces/AUD/pages/77' } });
    },
  };
  const page = await publishReport({ confluence, route }, { spaceId: '12', title: 'Report', body: '<p>x</p>' });
  assert.equal(titles.length, 2);
  assert.match(titles[1], /^Report \d{4}Z$/);
  assert.equal(page.url, 'https://acme.atlassian.net/wiki/spaces/AUD/pages/77');
});

test('publishReport explains permission and space errors; listSpaces degrades without Confluence', async () => {
  const failing = (status) => ({ request: async () => ({ ok: false, status, text: async () => 'nope', json: async () => ({}) }) });
  await assert.rejects(publishReport({ confluence: failing(403), route }, { spaceId: '1', title: 't', body: 'b' }), /permission to create pages/);
  await assert.rejects(publishReport({ confluence: failing(404), route }, { spaceId: '1', title: 't', body: 'b' }), /space was not found/);
  await assert.rejects(publishReport({ confluence: failing(400), route }, { spaceId: '1', title: 't', body: 'b' }), /rejected the report/);
  assert.deepEqual(await listSpaces({ confluence: { request: async () => { throw new Error('not installed'); } }, route }), { available: false, spaces: [] });
  assert.deepEqual(await listSpaces({ confluence: failing(403), route }), { available: false, spaces: [] });
  const ok = await listSpaces({ confluence: { request: async () => json({ results: [{ id: 5, key: 'AUD', name: 'Audit' }] }) }, route });
  assert.deepEqual(ok, { available: true, spaces: [{ id: '5', key: 'AUD', name: 'Audit' }] });
});
