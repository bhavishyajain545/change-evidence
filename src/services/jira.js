/**
 * Reads change data from Jira. Every function takes a `jira` client
 * ({ request(path, options) -> Response }) so it runs unchanged as the
 * current user, as the app, or against a fake in tests.
 *
 * Paths are built with `route` (injected, from @forge/api) so that values
 * are always encoded and never spliced into a URL by hand.
 */

import { fromJiraIssue, ISSUE_FIELDS } from '../engine/normalise.js';
import { isIssueKey } from '../engine/evidence.js';
import { linkedDevInfo, withoutDuplicates } from './graph.js';

export class JiraError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'JiraError';
    this.status = status;
  }
}

/**
 * Forge raises this from asUser() calls when the user has not yet allowed the
 * app to act for them. It has to reach the platform untouched: that is what
 * makes Jira show the "Allow access" prompt. Swallowing it leaves the user
 * with an error they can never clear.
 */
export function rethrowIfConsentNeeded(error) {
  if (error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.status === 'NEEDS_AUTHENTICATION_ERR') throw error;
}

async function readJson(response, what) {
  if (response.ok) return response.json();
  if (response.status === 404) throw new JiraError(`${what} was not found, or you do not have permission to see it.`, 404);
  if (response.status === 401 || response.status === 403) throw new JiraError(`You do not have permission to read ${what}.`, response.status);
  if (response.status === 429) throw new JiraError('Jira is rate-limiting requests. Try again in a minute.', 429);
  throw new JiraError(`Jira returned an error reading ${what} (HTTP ${response.status}).`, response.status);
}

function fieldList(policy) {
  const named = [...policy.riskFields, ...policy.rollbackFields, ...policy.testPlanFields, ...policy.changeTypeFields];
  const custom = named.filter((f) => /^customfield_\d+$/.test(f));
  const byName = named.some((f) => !/^customfield_\d+$/.test(f));
  // A policy that names a field by its display name needs every field, because
  // the id is only known after Jira returns the `names` map.
  return byName ? '*all' : [...ISSUE_FIELDS, ...custom].join(',');
}

/** Fetch the raw issue with its history. */
export async function fetchIssue({ jira, route }, issueKey, fields = '*all') {
  if (!isIssueKey(issueKey)) throw new JiraError(`"${String(issueKey).slice(0, 40)}" is not a Jira issue key.`, 400);
  return readJson(
    await jira.request(route`/rest/api/3/issue/${issueKey}?expand=changelog,names&fields=${fields}`),
    `issue ${issueKey}`,
  );
}

/**
 * Turn a fetched issue into a change record, reading the rest of what the
 * controls need (full history, approvals, recorded evidence) at the same time.
 */
export async function buildRecord({ jira, route, store, graph }, issue) {
  const dataGaps = [];

  const history = async () => {
    const changelog = issue.changelog;
    if (!changelog || changelog.total <= (changelog.histories?.length ?? 0)) return;
    // The embedded changelog is capped; fetch the rest so an early approval
    // on a long-lived issue is not missed.
    issue.changelog = { histories: (await loadFullChangelog({ jira, route }, issue.key, dataGaps)) ?? changelog.histories };
  };

  const approvals = async () => {
    try {
      const response = await jira.request(route`/rest/servicedeskapi/request/${issue.key}/approval`);
      // 404: not a service request. 403: no JSM access. Neither is an error for
      // a Jira Software project; workflow approvals still count.
      if (response.ok) return await response.json();
      if (![400, 401, 403, 404].includes(response.status)) dataGaps.push(`Jira Service Management approvals could not be read (HTTP ${response.status}).`);
    } catch (error) {
      rethrowIfConsentNeeded(error);
      dataGaps.push('Jira Service Management approvals could not be read.');
    }
    return undefined;
  };

  const recorded = async () => {
    try {
      return await store.getEvidence(issue.id);
    } catch (error) {
      dataGaps.push('Recorded build and deployment evidence could not be read.');
      return [];
    }
  };

  const [, jsmApprovals, evidence, linked] = await Promise.all([history(), approvals(), recorded(), linkedDevInfo(graph, issue)]);
  dataGaps.push(...linked.dataGaps);
  const record = fromJiraIssue(issue, {
    jsmApprovals,
    evidence,
    pullRequests: withoutDuplicates(linked.pullRequests, evidence),
    deployments: withoutDuplicates(linked.deployments, evidence),
    dataGaps,
  });
  // For the panel: what the connected dev tools reported, and whether they were asked at all.
  Object.defineProperty(record, 'linked', { value: linked, enumerable: false });
  // Kept for the panel's "Recorded evidence" list, so it does not read storage twice.
  Object.defineProperty(record, 'storedEvidence', { value: evidence, enumerable: false });
  return record;
}

/**
 * Load one change with everything the controls need.
 * @returns {Promise<object>} normalised change record
 */
export async function loadChange(deps, issueKey, policy) {
  return buildRecord(deps, await fetchIssue(deps, issueKey, fieldList(policy)));
}

async function loadFullChangelog({ jira, route }, issueKey, dataGaps) {
  const histories = [];
  let startAt = 0;
  for (let page = 0; page < 10; page += 1) {
    const response = await jira.request(route`/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=100`);
    if (!response.ok) {
      dataGaps.push('The full issue history could not be read; older approvals may be missing.');
      return null;
    }
    const body = await response.json();
    histories.push(...(body.values ?? []));
    if (body.isLast || (body.values ?? []).length === 0) return histories;
    startAt += body.values.length;
  }
  dataGaps.push('This issue has more than 1,000 history entries; only the first 1,000 were read.');
  return histories;
}

