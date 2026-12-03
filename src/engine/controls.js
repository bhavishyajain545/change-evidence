/**
 * Control evaluators.
 *
 * Each evaluator takes a normalised change record (see `normalise.js`) and a
 * resolved policy, and returns a finding:
 *
 *   { status, summary, evidence[], gap }
 *
 * status   'pass' | 'fail' | 'warn' | 'na'
 * evidence the facts the verdict rests on, each with who/when/link where known
 * gap      what a person has to do to close a fail or warn
 *
 * The rule that shapes this file: a control may only pass on evidence that
 * is actually there, came before the thing it authorises, and was not
 * supplied by the person it is meant to check. Anything short of that is a
 * warn or a fail, never a pass.
 *
 * Evaluators never throw on missing data and only read the record, so they
 * can be tested without Jira.
 */

import { extractSections, findSection, isMeaningful, adfToText } from './adf.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export function time(value) {
  if (value === null || value === undefined || value === '') return null;
  const t = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/** Stable identity for a person: account id when present, else the name. */
export function personKey(person) {
  if (!person) return null;
  if (person.id) return `id:${person.id}`;
  const name = (person.name ?? '').trim().toLowerCase();
  return name ? `name:${name}` : null;
}

/** True when two person references denote the same person. */
export function samePerson(a, b) {
  if (!a || !b) return false;
  if (a.id && b.id) return a.id === b.id;
  const an = (a.name ?? '').trim().toLowerCase();
  const bn = (b.name ?? '').trim().toLowerCase();
  return an !== '' && an === bn;
}

function uniquePeople(people) {
  const out = [];
  for (const p of people) {
    if (!p || !personKey(p)) continue;
    if (!out.some((existing) => samePerson(existing, p))) out.push(p);
  }
  return out;
}

