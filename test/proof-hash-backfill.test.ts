import { createHash } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../src/db/pool.js';
import { backfillProofHashes } from '../src/indexer/proof-hash-backfill.js';
import type { StorageDriver } from '../src/storage/index.js';
import { resetDb, seedCampaign, setupApp } from './helpers.js';

const { app, db } = (await setupApp()) as { app: FastifyInstance; db: Db };

beforeEach(() => resetDb(db));
afterAll(async () => {
  await app.close();
  await db.end();
});

/** Storage that holds only the given keys. */
function storageWith(objects: Record<string, Buffer>): StorageDriver {
  return {
    name: 'local',
    put: async () => {},
    get: async (key) =>
      key in objects ? { body: objects[key]!, contentType: 'application/pdf' } : null,
    delete: async () => {},
  };
}

describe('backfillProofHashes', () => {
  it('hashes stored files, reports missing ones and never recomputes existing hashes', async () => {
    await seedCampaign(db);
    const id = '0f8fad5b-d9cb-469f-a165-000000000001';
    const pdf = Buffer.from('%PDF-1.4 evidence bytes');
    const entry = (n: number) => ({
      name: `${n}.pdf`,
      type: 'application/pdf',
      size: 1,
      url: `proofs/${id}/${n}.pdf`,
      thumbnailUrl: `proofs/${id}/${n}.pdf`,
    });
    await db.query(
      `INSERT INTO proofs (id, campaign_id, milestone_index, note, files)
       VALUES ($1, 0, 0, 'a note long enough', $2)`,
      [id, JSON.stringify([entry(0), entry(1)])],
    );
    const storage = storageWith({ [`proofs/${id}/0.pdf`]: pdf });

    expect(await backfillProofHashes(db, storage)).toEqual({ hashed: 1, missing: 1 });

    const { rows } = await db.query<{ files: Record<string, unknown>[] }>(
      'SELECT files FROM proofs WHERE id = $1',
      [id],
    );
    expect(rows[0]!.files[0]!.sha256).toBe(createHash('sha256').update(pdf).digest('hex'));
    expect(rows[0]!.files[1]!.sha256).toBeUndefined();

    // A second run finds nothing new to hash.
    expect(await backfillProofHashes(db, storage)).toEqual({ hashed: 0, missing: 1 });
  });

  it('returns the hash on GET /proofs/:id once it is recorded', async () => {
    await seedCampaign(db);
    const id = '0f8fad5b-d9cb-469f-a165-000000000002';
    const sha256 = 'a'.repeat(64);
    await db.query(
      `INSERT INTO proofs (id, campaign_id, milestone_index, note, files)
       VALUES ($1, 0, 0, 'a note long enough', $2)`,
      [
        id,
        JSON.stringify([
          {
            name: 'doc.pdf',
            type: 'application/pdf',
            size: 3,
            url: `proofs/${id}/0.pdf`,
            thumbnailUrl: `proofs/${id}/0.pdf`,
            sha256,
          },
        ]),
      ],
    );
    const res = await app.inject({ url: `/proofs/${id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().files[0].sha256).toBe(sha256);
  });
});
