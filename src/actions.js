/**
 * Rovo actions. The same functions back the Rovo agent and the MCP tools
 * (the rovo:mcp module exposes actions as tools), so an auditor asking Rovo
 * and an external agent calling MCP get the same answer as the issue panel.
 *
 * Every action is read-only and runs with the invoking user's permissions.
 * Inputs are treated as untrusted text; authorisation is Jira's, not ours.
 */

import { asUser } from './clients.js';
import { assessIssue, assessProject, assessmentForAgent, controlCatalogue, policyForProject } from './services/assess.js';
import { JiraError, rethrowIfConsentNeeded } from './services/jira.js';
import { isIssueKey } from './engine/evidence.js';

function fail(error, fallback) {
  rethrowIfConsentNeeded(error);
  if (error instanceof JiraError) return { error: error.message };
  console.error(fallback, error);
  return { error: fallback };
}

function issueKeyFrom(payload) {
  const raw = payload?.issueKey ?? payload?.context?.jira?.issueKey;
  const key = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return isIssueKey(key) ? key : null;
}

function projectKeyFrom(payload) {
  const raw = payload?.projectKey ?? payload?.context?.jira?.projectKey;
  const key = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return /^[A-Z][A-Z0-9_]{1,19}$/.test(key) ? key : null;
}

/** Is this change audit-ready, and if not, what is missing? */
export async function assessChange(payload) {
  const issueKey = issueKeyFrom(payload);
  if (!issueKey) return { error: 'Give a Jira issue key such as CHG-123.' };
  try {
    const { assessment } = await assessIssue(asUser(), issueKey);
    return assessmentForAgent(assessment);
  } catch (error) {
    return fail(error, `Could not assess ${issueKey}.`);
  }
}

/** Which recent changes in a project have gaps? */
export async function listProjectGaps(payload) {
  const projectKey = projectKeyFrom(payload);
  if (!projectKey) return { error: 'Give a Jira project key such as CHG.' };
  const requested = Number(payload?.days);
  const days = Number.isInteger(requested) && requested >= 1 && requested <= 1100 ? requested : 30;
  try {
    const result = await assessProject(asUser(), projectKey, { days });
    const p = result.portfolio;
    return {
      project: result.project.key,
      window: `last ${days} days`,
      changesAssessed: p.total,
      released: p.shipped,
      auditReady: p.auditReady,
      needsReview: p.needsReview,
      withGaps: p.withGaps,
      closedWithoutChange: p.noChange,
      inProgress: p.inProgress,
      readinessPercent: p.readiness,
      deployedBeforeApproval: p.unauthorised,
      weakestControl: p.weakestControl ? { control: p.weakestControl.title, passRatePercent: p.weakestControl.passRate } : null,
      changesWithGaps: result.assessments
        .filter((a) => a.blocking.length > 0)
        .map((a) => ({ issue: a.key, summary: a.summary, verdict: a.verdict, missing: a.blocking.map((b) => `${b.title}: ${b.summary}`) })),
      ...(result.truncated ? { note: `Only the ${result.assessments.length} most recently updated changes were assessed.` } : {}),
      ...(result.unreadableKeys.length ? { couldNotRead: result.unreadableKeys } : {}),
    };
  } catch (error) {
    return fail(error, `Could not assess project ${projectKey}.`);
  }
}

/** What does each control check, and which framework clause does it map to? */
export async function listControls() {
  return { controls: controlCatalogue(), note: 'Framework references are indicative mappings, not a certification.' };
}

/** What rules does this project apply? */
export async function getPolicy(payload) {
  const projectKey = projectKeyFrom(payload);
  if (!projectKey) return { error: 'Give a Jira project key such as CHG.' };
  try {
    const deps = asUser();
    const response = await deps.jira.request(deps.route`/rest/api/3/project/${projectKey}`);
    if (!response.ok) return { error: `Project ${projectKey} was not found, or you do not have permission to see it.` };
    const project = await response.json();
    const { policy, problems } = await policyForProject(deps, project.id);
    return { project: project.key, policy, ...(problems.length ? { problems } : {}) };
  } catch (error) {
    return fail(error, `Could not read the policy for ${projectKey}.`);
  }
}