function nameOf(person) {
  return person?.name || person?.id || 'unknown user';
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Where an evidence item came from, in words. */
export function provenance(item) {
  if (item?.source === 'workflow') return `Jira workflow history, moved by ${nameOf(item.recordedBy)}`;
  if (item?.source === 'manual') return `recorded by hand by ${nameOf(item.recordedBy)}`;
  if (item?.source === 'pipeline') return 'reported by pipeline';
  if (item?.source === 'graph') return `${item.provider || 'connected dev tool'}, read from the Teamwork Graph`;
  return null;
}

/** True when every item was typed in by a person rather than reported by a system. */
function selfAttested(items) {
  return items.length > 0 && items.every((i) => i.source === 'manual');
}

const ATTESTED_NOTE = ' This rests only on entries recorded by hand, which an auditor will treat as a statement, not proof.';
const ATTESTED_GAP = 'Have the delivery pipeline report this evidence, or attach the tool output that backs the hand-recorded entry.';

function detail(...parts) {
  return parts.filter(Boolean).join(' · ') || undefined;
}

/** Value of the "Change type" field (standard, normal, emergency), lower-cased, or ''. */
export function changeType(record, policy) {
  for (const name of policy.changeTypeFields) {
    const value = record.fields?.[name];
    if (value === undefined || value === null) continue;
    const text = typeof value === 'object' ? (value.value ?? value.name ?? '') : String(value);
    if (text) return String(text).trim().toLowerCase();
  }
  return '';
}

export function isEmergency(record, policy) {
  const labels = (record.labels ?? []).map((l) => String(l).toLowerCase());
  const type = (record.issueType ?? '').toLowerCase();
  return labels.some((l) => policy.emergencyLabels.includes(l)) || type.includes('emergency') || changeType(record, policy).includes('emergency');
}

/** A standard change: approved once as a class of low-risk change, so each instance needs no approval of its own. */
export function isPreApproved(record, policy) {
  const type = changeType(record, policy);
  return type !== '' && policy.preApprovedChangeTypes.includes(type);
}

const PRE_APPROVED = (record, policy) => ({
  status: 'na',
  summary: `This is a ${changeType(record, policy)} change, which the policy treats as pre-approved: no individual approval is required.`,
  evidence: [{ label: `Change type: ${changeType(record, policy)}` }],
  gap: null,
});

function isPerson(person) {
  return Boolean(personKey(person)) && person.automated !== true;
}

function isDone(record) {
  return record.status?.category === 'done';
}

function successful(item) {
  return (item.state ?? '').toLowerCase() === 'successful';
}

/**
 * Approval history of a change.
 *
 * Sources: Jira Service Management approvals that reached a final decision,
 * and workflow transitions into an approval or rejection status. A decline
 * voids every approval given before it. Each person counts once, at their
 * earliest standing approval.
 *
 * @returns {{grants: object[], declines: object[], pending: number, voided: number, anonymous: number}}
 */
export function collectApprovals(record, policy) {
  const granted = [];
  const declines = [];
  let pending = 0;

  for (const approval of record.approvals ?? []) {
    const decidedAt = time(approval.decidedAt);
    const source = 'Jira Service Management approval';
    if (approval.decision === 'approved') {
      // An approver's "approved" only counts once the whole approval step is
      // final; "1 of 3 approved, still pending" is not an approval.
      for (const approver of approval.approvers ?? []) {
        if (approver.decision === 'approved') granted.push({ person: approver, at: time(approver.decidedAt) ?? decidedAt, source, name: approval.name });
      }
    } else if (approval.decision === 'declined') {
      const decliners = (approval.approvers ?? []).filter((a) => a.decision === 'declined');
      for (const approver of decliners.length ? decliners : [null]) {
        declines.push({ person: approver, at: decidedAt, source, name: approval.name });
      }
    } else {
      pending += 1;
    }
  }

  for (const transition of record.transitions ?? []) {
    const to = (transition.to ?? '').trim().toLowerCase();
    const entry = { person: transition.by, at: time(transition.at), source: `workflow transition to "${transition.to}"` };
    if (policy.rejectionStatuses.includes(to)) declines.push(entry);
    else if (policy.approvalStatuses.includes(to)) granted.push(entry);
  }

  const lastDecline = declines.length === 0 ? null : Math.max(...declines.map((d) => d.at ?? Infinity));
  const standing = granted.filter((g) => lastDecline === null || (g.at !== null && g.at > lastDecline));
  standing.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));

  const grants = [];
  let anonymous = 0;
  for (const grant of standing) {
    if (!isPerson(grant.person)) {
      // A transition made by an automation rule or app is not a person's approval.
      anonymous += 1;
      continue;
    }
    if (!grants.some((g) => samePerson(g.person, grant.person))) grants.push(grant);
  }

  declines.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  return { grants, declines, pending, voided: granted.length - standing.length, anonymous };
}

/** People who built or shipped the change. */
export function implementers(record, policy) {
  const people = [];
  if (record.assignee) people.push(record.assignee);
  for (const pr of record.pullRequests ?? []) if (pr.author) people.push(pr.author);
  // Whoever moved the change into implementation carried it out.
  for (const event of workflowImplementations(record, policy)) people.push(event.recordedBy);
  if (policy.reporterIsImplementer && record.reporter) people.push(record.reporter);
  return uniquePeople(people.filter(isPerson));
}

export function environmentKind(deployment, policy) {
  const type = (deployment.environment?.type ?? '').toLowerCase();
  const name = (deployment.environment?.name ?? '').trim().toLowerCase();
  if (type === 'production') return 'production';
  if (policy.productionEnvironments.includes(name)) return 'production';
  if (type === 'staging' || type === 'testing') return 'pre-production';
  if (policy.preProductionEnvironments.includes(name)) return 'pre-production';
  if (type === 'development') return 'development';
  return 'unknown';
}

/**
 * Moves into an implementation status, as recorded in the issue history.
 * Jira keeps who made each move and when, and nobody can edit that
 * afterwards, so it is a usable record of when a change was carried out.
 */
export function workflowImplementations(record, policy) {
  return (record.transitions ?? [])
    .filter((t) => policy.implementationStatuses.includes((t.to ?? '').trim().toLowerCase()))
    .map((t) => ({
      id: `workflow-${t.at}`,
      pipeline: `moved to "${t.to}"`,
      environment: { name: 'production', type: 'production' },
      state: 'successful',
      at: t.at,
      source: 'workflow',
      recordedBy: t.by,
    }));
}

