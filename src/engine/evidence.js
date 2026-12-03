/**
 * Evidence items recorded against an issue by a CI/CD pipeline (through the
 * web trigger) or by a person (through the issue panel).
 *
 * Input here is untrusted: it arrives over a public URL. Everything is
 * validated, bounded and copied field by field; nothing is passed through.
 */

export const EVIDENCE_KINDS = Object.freeze(['pull-request', 'build', 'deployment']);

const BUILD_STATES = ['successful', 'failed', 'in_progress', 'cancelled', 'unknown'];
const DEPLOY_STATES = ['successful', 'failed', 'in_progress', 'cancelled', 'rolled_back', 'unknown'];
const PR_STATES = ['OPEN', 'MERGED', 'DECLINED'];
const ENV_TYPES = ['production', 'staging', 'testing', 'development', 'unmapped'];

export const MAX_EVIDENCE_PER_ISSUE = 200;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,19}-[1-9][0-9]{0,8}$/;

export function isIssueKey(value) {
  return typeof value === 'string' && ISSUE_KEY.test(value);
}

function text(value, max, { required = false, name } = {}, errors) {
  if (value === undefined || value === null || value === '') {
    if (required) errors.push(`${name} is required.`);
    return null;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    errors.push(`${name} must be text.`);
    return null;
  }
  const s = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (s.length > max) {
    errors.push(`${name} must be at most ${max} characters.`);
    return null;
  }
  if (required && s === '') errors.push(`${name} is required.`);
  return s || null;
}

function httpUrl(value, name, errors) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 2000) {
    errors.push(`${name} must be a URL of at most 2000 characters.`);
    return null;
  }
  try {
    const url = new URL(value);
    // Only web links: a javascript: or data: URL would be rendered as a link.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('scheme');
    return url.toString();
  } catch {
    errors.push(`${name} must be an http(s) URL.`);
    return null;
  }
}

function timestamp(value, name, errors, now) {
  if (value === undefined || value === null || value === '') return new Date(now).toISOString();
  // Strict ISO-8601 with a zone: lenient parsing turns "1" into the year 2001.
  const iso = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/.test(value.trim());
  const t = iso ? Date.parse(value.trim()) : NaN;
  if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1)) {
    errors.push(`${name} must be an ISO-8601 date-time with a time zone, for example 2026-12-01T14:30:00Z.`);
    return null;
  }
  // A timestamp far in the future would let a pipeline pre-date nothing but
  // post-date everything; reject anything beyond clock-skew tolerance.
  if (t > now + 10 * 60 * 1000) {
    errors.push(`${name} is in the future.`);
    return null;
  }
  return new Date(t).toISOString();
}

function oneOf(value, allowed, name, errors, fallback) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    errors.push(`${name} is required (one of: ${allowed.join(', ')}).`);
    return null;
  }
  const match = allowed.find((a) => a.toLowerCase() === String(value).toLowerCase());
  if (!match) {
    errors.push(`${name} must be one of: ${allowed.join(', ')}.`);
    return null;
  }
  return match;
}

