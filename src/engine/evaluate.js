/**
 * Runs every control over a change record and produces the assessment that
 * the issue panel, the dashboard, the Confluence report, the Rovo agent and
 * the MCP tools all read from. One implementation, five surfaces.
 */

import * as controls from './controls.js';
import { resolvePolicy } from './policy.js';
import { buildTimeline } from './timeline.js';

/**
 * Catalogue of controls. `frameworks` maps each control to the clause an
 * auditor will cite; the mapping is indicative and is shown as such.
 */
export const CONTROLS = Object.freeze([
  {
    id: 'approval',
    title: 'Change approved',
    question: 'Was the change approved by an authorised person?',
    evaluate: controls.approval,
    weight: 3,
    frameworks: ['SOX ITGC: change authorisation', 'ISO/IEC 27001:2022 A.8.32', 'SOC 2 CC8.1'],
  },
  {
    id: 'segregation',
    title: 'Segregation of duties',
    question: 'Is the approver someone other than the person who made the change?',
    evaluate: controls.segregation,
    weight: 3,
    frameworks: ['SOX ITGC: segregation of duties', 'ISO/IEC 27001:2022 A.5.3', 'SOC 2 CC8.1'],
  },
  {
    id: 'peer-review',
    title: 'Code peer-reviewed',
    question: 'Was every merged pull request approved by a second engineer?',
    evaluate: controls.peerReview,
    weight: 2,
    frameworks: ['ISO/IEC 27001:2022 A.8.28', 'SOC 2 CC8.1'],
  },
  {
    id: 'testing',
    title: 'Tested before release',
    question: 'Is there evidence the change was tested?',
    evaluate: controls.testing,
    weight: 2,
    frameworks: ['SOX ITGC: change testing', 'ISO/IEC 27001:2022 A.8.29', 'SOC 2 CC8.1'],
  },
  {
    id: 'promotion',
    title: 'Promoted through pre-production',
    question: 'Did the change run in a test environment before production?',
    evaluate: controls.promotion,
    weight: 1,
    frameworks: ['ISO/IEC 27001:2022 A.8.31'],
  },
  {
    id: 'deployment',
    title: 'Production deployment recorded',
    question: 'Is there a record of when and how the change reached production?',
    evaluate: controls.deployment,
    weight: 2,
    frameworks: ['SOX ITGC: migration to production', 'ISO/IEC 27001:2022 A.8.32'],
  },
  {
    id: 'authorized-deploy',
    title: 'Approved before deployment',
    question: 'Did approval come before the production deployment?',
    evaluate: controls.authorizedDeploy,
    weight: 3,
    frameworks: ['SOX ITGC: change authorisation', 'ISO/IEC 27001:2022 A.8.32', 'SOC 2 CC8.1'],
  },
  {
    id: 'risk',
    title: 'Risk and impact assessed',
    question: 'Was the risk of the change assessed and written down?',
    evaluate: controls.risk,
    weight: 1,
    frameworks: ['ISO/IEC 27001:2022 A.8.32', 'SOC 2 CC3.4'],
  },
  {
    id: 'rollback',
    title: 'Rollback plan documented',
    question: 'Is there a plan to undo the change if it fails?',
    evaluate: controls.rollback,
    weight: 1,
    frameworks: ['ISO/IEC 27001:2022 A.8.32', 'SOC 2 CC7.5'],
  },
  {
    id: 'closure',
    title: 'Change closed out',
    question: 'Was the change closed with its outcome recorded?',
    evaluate: controls.closure,
    weight: 1,
    frameworks: ['ISO/IEC 27001:2022 A.8.32'],
  },
]);

export const VERDICTS = Object.freeze({
  /** Released, every required control has evidence, nothing left for a person to judge. */
  READY: 'audit-ready',
  /** Released, nothing missing, but something needs a person's judgement before it is relied on. */
  REVIEW: 'needs-review',
  /** Released with a required control lacking evidence. */
  GAPS: 'gaps',
  /** Not released yet. */
  IN_PROGRESS: 'in-progress',
  /** Closed without anything being changed (cancelled, duplicate, won't do). */
  NO_CHANGE: 'no-change',
});

