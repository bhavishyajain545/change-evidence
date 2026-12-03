/**
 * The life of a change as one ordered list: raised, approved, merged, tested,
 * deployed, closed. Each step says who did it, when, and where the fact came
 * from. Steps that are out of order (implemented before approval) or made by
 * the wrong person (approved by an implementer) carry a `flag`.
 *
 * It is a view over the same record the controls read, so it can never say
 * something the controls do not.
 */

import {
  collectApprovals, environmentKind, implementers, isEmergency, isPreApproved, productionDeployments,
  provenance, samePerson, time,
} from './controls.js';

const nameOf = (person) => person?.name || person?.id || null;

/**
 * @returns {{at: number|null, kind: string, title: string, who: string|null, source: string|null, url?: string, flag: string|null}[]}
 */
export function buildTimeline(record, policy) {
  const events = [];
  const add = (event) => events.push({ who: null, source: null, flag: null, ...event });

  if (time(record.created) !== null) {
    add({ at: time(record.created), kind: 'raised', title: 'Change raised', who: nameOf(record.reporter), source: 'Jira' });
  }

  const { grants, declines } = collectApprovals(record, policy);
  const builders = implementers(record, policy);
  const independent = grants.filter((g) => !builders.some((b) => samePerson(b, g.person)));
  // The moment the change became authorised: the policy's number of independent approvals reached.
  const authorisedAt = independent.length >= policy.minApprovers ? independent[policy.minApprovers - 1].at : null;
  const exempt = isPreApproved(record, policy);

  for (const grant of grants) {
    const conflicted = builders.some((b) => samePerson(b, grant.person));
    add({
      at: grant.at,
      kind: 'approval',
      title: 'Approved',
      who: nameOf(grant.person),
      source: grant.source,
      flag: conflicted ? 'Approver also raised or implemented this change' : null,
    });
  }
  for (const decline of declines) {
    add({ at: decline.at, kind: 'decline', title: 'Declined', who: nameOf(decline.person), source: decline.source });
  }

  for (const pr of record.pullRequests ?? []) {
    const merged = (pr.status ?? '').toUpperCase() === 'MERGED';
    const at = time(pr.mergedAt) ?? time(pr.updatedAt);
    if (at === null) continue;
    add({
      at,
      kind: 'pull-request',
      title: `Pull request ${merged ? 'merged' : (pr.status ?? '').toLowerCase() || 'updated'}: ${pr.title || pr.id}`,
      who: nameOf(pr.author),
      source: provenance(pr),
      url: pr.url,
    });
  }

  for (const build of record.builds ?? []) {
    const at = time(build.finishedAt);
    if (at === null) continue;
    add({
      at,
      kind: 'build',
      title: `Test run ${String(build.state ?? '').toLowerCase() === 'successful' ? 'passed' : build.state}: ${build.name || build.pipeline || build.id}`,
      source: provenance(build),
      url: build.url,
    });
  }

  const production = productionDeployments(record, policy);
  const emergency = isEmergency(record, policy);
  const unauthorised = (at) => {
    if (exempt || at === null) return null;
    if (authorisedAt !== null && authorisedAt <= at) return null;
    if (emergency) return 'Before approval (emergency change)';
    return authorisedAt === null ? 'No independent approval on record' : 'Before approval';
  };

  for (const deployment of record.deployments ?? []) {
    const at = time(deployment.at);
    if (at === null) continue;
    const kind = environmentKind(deployment, policy);
    const state = String(deployment.state ?? '').toLowerCase();
    const isProd = kind === 'production';
    add({
      at,
      kind: isProd ? 'production' : 'deployment',
      title: `${state === 'successful' ? 'Deployed' : state === 'rolled_back' ? 'Rolled back' : `Deployment ${state || 'reported'}`} ${state === 'rolled_back' ? 'in' : 'to'} ${deployment.environment?.name ?? 'an unnamed environment'}`,
      source: provenance(deployment),
      url: deployment.url,
      flag: isProd && production.includes(deployment) ? unauthorised(at) : null,
    });
  }
  for (const step of production.filter((d) => d.source === 'workflow')) {
    const at = time(step.at);
    add({
      at,
      kind: 'production',
      title: `Implementation started (${step.pipeline})`,
      who: nameOf(step.recordedBy),
      source: 'Jira workflow history',
      flag: unauthorised(at),
    });
  }

  if (record.status?.category === 'done' && time(record.resolved) !== null) {
    add({ at: time(record.resolved), kind: 'closed', title: `Closed${record.resolution ? ` as "${record.resolution}"` : ''}`, source: 'Jira' });
  }

  // Undated steps cannot be placed, so they go last rather than pretending to an order.
  return events.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}