/** Quote a value for use inside JQL. */
export function jqlQuote(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * JQL for the changes a project dashboard or report covers.
 * @param {string} projectKey
 * @param {object} policy
 * @param {{days?: number}} [options] look-back window, 1..366
 */
export function changesJql(projectKey, policy, options = {}) {
  if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(projectKey ?? '')) throw new JiraError('Invalid project key.', 400);
  const days = Number.isInteger(options.days) && options.days >= 1 && options.days <= 1100 ? options.days : 30;
  const clauses = [`project = ${jqlQuote(projectKey)}`, `updated >= -${days}d`];
  if (policy.changeIssueTypes.length > 0) {
    clauses.push(`issuetype in (${policy.changeIssueTypes.map(jqlQuote).join(', ')})`);
  }
  return `${clauses.join(' AND ')} ORDER BY updated DESC`;
}

/**
 * Keys of issues matching a JQL query, newest first.
 * @returns {Promise<{keys: string[], more: boolean}>}
 */
export async function searchKeys({ jira, route }, jql, limit = 25) {
  const response = await jira.request(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql, maxResults: limit, fields: ['summary'] }),
  });
  const body = await readJson(response, 'the list of changes');
  const keys = (body.issues ?? []).map((i) => i.key).filter(isIssueKey);
  return { keys, more: Boolean(body.nextPageToken) };
}

/** Run `task` over `items` with at most `limit` in flight; results keep input order. */
export async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = { ok: true, value: await task(items[index], index) };
      } catch (error) {
        results[index] = { ok: false, error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Does the current user hold a project permission? Fails closed. */
export async function hasProjectPermission({ jira, route }, projectKey, permission) {
  try {
    const response = await jira.request(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${permission}`);
    if (!response.ok) return false;
    const body = await response.json();
    return body.permissions?.[permission]?.havePermission === true;
  } catch (error) {
    rethrowIfConsentNeeded(error);
    return false;
  }
}

/** Can the current user edit this issue? Fails closed. */
export async function canEditIssue({ jira, route }, issueKey) {
  try {
    const response = await jira.request(route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES`);
    if (!response.ok) return false;
    const body = await response.json();
    return body.permissions?.EDIT_ISSUES?.havePermission === true;
  } catch (error) {
    rethrowIfConsentNeeded(error);
    return false;
  }
}

/** The project an issue currently belongs to (an issue keeps working under its old key after a move). */
export async function projectOfIssue({ jira, route }, issueKey) {
  if (!isIssueKey(issueKey)) throw new JiraError(`"${String(issueKey).slice(0, 40)}" is not a Jira issue key.`, 400);
  const issue = await readJson(await jira.request(route`/rest/api/3/issue/${issueKey}?fields=project`), `issue ${issueKey}`);
  const project = issue.fields?.project;
  if (!project?.id) throw new JiraError(`Issue ${issueKey} has no readable project.`, 404);
  return { id: String(project.id), key: project.key, name: project.name, issueId: String(issue.id), issueKey: issue.key };
}

/** Display name of the current user, for provenance on hand-recorded evidence. */
export async function currentUser({ jira, route }, accountId) {
  try {
    const response = await jira.request(route`/rest/api/3/myself`);
    if (response.ok) {
      const me = await response.json();
      return { id: me.accountId ?? accountId ?? null, name: me.displayName ?? null };
    }
  } catch (error) {
    rethrowIfConsentNeeded(error);
  }
  return { id: accountId ?? null, name: null };
}

/** Base URL of the Jira site, for links in the report. Null when it cannot be read. */
export async function siteBaseUrl({ jira, route }) {
  try {
    const response = await jira.request(route`/rest/api/3/serverInfo`);
    if (response.ok) return (await response.json()).baseUrl ?? null;
  } catch (error) {
    rethrowIfConsentNeeded(error);
  }
  return null;
}

/**
 * Status and issue type names a project actually uses, so the policy page
 * can offer them instead of asking people to type names from memory.
 * Returns empty lists when the workflow cannot be read.
 */
export async function projectWorkflow({ jira, route }, projectKey) {
  const out = { statuses: [], issueTypes: [], isServiceProject: false, readable: false };
  try {
    const [statusResponse, projectResponse] = await Promise.all([
      jira.request(route`/rest/api/3/project/${projectKey}/statuses`),
      jira.request(route`/rest/api/3/project/${projectKey}`),
    ]);
    if (projectResponse.ok) {
      out.isServiceProject = (await projectResponse.json()).projectTypeKey === 'service_desk';
    }
    if (statusResponse.ok) {
      const types = await statusResponse.json();
      const statuses = new Map();
      for (const type of Array.isArray(types) ? types : []) {
        if (type?.name && !type.subtask) out.issueTypes.push(type.name);
        for (const status of type?.statuses ?? []) {
          if (status?.name && !statuses.has(status.name.toLowerCase())) statuses.set(status.name.toLowerCase(), status.name);
        }
      }
      out.statuses = [...statuses.values()].sort((a, b) => a.localeCompare(b));
      out.issueTypes = [...new Set(out.issueTypes)].sort((a, b) => a.localeCompare(b));
      out.readable = true;
    }
  } catch (error) {
    rethrowIfConsentNeeded(error);
  }
  return out;
}