function isNoChange(record, policy) {
  // Some workflows keep a generic "Done" resolution and say what happened in
  // the status instead ("Canceled", "Declined"), so both are checked.
  const resolution = (record.resolution ?? '').trim().toLowerCase();
  const status = (record.status?.name ?? '').trim().toLowerCase();
  const closedUnmade =
    policy.noChangeResolutions.includes(resolution) ||
    (record.status?.category === 'done' && policy.noChangeResolutions.includes(status));
  if (!closedUnmade) return false;
  // "Cancelled" on something that did reach production is still a change.
  return controls.productionDeployments(record, policy).length === 0;
}

/**
 * @param {object} record normalised change record
 * @param {object} [storedPolicy] project policy as stored (partial is fine)
 * @param {{now?: number}} [options]
 */
export function evaluateChange(record, storedPolicy, options = {}) {
  const { policy, problems } = resolvePolicy(storedPolicy);
  const now = options.now ?? Date.now();
  const emergency = controls.isEmergency(record, policy);
  const dataGaps = [...(record.dataGaps ?? [])];
  const base = {
    key: record.key,
    summary: record.summary,
    issueType: record.issueType,
    status: record.status?.name ?? null,
    emergency,
    policyProblems: problems,
    disabledControls: CONTROLS.filter((c) => policy.disabledControls.includes(c.id)).map((c) => c.title),
    evaluatedAt: new Date(now).toISOString(),
  };

  if (isNoChange(record, policy)) {
    return {
      ...base,
      verdict: VERDICTS.NO_CHANGE,
      headline: `Closed as "${policy.noChangeResolutions.includes((record.resolution ?? '').trim().toLowerCase()) ? record.resolution : record.status?.name}" without being implemented: nothing was changed, so there is nothing to audit.`,
      score: null,
      counts: { pass: 0, fail: 0, warn: 0, na: 0 },
      blocking: [],
      reviewPoints: [],
      findings: [],
      timeline: safeTimeline(record, policy),
      dataGaps,
    };
  }

  const findings = [];
  for (const control of CONTROLS) {
    if (policy.disabledControls.includes(control.id)) continue;
    let result;
    try {
      result = control.evaluate(record, policy, { now });
    } catch (error) {
      // A control that cannot run must never read as a pass.
      result = {
        status: 'warn',
        summary: `This control could not be evaluated (${error.message}).`,
        evidence: [],
        gap: 'Re-run the check; if this persists the change record contains data the app cannot read.',
      };
      dataGaps.push(`The "${control.title}" control could not be evaluated.`);
    }
    const advisory = policy.advisoryControls.includes(control.id);
    findings.push({
      id: control.id,
      title: control.title,
      question: control.question,
      frameworks: control.frameworks,
      weight: control.weight,
      advisory,
      status: result.status,
      summary: result.summary,
      evidence: result.evidence ?? [],
      gap: result.gap ?? null,
      blocking: result.status === 'fail' && !advisory,
    });
  }

  const applicable = findings.filter((f) => f.status !== 'na');
  const totalWeight = applicable.reduce((sum, f) => sum + f.weight, 0);
  const earned = applicable.reduce((sum, f) => sum + f.weight * (f.status === 'pass' ? 1 : f.status === 'warn' ? 0.5 : 0), 0);
  const score = totalWeight === 0 ? null : Math.round((earned / totalWeight) * 100);

  const blocking = findings.filter((f) => f.blocking);
  // Things a person has to look at before the record can be relied on: a
  // warning on any control that matters, or evidence the app could not read.
  const reviewPoints = [
    ...findings.filter((f) => f.status === 'warn' && !f.advisory && f.weight >= 2).map((f) => `${f.title}: ${f.summary}`),
    ...dataGaps,
  ];
  if (findings.every((f) => f.status !== 'pass')) reviewPoints.push('No control has passing evidence.');
  const minor = findings.filter((f) => (f.status === 'warn' && (f.advisory || f.weight < 2)) || (f.status === 'fail' && f.advisory));
  const shipped = controls.isShipped(record, policy);

  let verdict;
  if (!shipped) verdict = VERDICTS.IN_PROGRESS;
  else if (blocking.length > 0) verdict = VERDICTS.GAPS;
  else if (reviewPoints.length > 0) verdict = VERDICTS.REVIEW;
  else verdict = VERDICTS.READY;

  return {
    ...base,
    verdict,
    headline: headline(verdict, blocking.length, reviewPoints.length, minor.length),
    score,
    counts: {
      pass: findings.filter((f) => f.status === 'pass').length,
      fail: findings.filter((f) => f.status === 'fail').length,
      warn: findings.filter((f) => f.status === 'warn').length,
      na: findings.filter((f) => f.status === 'na').length,
    },
    blocking: blocking.map((f) => ({ id: f.id, title: f.title, summary: f.summary, gap: f.gap })),
    reviewPoints,
    findings,
    timeline: safeTimeline(record, policy),
    dataGaps,
  };
}

