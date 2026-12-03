/**
 * App storage (Forge KVS). Keys:
 *   policy:<projectId>             stored policy for a project
 *   ev:<issueId>:<identity hash>   one evidence item
 *   ingest:<projectId> (secret)    hash of the token pipelines for that project send
 *
 * Evidence is one key per item, not one list per issue, so two pipeline
 * steps reporting at the same moment cannot overwrite each other and no
 * value approaches the KVS size limit.
 */

import { kvs, WhereConditions } from '@forge/kvs';
import { createHash } from 'node:crypto';
import { evidenceIdentity, MAX_EVIDENCE_PER_ISSUE } from '../engine/evidence.js';

const policyKey = (projectId) => `policy:${projectId}`;
const evidencePrefix = (issueId) => `ev:${issueId}:`;
const evidenceKey = (issueId, item) =>
  `${evidencePrefix(issueId)}${createHash('sha256').update(evidenceIdentity(item)).digest('hex').slice(0, 40)}`;
const tokenKey = (projectId) => `ingest:${projectId}`;

function assertId(id, what) {
  if (!/^[0-9]{1,20}$/.test(String(id ?? ''))) throw new Error(`Invalid ${what} id.`);
}

async function listEvidence(issueId) {
  const items = [];
  let cursor;
  // Bounded: an issue holds at most MAX_EVIDENCE_PER_ISSUE items.
  for (let page = 0; page < 10; page += 1) {
    let query = kvs.query().where('key', WhereConditions.beginsWith(evidencePrefix(issueId))).limit(100);
    if (cursor) query = query.cursor(cursor);
    const { results, nextCursor } = await query.getMany();
    for (const result of results) if (result.value && typeof result.value === 'object') items.push(result.value);
    if (!nextCursor || results.length === 0) break;
    cursor = nextCursor;
  }
  return items;
}

export const store = {
  async getPolicy(projectId) {
    assertId(projectId, 'project');
    return (await kvs.get(policyKey(projectId))) ?? null;
  },

  async setPolicy(projectId, policy) {
    assertId(projectId, 'project');
    await kvs.set(policyKey(projectId), policy);
  },

  async getEvidence(issueId) {
    assertId(issueId, 'issue');
    return listEvidence(issueId);
  },

  /** @returns {Promise<{replaced: boolean}>} */
  async addEvidence(issueId, item) {
    assertId(issueId, 'issue');
    const key = evidenceKey(issueId, item);
    const existing = await kvs.get(key);
    if (existing === undefined) {
      const count = (await listEvidence(issueId)).length;
      if (count >= MAX_EVIDENCE_PER_ISSUE) throw new RangeError(`An issue can hold at most ${MAX_EVIDENCE_PER_ISSUE} evidence items.`);
    }
    await kvs.set(key, item);
    return { replaced: existing !== undefined };
  },

  /** Removes a hand-recorded item. Pipeline evidence has a different identity and cannot be reached from here. */
  async removeManualEvidence(issueId, kind, id) {
    assertId(issueId, 'issue');
    const key = evidenceKey(issueId, { source: 'manual', kind, id });
    if ((await kvs.get(key)) === undefined) return false;
    await kvs.delete(key);
    return true;
  },

  async getIngestTokenHash(projectId) {
    assertId(projectId, 'project');
    return (await kvs.getSecret(tokenKey(projectId))) ?? null;
  },

  async setIngestTokenHash(projectId, hash) {
    assertId(projectId, 'project');
    await kvs.setSecret(tokenKey(projectId), hash);
  },
};
