/**
 * Use cases shared by the UI resolvers, the Rovo actions / MCP tools and the
 * report. `deps` = { jira, route, store }.
 */

import { evaluateChange, summarisePortfolio, CONTROLS } from '../engine/evaluate.js';
import { resolvePolicy } from '../engine/policy.js';
import { loadChange, fetchIssue, buildRecord, changesJql, searchKeys, mapLimit, rethrowIfConsentNeeded, JiraError } from './jira.js';

export const MAX_PORTFOLIO = 25;

async function projectOf(deps, projectKey) {
  const response = await deps.jira.request(deps.route`/rest/api/3/project/${projectKey}`);
  if (!response.ok) throw new JiraError(`Project ${projectKey} was not found, or you do not have permission to see it.`, response.status);
  const project = await response.json();
  return { id: project.id, key: project.key, name: project.name };
}

export async function policyForProject(deps, projectId) {
  let stored = null;
  try {
    stored = await deps.store.getPolicy(projectId);
  } catch {
    // Unreadable policy: fall back to defaults and say so, never fail open on a
    // weaker policy.
    return { ...resolvePolicy(null), stored: null, unreadable: true };
  }
  return { ...resolvePolicy(stored), stored };
}

/** Assess one issue. The project (and so the policy) comes from the issue itself, not the caller. */
export async function assessIssue(deps, issueKey, options = {}) {
  // One fetch gives both the issue and the project it currently belongs to
  // (an issue keeps answering to its old key after it is moved).
  const issue = await fetchIssue(deps, issueKey);
  const p = issue.fields?.project;
  if (!p?.id) throw new JiraError(`Issue ${issueKey} has no readable project.`, 404);
  const project = { id: String(p.id), key: p.key, name: p.name };
  const [{ policy, problems, stored, unreadable }, record] = await Promise.all([
    policyForProject(deps, project.id),
    buildRecord(deps, issue),
  ]);
  const assessment = evaluateChange(record, stored, { now: options.now });
  if (unreadable) {
    assessment.policyProblems.push('The project policy could not be read; default rules were applied.');
  }
  return { assessment, record, project, policy, policyProblems: problems };
}

/** Assess the recent changes of a project. */
export async function assessProject(deps, projectKey, options = {}) {
  const project = await projectOf(deps, projectKey);
  const { policy, stored, problems, unreadable } = await policyForProject(deps, project.id);
  const jql = changesJql(project.key, policy, { days: options.days });
  const limit = Math.min(Math.max(1, options.limit ?? MAX_PORTFOLIO), MAX_PORTFOLIO);
  const { keys, more } = await searchKeys(deps, jql, limit);

  const loaded = await mapLimit(keys, 5, (key) => loadChange(deps, key, policy));
  const assessments = [];
  const unreadableKeys = [];
  loaded.forEach((result, i) => {
    if (result.ok) assessments.push(evaluateChange(result.value, stored, { now: options.now }));
    else {
      rethrowIfConsentNeeded(result.error);
      unreadableKeys.push(keys[i]);
    }
  });

  return {
    project,
    policy,
    jql,
    assessments,
    portfolio: summarisePortfolio(assessments),
    truncated: more,
    unreadableKeys,
    policyProblems: unreadable ? [...problems, 'The project policy could not be read; default rules were applied.'] : problems,
  };
}

/** Compact form of an assessment for agents: small, flat, no nulls. */
export function assessmentForAgent(assessment) {
  return {
    issue: assessment.key,
    summary: assessment.summary,
    status: assessment.status,
    verdict: assessment.verdict,
    headline: assessment.headline,
    ...(assessment.reviewPoints.length ? { needsAPersonToReview: assessment.reviewPoints } : {}),
    ...(assessment.disabledControls.length ? { controlsSwitchedOffByPolicy: assessment.disabledControls } : {}),
    score: assessment.score,
    emergencyChange: assessment.emergency,
    controls: assessment.findings.map((f) => ({
      control: f.id,
      title: f.title,
      result: f.status,
      blocking: f.blocking,
      finding: f.summary,
      ...(f.gap ? { toClose: f.gap } : {}),
      evidence: f.evidence.slice(0, 5).map((e) => [e.label, e.detail, e.at ? new Date(e.at).toISOString() : null].filter(Boolean).join(' | ')),
    })),
    ...(assessment.timeline?.length
      ? {
          whatHappenedInOrder: assessment.timeline
            .slice(0, 30)
            .map((e) => [e.at ? new Date(e.at).toISOString() : 'no time recorded', e.title, e.who, e.flag ? `FLAG: ${e.flag}` : null].filter(Boolean).join(' | ')),
        }
      : {}),
    ...(assessment.dataGaps.length ? { couldNotRead: assessment.dataGaps } : {}),
    ...(assessment.policyProblems.length ? { policyProblems: assessment.policyProblems } : {}),
    evaluatedAt: assessment.evaluatedAt,
  };
}

export function controlCatalogue() {
  return CONTROLS.map((c) => ({ control: c.id, title: c.title, question: c.question, frameworks: c.frameworks, weight: c.weight }));
}
