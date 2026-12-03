/**
 * UI resolvers for the issue panel and the project page.
 *
 * Identity and scope always come from the Forge context (which issue, which
 * project, which user), never from the request payload. Reads run with the
 * current user's Jira permissions.
 */

import Resolver from '@forge/resolver';
import { webTrigger } from '@forge/api';
import { createHash, randomBytes } from 'node:crypto';

import { asUser } from './clients.js';
import { assessIssue, assessProject, policyForProject } from './services/assess.js';
import { JiraError, canEditIssue, hasProjectPermission, currentUser, siteBaseUrl, projectWorkflow, rethrowIfConsentNeeded } from './services/jira.js';
import { validateEvidence, EVIDENCE_KINDS } from './engine/evidence.js';
import { resolvePolicy, DEFAULT_POLICY } from './engine/policy.js';
import { CONTROLS, evaluateChange } from './engine/evaluate.js';
import { sampleChanges } from './engine/samples.js';
import { setupChecklist } from './engine/setup.js';
import { buildReport } from './engine/report.js';
import { publishReport, listSpaces } from './services/confluence.js';

const resolver = new Resolver();

class UserError extends Error {}

/** Wrap a resolver so the UI always gets { ok, data } or { ok, error } and never a stack trace. */
function define(name, handler) {
  resolver.define(name, async (req) => {
    try {
      return { ok: true, data: await handler(req) };
    } catch (error) {
      // Must escape: this is what makes Jira ask the user to allow access.
      rethrowIfConsentNeeded(error);
      if (error instanceof JiraError || error instanceof UserError) {
        return { ok: false, error: error.message };
      }
      console.error(`${name} failed`, error);
      return { ok: false, error: 'Something went wrong. Try again; if it keeps happening, check the app logs.' };
    }
  });
}

function issueKeyOf(req) {
  const key = req.context?.extension?.issue?.key;
  if (!key) throw new UserError('This view must be opened from a Jira issue.');
  return key;
}

function projectOf(req) {
  const project = req.context?.extension?.project;
  if (!project?.key || !project?.id) throw new UserError('This view must be opened from a Jira project.');
  return project;
}

function clampDays(value) {
  return [7, 30, 90, 180, 365, 730].includes(value) ? value : 30;
}

/** What the panel shows for one issue: the assessment plus the recorded evidence behind it. */
async function panelView(deps, issueKey) {
  const [{ assessment, record }, canEdit] = await Promise.all([assessIssue(deps, issueKey), canEditIssue(deps, issueKey)]);
  const recorded = (record.storedEvidence ?? [])
    .map((e) => ({
      kind: e.kind,
      id: e.id,
      label: e.title ?? e.name ?? e.pipeline ?? e.environment?.name ?? e.id,
      result: e.state ?? e.status ?? '',
      environment: e.environment?.name ?? null,
      at: e.at ?? e.finishedAt ?? e.mergedAt ?? null,
      url: e.url ?? null,
      source: e.source ?? 'manual',
      recordedBy: e.recordedBy?.name ?? e.recordedBy?.id ?? null,
      recordedAt: e.recordedAt ?? null,
    }))
    .sort((a, b) => String(b.recordedAt).localeCompare(String(a.recordedAt)));
  const linked = record.linked ?? { read: false, pullRequests: [], deployments: [] };
  return {
    assessment,
    recorded,
    canEdit,
    graph: { read: linked.read, pullRequests: linked.pullRequests.length, deployments: linked.deployments.length },
  };
}

define('getAssessment', async (req) => panelView(asUser(), issueKeyOf(req)));

define('recordEvidence', async (req) => {
  const deps = asUser();
  const issueKey = issueKeyOf(req);
  if (!(await canEditIssue(deps, issueKey))) throw new UserError('You need permission to edit this issue to record evidence on it.');
  const { record } = await assessIssue(deps, issueKey);
  const result = validateEvidence(req.payload?.evidence, {
    source: 'manual',
    recordedBy: await currentUser(deps, req.context.accountId),
  });
  if (!result.ok) throw new UserError(result.errors.join(' '));
  try {
    await deps.store.addEvidence(record.id, result.item);
  } catch (error) {
    if (error instanceof RangeError) throw new UserError(error.message);
    throw error;
  }
  return panelView(deps, issueKey);
});

