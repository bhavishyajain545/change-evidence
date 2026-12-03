/**
 * Sample change records for the guided tour.
 *
 * These are not canned results. Each is a change record, and the tour runs
 * the real controls over it, so what a new user sees is exactly what the app
 * would say about a real change with the same history. Nothing is written to
 * Jira and nothing is stored.
 *
 * Times are relative to `now` so the samples never look stale.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const people = {
  priya: { id: 'sample-priya', name: 'Priya Nair (change manager)' },
  dev: { id: 'sample-dev', name: 'Dev Malik (engineer)' },
  sara: { id: 'sample-sara', name: 'Sara Okafor (engineer)' },
  tom: { id: 'sample-tom', name: 'Tom Becker (service owner)' },
};

function doc(sections) {
  return {
    type: 'doc',
    version: 1,
    content: Object.entries(sections).flatMap(([title, body]) => [
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: title }] },
      { type: 'paragraph', content: [{ type: 'text', text: body }] },
    ]),
  };
}

/**
 * @param {number} [now]
 * @returns {{id: string, title: string, story: string, lookFor: string, record: object}[]}
 */
export function sampleChanges(now = Date.now()) {
  const at = (daysAgo, hours = 0) => new Date(now - daysAgo * DAY + hours * HOUR).toISOString();
  const pipeline = (item) => ({ ...item, source: 'pipeline', recordedAt: item.at ?? item.finishedAt ?? item.mergedAt });

  const base = (overrides) => ({
    issueType: 'Change',
    status: { name: 'Done', category: 'done' },
    resolution: 'Done',
    reporter: people.tom,
    assignee: people.dev,
    labels: [],
    fields: {},
    approvals: [],
    transitions: [],
    pullRequests: [],
    builds: [],
    deployments: [],
    links: [],
    attachments: [],
    description: doc({
      'Risk and impact': 'Medium. A wrong connection limit would reject logins for every tenant during peak hours.',
      'Rollback plan': 'Re-apply the previous Helm values (revision 41) and restart the gateway pods; takes about four minutes.',
    }),
    ...overrides,
  });

  const reviewedPr = (id, daysAgo) =>
    pipeline({
      id,
      title: `Pull request #${id}`,
      url: null,
      status: 'MERGED',
      author: people.dev,
      reviewers: [{ ...people.sara, approved: true }],
      mergedAt: at(daysAgo, 0),
    });
  const build = (id, daysAgo, hours, state = 'successful') => pipeline({ id, pipeline: 'gateway-ci', name: `gateway-ci #${id}`, state, finishedAt: at(daysAgo, hours), url: null });
  const deploy = (id, env, type, daysAgo, hours) => pipeline({ id, pipeline: 'gateway-cd', environment: { name: env, type }, state: 'successful', at: at(daysAgo, hours), url: null });
  const cab = (person, daysAgo, hours) => [{ id: '1', name: 'Change approval', decision: 'approved', decidedAt: at(daysAgo, hours), approvers: [{ ...person, decision: 'approved' }] }];

  return [
    {
      id: 'clean',
      title: 'Done properly',
      story: 'Reviewed by a second engineer, tested, run in staging, approved by the change manager, then deployed.',
      lookFor: 'Every control passes, and every evidence line says a pipeline reported it.',
      record: base({
        key: 'SAMPLE-1',
        summary: 'Raise API gateway connection limit',
        created: at(9),
        resolved: at(5, 6),
        approvals: cab(people.priya, 6, 0),
        pullRequests: [reviewedPr('214', 8)],
        builds: [build('880', 8, 1)],
        deployments: [deploy('s-51', 'staging', 'staging', 7, 0), deploy('p-51', 'production', 'production', 6, 4)],
      }),
    },
    {
      id: 'unauthorised',
      title: 'Deployed before it was approved',
      story: 'The work was fine, but it went to production on Friday evening and was approved on Monday morning.',
      lookFor: '"Approved before deployment" fails and names the gap in hours. This is the finding auditors look for first.',
      record: base({
        key: 'SAMPLE-2',
        summary: 'Rotate payment provider API keys',
        created: at(8),
        resolved: at(3),
        approvals: cab(people.priya, 4, 14),
        pullRequests: [reviewedPr('221', 7)],
        builds: [build('893', 7, 1)],
        deployments: [deploy('s-52', 'staging', 'staging', 7, 3), deploy('p-52', 'production', 'production', 7, 5)],
      }),
    },
    {
      id: 'self-approved',
      title: 'Approved by the person who built it',
      story: 'The engineer moved their own change to "Approved" in the workflow and deployed it.',
      lookFor: 'Approval is recorded, yet segregation of duties fails: an approval from the implementer authorises nothing.',
      record: base({
        key: 'SAMPLE-3',
        summary: 'Change retry policy on invoice export',
        created: at(6),
        resolved: at(2),
        transitions: [{ at: at(4, 0), by: people.dev, from: 'In Review', to: 'Approved' }],
        pullRequests: [reviewedPr('229', 5)],
        builds: [build('901', 5, 1)],
        deployments: [deploy('s-53', 'staging', 'staging', 4, 2), deploy('p-53', 'production', 'production', 4, 5)],
      }),
    },
    {
      id: 'emergency',
      title: 'Emergency fix, approved afterwards',
      story: 'A production outage was fixed at night. The change manager approved it nine hours later, inside the 72-hour window.',
      lookFor: 'Not a gap and not a clean pass: it is flagged for a person to review, with the delay stated.',
      record: base({
        key: 'SAMPLE-4',
        summary: 'Hotfix: restore expired TLS certificate on login',
        issueType: 'Emergency Change',
        labels: ['emergency'],
        created: at(3),
        resolved: at(2),
        approvals: cab(people.priya, 3, 12),
        pullRequests: [reviewedPr('233', 3)],
        builds: [build('907', 3, 2)],
        deployments: [deploy('p-54', 'production', 'production', 3, 3)],
      }),
    },
    {
      id: 'attested',
      title: 'Evidence typed in by hand',
      story: 'No pipeline reported anything. The engineer recorded the build and the deployment themselves from the issue panel.',
      lookFor: 'Hand-recorded entries never count as proof. Each is shown with who recorded it, and the change needs review.',
      record: base({
        key: 'SAMPLE-5',
        summary: 'Increase nightly backup retention to 35 days',
        created: at(5),
        resolved: at(1),
        approvals: cab(people.priya, 3, 0),
        builds: [{ id: 'manual-1', pipeline: 'backup-job', name: 'Backup job dry run', state: 'successful', finishedAt: at(4, 0), source: 'manual', recordedBy: people.dev, recordedAt: at(1, 0) }],
        deployments: [{ id: 'manual-2', pipeline: 'console change', environment: { name: 'production', type: 'production' }, state: 'successful', at: at(2, 0), source: 'manual', recordedBy: people.dev, recordedAt: at(1, 0) }],
      }),
    },
    {
      id: 'in-progress',
      title: 'Still being worked on',
      story: 'Code is merged and tested, approval has been asked for, nothing is deployed yet.',
      lookFor: 'The panel works as a pre-release checklist: it says what is still missing while there is time to fix it.',
      record: base({
        key: 'SAMPLE-6',
        summary: 'Move session store to Redis Sentinel',
        status: { name: 'Awaiting approval', category: 'indeterminate' },
        resolution: null,
        created: at(2),
        resolved: null,
        approvals: [{ id: '1', name: 'Change approval', decision: 'pending', decidedAt: null, approvers: [{ ...people.priya, decision: 'pending' }] }],
        pullRequests: [reviewedPr('240', 1)],
        builds: [build('915', 1, 1)],
        description: doc({ 'Risk and impact': 'High. A failed failover would log every user out.', 'Rollback plan': 'TBD' }),
      }),
    },
  ];
}
