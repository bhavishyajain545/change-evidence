import test from 'node:test';
import assert from 'node:assert/strict';

import { sampleChanges } from '../src/engine/samples.js';
import { evaluateChange } from '../src/engine/evaluate.js';
import { buildTimeline } from '../src/engine/timeline.js';
import { resolvePolicy } from '../src/engine/policy.js';
import { closure } from '../src/engine/controls.js';
import { cleanChange } from './fixtures.js';

const { policy } = resolvePolicy(null);
const sample = (id) => evaluateChange(sampleChanges().find((s) => s.id === id).record);
const flags = (a) => a.timeline.filter((e) => e.flag);

test('every assessment carries a timeline in time order', () => {
  for (const s of sampleChanges()) {
    const { timeline } = evaluateChange(s.record);
    assert.ok(timeline.length >= 1, s.id);
    const times = timeline.map((e) => e.at ?? Infinity);
    assert.deepEqual(times, [...times].sort((a, b) => a - b), s.id);
  }
});

test('a clean change has no flagged step', () => {
  assert.deepEqual(flags(sample('clean')), []);
  assert.deepEqual(buildTimeline(cleanChange(), policy).filter((e) => e.flag), []);
});

test('a change released before approval flags the production step', () => {
  const flagged = flags(sample('unauthorised'));
  assert.ok(flagged.some((e) => e.kind === 'production' && /approval/i.test(e.flag)));
});

test('an approval by the implementer is flagged, and the release counts as unapproved', () => {
  const flagged = flags(sample('self-approved'));
  assert.ok(flagged.some((e) => e.kind === 'approval'));
  assert.ok(flagged.some((e) => e.kind === 'production' && e.flag === 'No independent approval on record'));
});

test('an emergency change approved afterwards says so on the production step', () => {
  assert.ok(flags(sample('emergency')).some((e) => e.kind === 'production' && /emergency/i.test(e.flag)));
});

test('the timeline agrees with the approved-before-deployment control', () => {
  for (const s of sampleChanges()) {
    const a = evaluateChange(s.record);
    const control = a.findings.find((f) => f.id === 'authorized-deploy');
    const flagged = a.timeline.some((e) => e.kind === 'production' && e.flag);
    if (control?.status === 'pass') assert.equal(flagged, false, s.id);
    if (control?.status === 'fail') assert.equal(flagged, true, s.id);
  }
});

test('a workflow implementation is not described as a deployment', () => {
  const record = cleanChange({
    deployments: [],
    status: { name: 'Implementing', category: 'indeterminate' },
    resolution: null,
    transitions: [...(cleanChange().transitions ?? []), { at: '2026-01-05T10:00:00Z', by: { id: 'acc-bob', name: 'Bob Builder' }, from: 'Awaiting implementation', to: 'Implementing' }],
  });
  const result = closure(record, policy, { now: Date.parse('2026-02-01T00:00:00Z') });
  assert.equal(result.status, 'warn');
  assert.match(result.summary, /^Implementation started/);
  assert.doesNotMatch(result.summary, /Deployed/);
});