/**
 * Successful production deployments, oldest first. Deployments a pipeline
 * (or a person) reported come first; when there are none, the workflow's own
 * implementation step stands in, which is how changes with no deployment
 * pipeline (infrastructure, configuration, vendor work) are recorded.
 */
export function productionDeployments(record, policy) {
  const reported = (record.deployments ?? []).filter((d) => successful(d) && environmentKind(d, policy) === 'production');
  const list = reported.length > 0 ? reported : workflowImplementations(record, policy);
  return [...list].sort((a, b) => (time(a.at) ?? Infinity) - (time(b.at) ?? Infinity));
}

/** Released or closed: the point after which missing evidence is a finding, not a to-do. */
export function isShipped(record, policy) {
  return isDone(record) || productionDeployments(record, policy).length > 0;
}

// ---------------------------------------------------------------------------

export function approval(record, policy) {
  if (isPreApproved(record, policy)) return PRE_APPROVED(record, policy);
  const { grants, declines, pending, voided, anonymous } = collectApprovals(record, policy);
  const evidence = [
    ...grants.map((g) => ({ label: `Approved by ${nameOf(g.person)}`, detail: detail(g.source, g.name), at: g.at })),
    ...declines.map((d) => ({ label: `Declined${d.person ? ` by ${nameOf(d.person)}` : ''}`, detail: detail(d.source, d.name), at: d.at })),
  ];
  const notes = [];
  if (voided > 0) notes.push(`${plural(voided, 'earlier approval')} voided by a later decline.`);
  if (anonymous > 0) notes.push(`${plural(anonymous, 'approval transition')} made by automation ${anonymous === 1 ? 'was' : 'were'} not counted.`);
  if (pending > 0) notes.push(`${plural(pending, 'approval request')} still pending.`);
  const tail = notes.length ? ` ${notes.join(' ')}` : '';

  if (grants.length >= policy.minApprovers) {
    return {
      status: 'pass',
      summary: `${plural(grants.length, 'approver')} recorded (policy requires ${policy.minApprovers}).${tail}`,
      evidence,
      gap: null,
    };
  }
  if (declines.length > 0 && grants.length === 0) {
    return {
      status: 'fail',
      summary: `The most recent approval decision was a decline.${tail}`,
      evidence,
      gap: 'Resolve the decline and record a new approval before the change proceeds.',
    };
  }
  return {
    status: 'fail',
    summary: `${grants.length} of ${policy.minApprovers} required approvals recorded.${tail}`,
    evidence,
    gap:
      grants.length === 0
        ? 'Record an approval: a Jira Service Management approval, or a transition into an approval status made by the approver.'
        : `Get ${plural(policy.minApprovers - grants.length, 'more approval')} from different people.`,
  };
}

export function segregation(record, policy) {
  if (isPreApproved(record, policy)) return PRE_APPROVED(record, policy);
  const { grants } = collectApprovals(record, policy);
  const approvers = grants.map((g) => g.person);
  if (approvers.length === 0) {
    return { status: 'na', summary: 'No approval to check yet.', evidence: [], gap: null };
  }
  const builders = implementers(record, policy);
  if (builders.length === 0) {
    // Without a named implementer independence cannot be shown, and on a
    // released change that is a gap rather than something still to come.
    return {
      status: isShipped(record, policy) ? 'fail' : 'warn',
      summary: 'Nobody is recorded as implementing this change, so the approver cannot be shown to be independent.',
      evidence: approvers.map((a) => ({ label: `Approver: ${nameOf(a)}` })),
      gap: 'Assign the change to the person who implemented it, or have the pipeline report the pull request.',
    };
  }
  const independent = approvers.filter((a) => !builders.some((b) => samePerson(a, b)));
  const conflicted = approvers.filter((a) => builders.some((b) => samePerson(a, b)));
  const evidence = [
    ...builders.map((b) => ({ label: `Implementer: ${nameOf(b)}`, detail: b.id ? undefined : 'name from a pipeline or hand entry, not a Jira account' })),
    ...independent.map((a) => ({ label: `Independent approver: ${nameOf(a)}` })),
    ...conflicted.map((a) => ({ label: `Approver who also implemented: ${nameOf(a)}` })),
  ];

  if (independent.length < policy.minApprovers) {
    return {
      status: 'fail',
      summary:
        conflicted.length > 0
          ? `${nameOf(conflicted[0])} approved a change they also implemented; ${independent.length} of ${policy.minApprovers} required independent approvals.`
          : `${independent.length} of ${policy.minApprovers} required independent approvals.`,
      evidence,
      gap: `Get approval from ${plural(policy.minApprovers - independent.length, 'more person')} who did not work on the change.`,
    };
  }

  // Jira approvers are accounts; a pull request author reported as free text
  // ("mkrystof") cannot be matched to an account ("Mia Krystof"), so the
  // comparison above may have missed that they are the same person.
  const unmatched = builders.filter((b) => !b.id);
  if (unmatched.length > 0 && approvers.some((a) => a.id)) {
    return {
      status: 'warn',
      summary: `Approvers look independent, but ${unmatched.map(nameOf).join(', ')} could not be matched to a Jira account.`,
      evidence,
      gap: 'Have the pipeline send the author\'s Atlassian account id, or confirm by hand that the approver is a different person.',
    };
  }
  return {
    status: 'pass',
    summary:
      conflicted.length === 0
        ? 'Approvers are different people from the implementers.'
        : `${plural(independent.length, 'independent approver')}; ${plural(conflicted.length, 'approver')} who also implemented not counted.`,
    evidence,
    gap: null,
  };
}

