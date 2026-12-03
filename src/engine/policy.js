/**
 * Change policy: the rules a change record is checked against.
 *
 * A policy is plain JSON so it can be stored per Jira project and edited in
 * the admin page. `resolvePolicy` merges a stored (possibly partial, possibly
 * hand-edited) policy over the defaults and rejects values that would make
 * the evaluation meaningless.
 */

export const CONTROL_IDS = Object.freeze([
  'approval',
  'segregation',
  'peer-review',
  'testing',
  'promotion',
  'deployment',
  'authorized-deploy',
  'risk',
  'rollback',
  'closure',
]);

export const DEFAULT_POLICY = Object.freeze({
  version: 1,
  /** Distinct people who must approve the change. */
  minApprovers: 1,
  /** Approvals on each merged pull request from someone other than its author. */
  minReviewers: 1,
  /** Workflow statuses that mean "approved" when a project has no JSM approvals. */
  approvalStatuses: ['approved', 'ready for deploy', 'ready to deploy', 'awaiting implementation'],
  /** Workflow statuses that mean the change was rejected; entering one voids earlier approvals. */
  rejectionStatuses: ['rejected', 'declined', 'not approved', 'withdrawn', 'cancelled', 'canceled'],
  /** Resolutions that mean nothing was changed, so there is nothing to audit. */
  noChangeResolutions: ["won't do", 'wont do', "won't fix", 'cancelled', 'canceled', 'duplicate', 'declined', 'rejected', 'cannot reproduce', 'not a bug', 'withdrawn'],
  /** Workflow statuses that mean the change is being carried out. Used as the implementation record when no pipeline reports a deployment. */
  implementationStatuses: ['implementing', 'implementation', 'deploying', 'in deployment', 'rolling out'],
  /** Values of the "Change type" field that are approved as a class and need no approval of their own. */
  preApprovedChangeTypes: ['standard'],
  /** Environment names treated as production when the deployment has no type. */
  productionEnvironments: ['production', 'prod', 'live'],
  /** Environment names that count as a pre-production test stage. */
  preProductionEnvironments: ['staging', 'stage', 'uat', 'qa', 'test', 'testing', 'preprod', 'pre-production'],
  /** Labels that mark a change as an emergency change. */
  emergencyLabels: ['emergency', 'emergency-change', 'hotfix'],
  /** Hours after deployment in which an emergency change may still be approved. */
  emergencyApprovalWindowHours: 72,
  /** Whether the reporter counts as an implementer for segregation of duties. */
  reporterIsImplementer: true,
  /** Custom field ids (or names) holding the risk assessment and rollback plan. */
  riskFields: ['Change risk', 'Risk', 'Risk assessment'],
  rollbackFields: ['Backout plan', 'Rollback plan', 'Back-out plan'],
  /** Fields holding a written test plan: counts as intent to test, not as a test result. */
  testPlanFields: ['Test plan'],
  /** Field holding the kind of change (standard, normal, emergency). */
  changeTypeFields: ['Change type'],
  /** Issue types treated as changes on the dashboard. Empty means every type. */
  changeIssueTypes: [],
  /** Controls that never block the audit-ready verdict in this project. */
  advisoryControls: ['promotion'],
  /** Controls switched off entirely in this project. */
  disabledControls: [],
});

function isStringArray(value) {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function normaliseList(list) {
  return [...new Set(list.map((v) => v.trim().toLowerCase()).filter(Boolean))];
}

/**
 * @param {object} [stored] policy as stored for a project
 * @returns {{policy: object, problems: string[]}} a complete policy plus a list
 *   of stored values that were ignored
 */
export function resolvePolicy(stored) {
  const policy = structuredClone(DEFAULT_POLICY);
  const problems = [];
  if (stored === undefined || stored === null) return { policy, problems };
  if (typeof stored !== 'object' || Array.isArray(stored)) {
    return { policy, problems: ['Stored policy is not an object; defaults are in use.'] };
  }

  const intField = (name, min, max) => {
    if (!(name in stored)) return;
    const value = stored[name];
    if (Number.isInteger(value) && value >= min && value <= max) policy[name] = value;
    else problems.push(`${name} must be a whole number between ${min} and ${max}; default ${policy[name]} is in use.`);
  };
  intField('minApprovers', 1, 10);
  intField('minReviewers', 0, 10);
  intField('emergencyApprovalWindowHours', 0, 24 * 30);

  for (const name of ['approvalStatuses', 'rejectionStatuses', 'implementationStatuses', 'preApprovedChangeTypes', 'noChangeResolutions', 'productionEnvironments', 'preProductionEnvironments', 'emergencyLabels']) {
    if (!(name in stored)) continue;
    if (isStringArray(stored[name])) {
      const list = normaliseList(stored[name]);
      if (list.length === 0 && name === 'productionEnvironments') {
        problems.push('productionEnvironments cannot be empty; defaults are in use.');
      } else {
        policy[name] = list;
      }
    } else {
      problems.push(`${name} must be a list of text values; defaults are in use.`);
    }
  }

  for (const name of ['riskFields', 'rollbackFields', 'testPlanFields', 'changeTypeFields', 'changeIssueTypes']) {
    if (!(name in stored)) continue;
    const ok = isStringArray(stored[name]) && stored[name].length <= 30 && stored[name].every((v) => v.length <= 120);
    if (ok) policy[name] = [...new Set(stored[name].map((v) => v.trim()).filter(Boolean))];
    else problems.push(`${name} must be a list of up to 30 names; ignored.`);
  }

  for (const name of ['advisoryControls', 'disabledControls']) {
    if (!(name in stored)) continue;
    if (!isStringArray(stored[name])) {
      problems.push(`${name} must be a list of control ids; defaults are in use.`);
      continue;
    }
    const known = stored[name].filter((id) => CONTROL_IDS.includes(id));
    const unknown = stored[name].filter((id) => !CONTROL_IDS.includes(id));
    if (unknown.length) problems.push(`${name} has unknown control ids: ${unknown.join(', ')}.`);
    policy[name] = [...new Set(known)];
  }

  if ('reporterIsImplementer' in stored) {
    if (typeof stored.reporterIsImplementer === 'boolean') policy.reporterIsImplementer = stored.reporterIsImplementer;
    else problems.push('reporterIsImplementer must be true or false; default is in use.');
  }

  const both = policy.approvalStatuses.filter((x) => policy.rejectionStatuses.includes(x));
  if (both.length) {
    problems.push(`Statuses listed as both approval and rejection are treated as rejection: ${both.join(', ')}.`);
    policy.approvalStatuses = policy.approvalStatuses.filter((x) => !both.includes(x));
  }

  const overlap = policy.productionEnvironments.filter((e) => policy.preProductionEnvironments.includes(e));
  if (overlap.length) {
    problems.push(`Environments listed as both production and pre-production are treated as production: ${overlap.join(', ')}.`);
    policy.preProductionEnvironments = policy.preProductionEnvironments.filter((e) => !overlap.includes(e));
  }

  return { policy, problems };
}
