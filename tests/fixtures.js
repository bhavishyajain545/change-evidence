/** Builders for normalised change records used across the tests. */

export const alice = { id: 'acc-alice', name: 'Alice Approver' };
export const bob = { id: 'acc-bob', name: 'Bob Builder' };
export const carol = { id: 'acc-carol', name: 'Carol Reviewer' };
export const rita = { id: 'acc-rita', name: 'Rita Requester' };

export const T = {
  created: '2026-11-02T09:00:00Z',
  prMerged: '2026-11-03T10:00:00Z',
  build: '2026-11-03T10:20:00Z',
  staging: '2026-11-03T11:00:00Z',
  approved: '2026-11-04T09:00:00Z',
  deployed: '2026-11-04T14:00:00Z',
  resolved: '2026-11-05T09:00:00Z',
};

export function description(sections) {
  return {
    type: 'doc',
    version: 1,
    content: Object.entries(sections).flatMap(([title, body]) => [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: title }] },
      { type: 'paragraph', content: body ? [{ type: 'text', text: body }] : [] },
    ]),
  };
}

/** A change that satisfies every control. Override pieces to break one at a time. */
export function cleanChange(overrides = {}) {
  return {
    key: 'CHG-101',
    summary: 'Rotate payment gateway TLS certificates',
    issueType: 'Change',
    status: { name: 'Done', category: 'done' },
    resolution: 'Done',
    created: T.created,
    resolved: T.resolved,
    reporter: rita,
    assignee: bob,
    labels: [],
    description: description({
      'Risk and impact': 'Medium. A bad certificate chain would fail card payments for all merchants.',
      'Rollback plan': 'Re-deploy the previous secret version from Key Vault and restart the gateway pods.',
    }),
    fields: {},
    approvals: [
      {
        id: '1',
        name: 'CAB approval',
        decision: 'approved',
        decidedAt: T.approved,
        approvers: [{ ...alice, decision: 'approved' }],
      },
    ],
    transitions: [],
    pullRequests: [
      {
        id: 'pr-7',
        title: 'Rotate gateway certs',
        url: 'https://bitbucket.org/acme/gateway/pull-requests/7',
        status: 'MERGED',
        author: bob,
        reviewers: [{ ...carol, approved: true }],
        mergedAt: T.prMerged,
      },
    ],
    builds: [{ id: 'b1', pipeline: 'gateway-ci', name: 'gateway-ci #88', state: 'successful', finishedAt: T.build, url: 'https://ci/88' }],
    deployments: [
      { id: 'd1', pipeline: 'gateway-cd', environment: { name: 'staging', type: 'staging' }, state: 'successful', at: T.staging, url: 'https://cd/1' },
      { id: 'd2', pipeline: 'gateway-cd', environment: { name: 'production', type: 'production' }, state: 'successful', at: T.deployed, url: 'https://cd/2' },
    ],
    links: [],
    attachments: [],
    ...overrides,
  };
}