export function peerReview(record, policy) {
  const prs = record.pullRequests ?? [];
  const merged = prs.filter((pr) => (pr.status ?? '').toUpperCase() === 'MERGED');
  const open = prs.filter((pr) => (pr.status ?? '').toUpperCase() === 'OPEN');

  if (policy.minReviewers === 0) {
    return { status: 'na', summary: 'Policy does not require code review.', evidence: [], gap: null };
  }
  if (prs.length === 0) {
    return { status: 'na', summary: 'No pull requests are recorded for this change.', evidence: [], gap: null };
  }
  if (merged.length === 0) {
    return {
      status: isDone(record) ? 'fail' : 'warn',
      summary: `${plural(prs.length, 'pull request')} recorded (${open.length} open), none merged.`,
      evidence: prs.map((pr) => ({ label: pr.title || `Pull request ${pr.id}`, detail: detail(`Status: ${pr.status}`, provenance(pr)), url: pr.url })),
      gap: 'Merge the reviewed pull request, or remove pull requests that are not part of this change.',
    };
  }

  const evidence = [];
  const unreviewed = [];
  for (const pr of merged) {
    const reviewers = uniquePeople((pr.reviewers ?? []).filter((r) => r.approved && !samePerson(r, pr.author)));
    evidence.push({
      label: pr.title || `Pull request ${pr.id}`,
      detail: detail(
        reviewers.length > 0
          ? `Author ${nameOf(pr.author)}; approved by ${reviewers.map(nameOf).join(', ')}`
          : `Author ${nameOf(pr.author)}; no approving reviewer other than the author`,
        provenance(pr),
      ),
      at: time(pr.mergedAt),
      url: pr.url,
    });
    if (reviewers.length < policy.minReviewers) unreviewed.push(pr);
  }
  if (unreviewed.length > 0) {
    return {
      status: 'fail',
      summary: `${unreviewed.length} of ${plural(merged.length, 'merged pull request')} lack an independent approving review.`,
      evidence,
      gap: 'Have a second engineer review the merged code and record the review on the pull request.',
    };
  }
  const summary = `${plural(merged.length, 'merged pull request')}, each approved by at least ${plural(policy.minReviewers, 'reviewer')} other than the author.`;
  if (selfAttested(merged)) return { status: 'warn', summary: summary + ATTESTED_NOTE, evidence, gap: ATTESTED_GAP };
  return { status: 'pass', summary, evidence, gap: null };
}

const TEST_LINK = /\btest/i;
const TEST_FILE = /(test|uat|qa)[-_ ]?(result|report|evidence|plan|sign[-_ ]?off|summary)|junit|allure|coverage/i;