function personOf(value, name, errors) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string') {
    const n = text(value, 120, { name }, errors);
    return n ? { id: null, name: n } : null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${name} must be a name or an object with id and name.`);
    return null;
  }
  const id = text(value.id ?? value.accountId, 128, { name: `${name}.id` }, errors);
  const n = text(value.name ?? value.displayName, 120, { name: `${name}.name` }, errors);
  return id || n ? { id, name: n } : null;
}

/**
 * Validate one evidence item.
 * @param {unknown} input
 * @param {{now?: number, recordedBy?: {id?: string, name?: string}, source?: string}} [meta]
 * @returns {{ok: true, item: object} | {ok: false, errors: string[]}}
 */
export function validateEvidence(input, meta = {}) {
  const now = meta.now ?? Date.now();
  const errors = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: ['Evidence must be a JSON object.'] };
  }
  const kind = oneOf(input.kind, EVIDENCE_KINDS, 'kind', errors);
  const id = text(input.id, 200, { required: true, name: 'id' }, errors);
  let item = null;

  if (kind === 'pull-request') {
    const reviewers = [];
    if (input.reviewers !== undefined && !Array.isArray(input.reviewers)) {
      errors.push('reviewers must be a list.');
    } else {
      for (const [i, r] of (input.reviewers ?? []).slice(0, 50).entries()) {
        const who = personOf(typeof r === 'object' && r !== null ? r : { name: r }, `reviewers[${i}]`, errors);
        if (who) reviewers.push({ ...who, approved: typeof r === 'object' && r !== null ? r.approved === true : false });
      }
    }
    const status = oneOf(input.status, PR_STATES, 'status', errors);
    item = {
      kind,
      id,
      title: text(input.title, 300, { name: 'title' }, errors),
      url: httpUrl(input.url, 'url', errors),
      status,
      repository: text(input.repository, 200, { name: 'repository' }, errors),
      author: personOf(input.author, 'author', errors),
      reviewers,
      mergedAt: status === 'MERGED' ? timestamp(input.mergedAt, 'mergedAt', errors, now) : null,
    };
    if (!item.author) errors.push('author is required for a pull request.');
  } else if (kind === 'build') {
    item = {
      kind,
      id,
      pipeline: text(input.pipeline, 200, { required: true, name: 'pipeline' }, errors),
      name: text(input.name, 300, { name: 'name' }, errors),
      state: oneOf(input.state, BUILD_STATES, 'state', errors),
      url: httpUrl(input.url, 'url', errors),
      finishedAt: timestamp(input.finishedAt, 'finishedAt', errors, now),
    };
  } else if (kind === 'deployment') {
    const env = typeof input.environment === 'string' ? { name: input.environment } : input.environment;
    if (typeof env !== 'object' || env === null || Array.isArray(env)) {
      errors.push('environment is required (a name, or an object with name and type).');
    }
    item = {
      kind,
      id,
      pipeline: text(input.pipeline, 200, { name: 'pipeline' }, errors),
      environment: {
        name: text(env?.name, 100, { required: true, name: 'environment.name' }, errors),
        type: oneOf(env?.type, ENV_TYPES, 'environment.type', errors, 'unmapped'),
      },
      state: oneOf(input.state, DEPLOY_STATES, 'state', errors),
      url: httpUrl(input.url, 'url', errors),
      at: timestamp(input.at, 'at', errors, now),
    };
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    item: {
      ...item,
      source: meta.source ?? 'manual',
      recordedBy: meta.recordedBy ?? null,
      recordedAt: new Date(now).toISOString(),
    },
  };
}

/** Identity of an evidence item. The source is part of it, so a hand entry can never replace what a pipeline reported. */
export function evidenceIdentity(item) {
  return `${item.source ?? 'manual'}|${item.kind}|${item.id}`;
}

/**
 * Add or replace an item in an issue's evidence list. Items are keyed by
 * source + kind + id, so a pipeline can re-send a deployment as its state
 * changes without touching anyone else's entries.
 * @returns {{list: object[], replaced: boolean}}
 */
export function upsertEvidence(list, item) {
  const existing = Array.isArray(list) ? list : [];
  const index = existing.findIndex((e) => evidenceIdentity(e) === evidenceIdentity(item));
  if (index >= 0) {
    const next = [...existing];
    next[index] = item;
    return { list: next, replaced: true };
  }
  if (existing.length >= MAX_EVIDENCE_PER_ISSUE) {
    throw new RangeError(`An issue can hold at most ${MAX_EVIDENCE_PER_ISSUE} evidence items.`);
  }
  return { list: [...existing, item], replaced: false };
}

/** Compare two secrets without leaking where they differ through timing. */
export function secretsMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) return false;
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
