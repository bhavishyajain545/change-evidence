import React, { useCallback, useEffect, useState } from 'react';
import { Box, Button, Heading, Inline, Link, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

export const STATUS = {
  pass: { label: 'Pass', appearance: 'success' },
  fail: { label: 'Gap', appearance: 'removed' },
  warn: { label: 'Review', appearance: 'moved' },
  na: { label: 'N/A', appearance: 'default' },
};

export const VERDICT = {
  'audit-ready': { label: 'Audit-ready', appearance: 'success' },
  'needs-review': { label: 'Needs review', appearance: 'moved' },
  gaps: { label: 'Gaps', appearance: 'removed' },
  'in-progress': { label: 'In progress', appearance: 'inprogress' },
  'no-change': { label: 'No change made', appearance: 'default' },
};

export function StatusLozenge({ status }) {
  const s = STATUS[status] ?? STATUS.na;
  return <Lozenge appearance={s.appearance}>{s.label}</Lozenge>;
}

export function VerdictLozenge({ verdict }) {
  const v = VERDICT[verdict] ?? VERDICT['in-progress'];
  return <Lozenge appearance={v.appearance} isBold>{v.label}</Lozenge>;
}

/** Call a resolver that answers { ok, data } | { ok, error }. Throws the user-facing message. */
export async function call(name, payload) {
  let result;
  try {
    result = await invoke(name, payload);
  } catch (error) {
    throw new Error('The app could not be reached. Check your connection and try again.');
  }
  if (!result || result.ok !== true) throw new Error(result?.error ?? 'Something went wrong.');
  return result.data;
}

/** Load data from a resolver, with loading / error state and a reload function. */
export function useResolver(name, payload) {
  const key = JSON.stringify(payload ?? null);
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await call(name, payload);
      setState({ loading: false, data, error: null });
    } catch (error) {
      setState({ loading: false, data: null, error: error.message });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, key]);
  useEffect(() => {
    load();
  }, [load]);
  return { ...state, reload: load, setData: (data) => setState({ loading: false, data, error: null }) };
}

export function ErrorNote({ message }) {
  if (!message) return null;
  return (
    <SectionMessage appearance="error" title="That did not work">
      <Text>{message}</Text>
    </SectionMessage>
  );
}

export function formatWhen(ms) {
  if (ms === null || ms === undefined) return '';
  const t = typeof ms === 'number' ? ms : Date.parse(ms);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** "a, b , c" -> ['a', 'b', 'c'] */
export function splitList(text) {
  return String(text ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const TONE = {
  fail: 'color.background.danger',
  warn: 'color.background.warning',
  pass: 'color.background.success',
  na: 'color.background.neutral',
};

function Evidence({ items }) {
  if (!items.length) return null;
  const shown = items.slice(0, 4);
  return (
    <Stack space="space.050">
      {shown.map((e, i) => (
        <Text key={i} size="small" color="color.text.subtle">
          {e.url ? <Link href={e.url} openNewTab>{e.label}</Link> : e.label}
          {e.detail ? ` · ${e.detail}` : ''}
          {e.at ? ` · ${formatWhen(e.at)}` : ''}
        </Text>
      ))}
      {items.length > shown.length ? (
        <Text size="small" color="color.text.subtlest">and {items.length - shown.length} more, listed in the published report</Text>
      ) : null}
    </Stack>
  );
}

function Control({ finding }) {
  return (
    <Box padding="space.150" backgroundColor={TONE[finding.status] ?? TONE.na}>
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="center">
          <StatusLozenge status={finding.status} />
          <Text weight="bold">{finding.title}</Text>
          {finding.advisory ? <Text size="small" color="color.text.subtlest">advisory</Text> : null}
        </Inline>
        <Text>{finding.summary}</Text>
        {finding.gap ? <Text size="small" weight="medium">To close: {finding.gap}</Text> : null}
        <Evidence items={finding.evidence} />
      </Stack>
    </Box>
  );
}

const GROUPS = [
  { status: 'fail', title: 'Gaps' },
  { status: 'warn', title: 'To review' },
  { status: 'pass', title: 'Evidence in place' },
];

/** Controls for one change, problems first. Used by the issue panel and the sample tour. */
export function Findings({ findings }) {
  const [showNa, setShowNa] = useState(false);
  const na = findings.filter((f) => f.status === 'na');
  return (
    <Stack space="space.200">
      {GROUPS.map((group) => {
        const items = findings.filter((f) => f.status === group.status);
        if (!items.length) return null;
        return (
          <Stack key={group.status} space="space.100">
            <Heading size="xsmall">{group.title} ({items.length})</Heading>
            {items.map((f) => <Control key={f.id} finding={f} />)}
          </Stack>
        );
      })}
      {na.length ? (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading size="xsmall">Not applicable ({na.length})</Heading>
            <Button appearance="subtle" spacing="compact" onClick={() => setShowNa((v) => !v)}>{showNa ? 'Hide' : 'Show'}</Button>
          </Inline>
          {showNa ? na.map((f) => <Control key={f.id} finding={f} />) : (
            <Text size="small" color="color.text.subtle">{na.map((f) => f.title).join(' · ')}</Text>
          )}
        </Stack>
      ) : null}
    </Stack>
  );
}

const STEP = {
  raised: { label: 'Raised', appearance: 'default' },
  approval: { label: 'Approval', appearance: 'success' },
  decline: { label: 'Declined', appearance: 'removed' },
  'pull-request': { label: 'Code', appearance: 'new' },
  build: { label: 'Test', appearance: 'new' },
  deployment: { label: 'Deploy', appearance: 'inprogress' },
  production: { label: 'Production', appearance: 'inprogress' },
  closed: { label: 'Closed', appearance: 'default' },
};

/**
 * What happened to the change, in order. A step that is out of order, or was
 * done by the wrong person, is highlighted: that is the audit finding, visible
 * without reading a single control.
 */
export function Timeline({ events }) {
  if (!events?.length) return null;
  return (
    <Stack space="space.100">
      <Heading size="xsmall">What happened, in order</Heading>
      <Stack space="space.050">
        {events.map((event, i) => {
          const step = STEP[event.kind] ?? STEP.raised;
          return (
            <Box key={i} padding="space.100" backgroundColor={event.flag ? 'color.background.danger' : 'color.background.neutral'}>
              <Stack space="space.025">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={step.appearance}>{step.label}</Lozenge>
                  <Text weight="medium">
                    {event.url ? <Link href={event.url} openNewTab>{event.title}</Link> : event.title}
                    {event.who ? ` · ${event.who}` : ''}
                  </Text>
                </Inline>
                {/* A lozenge cuts long text short, and this is the line that must be read in full. */}
                {event.flag ? <Text size="small" weight="bold" color="color.text.danger">{event.flag}</Text> : null}
                <Text size="small" color="color.text.subtle">
                  {event.at ? formatWhen(event.at) : 'No time recorded'}
                  {event.source ? ` · ${event.source}` : ''}
                </Text>
              </Stack>
            </Box>
          );
        })}
      </Stack>
    </Stack>
  );
}