export function testing(record, policy) {
  const prod = productionDeployments(record, policy);
  const releasedAt = prod.length > 0 ? time(prod[0].at) : null;
  const all = [...(record.builds ?? [])].sort((a, b) => (time(a.finishedAt) ?? 0) - (time(b.finishedAt) ?? 0));
  // A test run only says something about a release if it finished before it.
  const before = releasedAt === null ? all : all.filter((b) => (time(b.finishedAt) ?? Infinity) <= releasedAt);
  const after = all.length - before.length;

  const latestByPipeline = new Map();
  for (const build of before) latestByPipeline.set(build.pipeline || build.name || build.id, build);
  const latest = [...latestByPipeline.values()];
  const failing = latest.filter((b) => (b.state ?? '').toLowerCase() === 'failed');
  const passing = latest.filter(successful);
  const unfinished = latest.filter((b) => !successful(b) && (b.state ?? '').toLowerCase() !== 'failed');

  const evidence = latest.map((b) => ({
    label: b.name || b.pipeline || `Build ${b.id}`,
    detail: detail(`Latest run before release: ${b.state}`, provenance(b)),
    at: time(b.finishedAt),
    url: b.url,
  }));

  const testIssues = (record.links ?? []).filter((l) => TEST_LINK.test(l.type ?? '') || /^test/i.test(l.issueType ?? ''));
  const openTests = testIssues.filter((l) => l.statusCategory !== 'done');
  for (const link of testIssues) {
    evidence.push({ label: `${link.key} ${link.summary ?? ''}`.trim(), detail: `Linked test (${link.type}), ${link.statusCategory === 'done' ? 'done' : 'not done'}` });
  }
  const testFiles = (record.attachments ?? []).filter((a) => TEST_FILE.test(a.filename ?? ''));
  for (const file of testFiles) evidence.push({ label: file.filename, detail: 'Attachment', at: time(file.created) });
  const lateNote = after > 0 ? ` ${plural(after, 'run')} finished after the release and ${after === 1 ? 'was' : 'were'} not counted.` : '';

  if (failing.length > 0) {
    return {
      status: 'fail',
      summary: `Latest run failed on ${plural(failing.length, 'pipeline')}.${lateNote}`,
      evidence,
      gap: 'Fix the failing pipeline and re-run it before deploying.',
    };
  }
  if (openTests.length > 0) {
    return {
      status: 'fail',
      summary: `${plural(openTests.length, 'linked test issue')} not completed.${lateNote}`,
      evidence,
      gap: 'Complete the linked test issues.',
    };
  }
  if (unfinished.length > 0) {
    return {
      status: 'warn',
      summary: `Latest run did not finish successfully on ${plural(unfinished.length, 'pipeline')} (${unfinished.map((b) => b.state).join(', ')}).${lateNote}`,
      evidence,
      gap: 'Re-run the pipeline to completion.',
    };
  }
  if (passing.length > 0) {
    const summary = `${plural(passing.length, 'pipeline')} passed on the latest run${releasedAt === null ? '' : ' before release'}.${lateNote}`;
    if (selfAttested(passing) && testIssues.length === 0) return { status: 'warn', summary: summary + ATTESTED_NOTE, evidence, gap: ATTESTED_GAP };
    return { status: 'pass', summary, evidence, gap: null };
  }
  if (testIssues.length > 0) {
    return { status: 'pass', summary: `${plural(testIssues.length, 'linked test issue')} completed.${lateNote}`, evidence, gap: null };
  }
  if (after > 0) {
    return {
      status: 'fail',
      summary: `The only test runs on record finished after the release.${lateNote}`,
      evidence,
      gap: 'Record the test run that preceded the release, or document why the change went out untested.',
    };
  }
  const plan = fieldText(record, policy.testPlanFields);
  if (plan && isMeaningful(plan.text)) {
    evidence.push({ label: plan.name, detail: excerpt(plan.text) });
    return {
      status: 'warn',
      summary: `A test plan is written in "${plan.name}", but no test result is recorded.`,
      evidence,
      gap: 'Record the outcome: have the pipeline report the run, link a completed test issue, or attach the test report.',
    };
  }
  if (testFiles.length > 0) {
    return {
      status: 'warn',
      summary: 'Test evidence is an attachment only; nothing machine-verifiable is recorded.',
      evidence,
      gap: 'Have the pipeline report the build, or link a test issue, so the result can be verified and not just read.',
    };
  }
  return {
    status: 'fail',
    summary: 'No test evidence: no builds, linked test issues or test reports.',
    evidence,
    gap: 'Have the pipeline report a passing build, link a completed test issue, or attach a test report.',
  };
}

