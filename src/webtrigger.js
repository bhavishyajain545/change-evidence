/**
 * Web trigger: lets a CI/CD pipeline record a build, pull request or
 * deployment against a Jira issue.
 *
 *   POST <web trigger URL>
 *   X-Evidence-Token: <token created on the project page; valid for that project only>
 *   { "issueKey": "CHG-123", "evidence": { "kind": "deployment", ... } }
 *
 * The URL is public, so the token is checked before anything else is read,
 * the body is size-limited, and the evidence is validated field by field.
 * A pipeline can record that something happened; it can never record an
 * approval, which only comes from Jira itself.
 */

import { createHash } from 'node:crypto';
import { asApp } from './clients.js';
import { validateEvidence, secretsMatch, isIssueKey } from './engine/evidence.js';

const MAX_BODY = 16 * 1024;

function reply(statusCode, body) {
  return { statusCode, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body) };
}

function header(request, name) {
  const headers = request.headers ?? {};
  const found = Object.keys(headers).find((k) => k.toLowerCase() === name);
  const value = found ? headers[found] : undefined;
  return Array.isArray(value) ? value[0] : value;
}

const TOKEN = /^ce_([0-9]{1,20})_[A-Za-z0-9_-]{20,100}$/;
const UNAUTHORISED = { error: 'Missing or invalid X-Evidence-Token.' };

/** Forge entry point. */
export async function ingest(request) {
  return handleIngest(request, asApp());
}

/** The handler itself, with its dependencies passed in so it can be tested. */
export async function handleIngest(request, deps) {
  if (request.method !== 'POST') return reply(405, { error: 'Use POST.' });

  // Authenticate before reading anything else. A malformed token is rejected
  // without touching storage, so unauthenticated traffic costs nothing.
  const presented = header(request, 'x-evidence-token');
  const match = typeof presented === 'string' ? TOKEN.exec(presented) : null;
  if (!match) return reply(401, UNAUTHORISED);
  const projectId = match[1];
  const storedHash = await deps.store.getIngestTokenHash(projectId);
  const presentedHash = createHash('sha256').update(presented).digest('hex');
  // Same response whether no token exists for that project or the token is wrong.
  if (!storedHash || !secretsMatch(presentedHash, storedHash)) return reply(401, UNAUTHORISED);

  if (typeof request.body !== 'string' || Buffer.byteLength(request.body, 'utf8') > MAX_BODY) {
    return reply(413, { error: `Body must be JSON of at most ${MAX_BODY} bytes.` });
  }
  let payload;
  try {
    payload = JSON.parse(request.body);
  } catch {
    return reply(400, { error: 'Body is not valid JSON.' });
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return reply(400, { error: 'Body must be a JSON object.' });

  const issueKey = typeof payload.issueKey === 'string' ? payload.issueKey.trim().toUpperCase() : '';
  if (!isIssueKey(issueKey)) return reply(400, { error: 'issueKey must be a Jira issue key such as CHG-123.' });

  let result;
  try {
    result = validateEvidence(payload.evidence, { source: 'pipeline' });
  } catch (error) {
    return reply(422, { error: 'Evidence was rejected.', problems: ['Evidence could not be read.'] });
  }
  if (!result.ok) return reply(422, { error: 'Evidence was rejected.', problems: result.errors });

  try {
    const response = await deps.jira.request(deps.route`/rest/api/3/issue/${issueKey}?fields=project`);
    const issue = response.ok ? await response.json() : null;
    // A token only writes to its own project. An issue elsewhere gets the
    // same answer as one that does not exist, so the endpoint cannot be used
    // to find out which issues exist in other projects.
    if (!issue || String(issue.fields?.project?.id) !== projectId) {
      if (response.ok || response.status === 404) return reply(404, { error: `Issue ${issueKey} was not found in this token's project.` });
      return reply(502, { error: 'Jira could not be reached to check the issue.' });
    }
    const { replaced } = await deps.store.addEvidence(issue.id, result.item);
    return reply(replaced ? 200 : 201, { issueKey: issue.key, kind: result.item.kind, id: result.item.id, replaced });
  } catch (error) {
    if (error instanceof RangeError) return reply(409, { error: error.message });
    console.error('ingest failed', error);
    return reply(500, { error: 'Evidence could not be stored.' });
  }
}
