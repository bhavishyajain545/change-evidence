/**
 * Builds the audit report as Confluence storage format (XHTML).
 *
 * Every value that came from Jira, a pipeline or a person is escaped, and
 * links are only emitted for http(s) URLs, so issue text cannot inject markup
 * into the page an auditor reads.
 */

import { VERDICTS } from './evaluate.js';

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url) {
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function link(url, label) {
  const href = safeUrl(url);
  return href ? `<a href="${escapeXml(href)}">${escapeXml(label)}</a>` : escapeXml(label);
}

const STATUS_LOZENGE = {
  pass: { title: 'PASS', colour: 'Green' },
  fail: { title: 'GAP', colour: 'Red' },
  warn: { title: 'REVIEW', colour: 'Yellow' },
  na: { title: 'N/A', colour: 'Grey' },
};

const VERDICT_LOZENGE = {
  [VERDICTS.READY]: { title: 'AUDIT-READY', colour: 'Green' },
  [VERDICTS.REVIEW]: { title: 'NEEDS REVIEW', colour: 'Yellow' },
  [VERDICTS.GAPS]: { title: 'GAPS', colour: 'Red' },
  [VERDICTS.IN_PROGRESS]: { title: 'IN PROGRESS', colour: 'Blue' },
  [VERDICTS.NO_CHANGE]: { title: 'NO CHANGE MADE', colour: 'Grey' },
};

function lozenge({ title, colour }) {
  return (
    '<ac:structured-macro ac:name="status">' +
    `<ac:parameter ac:name="title">${escapeXml(title)}</ac:parameter>` +
    `<ac:parameter ac:name="colour">${escapeXml(colour)}</ac:parameter>` +
    '</ac:structured-macro>'
  );
}

export function formatUtc(ms) {
  if (ms === null || ms === undefined) return '';
  const t = typeof ms === 'number' ? ms : Date.parse(ms);
  if (!Number.isFinite(t)) return '';
  return `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function issueLink(baseUrl, key) {
  const base = safeUrl(baseUrl);
  return base ? link(`${base.replace(/\/$/, '')}/browse/${encodeURIComponent(key)}`, key) : escapeXml(key);
}

function evidenceList(evidence) {
  if (!evidence.length) return '<p><em>No evidence on record.</em></p>';
  const items = evidence.map((e) => {
    const when = formatUtc(e.at);
    const parts = [link(e.url, e.label)];
    if (e.detail) parts.push(escapeXml(e.detail));
    if (when) parts.push(`<em>${escapeXml(when)}</em>`);
    return `<li>${parts.join(' · ')}</li>`;
  });
  return `<ul>${items.join('')}</ul>`;
}

function changeSection(assessment, baseUrl) {
  const rows = assessment.findings.map(
    (f) =>
      '<tr>' +
      `<td><strong>${escapeXml(f.title)}</strong>${f.advisory ? ' <em>(advisory)</em>' : ''}<br/>${escapeXml(f.frameworks.join('; '))}</td>` +
      `<td>${lozenge(STATUS_LOZENGE[f.status])}</td>` +
      `<td><p>${escapeXml(f.summary)}</p>${evidenceList(f.evidence)}${f.gap ? `<p><strong>To close:</strong> ${escapeXml(f.gap)}</p>` : ''}</td>` +
      '</tr>',
  );
  return (
    `<h2>${issueLink(baseUrl, assessment.key)}: ${escapeXml(assessment.summary)}</h2>` +
    `<p>${lozenge(VERDICT_LOZENGE[assessment.verdict])} ${escapeXml(assessment.headline)}` +
    `${assessment.emergency ? ' <strong>Emergency change.</strong>' : ''}</p>` +
    (assessment.reviewPoints.length
      ? `<p><strong>For a person to review:</strong></p><ul>${assessment.reviewPoints.map((p) => `<li>${escapeXml(p)}</li>`).join('')}</ul>`
      : '') +
    (assessment.findings.length === 0 ? '' : changeTable(rows))
  );
}

function changeTable(rows) {
  return (
    '<table><tbody>' +
    '<tr><th>Control</th><th>Result</th><th>Evidence</th></tr>' +
    rows.join('') +
    '</tbody></table>'
  );
}

function policySection(policy) {
  if (!policy) return '';
  const list = (values) => (values.length ? values.join(', ') : 'none');
  const rows = [
    ['Approvers required', policy.minApprovers],
    ['Reviewers required on each pull request', policy.minReviewers],
    ['Requester may approve their own change', policy.reporterIsImplementer ? 'No' : 'Yes'],
    ['Statuses that count as approval', list(policy.approvalStatuses)],
    ['Statuses that void an approval', list(policy.rejectionStatuses)],
    ['Change types treated as pre-approved', list(policy.preApprovedChangeTypes)],
    ['Statuses that record implementation when no pipeline reports', list(policy.implementationStatuses)],
    ['Production environments', list(policy.productionEnvironments)],
    ['Emergency labels; retrospective approval window', `${list(policy.emergencyLabels)}; ${policy.emergencyApprovalWindowHours}h`],
    ['Issue types in scope', policy.changeIssueTypes.length ? list(policy.changeIssueTypes) : 'all'],
    ['Advisory controls (shown, do not block)', list(policy.advisoryControls)],
    ['Controls switched off', list(policy.disabledControls)],
  ].map(([k, v]) => `<tr><th>${escapeXml(k)}</th><td>${escapeXml(v)}</td></tr>`);
  return (
    '<h1>Policy applied</h1>' +
    (policy.disabledControls.length
      ? '<ac:structured-macro ac:name="warning"><ac:rich-text-body><p>Some controls are switched off in this project. "Audit-ready" below means ready against the remaining controls only.</p></ac:rich-text-body></ac:structured-macro>'
      : '') +
    `<table><tbody>${rows.join('')}</tbody></table>`
  );
}

/**
 * @param {object} input
 * @param {string} input.title
 * @param {object[]} input.assessments results of evaluateChange
 * @param {object} input.portfolio result of summarisePortfolio
 * @param {object} [input.policy] resolved policy the assessments were made under
 * @param {string} [input.scope] human description of what was included (e.g. the JQL)
 * @param {string[]} [input.notes] limits on what this report covers
 * @param {string} [input.baseUrl] Jira site URL, for issue links
 * @param {string} [input.generatedBy]
 * @param {number} [input.now]
 * @returns {{title: string, body: string}}
 */
export function buildReport({ title, assessments, portfolio, policy, scope, notes = [], baseUrl, generatedBy, now = Date.now() }) {
  const gaps = assessments.filter((a) => a.verdict === VERDICTS.GAPS);
  const review = assessments.filter((a) => a.verdict === VERDICTS.REVIEW);

  const summaryRows = [
    ['Issues in scope', portfolio.total],
    ['Released or closed changes', portfolio.shipped],
    ['Audit-ready', portfolio.auditReady],
    ['Needs review by a person', portfolio.needsReview],
    ['With gaps', portfolio.withGaps],
    ['Still in progress (not assessed for readiness)', portfolio.inProgress],
    ['Closed without a change being made', portfolio.noChange],
    ['Audit-ready share of released changes', portfolio.readiness === null ? 'n/a' : `${portfolio.readiness}%`],
    ['Emergency changes', portfolio.emergencies],
    ['Went ahead without valid approval beforehand', portfolio.unauthorised.length],
  ].map(([k, v]) => `<tr><th>${escapeXml(k)}</th><td>${escapeXml(v)}</td></tr>`);

  const controlRows = portfolio.controls.map(
    (c) =>
      '<tr>' +
      `<td>${escapeXml(c.title)}</td>` +
      `<td>${escapeXml(c.tested)}</td><td>${escapeXml(c.pass)}</td><td>${escapeXml(c.warn)}</td><td>${escapeXml(c.fail)}</td>` +
      `<td>${c.passRate === null ? 'n/a' : `${escapeXml(c.passRate)}%`}</td>` +
      `<td>${c.failingKeys.map((k) => issueLink(baseUrl, k)).join(', ')}</td>` +
      '</tr>',
  );

  const exceptionRows = gaps.flatMap((a) =>
    a.blocking.map(
      (b) =>
        `<tr><td>${issueLink(baseUrl, a.key)}</td><td>${escapeXml(b.title)}</td><td>${escapeXml(b.summary)}</td><td>${escapeXml(b.gap ?? '')}</td></tr>`,
    ),
  );
  const reviewRows = review.flatMap((a) =>
    a.reviewPoints.map((p) => `<tr><td>${issueLink(baseUrl, a.key)}</td><td>${escapeXml(p)}</td></tr>`),
  );

  const body =
    '<ac:structured-macro ac:name="info"><ac:rich-text-body>' +
    `<p>Generated by Change Evidence on ${escapeXml(formatUtc(now))}` +
    `${generatedBy ? ` by ${escapeXml(generatedBy)}` : ''}. ` +
    'This page is a point-in-time record: it shows the evidence that existed when it was generated. ' +
    'Each evidence line says whether it was reported by a pipeline or recorded by hand. ' +
    'Framework references are indicative mappings, not a certification.</p>' +
    `${scope ? `<p><strong>Scope:</strong> ${escapeXml(scope)}</p>` : ''}` +
    `${notes.length ? `<p><strong>Limits of this report:</strong></p><ul>${notes.map((n) => `<li>${escapeXml(n)}</li>`).join('')}</ul>` : ''}` +
    '</ac:rich-text-body></ac:structured-macro>' +
    '<h1>Summary</h1>' +
    `<table><tbody>${summaryRows.join('')}</tbody></table>` +
    policySection(policy) +
    '<h1>Control results</h1>' +
    '<table><tbody><tr><th>Control</th><th>Tested</th><th>Pass</th><th>Review</th><th>Gap</th><th>Pass rate</th><th>Changes with gaps</th></tr>' +
    `${controlRows.join('')}</tbody></table>` +
    '<h1>Exceptions</h1>' +
    (exceptionRows.length
      ? `<table><tbody><tr><th>Change</th><th>Control</th><th>Finding</th><th>To close</th></tr>${exceptionRows.join('')}</tbody></table>`
      : '<p>No released change has a blocking gap.</p>') +
    '<h1>For review</h1>' +
    (reviewRows.length
      ? `<table><tbody><tr><th>Change</th><th>Point a person needs to judge</th></tr>${reviewRows.join('')}</tbody></table>`
      : '<p>No released change is waiting on a person\'s judgement.</p>') +
    '<h1>Change records</h1>' +
    (assessments.length ? assessments.map((a) => changeSection(a, baseUrl)).join('') : '<p>No changes in scope.</p>');

  return { title: String(title ?? 'Change evidence report').slice(0, 250), body };
}