export function promotion(record, policy) {
  const prod = productionDeployments(record, policy);
  if (prod.length === 0) {
    return { status: 'na', summary: 'Not deployed to production yet.', evidence: [], gap: null };
  }
  const firstProd = time(prod[0].at);
  const lower = (record.deployments ?? [])
    .filter((d) => successful(d) && environmentKind(d, policy) === 'pre-production')
    .sort((a, b) => (time(a.at) ?? 0) - (time(b.at) ?? 0));
  const before = lower.filter((d) => firstProd !== null && (time(d.at) ?? Infinity) <= firstProd);
  const evidence = lower.map((d) => ({
    label: `Deployed to ${d.environment?.name ?? 'pre-production'}`,
    detail: detail(d.pipeline, provenance(d)),
    at: time(d.at),
    url: d.url,
  }));
  if (before.length > 0) {
    const summary = `Ran in ${before[0].environment?.name ?? 'a pre-production environment'} before production.`;
    if (selfAttested(before)) return { status: 'warn', summary: summary + ATTESTED_NOTE, evidence, gap: ATTESTED_GAP };
    return { status: 'pass', summary, evidence, gap: null };
  }
  return {
    status: 'warn',
    summary: 'Went to production without a recorded pre-production deployment.',
    evidence,
    gap: 'Deploy to a staging or test environment first, or record why that was skipped.',
  };
}

export function deployment(record, policy) {
  const all = record.deployments ?? [];
  const prod = productionDeployments(record, policy);
  if (prod.length > 0) {
    const lastAt = time(prod[prod.length - 1].at) ?? 0;
    const rolledBack = all.filter(
      (d) => environmentKind(d, policy) === 'production' && (d.state ?? '').toLowerCase() === 'rolled_back' && (time(d.at) ?? 0) >= lastAt,
    );
    const evidence = [...prod, ...rolledBack].map((d) => ({
      label: d.source === 'workflow' ? 'Implementation started' : `Production deployment (${d.environment?.name ?? 'production'}), ${d.state}`,
      detail: detail(d.pipeline, provenance(d)),
      at: time(d.at),
      url: d.url,
    }));
    const fromWorkflow = prod.every((d) => d.source === 'workflow');
    const summary = fromWorkflow
      ? `Implementation is recorded in the Jira workflow (${plural(prod.length, 'move')} into an implementation status). No pipeline reported a deployment.`
      : `${plural(prod.length, 'successful production deployment')} on record${rolledBack.length ? '; the most recent was later rolled back' : ''}.`;
    if (selfAttested(prod)) return { status: 'warn', summary: summary + ATTESTED_NOTE, evidence, gap: ATTESTED_GAP };
    return { status: 'pass', summary, evidence, gap: null };
  }
  const failedProd = all.filter((d) => environmentKind(d, policy) === 'production' && !successful(d));
  const unknown = all.filter((d) => successful(d) && environmentKind(d, policy) === 'unknown');
  const evidence = [...failedProd, ...unknown].map((d) => ({
    label: `Deployment to ${d.environment?.name ?? 'unnamed environment'}`,
    detail: detail(`State: ${d.state}`, provenance(d)),
    at: time(d.at),
    url: d.url,
  }));
  if (unknown.length > 0) {
    // Could be production under a name the policy does not know. Until it is
    // classified nothing about this change can be called audit-ready.
    return {
      status: isDone(record) ? 'fail' : 'warn',
      summary: `Deployed to ${[...new Set(unknown.map((d) => d.environment?.name ?? 'an unnamed environment'))].join(', ')}, which the policy does not classify as production or pre-production.`,
      evidence,
      gap: 'Add these environment names to the policy so the deployment can be checked.',
    };
  }
  if (!isDone(record)) {
    return { status: 'na', summary: 'Change is still open; no production deployment expected yet.', evidence, gap: null };
  }
  return {
    status: 'fail',
    summary: 'Change is closed but no successful production deployment is recorded.',
    evidence,
    gap: 'Have the delivery pipeline report the deployment with this issue key, or record how the change reached production.',
  };
}

