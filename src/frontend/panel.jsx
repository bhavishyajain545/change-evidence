import React, { useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, Heading, Inline, Label, Link, Lozenge, ProgressBar, SectionMessage, Select, Spinner, Stack, Text, Textfield,
} from '@forge/react';
import { ErrorNote, Findings, Timeline, VerdictLozenge, call, formatWhen, useResolver } from './shared.jsx';

const KINDS = [
  { label: 'Deployment', value: 'deployment' },
  { label: 'Build or test run', value: 'build' },
  { label: 'Pull request', value: 'pull-request' },
];
const STATES = {
  deployment: [{ label: 'Successful', value: 'successful' }, { label: 'Failed', value: 'failed' }, { label: 'Rolled back', value: 'rolled_back' }],
  build: [{ label: 'Passed', value: 'successful' }, { label: 'Failed', value: 'failed' }],
  'pull-request': [{ label: 'Merged', value: 'MERGED' }, { label: 'Open', value: 'OPEN' }, { label: 'Declined', value: 'DECLINED' }],
};
const ENV_TYPES = [
  { label: 'Production', value: 'production' },
  { label: 'Staging', value: 'staging' },
  { label: 'Testing', value: 'testing' },
  { label: 'Development', value: 'development' },
];

function RecordEvidence({ onRecorded, onCancel }) {
  const [kind, setKind] = useState(KINDS[0]);
  const [state, setState] = useState(STATES.deployment[0]);
  const [envType, setEnvType] = useState(ENV_TYPES[0]);
  const [form, setForm] = useState({ id: '', url: '', name: '', when: '', author: '', reviewer: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const chooseKind = (option) => {
    setKind(option);
    setState(STATES[option.value][0]);
  };

  const submit = async () => {
    setError(null);
    const when = form.when.trim() ? form.when.trim() : undefined;
    const base = { kind: kind.value, id: form.id.trim(), url: form.url.trim() || undefined };
    let evidence;
    if (kind.value === 'deployment') {
      evidence = { ...base, pipeline: form.name.trim() || undefined, state: state.value, at: when, environment: { name: envType.label.toLowerCase(), type: envType.value } };
    } else if (kind.value === 'build') {
      evidence = { ...base, pipeline: form.name.trim() || 'manual', name: form.name.trim() || undefined, state: state.value, finishedAt: when };
    } else {
      evidence = {
        ...base,
        title: form.name.trim() || undefined,
        status: state.value,
        mergedAt: when,
        author: form.author.trim(),
        reviewers: form.reviewer.trim() ? [{ name: form.reviewer.trim(), approved: true }] : [],
      };
    }
    setSaving(true);
    try {
      onRecorded(await call('recordEvidence', { evidence }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box padding="space.150" backgroundColor="color.background.neutral">
      <Stack space="space.100">
        <Heading size="xsmall">Record evidence</Heading>
        <Text size="small" color="color.text.subtle">
          For changes whose pipeline does not report here yet. Your name and the time are stored with the entry, and it is shown as recorded by hand, which counts as a statement to review rather than proof. Approvals cannot be recorded here; they come from Jira.
        </Text>
        <Inline space="space.100" shouldWrap>
          <Box><Label labelFor="kind">Type</Label><Select inputId="kind" options={KINDS} value={kind} onChange={chooseKind} /></Box>
          <Box><Label labelFor="state">Result</Label><Select inputId="state" options={STATES[kind.value]} value={state} onChange={setState} /></Box>
          {kind.value === 'deployment' ? (
            <Box><Label labelFor="env">Environment</Label><Select inputId="env" options={ENV_TYPES} value={envType} onChange={setEnvType} /></Box>
          ) : null}
        </Inline>
        <Label labelFor="id">Reference (run number, release id or pull request number)</Label>
        <Textfield id="id" onChange={set('id')} isRequired />
        <Label labelFor="name">{kind.value === 'pull-request' ? 'Title' : 'Pipeline or tool'}</Label>
        <Textfield id="name" onChange={set('name')} />
        {kind.value === 'pull-request' ? (
          <>
            <Label labelFor="author">Author</Label>
            <Textfield id="author" onChange={set('author')} isRequired />
            <Label labelFor="reviewer">Approving reviewer</Label>
            <Textfield id="reviewer" onChange={set('reviewer')} />
          </>
        ) : null}
        <Label labelFor="url">Link</Label>
        <Textfield id="url" onChange={set('url')} placeholder="https://" />
        <Label labelFor="when">When it happened (leave empty for now)</Label>
        <Textfield id="when" onChange={set('when')} placeholder="2026-12-01T14:30:00+05:30" />
        <ErrorNote message={error} />
        <ButtonGroup>
          <Button appearance="primary" onClick={submit} isDisabled={saving || !form.id.trim()}>{saving ? 'Saving…' : 'Record'}</Button>
          <Button appearance="subtle" onClick={onCancel} isDisabled={saving}>Cancel</Button>
        </ButtonGroup>
      </Stack>
    </Box>
  );
}

const KIND_LABEL = { deployment: 'Deployment', build: 'Build or test run', 'pull-request': 'Pull request' };

/** Everything recorded against the issue, with where it came from. Hand entries can be removed. */
function Recorded({ items, canEdit, onChanged }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  if (!items.length) return null;

  const remove = async (item) => {
    setError(null);
    setBusy(`${item.kind}|${item.id}`);
    try {
      onChanged(await call('removeEvidence', { kind: item.kind, id: item.id }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Stack space="space.100">
      <Heading size="xsmall">Recorded evidence</Heading>
      <ErrorNote message={error} />
      {items.map((item) => {
        const manual = item.source === 'manual';
        const key = `${item.source}|${item.kind}|${item.id}`;
        return (
          <Inline key={key} space="space.100" alignBlock="center" spread="space-between">
            <Stack space="space.0">
              <Text>
                {KIND_LABEL[item.kind] ?? item.kind}: {item.url ? <Link href={item.url} openNewTab>{item.label}</Link> : item.label}
                {item.environment ? ` · ${item.environment}` : ''}
                {item.result ? ` · ${item.result}` : ''}
                {item.at ? ` · ${formatWhen(item.at)}` : ''}
              </Text>
              <Text size="small" color="color.text.subtle">
                {manual ? `Recorded by hand${item.recordedBy ? ` by ${item.recordedBy}` : ''}` : 'Reported by pipeline'}
                {item.recordedAt ? ` on ${formatWhen(item.recordedAt)}` : ''}
              </Text>
            </Stack>
            {manual && canEdit ? (
              <Button appearance="subtle" onClick={() => remove(item)} isDisabled={busy !== null}>
                {busy === `${item.kind}|${item.id}` ? 'Removing…' : 'Remove'}
              </Button>
            ) : null}
          </Inline>
        );
      })}
    </Stack>
  );
}

function Panel() {
  const { loading, data, error, reload, setData } = useResolver('getAssessment');
  const [adding, setAdding] = useState(false);

  if (loading && !data) return <Spinner label="Checking evidence" />;
  if (error) {
    return (
      <Stack space="space.100">
        <ErrorNote message={error} />
        <Button onClick={reload}>Try again</Button>
      </Stack>
    );
  }

  const { assessment, canEdit, recorded, graph } = data;
  const notes = [...assessment.policyProblems];
  if (assessment.disabledControls.length) notes.push(`Switched off by this project's policy and not checked: ${assessment.disabledControls.join(', ')}.`);

  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center" spread="space-between">
        <Inline space="space.100" alignBlock="center">
          <VerdictLozenge verdict={assessment.verdict} />
          {assessment.emergency ? <Lozenge appearance="moved">Emergency change</Lozenge> : null}
        </Inline>
        <ButtonGroup>
          {canEdit ? <Button appearance="subtle" onClick={() => setAdding((v) => !v)}>Record evidence</Button> : null}
          <Button appearance="subtle" onClick={reload} isDisabled={loading}>{loading ? 'Checking…' : 'Re-check'}</Button>
        </ButtonGroup>
      </Inline>
      <Text weight="medium">{assessment.headline}</Text>

      {assessment.score !== null ? (
        <Stack space="space.050">
          <ProgressBar value={assessment.score / 100} ariaLabel={`Evidence score ${assessment.score} percent`} appearance={assessment.verdict === 'audit-ready' ? 'success' : 'default'} />
          <Text size="small" color="color.text.subtle">
            Evidence score {assessment.score}% · {assessment.counts.pass} pass · {assessment.counts.fail} gap · {assessment.counts.warn} to review · {assessment.counts.na} not applicable
          </Text>
        </Stack>
      ) : null}

      {assessment.reviewPoints.length ? (
        <SectionMessage appearance="warning" title="For a person to review before this is relied on">
          {assessment.reviewPoints.map((n, i) => <Text key={i}>{n}</Text>)}
        </SectionMessage>
      ) : null}
      {notes.length ? (
        <SectionMessage appearance="information" title="About this check">
          {notes.map((n, i) => <Text key={i}>{n}</Text>)}
        </SectionMessage>
      ) : null}

      {adding ? (
        <RecordEvidence
          onCancel={() => setAdding(false)}
          onRecorded={(next) => {
            setData(next);
            setAdding(false);
          }}
        />
      ) : null}

      <Timeline events={assessment.timeline} />

      <Findings findings={assessment.findings} />

      <Recorded items={recorded} canEdit={canEdit} onChanged={setData} />

      <Text size="small" color="color.text.subtlest">
        Checked {formatWhen(assessment.evaluatedAt)} against this project's change policy.
        {graph?.read
          ? ` Teamwork Graph: ${graph.pullRequests} linked pull request${graph.pullRequests === 1 ? '' : 's'}, ${graph.deployments} deployment${graph.deployments === 1 ? '' : 's'} from connected dev tools.`
          : ''}
      </Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
