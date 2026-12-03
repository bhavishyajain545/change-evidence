/**
 * Turns raw Jira REST responses into the normalised change record the
 * controls read. All knowledge of Jira's response shapes lives here.
 */

function person(user) {
  if (!user) return null;
  const id = user.accountId ?? user.id ?? null;
  const name = user.displayName ?? user.name ?? null;
  if (!id && !name) return null;
  // Automation rules and apps act through accounts of type "app". They are
  // not people, and must never be counted as an approver or implementer.
  return user.accountType === 'app' ? { id, name, automated: true } : { id, name };
}

const STATUS_CATEGORIES = new Set(['new', 'indeterminate', 'done']);

function statusCategory(status) {
  const key = status?.statusCategory?.key;
  return STATUS_CATEGORIES.has(key) ? key : 'indeterminate';
}

function transitionsFrom(changelog) {
  const out = [];
  for (const history of changelog?.histories ?? changelog?.values ?? []) {
    for (const item of history.items ?? []) {
      if (item.field !== 'status') continue;
      out.push({ at: history.created, by: person(history.author), from: item.fromString, to: item.toString });
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

function linksFrom(issuelinks) {
  return (issuelinks ?? []).flatMap((link) => {
    const inward = link.inwardIssue;
    const other = inward ?? link.outwardIssue;
    if (!other) return [];
    return [{
      type: inward ? link.type?.inward : link.type?.outward,
      key: other.key,
      summary: other.fields?.summary ?? '',
      issueType: other.fields?.issuetype?.name ?? '',
      statusCategory: statusCategory(other.fields?.status),
    }];
  });
}

/** Jira Service Management approval list -> record.approvals */
export function approvalsFrom(jsmApprovals) {
  return (jsmApprovals?.values ?? []).map((a) => ({
    id: String(a.id),
    name: a.name ?? 'Approval',
    decision: a.finalDecision ?? 'pending',
    decidedAt: a.completedDate?.iso8601 ?? null,
    approvers: (a.approvers ?? []).map((entry) => ({
      ...person(entry.approver),
      decision: entry.approverDecision ?? 'pending',
    })),
  }));
}

/**
 * @param {object} issue GET /rest/api/3/issue/{key}?expand=changelog,names
 * @param {object} [extra]
 * @param {object} [extra.jsmApprovals] GET /rest/servicedeskapi/request/{key}/approval
 * @param {object[]} [extra.evidence] items recorded by CI or by hand (see evidence.js)
 * @param {object[]} [extra.pullRequests] [extra.deployments] [extra.builds] from linked dev tools
 * @param {string[]} [extra.dataGaps] sources that could not be read
 */
export function fromJiraIssue(issue, extra = {}) {
  const f = issue.fields ?? {};
  const names = issue.names ?? {};

  // Expose custom fields under both their id and their display name so a
  // policy can refer to either.
  const fields = {};
  for (const [id, value] of Object.entries(f)) {
    if (value === null || value === undefined) continue;
    if (!id.startsWith('customfield_')) continue;
    fields[id] = value;
    if (names[id]) fields[names[id]] = value;
  }

  const evidence = extra.evidence ?? [];
  const ofKind = (kind) => evidence.filter((e) => e.kind === kind).map(({ kind: _kind, ...rest }) => rest);

  return {
    key: issue.key,
    id: issue.id,
    summary: f.summary ?? '',
    issueType: f.issuetype?.name ?? '',
    status: { name: f.status?.name ?? '', category: statusCategory(f.status) },
    resolution: f.resolution?.name ?? null,
    created: f.created ?? null,
    resolved: f.resolutiondate ?? null,
    reporter: person(f.reporter),
    assignee: person(f.assignee),
    labels: f.labels ?? [],
    description: f.description ?? null,
    fields,
    approvals: approvalsFrom(extra.jsmApprovals),
    transitions: transitionsFrom(issue.changelog),
    pullRequests: [...(extra.pullRequests ?? []), ...ofKind('pull-request')],
    builds: [...(extra.builds ?? []), ...ofKind('build')],
    deployments: [...(extra.deployments ?? []), ...ofKind('deployment')],
    links: linksFrom(f.issuelinks),
    attachments: (f.attachment ?? []).map((a) => ({ filename: a.filename, created: a.created, author: person(a.author) })),
    dataGaps: extra.dataGaps ?? [],
  };
}

/** Fields the app asks Jira for. Custom fields are added from the policy. */
export const ISSUE_FIELDS = Object.freeze([
  'summary', 'issuetype', 'status', 'resolution', 'created', 'resolutiondate',
  'reporter', 'assignee', 'labels', 'description', 'issuelinks', 'attachment', 'project',
]);