export function authorizedDeploy(record, policy) {
  const prod = productionDeployments(record, policy);
  if (prod.length === 0) {
    return { status: 'na', summary: 'Not deployed to production yet.', evidence: [], gap: null };
  }
  if (isPreApproved(record, policy)) return PRE_APPROVED(record, policy);
  const first = prod[0];
  const firstDeploy = time(first.at);
  const deployEvidence = {
    label: first.source === 'workflow' ? 'Implementation started' : 'First production deployment',
    detail: detail(first.pipeline, provenance(first)),
    at: firstDeploy,
    url: first.url,
  };
  if (firstDeploy === null) {
    return {
      status: 'warn',
      summary: 'The production deployment has no timestamp, so ordering cannot be checked.',
      evidence: [deployEvidence],
      gap: 'Have the pipeline send the deployment time.',
    };
  }

  // A pipeline reports a deployment; a workflow records that implementation began.
  const made = first.source === 'workflow' ? 'Implemented' : 'Deployed to production';
  const { grants } = collectApprovals(record, policy);
  const builders = implementers(record, policy);
  // Only approvals from people who did not build the change authorise it.
  const counted = grants.filter((g) => g.at !== null && !builders.some((b) => samePerson(b, g.person)));
  if (counted.length === 0) {
    return {
      status: 'fail',
      summary: `${made} with no ${grants.length === 0 ? '' : 'independent '}approval on record.`,
      evidence: [deployEvidence],
      gap: 'Record a retrospective approval and document why the change went out unapproved.',
    };
  }
  if (counted.length < policy.minApprovers) {
    return {
      status: 'fail',
      summary: `${made} with ${counted.length} of ${policy.minApprovers} required independent approvals; the required number was never reached.`,
      evidence: [...counted.map((g) => ({ label: `Approval by ${nameOf(g.person)}`, detail: g.source, at: g.at })), deployEvidence],
      gap: `Get ${plural(policy.minApprovers - counted.length, 'more independent approval')} and record why the change went out without ${policy.minApprovers === 2 ? 'both' : 'them'}.`,
    };
  }

  // The moment the policy's approval count was reached.
  const deciding = counted[policy.minApprovers - 1];
  const reachedAt = deciding.at;
  const approvalEvidence = { label: `Approval by ${nameOf(deciding.person)}`, detail: deciding.source, at: reachedAt };

  if (reachedAt <= firstDeploy) {
    const summary = `Approved ${formatDuration(firstDeploy - reachedAt)} before ${first.source === 'workflow' ? 'implementation started' : 'the first production deployment'}.`;
    if (first.source === 'manual') {
      return {
        status: 'warn',
        summary: `${summary} The deployment time was entered by hand, so the order is not independently verified.`,
        evidence: [approvalEvidence, deployEvidence],
        gap: ATTESTED_GAP,
      };
    }
    return { status: 'pass', summary, evidence: [approvalEvidence, deployEvidence], gap: null };
  }
  const late = reachedAt - firstDeploy;
  if (isEmergency(record, policy)) {
    const windowMs = policy.emergencyApprovalWindowHours * HOUR_MS;
    const inside = late <= windowMs;
    return {
      status: inside ? 'warn' : 'fail',
      summary: `Emergency change approved ${formatDuration(late)} after deployment, ${inside ? 'inside' : 'outside'} the ${policy.emergencyApprovalWindowHours}h window.`,
      evidence: [deployEvidence, approvalEvidence],
      gap: inside
        ? 'Confirm the emergency justification is written on the issue.'
        : 'Document the delay in retrospective approval and have the change owner sign it off.',
    };
  }
  return {
    status: 'fail',
    summary: `${made} ${formatDuration(late)} before it was approved.`,
    evidence: [deployEvidence, approvalEvidence],
    gap: 'This is an unauthorised change. Raise it with the change owner and record the exception.',
  };
}

export function formatDuration(ms) {
  const abs = Math.abs(ms);
  if (abs < 60 * 1000) return 'less than a minute';
  if (abs < HOUR_MS) return plural(Math.round(abs / 60000), 'minute');
  if (abs < 2 * DAY_MS) return plural(Math.round(abs / HOUR_MS), 'hour');
  return `${Math.round(abs / DAY_MS)} days`;
}

