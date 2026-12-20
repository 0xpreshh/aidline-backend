import { pathToFileURL } from 'node:url';

import { loadConfig } from '../config.js';
import { createPool, type Db } from '../db/pool.js';
import { PROOF_USED_BY_RELEASE } from '../lib/proof-usage.js';
import { createStorage, type StorageDriver } from '../storage/index.js';

export interface OrphanProof {
  id: string;
  campaignId: string;
  milestoneIndex: number;
  createdAt: Date;
}

export interface OrphanOptions {
  olderThanDays?: number;
  now?: Date;
}

function cutoffFor(options: OrphanOptions): Date {
  const olderThanDays = options.olderThanDays ?? 7;
  const now = options.now ?? new Date();
  return new Date(now.getTime() - olderThanDays * 24 * 60 * 60 * 1000);
}

/** Proofs older than the cutoff that no release uses. Linked proofs are never listed. */
export async function listOrphanProofs(
  db: Db,
  options: OrphanOptions = {},
): Promise<OrphanProof[]> {
  const { rows } = await db.query<OrphanProof>(
    `SELECT p.id, p.campaign_id AS "campaignId", p.milestone_index AS "milestoneIndex",
            p.created_at AS "createdAt"
     FROM proofs p
     WHERE p.created_at < $1 AND NOT ${PROOF_USED_BY_RELEASE}
     ORDER BY p.created_at ASC, p.id ASC`,
    [cutoffFor(options)],
  );
  return rows;
}

/** Turns a stored key, or a full URL from an older row, into a storage key under `proofs/`. */
function storageKey(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  let key: string | null = value.replace(/^\/+/, '');
  if (/^https?:\/\//i.test(value)) {
    try {
      key = new URL(value).pathname.match(/\/uploads\/(.+)$/)?.[1] ?? null;
    } catch {
      key = null;
    }
  }
  return key && key.startsWith('proofs/') ? key : null;
}

/** Every stored file and thumbnail a proof row points at. */
function storageKeys(files: unknown): string[] {
  if (!Array.isArray(files)) return [];
  const keys = new Set<string>();
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    const f = file as Record<string, unknown>;
    for (const value of [f.url, f.thumbnailUrl]) {
      const key = storageKey(value);
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

/**
 * Deletes the orphan proof rows, then their files. The DELETE repeats the unused check, so a proof
 * linked by a release after the listing is kept. A file that fails to delete is reported and left
 * for the operator; the row is already gone at that point.
 */
export async function deleteOrphanProofs(
  db: Db,
  storage: Pick<StorageDriver, 'delete'>,
  options: OrphanOptions = {},
): Promise<number> {
  const { rows } = await db.query<{ id: string; files: unknown }>(
    `DELETE FROM proofs p
     WHERE p.created_at < $1 AND NOT ${PROOF_USED_BY_RELEASE}
     RETURNING p.id, p.files`,
    [cutoffFor(options)],
  );
  for (const row of rows) {
    for (const key of storageKeys(row.files)) {
      await storage.delete(key).catch((err: unknown) => {
        console.error(`Could not delete ${key} for proof ${row.id}:`, err);
      });
    }
  }
  return rows.length;
}

function argValue(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

async function main() {
  const del = process.argv.includes('--delete');
  const olderThanDays = Number(argValue('--older-than-days') ?? '7');
  if (!Number.isInteger(olderThanDays) || olderThanDays < 0) {
    throw new Error('--older-than-days must be a non-negative integer');
  }

  const config = loadConfig();
  const db = createPool(config.DATABASE_URL);
  try {
    const orphans = await listOrphanProofs(db, { olderThanDays });
    if (orphans.length === 0) {
      console.log('No unused proofs found.');
      return;
    }
    for (const row of orphans) {
      console.log(
        `${row.id}\t${row.campaignId}\t${row.milestoneIndex}\t${row.createdAt.toISOString()}`,
      );
    }
    if (del) {
      const deleted = await deleteOrphanProofs(db, createStorage(config), { olderThanDays });
      console.log(`Deleted ${deleted} unused proof(s) and their files.`);
    } else {
      console.log(
        `Found ${orphans.length} unused proof(s). Re-run with --delete to remove them and their files.`,
      );
    }
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
