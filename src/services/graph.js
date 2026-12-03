/**
 * Reads the pull requests and deployments that connected dev tools (Bitbucket,
 * GitHub, GitLab, any provider that reports into Atlassian) have linked to a
 * work item, from the Teamwork Graph.
 *
 * This is the evidence the app cannot get from Jira's REST API: who wrote the
 * code, who reviewed it, and when it reached which environment, as reported
 * by the tool that did it rather than by a person.
 *
 * `graph` = { request(query, variables, operationName) -> Response, cloudId() -> string|null }.
 * Teamwork Graph only answers as the current user, so callers with no user
 * (the web trigger) pass no graph client and nothing is read.
 */

import { rethrowIfConsentNeeded } from './jira.js';

export const GRAPH_SOURCE = 'graph';
const PAGE = 25; // the API's maximum page size
const MAX_PAGES = 4;

/** Operation names must look like company_operation or the API rejects them. */
const QUERY = `
query changeEvidence_workItemDevInfo($id: ID!, $prAfter: String, $depAfter: String, $withPrs: Boolean!, $withDeps: Boolean!) {
  jiraWorkItemLinkedExternalPullRequests(id: $id, first: ${PAGE}, after: $prAfter) @include(if: $withPrs) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest {
          id
          displayId
          title
          url
          status
          createdAt
          lastUpdatedAt
          author { id name ... on AtlassianUser { accountId } }
          reviewers { approvalStatus user { id name ... on AtlassianUser { accountId } } }
          provider { name }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
  jiraWorkItemLinkedExternalDeployments(id: $id, first: ${PAGE}, after: $depAfter) @include(if: $withDeps) {
    edges {
      node {
        __typename
        ... on ExternalDeployment {
          id
          displayName
          url
          state
          createdAt
          lastUpdatedAt
          deploymentSequenceNumber
          environment { displayName type }
          pipeline { displayName url }
          provider { name }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

export function workItemAri(cloudId, issueId) {
  if (!/^[0-9a-f-]{8,64}$/i.test(String(cloudId ?? '')) || !/^\d{1,20}$/.test(String(issueId ?? ''))) return null;
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}

/** The site id, from the issue's own REST link when the runtime does not supply it. */
export function cloudIdOf(issue, graph) {
  let id = null;
  try {
    id = graph?.cloudId?.() ?? null;
  } catch {
    id = null;
  }
  if (id) return id;
  const match = /\/ex\/jira\/([0-9a-f-]{36})\//i.exec(issue?.self ?? '');
  return match ? match[1] : null;
}

function person(user) {
  if (!user) return null;
  // Only an Atlassian account id can be compared with a Jira approver; a
  // third-party user keeps its name and is treated as unmatched.
  const id = user.accountId ?? null;
  const name = user.name ?? null;
  return id || name ? { id, name } : null;
}

const http = (value) => (typeof value === 'string' && /^https?:\/\//i.test(value) ? value : undefined);

export function pullRequestFrom(node) {
  const status = String(node.status ?? 'UNKNOWN').toUpperCase();
  return {
    id: String(node.displayId ?? node.id),
    title: node.title ?? undefined,
    url: http(node.url),
    status,
    // Some providers link the pull request but do not share who wrote it. The
    // author still exists and still cannot be assumed to differ from the approver.
    author: person(node.author) ?? (node.author ? { id: null, name: `${node.provider?.name ?? 'dev tool'} author (name not shared)` } : null),
    reviewers: (node.reviewers ?? [])
      .map((r) => ({ ...person(r?.user), approved: String(r?.approvalStatus ?? '').toUpperCase() === 'APPROVED' }))
      .filter((r) => r.id || r.name),
    // The graph has no merge time of its own; the last update of a merged pull request is the merge.
    mergedAt: status === 'MERGED' ? node.lastUpdatedAt ?? null : null,
    updatedAt: node.lastUpdatedAt ?? node.createdAt ?? null,
    provider: node.provider?.name ?? null,
    source: GRAPH_SOURCE,
  };
}

const ENVIRONMENT_TYPES = { PRODUCTION: 'production', STAGING: 'staging', TESTING: 'testing', DEVELOPMENT: 'development' };

export function deploymentFrom(node) {
  const type = ENVIRONMENT_TYPES[String(node.environment?.type ?? '').toUpperCase()] ?? 'unmapped';
  return {
    id: String(node.id),
    pipeline: node.pipeline?.displayName ?? node.displayName ?? undefined,
    environment: { name: node.environment?.displayName ?? type, type },
    state: String(node.state ?? 'unknown').toLowerCase(),
    at: node.lastUpdatedAt ?? node.createdAt ?? null,
    url: http(node.url) ?? http(node.pipeline?.url),
    provider: node.provider?.name ?? null,
    source: GRAPH_SOURCE,
  };
}

/**
 * @returns {Promise<{pullRequests: object[], deployments: object[], dataGaps: string[], read: boolean}>}
 *   `read` is false when the graph was not asked at all (no client, no site id).
 */
export async function linkedDevInfo(graph, issue) {
  const out = { pullRequests: [], deployments: [], dataGaps: [], read: false };
  if (!graph?.request) return out;
  const id = workItemAri(cloudIdOf(issue, graph), issue?.id);
  if (!id) return out;

  let prAfter = null;
  let depAfter = null;
  let withPrs = true;
  let withDeps = true;
  try {
    for (let page = 0; page < MAX_PAGES && (withPrs || withDeps); page += 1) {
      const response = await graph.request(QUERY, { id, prAfter, depAfter, withPrs, withDeps }, 'changeEvidence_workItemDevInfo');
      if (!response?.ok) {
        out.dataGaps.push(`Linked pull requests and deployments could not be read from the Teamwork Graph (HTTP ${response?.status ?? 'error'}).`);
        return out;
      }
      const body = await response.json();
      // The API reports failures inside a successful response.
      if (Array.isArray(body?.errors) && body.errors.length > 0) {
        out.dataGaps.push('Linked pull requests and deployments could not be read from the Teamwork Graph.');
        return out;
      }
      out.read = true;
      const prs = body?.data?.jiraWorkItemLinkedExternalPullRequests;
      const deps = body?.data?.jiraWorkItemLinkedExternalDeployments;
      for (const edge of prs?.edges ?? []) {
        if (edge?.node?.__typename === 'ExternalPullRequest') out.pullRequests.push(pullRequestFrom(edge.node));
      }
      for (const edge of deps?.edges ?? []) {
        if (edge?.node?.__typename === 'ExternalDeployment') out.deployments.push(deploymentFrom(edge.node));
      }
      withPrs = withPrs && prs?.pageInfo?.hasNextPage === true && Boolean(prs.pageInfo.endCursor);
      withDeps = withDeps && deps?.pageInfo?.hasNextPage === true && Boolean(deps.pageInfo.endCursor);
      prAfter = withPrs ? prs.pageInfo.endCursor : null;
      depAfter = withDeps ? deps.pageInfo.endCursor : null;
    }
    if (withPrs || withDeps) {
      out.dataGaps.push(`More than ${PAGE * MAX_PAGES} linked pull requests or deployments; only the first ${PAGE * MAX_PAGES} were read.`);
    }
  } catch (error) {
    rethrowIfConsentNeeded(error);
    out.dataGaps.push('Linked pull requests and deployments could not be read from the Teamwork Graph.');
  }
  return out;
}

/**
 * Drop graph items that a pipeline already reported directly (same link), so
 * one deployment is not counted twice. What the pipeline sent wins: it is the
 * record this project chose to keep.
 */
export function withoutDuplicates(graphItems, stored) {
  const urls = new Set(stored.map((e) => e.url).filter(Boolean));
  return graphItems.filter((item) => !item.url || !urls.has(item.url));
}