/** Text of a field, and whether it is a fixed choice (a select option) or free text. */
function fieldText(record, names) {
  for (const name of names) {
    const value = record.fields?.[name];
    if (value === undefined || value === null) continue;
    const one = (v) => {
      if (v === null || v === undefined) return { text: '', choice: false };
      if (typeof v !== 'object') return { text: String(v), choice: false };
      if (typeof v.value === 'string' || typeof v.name === 'string') return { text: v.value ?? v.name, choice: true };
      return { text: adfToText(v), choice: false };
    };
    const parts = (Array.isArray(value) ? value : [value]).map(one);
    const text = parts.map((p) => p.text.trim()).filter(Boolean).join(', ');
    if (text) return { name, text, choice: parts.every((p) => p.choice) };
  }
  return null;
}

function documented(record, { fields, pattern, what, gap }) {
  const fromField = fieldText(record, fields);
  if (fromField) {
    // A select option such as "Low" is a complete answer; free text has to
    // say something, the same as a description section.
    if (fromField.choice || isMeaningful(fromField.text, 3)) {
      return {
        status: 'pass',
        summary: `${what} recorded in field "${fromField.name}".`,
        evidence: [{ label: fromField.name, detail: excerpt(fromField.text) }],
        gap: null,
      };
    }
    return {
      status: 'fail',
      summary: `Field "${fromField.name}" holds a placeholder, not a ${what.toLowerCase()}.`,
      evidence: [{ label: fromField.name, detail: excerpt(fromField.text) }],
      gap,
    };
  }
  const section = findSection(extractSections(record.description), pattern);
  if (section && isMeaningful(section.text)) {
    return {
      status: 'pass',
      summary: `${what} written in the description under "${section.title}".`,
      evidence: [{ label: section.title, detail: excerpt(section.text) }],
      gap: null,
    };
  }
  if (section) {
    return {
      status: 'fail',
      summary: `The "${section.title}" section is empty or a placeholder.`,
      evidence: [{ label: section.title, detail: excerpt(section.text) || '(empty)' }],
      gap,
    };
  }
  return { status: 'fail', summary: `No ${what.toLowerCase()} found.`, evidence: [], gap };
}

function excerpt(text, max = 220) {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function risk(record, policy) {
  return documented(record, {
    fields: policy.riskFields,
    pattern: /\b(risk|impact)\b/i,
    what: 'Risk and impact assessment',
    gap: 'Add a "Risk and impact" section to the description saying what could break and who is affected.',
  });
}

export function rollback(record, policy) {
  return documented(record, {
    fields: policy.rollbackFields,
    pattern: /\b(roll[- ]?back|back[- ]?out|revert|recovery)\b/i,
    what: 'Rollback plan',
    gap: 'Add a "Rollback plan" section to the description with the steps to undo the change.',
  });
}

export function closure(record, policy, options = {}) {
  const prod = productionDeployments(record, policy);
  if (!isDone(record)) {
    if (prod.length === 0) {
      return { status: 'na', summary: 'Change is still in progress.', evidence: [], gap: null };
    }
    const last = prod[prod.length - 1];
    const lastAt = time(last.at);
    const age = lastAt === null ? null : (options.now ?? Date.now()) - lastAt;
    return {
      status: 'warn',
      summary: `${last.source === 'workflow' ? 'Implementation started' : 'Deployed to production'}${age === null ? '' : ` ${formatDuration(age)} ago`} but the issue is still "${record.status?.name ?? 'open'}".`,
      evidence: [{ label: last.source === 'workflow' ? 'Implementation started' : 'Last production deployment', at: lastAt, url: last.url }],
      gap: 'Close the issue with a resolution once the change is verified in production.',
    };
  }
  if (!record.resolution) {
    return {
      status: 'warn',
      summary: 'Issue is closed without a resolution.',
      evidence: [],
      gap: 'Set a resolution so the outcome (done, rolled back, cancelled) is on record.',
    };
  }
  return {
    status: 'pass',
    summary: `Closed with resolution "${record.resolution}".`,
    evidence: [{ label: `Resolution: ${record.resolution}`, at: time(record.resolved) }],
    gap: null,
  };
}
