import React, { useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, CodeBlock, DynamicTable, EmptyState, Heading, Inline, Label, Link, Lozenge, SectionMessage, Select, Spinner,
  Stack, Tab, TabList, TabPanel, Tabs, Text, Textfield, Toggle, useProductContext,
} from '@forge/react';
import { ErrorNote, Findings, Timeline, VerdictLozenge, call, splitList, useResolver } from './shared.jsx';

const WINDOWS = [7, 30, 90, 180, 365, 730].map((d) => ({ label: d === 730 ? 'Last 2 years' : d === 365 ? 'Last year' : `Last ${d} days`, value: d }));

function Stat({ label, value, tone }) {
  return (
    <Box padding="space.150" backgroundColor={tone ?? 'color.background.neutral'}>
      <Stack space="space.050">
        <Heading size="large">{String(value)}</Heading>
        <Text size="small" color="color.text.subtle">{label}</Text>
      </Stack>
    </Box>
  );
}

const ACTION_LABEL = { policy: 'Open Policy', pipeline: 'Open Pipeline', report: 'Open Report' };
const ACTION_TAB = { policy: 2, pipeline: 3, report: 4 };

/** First-run checklist. Hidden once the required steps work. */
function Setup({ goTo, onChanged }) {
  const { loading, data, error, reload } = useResolver('getSetup');
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  if (loading && !data) return null;
  if (error || !data || data.complete) return null;

  const useTypes = async (issueTypes) => {
    setActionError(null);
    setBusy('types');
    try {
      await call('useChangeIssueTypes', { issueTypes });
      await reload();
      onChanged();
    } catch (e) {
      setActionError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const useStatus = async (status) => {
    setActionError(null);
    setBusy(status);
    try {
      await call('useApprovalStatus', { status });
      await reload();
      onChanged();
    } catch (e) {
      setActionError(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <SectionMessage appearance="information" title="Finish setting up this project">
      <Stack space="space.150">
        {data.steps.map((step) => (
          <Stack key={step.id} space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance={step.done ? 'success' : step.required ? 'removed' : 'default'}>{step.done ? 'Done' : step.required ? 'To do' : 'Optional'}</Lozenge>
              <Text weight="medium">{step.title}</Text>
            </Inline>
            <Text size="small">{step.detail}</Text>
            {step.id === 'approval' && !step.done && data.isAdmin && data.suggestedApprovalStatuses.length ? (
              <Inline space="space.100" shouldWrap>
                {data.suggestedApprovalStatuses.map((status) => (
                  <Button key={status} onClick={() => useStatus(status)} isDisabled={busy !== null}>
                    {busy === status ? 'Saving…' : `Count "${status}" as approved`}
                  </Button>
                ))}
              </Inline>
            ) : null}
            {step.id === 'scope' && !step.done && data.isAdmin && data.suggestedChangeTypes.length ? (
              <Box>
                <Button onClick={() => useTypes(data.suggestedChangeTypes)} isDisabled={busy !== null}>
                  {busy === 'types' ? 'Saving…' : `Assess only ${data.suggestedChangeTypes.join(', ')}`}
                </Button>
              </Box>
            ) : null}
            {!step.done && step.action ? <Box><Button appearance="subtle" onClick={() => goTo(ACTION_TAB[step.action])}>{ACTION_LABEL[step.action]}</Button></Box> : null}
          </Stack>
        ))}
        <ErrorNote message={actionError} />
        <Box><Button appearance="subtle" onClick={() => goTo(1)}>See what the app shows on sample changes</Button></Box>
      </Stack>
    </SectionMessage>
  );
}

/** Guided tour: sample changes assessed by the same controls as real ones. */
function Samples() {
  const { loading, data, error, reload } = useResolver('getSamples');
  const [open, setOpen] = useState('unauthorised');
  if (loading && !data) return <Spinner label="Running the controls on sample changes" />;
  if (error) return <Stack space="space.100"><ErrorNote message={error} /><Button onClick={reload}>Try again</Button></Stack>;

  return (
    <Stack space="space.200">
      <SectionMessage appearance="information" title="Sample changes, real checks">
        <Text>
          These six changes are made up. The results are not: each one is run through the same controls as your own changes, against the default policy.
          Nothing here is read from or written to Jira.
        </Text>
      </SectionMessage>
      {data.map((sample) => {
        const a = sample.assessment;
        const isOpen = open === sample.id;
        return (
          <Box key={sample.id} padding="space.150" backgroundColor="color.background.neutral">
            <Stack space="space.100">
              <Inline space="space.100" alignBlock="center" spread="space-between">
                <Inline space="space.100" alignBlock="center">
                  <VerdictLozenge verdict={a.verdict} />
                  <Heading size="small">{sample.title}</Heading>
                </Inline>
                <Button appearance="subtle" onClick={() => setOpen(isOpen ? null : sample.id)}>{isOpen ? 'Hide controls' : 'Show controls'}</Button>
              </Inline>
              <Text>{sample.story}</Text>
              <Text weight="medium">{a.headline}</Text>
              <Text size="small" color="color.text.subtle">What to look for: {sample.lookFor}</Text>
              {isOpen ? (
                <Stack space="space.100">
                  {a.reviewPoints.length ? (
                    <SectionMessage appearance="warning" title="For a person to review before this is relied on">
                      {a.reviewPoints.map((n, i) => <Text key={i}>{n}</Text>)}
                    </SectionMessage>
                  ) : null}
                  <Timeline events={a.timeline} />
                  <Findings findings={a.findings} />
                </Stack>
              ) : null}
            </Stack>
          </Box>
        );
      })}
    </Stack>
  );
}

function Overview({ days, setDays, goTo }) {
  const { loading, data, error, reload } = useResolver('getDashboard', { days });
  const context = useProductContext();

  if (loading && !data) return <Spinner label="Assessing recent changes" />;
  if (error) return <Stack space="space.100"><ErrorNote message={error} /><Button onClick={reload}>Try again</Button></Stack>;

  const { portfolio: p, assessments, truncated, unreadableKeys, policyProblems } = data;
  const siteUrl = context?.siteUrl ?? '';
  const issueUrl = (key) => `${siteUrl}/browse/${key}`;

  const header = (
    <Inline space="space.100" alignBlock="center" spread="space-between">
      <Text color="color.text.subtle">
        Changes updated in the selected window, checked against this project's policy.
      </Text>
      <Inline space="space.100" alignBlock="center">
        <Box><Select inputId="window" options={WINDOWS} value={WINDOWS.find((w) => w.value === days)} onChange={(o) => setDays(o.value)} /></Box>
        <Button appearance="subtle" onClick={reload} isDisabled={loading}>{loading ? 'Checking…' : 'Re-check'}</Button>
      </Inline>
    </Inline>
  );

  if (assessments.length === 0) {
    return (
      <Stack space="space.200">
        {header}
        <Setup goTo={goTo} onChanged={reload} />
        <EmptyState
          header="No changes in this window"
          description="Nothing was updated in this project in the selected period. Pick a longer window, open an issue and use the Change Evidence panel, or look at the sample changes to see what a checked change looks like."
          primaryAction={<Button appearance="primary" onClick={() => goTo(1)}>Look at sample changes</Button>}
        />
      </Stack>
    );
  }

  const controlRows = p.controls.map((c) => ({
    key: c.id,
    cells: [
      { key: 'title', content: <Text>{c.title}</Text> },
      { key: 'rate', content: <Text>{c.passRate === null ? 'n/a' : `${c.passRate}%`}</Text> },
      { key: 'pass', content: <Text>{String(c.pass)}</Text> },
      { key: 'warn', content: <Text>{String(c.warn)}</Text> },
      { key: 'fail', content: <Text>{String(c.fail)}</Text> },
      {
        key: 'keys',
        content: (
          <Inline space="space.075" shouldWrap>
            {c.failingKeys.slice(0, 8).map((k) => <Link key={k} href={issueUrl(k)} openNewTab>{k}</Link>)}
            {c.failingKeys.length > 8 ? <Text size="small">+{c.failingKeys.length - 8}</Text> : null}
          </Inline>
        ),
      },
    ],
  }));

  const changeRows = assessments.map((a) => ({
    key: a.key,
    cells: [
      { key: 'key', content: <Link href={issueUrl(a.key)} openNewTab>{a.key}</Link> },
      { key: 'summary', content: <Text maxLines={1}>{a.summary}</Text> },
      { key: 'verdict', content: <Inline space="space.050"><VerdictLozenge verdict={a.verdict} />{a.emergency ? <Lozenge appearance="moved">Emergency</Lozenge> : null}</Inline> },
      { key: 'score', content: <Text>{a.score === null ? 'n/a' : `${a.score}%`}</Text> },
      { key: 'missing', content: <Text size="small">{a.blocking.length ? a.blocking.join(', ') : a.reviewPoints ? `${a.reviewPoints} point${a.reviewPoints === 1 ? '' : 's'} to review` : ''}</Text> },
    ],
  }));

  return (
    <Stack space="space.200">
      {header}
      <Setup goTo={goTo} onChanged={reload} />
      {p.unauthorised.length > 0 ? (
        <SectionMessage appearance="error" title={`${p.unauthorised.length} change${p.unauthorised.length === 1 ? '' : 's'} went ahead without valid approval beforehand`}>
          <Inline space="space.100" shouldWrap>
            {p.unauthorised.map((k) => <Link key={k} href={issueUrl(k)} openNewTab>{k}</Link>)}
          </Inline>
        </SectionMessage>
      ) : null}
      {truncated || unreadableKeys.length || policyProblems.length ? (
        <SectionMessage appearance="warning" title="This view is incomplete">
          {truncated ? <Text>Only the {assessments.length} most recently updated changes are shown.</Text> : null}
          {unreadableKeys.length ? <Text>Could not read: {unreadableKeys.join(', ')}.</Text> : null}
          {policyProblems.map((m, i) => <Text key={i}>{m}</Text>)}
        </SectionMessage>
      ) : null}

      <Inline space="space.150" shouldWrap>
        <Stat label="Released changes that are audit-ready" value={p.readiness === null ? 'n/a' : `${p.readiness}%`} tone="color.background.information" />
        <Stat label="Audit-ready" value={p.auditReady} tone={p.auditReady ? 'color.background.success' : undefined} />
        <Stat label="Needs review" value={p.needsReview} tone={p.needsReview ? 'color.background.warning' : undefined} />
        <Stat label="With gaps" value={p.withGaps} tone={p.withGaps ? 'color.background.danger' : undefined} />
        <Stat label="Still in progress" value={p.inProgress} />
        <Stat label="Emergency changes" value={p.emergencies} />
      </Inline>

      <Heading size="small">Controls</Heading>
      <DynamicTable
        head={{ cells: [
          { key: 'title', content: 'Control' }, { key: 'rate', content: 'Pass rate' }, { key: 'pass', content: 'Pass' },
          { key: 'warn', content: 'Review' }, { key: 'fail', content: 'Gap' }, { key: 'keys', content: 'Changes with a gap' },
        ] }}
        rows={controlRows}
      />

      <Heading size="small">Changes</Heading>
      <DynamicTable
        head={{ cells: [
          { key: 'key', content: 'Change' }, { key: 'summary', content: 'Summary' }, { key: 'verdict', content: 'Verdict' },
          { key: 'score', content: 'Score' }, { key: 'missing', content: 'Missing or to review' },
        ] }}
        rows={changeRows}
        rowsPerPage={10}
      />
    </Stack>
  );
}

function PolicyTab() {
  const { loading, data, error, reload } = useResolver('getPolicy');
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [saved, setSaved] = useState(false);
  // Bumped to remount the text fields when the draft is thrown away.
  const [formVersion, setFormVersion] = useState(0);

  if (loading && !data) return <Spinner label="Loading policy" />;
  if (error) return <Stack space="space.100"><ErrorNote message={error} /><Button onClick={reload}>Try again</Button></Stack>;

  const { policy, problems, controls, isAdmin, workflow } = data;

  /** Multi-select over names the project really has, plus anything already in the policy. */
  const picker = (id, label, help, available) => {
    const chosen = splitList(d[id]);
    const names = new Map();
    for (const name of [...available, ...chosen]) if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    const options = [...names.values()].map((name) => ({ label: name, value: name.toLowerCase() }));
    const value = options.filter((o) => chosen.some((c) => c.toLowerCase() === o.value));
    return (
      <Stack space="space.050">
        <Label labelFor={id}>{label}</Label>
        <Select
          inputId={id}
          isMulti
          isDisabled={!isAdmin}
          options={options}
          value={value}
          placeholder={available.length ? 'Choose from this project' : 'Nothing to choose from'}
          onChange={(selected) => { setSaved(false); setDraft({ ...d, [id]: (selected ?? []).map((o) => o.label).join(', ') }); }}
        />
        {help ? <Text size="small" color="color.text.subtle">{help}</Text> : null}
      </Stack>
    );
  };
  const d = draft ?? {
    minApprovers: String(policy.minApprovers),
    minReviewers: String(policy.minReviewers),
    approvalStatuses: policy.approvalStatuses.join(', '),
    productionEnvironments: policy.productionEnvironments.join(', '),
    preProductionEnvironments: policy.preProductionEnvironments.join(', '),
    emergencyLabels: policy.emergencyLabels.join(', '),
    rejectionStatuses: policy.rejectionStatuses.join(', '),
    implementationStatuses: policy.implementationStatuses.join(', '),
    preApprovedChangeTypes: policy.preApprovedChangeTypes.join(', '),
    emergencyApprovalWindowHours: String(policy.emergencyApprovalWindowHours),
    changeIssueTypes: policy.changeIssueTypes.join(', '),
    riskFields: policy.riskFields.join(', '),
    rollbackFields: policy.rollbackFields.join(', '),
    reporterIsImplementer: policy.reporterIsImplementer,
    modes: Object.fromEntries(controls.map((c) => [c.id, policy.disabledControls.includes(c.id) ? 'off' : policy.advisoryControls.includes(c.id) ? 'advisory' : 'required'])),
  };
  const edit = (field) => (e) => { setSaved(false); setDraft({ ...d, [field]: e.target.value }); };

  const save = async () => {
    setSaveError(null);
    setSaving(true);
    try {
      await call('savePolicy', {
        policy: {
          minApprovers: Number(d.minApprovers),
          minReviewers: Number(d.minReviewers),
          emergencyApprovalWindowHours: Number(d.emergencyApprovalWindowHours),
          approvalStatuses: splitList(d.approvalStatuses),
          productionEnvironments: splitList(d.productionEnvironments),
          preProductionEnvironments: splitList(d.preProductionEnvironments),
          emergencyLabels: splitList(d.emergencyLabels),
          rejectionStatuses: splitList(d.rejectionStatuses),
          implementationStatuses: splitList(d.implementationStatuses),
          preApprovedChangeTypes: splitList(d.preApprovedChangeTypes),
          changeIssueTypes: splitList(d.changeIssueTypes),
          riskFields: splitList(d.riskFields),
          rollbackFields: splitList(d.rollbackFields),
          reporterIsImplementer: d.reporterIsImplementer,
          advisoryControls: controls.filter((c) => d.modes[c.id] === 'advisory').map((c) => c.id),
          disabledControls: controls.filter((c) => d.modes[c.id] === 'off').map((c) => c.id),
        },
      });
      setSaved(true);
      setDraft(null);
      await reload();
    } catch (e) {
      setSaveError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const MODES = [{ label: 'Required', value: 'required' }, { label: 'Advisory', value: 'advisory' }, { label: 'Off', value: 'off' }];
  const field = (id, label, help) => (
    <Stack space="space.050">
      <Label labelFor={id}>{label}</Label>
      <Textfield key={`${id}-${formVersion}`} id={id} defaultValue={d[id]} onChange={edit(id)} isDisabled={!isAdmin} />
      {help ? <Text size="small" color="color.text.subtle">{help}</Text> : null}
    </Stack>
  );

  return (
    <Stack space="space.200">
      {!isAdmin ? (
        <SectionMessage appearance="information" title="Read-only">
          <Text>Only project administrators can change the policy.</Text>
        </SectionMessage>
      ) : null}
      {problems.length ? (
        <SectionMessage appearance="warning" title="Some stored settings were ignored">
          {problems.map((m, i) => <Text key={i}>{m}</Text>)}
        </SectionMessage>
      ) : null}

      <Heading size="small">Approval</Heading>
      {field('minApprovers', 'Approvers required', 'Distinct people who must approve a change.')}
      {workflow.readable
        ? picker('approvalStatuses', 'Workflow statuses that mean approved', 'Moving an issue into one of these counts as approval by the person who moved it. Jira Service Management approvals always count.', workflow.statuses)
        : field('approvalStatuses', 'Workflow statuses that mean approved', 'Comma-separated. The project workflow could not be read, so type the status names.')}
      {workflow.readable
        ? picker('rejectionStatuses', 'Workflow statuses that mean rejected', 'Moving an issue into one of these voids every approval given before it.', workflow.statuses)
        : field('rejectionStatuses', 'Workflow statuses that mean rejected', 'Comma-separated.')}
      <Inline space="space.100" alignBlock="center">
        <Toggle id="reporter" isChecked={d.reporterIsImplementer} isDisabled={!isAdmin} onChange={() => { setSaved(false); setDraft({ ...d, reporterIsImplementer: !d.reporterIsImplementer }); }} />
        <Label labelFor="reporter">The person who raised a change may not approve it</Label>
      </Inline>

      {field('preApprovedChangeTypes', 'Change types that are pre-approved', 'Values of the "Change type" field that need no approval of their own, such as standard changes. Leave empty to require approval for every change.')}

      <Heading size="small">Implementation</Heading>
      {workflow.readable
        ? picker('implementationStatuses', 'Workflow statuses that mean the change is being carried out', 'When no pipeline reports a deployment, the move into one of these is used as the record of when the change was made and who made it.', workflow.statuses)
        : field('implementationStatuses', 'Workflow statuses that mean the change is being carried out', 'Comma-separated.')}

      <Heading size="small">Code and environments</Heading>
      {field('minReviewers', 'Reviewers required on each pull request', 'Approving reviewers other than the author. 0 turns the check off.')}
      {field('productionEnvironments', 'Production environment names', 'Comma-separated. Used when a deployment does not say what kind of environment it is.')}
      {field('preProductionEnvironments', 'Pre-production environment names')}

      <Heading size="small">Emergency changes</Heading>
      {field('emergencyLabels', 'Labels that mark an emergency change')}
      {field('emergencyApprovalWindowHours', 'Hours allowed for retrospective approval')}

      <Heading size="small">Scope and fields</Heading>
      {workflow.readable
        ? picker('changeIssueTypes', 'Issue types that are changes', 'Leave empty to include every issue type.', workflow.issueTypes)
        : field('changeIssueTypes', 'Issue types that are changes', 'Comma-separated. Leave empty to include every issue type.')}
      {field('riskFields', 'Risk assessment fields', 'Field names or ids, comma-separated. If none of them is filled in, a "Risk" or "Impact" section in the description is used.')}
      {field('rollbackFields', 'Rollback plan fields', 'If none of them is filled in, a "Rollback" or "Backout" section in the description is used.')}

      <Heading size="small">Controls</Heading>
      <Text size="small" color="color.text.subtle">Required controls block the audit-ready verdict. Advisory controls are shown but do not block. Off removes the control.</Text>
      {controls.map((c) => (
        <Inline key={c.id} space="space.150" alignBlock="center" spread="space-between">
          <Stack space="space.0">
            <Text weight="medium">{c.title}</Text>
            <Text size="small" color="color.text.subtle">{c.question}</Text>
          </Stack>
          <Box>
            <Select
              inputId={`mode-${c.id}`}
              options={MODES}
              isDisabled={!isAdmin}
              value={MODES.find((m) => m.value === d.modes[c.id])}
              onChange={(o) => { setSaved(false); setDraft({ ...d, modes: { ...d.modes, [c.id]: o.value } }); }}
            />
          </Box>
        </Inline>
      ))}

      <ErrorNote message={saveError} />
      {saved ? <SectionMessage appearance="success" title="Policy saved"><Text>New checks use these rules straight away.</Text></SectionMessage> : null}
      {isAdmin ? (
        <ButtonGroup>
          <Button appearance="primary" onClick={save} isDisabled={saving || draft === null}>{saving ? 'Saving…' : 'Save policy'}</Button>
          <Button appearance="subtle" onClick={() => { setDraft(null); setFormVersion((v) => v + 1); }} isDisabled={saving || draft === null}>Discard changes</Button>
        </ButtonGroup>
      ) : null}
    </Stack>
  );
}

function PipelineTab() {
  const { loading, data, error, reload } = useResolver('getIngest');
  const [issued, setIssued] = useState(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);

  if (loading && !data) return <Spinner label="Loading" />;
  if (error) return <ErrorNote message={error} />;

  const rotate = async () => {
    setActionError(null);
    setBusy(true);
    try {
      setIssued(await call('rotateIngestToken'));
      await reload();
    } catch (e) {
      setActionError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const example = `curl -X POST '${data.url}' \\
  -H 'Content-Type: application/json' \\
  -H "X-Evidence-Token: $CHANGE_EVIDENCE_TOKEN" \\
  -d '{
    "issueKey": "CHG-123",
    "evidence": {
      "kind": "deployment",
      "id": "release-482",
      "pipeline": "payments-cd",
      "environment": { "name": "production", "type": "production" },
      "state": "successful",
      "url": "https://ci.example.com/runs/482"
    }
  }'`;

  const key = data.projectKey;
  const github = `# .github/workflows/deploy.yml  (after your deploy step)
- name: Record deployment in Jira
  if: always()
  env:
    CHANGE_EVIDENCE_URL: \${{ secrets.CHANGE_EVIDENCE_URL }}
    CHANGE_EVIDENCE_TOKEN: \${{ secrets.CHANGE_EVIDENCE_TOKEN }}
    REF: \${{ github.head_ref || github.ref_name }} \${{ github.event.head_commit.message }}
    STATE: \${{ job.status == 'success' && 'successful' || 'failed' }}
    RUN_URL: \${{ github.server_url }}/\${{ github.repository }}/actions/runs/\${{ github.run_id }}
  run: |
    ISSUE=$(printf '%s' "$REF" | grep -oE '${key}-[0-9]+' | head -1)
    [ -z "$ISSUE" ] && { echo "No ${key} issue key found."; exit 0; }
    curl --fail-with-body -sS -X POST "$CHANGE_EVIDENCE_URL" \\
      -H 'Content-Type: application/json' \\
      -H "X-Evidence-Token: $CHANGE_EVIDENCE_TOKEN" \\
      -d @- <<EOF
    {
      "issueKey": "$ISSUE",
      "evidence": {
        "kind": "deployment",
        "id": "\${{ github.run_id }}",
        "pipeline": "\${{ github.workflow }}",
        "environment": { "name": "production", "type": "production" },
        "state": "$STATE",
        "url": "$RUN_URL"
      }
    }
    EOF`;
  const bitbucket = `# bitbucket-pipelines.yml  (in the production deployment step)
- step:
    name: Deploy to production
    deployment: production
    script:
      - ./deploy.sh
    after-script:
      - REF="$BITBUCKET_BRANCH $(git log -1 --pretty=%B)"
      - ISSUE=$(printf '%s' "$REF" | grep -oE '${key}-[0-9]+' | head -1)
      - STATE=$([ "$BITBUCKET_EXIT_CODE" = "0" ] && echo successful || echo failed)
      - RUN_URL="https://bitbucket.org/$BITBUCKET_REPO_FULL_NAME/pipelines/results/$BITBUCKET_BUILD_NUMBER"
      - |
        [ -n "$ISSUE" ] && curl --fail-with-body -sS -X POST "$CHANGE_EVIDENCE_URL" \\
          -H 'Content-Type: application/json' \\
          -H "X-Evidence-Token: $CHANGE_EVIDENCE_TOKEN" \\
          -d @- <<EOF
        {
          "issueKey": "$ISSUE",
          "evidence": {
            "kind": "deployment",
            "id": "$BITBUCKET_BUILD_NUMBER",
            "pipeline": "$BITBUCKET_REPO_SLUG",
            "environment": { "name": "production", "type": "production" },
            "state": "$STATE",
            "url": "$RUN_URL"
          }
        }
        EOF`;

  return (
    <Stack space="space.200">
      <Text>
        Add one step to your delivery pipeline to record builds, pull requests and deployments against the Jira issue they belong to.
        A pipeline can record that something happened. It cannot record an approval.
      </Text>
      <Heading size="small">Endpoint</Heading>
      <CodeBlock text={data.url} language="text" />
      <Heading size="small">Token</Heading>
      <Text>{data.hasToken ? `A token is active for ${data.projectKey}. Creating a new one stops the old one working immediately.` : `No token for ${data.projectKey} yet. The endpoint rejects every request for this project until one is created.`}</Text>
      <Text size="small" color="color.text.subtle">A token only works for issues in this project.</Text>
      {issued ? (
        <SectionMessage appearance="success" title="Copy this token now. It is not shown again.">
          <CodeBlock text={issued.token} language="text" />
          <Text>Store it as a secret in your CI system, for example CHANGE_EVIDENCE_TOKEN.</Text>
        </SectionMessage>
      ) : null}
      <ErrorNote message={actionError} />
      <Box><Button onClick={rotate} isDisabled={busy}>{busy ? 'Creating…' : data.hasToken ? 'Replace token' : 'Create token'}</Button></Box>
      <Heading size="small">Example step</Heading>
      <Tabs id="pipeline-examples">
        <TabList>
          <Tab>GitHub Actions</Tab>
          <Tab>Bitbucket Pipelines</Tab>
          <Tab>curl</Tab>
        </TabList>
        <TabPanel><Box paddingBlockStart="space.100"><CodeBlock text={github} language="yaml" /></Box></TabPanel>
        <TabPanel><Box paddingBlockStart="space.100"><CodeBlock text={bitbucket} language="yaml" /></Box></TabPanel>
        <TabPanel><Box paddingBlockStart="space.100"><CodeBlock text={example} language="bash" /></Box></TabPanel>
      </Tabs>
      <Text size="small" color="color.text.subtle">
        The examples take the issue key from the branch or commit message, for example a branch named {data.projectKey}-123-raise-limit.
        Store the endpoint as CHANGE_EVIDENCE_URL and the token as CHANGE_EVIDENCE_TOKEN in your CI secrets.
      </Text>
      <Text size="small" color="color.text.subtle">
        Kinds: deployment (environment, state, at), build (pipeline, state, finishedAt), pull-request (status, author, reviewers, mergedAt).
        Sending the same kind and id again updates the entry.
      </Text>
    </Stack>
  );
}

function ReportTab({ days }) {
  const { loading, data, error } = useResolver('listSpaces');
  const [space, setSpace] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [actionError, setActionError] = useState(null);

  if (loading && !data) return <Spinner label="Loading spaces" />;
  if (error) return <ErrorNote message={error} />;
  if (!data.available) {
    return (
      <SectionMessage appearance="information" title="Confluence is not connected">
        <Text>Publishing the report needs Confluence on this site and the app installed there. Everything else works without it.</Text>
      </SectionMessage>
    );
  }
  if (data.spaces.length === 0) {
    return <SectionMessage appearance="information" title="No spaces"><Text>You cannot see any Confluence space to publish into.</Text></SectionMessage>;
  }

  const options = data.spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id }));
  const publish = async () => {
    setActionError(null);
    setResult(null);
    setBusy(true);
    try {
      setResult(await call('publishReport', { spaceId: space.value, days }));
    } catch (e) {
      setActionError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.200">
      <Text>
        Publishes a Confluence page for the last {days} days: summary, results per control, the exceptions list and the full evidence for each change.
        Each publish creates a new page, so earlier reports stay as they were.
      </Text>
      <Label labelFor="space">Space</Label>
      <Box><Select inputId="space" options={options} value={space} onChange={setSpace} placeholder="Choose a space" /></Box>
      <ErrorNote message={actionError} />
      {result ? (
        <SectionMessage appearance="success" title="Report published">
          <Text>{result.changes} change{result.changes === 1 ? '' : 's'} included{result.truncated ? ' (the most recently updated ones)' : ''}.</Text>
          {result.url ? <Link href={result.url} openNewTab>{result.title}</Link> : <Text>{result.title}</Text>}
        </SectionMessage>
      ) : null}
      <Box><Button appearance="primary" onClick={publish} isDisabled={busy || !space}>{busy ? 'Publishing…' : 'Publish report'}</Button></Box>
    </Stack>
  );
}

function Dashboard() {
  const [days, setDays] = useState(30);
  const [tab, setTab] = useState(0);
  return (
    <Stack space="space.200">
      <Tabs id="change-evidence-tabs" selected={tab} onChange={(index) => setTab(index)}>
        <TabList>
          <Tab>Overview</Tab>
          <Tab>Samples</Tab>
          <Tab>Policy</Tab>
          <Tab>Pipeline</Tab>
          <Tab>Report</Tab>
        </TabList>
        <TabPanel><Box paddingBlockStart="space.200"><Overview days={days} setDays={setDays} goTo={setTab} /></Box></TabPanel>
        <TabPanel><Box paddingBlockStart="space.200"><Samples /></Box></TabPanel>
        <TabPanel><Box paddingBlockStart="space.200"><PolicyTab /></Box></TabPanel>
        <TabPanel><Box paddingBlockStart="space.200"><PipelineTab /></Box></TabPanel>
        <TabPanel><Box paddingBlockStart="space.200"><ReportTab days={days} /></Box></TabPanel>
      </Tabs>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Dashboard />
  </React.StrictMode>,
);