define('removeEvidence', async (req) => {
  const deps = asUser();
  const issueKey = issueKeyOf(req);
  if (!(await canEditIssue(deps, issueKey))) throw new UserError('You need permission to edit this issue to remove evidence from it.');
  const { record } = await assessIssue(deps, issueKey);
  const { kind, id } = req.payload ?? {};
  if (!EVIDENCE_KINDS.includes(kind) || typeof id !== 'string' || id.length === 0 || id.length > 200) {
    throw new UserError('Choose an evidence item to remove.');
  }
  const removed = await deps.store.removeManualEvidence(record.id, kind, id);
  if (!removed) throw new UserError('Only entries recorded by hand can be removed. Evidence reported by a pipeline is kept.');
  return panelView(deps, issueKey);
});

define('getDashboard', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  const days = clampDays(req.payload?.days);
  const result = await assessProject(deps, project.key, { days });
  return {
    ...result,
    days,
    // The dashboard table needs the headline facts, not every evidence item.
    assessments: result.assessments.map((a) => ({
      key: a.key,
      summary: a.summary,
      status: a.status,
      verdict: a.verdict,
      score: a.score,
      emergency: a.emergency,
      blocking: a.blocking.map((b) => b.title),
      reviewPoints: a.reviewPoints.length,
      findings: a.findings.map((f) => ({ id: f.id, status: f.status })),
    })),
    isAdmin: await hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'),
  };
});

define('getPolicy', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  // Reading a project the user cannot browse must not reveal its policy.
  if (!(await hasProjectPermission(deps, project.key, 'BROWSE_PROJECTS'))) throw new UserError('You do not have access to this project.');
  const [{ policy, problems }, workflow] = await Promise.all([policyForProject(deps, project.id), projectWorkflow(deps, project.key)]);
  return {
    policy,
    problems,
    workflow,
    defaults: DEFAULT_POLICY,
    controls: CONTROLS.map((c) => ({ id: c.id, title: c.title, question: c.question })),
    isAdmin: await hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'),
  };
});

define('savePolicy', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  if (!(await hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'))) {
    throw new UserError('Only project administrators can change the change policy.');
  }
  const { policy, problems } = resolvePolicy(req.payload?.policy);
  if (problems.length > 0) throw new UserError(problems.join(' '));
  await deps.store.setPolicy(project.id, { ...policy, updatedBy: req.context.accountId ?? null, updatedAt: new Date().toISOString() });
  return { policy };
});

define('getIngest', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  if (!(await hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'))) {
    throw new UserError('Only project administrators can see the pipeline connection.');
  }
  return {
    url: await webTrigger.getUrl('ingest-evidence'),
    hasToken: (await deps.store.getIngestTokenHash(project.id)) !== null,
    projectKey: project.key,
  };
});

define('rotateIngestToken', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  if (!(await hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'))) {
    throw new UserError('Only project administrators can create or replace the pipeline token.');
  }
  // The token names its project, so the endpoint knows which hash to check
  // and can refuse evidence for issues in any other project.
  const token = `ce_${project.id}_${randomBytes(32).toString('base64url')}`;
  // Only a hash is stored: the token is shown once and cannot be read back.
  await deps.store.setIngestTokenHash(project.id, createHash('sha256').update(token).digest('hex'));
  return { token };
});

define('listSpaces', async () => listSpaces(asUser()));

/** What is and is not set up for this project, from the project's real state. */
define('getSetup', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  if (!(await hasProjectPermission(deps, project.key, 'BROWSE_PROJECTS'))) throw new UserError('You do not have access to this project.');
  const [{ policy }, workflow, spaces, isAdmin] = await Promise.all([
    policyForProject(deps, project.id),
    projectWorkflow(deps, project.key),
    listSpaces(deps),
    hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'),
  ]);
  let hasToken = false;
  try {
    hasToken = (await deps.store.getIngestTokenHash(project.id)) !== null;
  } catch {
    hasToken = false;
  }
  return {
    ...setupChecklist({
      policy,
      workflowStatuses: workflow.statuses,
      issueTypes: workflow.issueTypes,
      isServiceProject: workflow.isServiceProject,
      hasToken,
      confluenceAvailable: spaces.available,
    }),
    isAdmin,
  };
});

