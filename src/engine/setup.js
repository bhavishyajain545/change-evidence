/**
 * First-run checklist for a project, worked out from what is actually true
 * of the project rather than from a "dismissed" flag. A step is done when
 * the thing it describes works, and stays visible until then.
 */

const lower = (list) => (list ?? []).map((s) => String(s).trim().toLowerCase());

/**
 * @param {object} input
 * @param {object} input.policy resolved policy
 * @param {string[]} input.workflowStatuses status names used by the project's workflows
 * @param {string[]} input.issueTypes issue type names in the project
 * @param {boolean} input.isServiceProject Jira Service Management project (has built-in approvals)
 * @param {boolean} input.hasToken a pipeline token exists for the project
 * @param {boolean} input.confluenceAvailable
 * @returns {{steps: object[], complete: boolean, approvalMatches: string[], suggestedApprovalStatuses: string[]}}
 */
export function setupChecklist({ policy, workflowStatuses, issueTypes, isServiceProject, hasToken, confluenceAvailable }) {
  const statuses = lower(workflowStatuses);
  const approvalMatches = (workflowStatuses ?? []).filter((s) => policy.approvalStatuses.includes(String(s).trim().toLowerCase()));
  // Statuses in this workflow that look like an approval step, to offer as a one-click fix.
  const suggestedApprovalStatuses = (workflowStatuses ?? []).filter(
    (s) => /approv|authori[sz]ed|sign(ed)?[ -]?off|cab|ready (for|to) (deploy|release|implement)/i.test(s) && !approvalMatches.includes(s),
  );
  const unknownTypes = policy.changeIssueTypes.filter((t) => !lower(issueTypes).includes(t.toLowerCase()));
  // Issue types that are plainly changes ("Change", "[System] Change", "Emergency change"), offered as a one-click scope.
  const suggestedChangeTypes = policy.changeIssueTypes.length > 0 ? [] : (issueTypes ?? []).filter((t) => /\bchange\b/i.test(t));

  const steps = [];

  const approvalWorks = isServiceProject || approvalMatches.length > 0;
  steps.push({
    id: 'approval',
    title: 'Approvals can be recognised',
    done: approvalWorks,
    required: true,
    detail: isServiceProject
      ? `Jira Service Management approvals are read automatically${approvalMatches.length ? `, and a move to ${approvalMatches.join(' or ')} also counts` : ''}.`
      : approvalMatches.length
        ? `Moving an issue to ${approvalMatches.join(' or ')} counts as approval by the person who moved it.`
        : statuses.length === 0
          ? 'The project workflow could not be read, so it is not known whether any status counts as approval.'
          : `No status in this project's workflow counts as approval, so every change will show "not approved". ${
              suggestedApprovalStatuses.length ? `${suggestedApprovalStatuses.join(', ')} looks like one.` : 'Add an approval status to the workflow, or choose which existing status means approved.'
            }`,
    action: approvalWorks ? null : 'policy',
  });

  steps.push({
    id: 'scope',
    title: 'Which issues are changes',
    done: policy.changeIssueTypes.length > 0 && unknownTypes.length === 0,
    required: false,
    detail:
      unknownTypes.length > 0
        ? `The policy names issue types this project does not have: ${unknownTypes.join(', ')}.`
        : policy.changeIssueTypes.length > 0
          ? `Only ${policy.changeIssueTypes.join(', ')} issues are assessed.`
          : suggestedChangeTypes.length > 0
            ? `Every issue type is assessed, including ones that are not changes. This project has ${suggestedChangeTypes.join(', ')}: assess only ${suggestedChangeTypes.length === 1 ? 'that' : 'those'}?`
            : 'Every issue type is assessed. If this project also holds bugs or tasks that are not production changes, choose the change types.',
    action: 'policy',
  });

  steps.push({
    id: 'pipeline',
    title: 'Delivery pipeline reports builds and deployments',
    done: hasToken,
    required: true,
    detail: hasToken
      ? 'A pipeline token exists. Evidence arrives when a pipeline step sends it.'
      : 'No pipeline token yet. Until a pipeline reports in, testing and deployment evidence can only be recorded by hand, which never counts as proof.',
    action: hasToken ? null : 'pipeline',
  });

  steps.push({
    id: 'report',
    title: 'Report can be published to Confluence',
    done: confluenceAvailable,
    required: false,
    detail: confluenceAvailable
      ? 'Confluence is connected.'
      : 'Confluence is not connected for this app on this site. Everything else works without it; an admin can connect it from the app\'s settings.',
    action: confluenceAvailable ? 'report' : null,
  });

  return {
    steps,
    complete: steps.filter((s) => s.required).every((s) => s.done),
    approvalMatches,
    suggestedApprovalStatuses,
    suggestedChangeTypes,
  };
}