/** The timeline is a view; a record it cannot read must not take the assessment down with it. */
function safeTimeline(record, policy) {
  try {
    return buildTimeline(record, policy);
  } catch {
    return [];
  }
}

function headline(verdict, gaps, reviews, minor) {
  const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  if (verdict === VERDICTS.READY) {
    return minor === 0
      ? 'Audit-ready: every applicable control has evidence.'
      : `Audit-ready, with ${n(minor, 'minor point')} noted.`;
  }
  if (verdict === VERDICTS.REVIEW) {
    return `Needs review: nothing is missing, but ${n(reviews, 'point')} need${reviews === 1 ? 's' : ''} a person's judgement before this is relied on.`;
  }
  if (verdict === VERDICTS.GAPS) return `Not audit-ready: ${n(gaps, 'control')} without evidence.`;
  if (gaps === 0) return 'In progress: nothing is missing so far.';
  return `In progress: ${n(gaps, 'control')} still need${gaps === 1 ? 's' : ''} evidence before release.`;
}

/**
 * Roll a set of assessments up for the dashboard and the period report.
 * @param {object[]} assessments results of evaluateChange
 */
export function summarisePortfolio(assessments) {
  const shipped = assessments.filter((a) => [VERDICTS.READY, VERDICTS.REVIEW, VERDICTS.GAPS].includes(a.verdict));
  const ready = shipped.filter((a) => a.verdict === VERDICTS.READY);
  const review = shipped.filter((a) => a.verdict === VERDICTS.REVIEW);
  const noChange = assessments.filter((a) => a.verdict === VERDICTS.NO_CHANGE);
  const byControl = new Map();
  for (const assessment of assessments) {
    for (const finding of assessment.findings) {
      const row = byControl.get(finding.id) ?? { id: finding.id, title: finding.title, pass: 0, fail: 0, warn: 0, na: 0, failingKeys: [] };
      row[finding.status] += 1;
      if (finding.status === 'fail') row.failingKeys.push(assessment.key);
      byControl.set(finding.id, row);
    }
  }
  const controlRows = [...byControl.values()].map((row) => {
    const tested = row.pass + row.fail + row.warn;
    return { ...row, tested, passRate: tested === 0 ? null : Math.round((row.pass / tested) * 100) };
  });
  return {
    total: assessments.length,
    shipped: shipped.length,
    auditReady: ready.length,
    needsReview: review.length,
    withGaps: shipped.length - ready.length - review.length,
    inProgress: assessments.length - shipped.length - noChange.length,
    noChange: noChange.length,
    readiness: shipped.length === 0 ? null : Math.round((ready.length / shipped.length) * 100),
    emergencies: assessments.filter((a) => a.emergency).length,
    unauthorised: assessments
      .filter((a) => a.findings.some((f) => f.id === 'authorized-deploy' && f.status === 'fail'))
      .map((a) => a.key),
    controls: controlRows,
    weakestControl:
      controlRows.filter((r) => r.passRate !== null).sort((a, b) => a.passRate - b.passRate)[0] ?? null,
  };
}