/** One click for the most common first-run problem: tell the app which workflow status means approved. */
define('useApprovalStatus', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  if (!(await hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'))) {
    throw new UserError('Only project administrators can change the change policy.');
  }
  const wanted = String(req.payload?.status ?? '').trim();
  const workflow = await projectWorkflow(deps, project.key);
  // Only a status that exists in this project's workflow can be chosen.
  const status = workflow.statuses.find((s) => s.toLowerCase() === wanted.toLowerCase());
  if (!status) throw new UserError('That status is not in this project\'s workflow.');
  const { policy } = await policyForProject(deps, project.id);
  if (policy.rejectionStatuses.includes(status.toLowerCase())) throw new UserError(`"${status}" is listed as a rejection status in the policy.`);
  const next = { ...policy, approvalStatuses: [...new Set([...policy.approvalStatuses, status.toLowerCase()])] };
  await deps.store.setPolicy(project.id, { ...next, updatedBy: req.context.accountId ?? null, updatedAt: new Date().toISOString() });
  return { status };
});

/** One click to stop incidents, requests and tasks being assessed as if they were changes. */
define('useChangeIssueTypes', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  if (!(await hasProjectPermission(deps, project.key, 'ADMINISTER_PROJECTS'))) {
    throw new UserError('Only project administrators can change the change policy.');
  }
  const wanted = Array.isArray(req.payload?.issueTypes) ? req.payload.issueTypes.map((t) => String(t).trim().toLowerCase()) : [];
  const workflow = await projectWorkflow(deps, project.key);
  // Only issue types this project really has can be chosen.
  const types = workflow.issueTypes.filter((t) => wanted.includes(t.toLowerCase()));
  if (types.length === 0) throw new UserError('None of those issue types exist in this project.');
  const { policy } = await policyForProject(deps, project.id);
  await deps.store.setPolicy(project.id, { ...policy, changeIssueTypes: types, updatedBy: req.context.accountId ?? null, updatedAt: new Date().toISOString() });
  return { issueTypes: types };
});

/**
 * The guided tour: sample changes run through the real controls. Nothing is
 * read from or written to Jira. The default policy is used so the tour reads
 * the same on every site.
 */
define('getSamples', async () =>
  sampleChanges().map((sample) => ({
    id: sample.id,
    title: sample.title,
    story: sample.story,
    lookFor: sample.lookFor,
    assessment: evaluateChange(sample.record),
  })),
);

define('publishReport', async (req) => {
  const deps = asUser();
  const project = projectOf(req);
  const days = clampDays(req.payload?.days);
  const spaceId = String(req.payload?.spaceId ?? '');
  if (!/^[0-9]{1,20}$/.test(spaceId)) throw new UserError('Choose a Confluence space for the report.');
  const [result, baseUrl, me] = await Promise.all([
    assessProject(deps, project.key, { days }),
    siteBaseUrl(deps),
    currentUser(deps, req.context.accountId),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const report = buildReport({
    title: `Change evidence: ${result.project.name} (${today}, last ${days} days)`,
    assessments: result.assessments,
    portfolio: result.portfolio,
    policy: result.policy,
    scope: `${result.jql}${result.truncated ? ` (the ${result.assessments.length} most recently updated)` : ''}`,
    notes: [
      ...result.policyProblems,
      ...(result.unreadableKeys.length ? [`Could not be read and are not included: ${result.unreadableKeys.join(', ')}.`] : []),
    ],
    baseUrl,
    generatedBy: me.name,
  });
  const page = await publishReport(deps, { spaceId, ...report });
  return { ...page, changes: result.assessments.length, truncated: result.truncated };
});

export const handler = resolver.getDefinitions();
