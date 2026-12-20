import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../src/db/pool.js';
import { deleteOrphanProofs, listOrphanProofs } from '../src/indexer/proofs-orphans.js';
import { resetDb, seedCampaign, setupApp } from './helpers.js';

const { app, db } = (await setupApp()) as { app: FastifyInstance; db: Db };

afterAll(async () => {
  await app.close();
  await db.end();
});

beforeEach(async () => {
  await resetDb(db);
  await seedCampaign(db);
});

const UNUSED_OLD = '00000000-0000-0000-0000-0000000000a1';
const LINKED_OLD = '00000000-0000-0000-0000-0000000000b2';
const URI_ONLY_OLD = '00000000-0000-0000-0000-0000000000c3';
const UNUSED_RECENT = '00000000-0000-0000-0000-0000000000d4';

async function seedProofs() {
  await db.query(
    `INSERT INTO proofs (id, campaign_id, milestone_index, note, files, created_at)
     VALUES
     ($1, 0, 0, 'Never used', $2, now() - interval '10 days'),
     ($3, 0, 0, 'Linked by id', '[]', now() - interval '10 days'),
     ($4, 0, 1, 'Linked by uri only', '[]', now() - interval '10 days'),
     ($5, 0, 1, 'Too recent to delete', '[]', now() - interval '1 day')`,
    [
      UNUSED_OLD,
      JSON.stringify([
        {
          name: 'a.png',
          type: 'image/png',
          size: 3,
          url: `proofs/${UNUSED_OLD}/0.png`,
          thumbnailUrl: `proofs/${UNUSED_OLD}/0.thumb.png`,
        },
        {
          name: 'b.pdf',
          type: 'application/pdf',
          size: 3,
          url: `http://api.test/uploads/proofs/${UNUSED_OLD}/1.pdf`,
          thumbnailUrl: `http://api.test/uploads/proofs/${UNUSED_OLD}/1.pdf`,
        },
      ]),
      LINKED_OLD,
      URI_ONLY_OLD,
      UNUSED_RECENT,
    ],
  );
  await db.query(
    `INSERT INTO milestone_releases
       (event_id, campaign_id, index, amount, proof_uri, proof_id, ledger, tx_hash, created_at)
     VALUES
     ('ev-1', 0, 0, 300, 'http://api.test/proofs/${LINKED_OLD}', '${LINKED_OLD}', 1, 'tx1', now()),
     ('ev-2', 0, 1, 300, 'http://api.test/proofs/${URI_ONLY_OLD}', NULL, 2, 'tx2', now())`,
  );
}

describe('proofs orphans', () => {
  it('lists only old proofs that no release uses', async () => {
    await seedProofs();
    const listed = await listOrphanProofs(db, { olderThanDays: 7 });
    expect(listed.map((p) => p.id)).toEqual([UNUSED_OLD]);
  });

  it('deletes unused proof rows and their files, and never linked proofs', async () => {
    await seedProofs();
    const deletedKeys: string[] = [];
    const storage = {
      delete: async (key: string) => {
        deletedKeys.push(key);
      },
    };

    const deleted = await deleteOrphanProofs(db, storage, { olderThanDays: 7 });
    expect(deleted).toBe(1);
    expect(deletedKeys.sort()).toEqual([
      `proofs/${UNUSED_OLD}/0.png`,
      `proofs/${UNUSED_OLD}/0.thumb.png`,
      `proofs/${UNUSED_OLD}/1.pdf`,
    ]);

    const { rows } = await db.query<{ id: string }>('SELECT id FROM proofs ORDER BY id');
    expect(rows.map((r) => r.id)).toEqual([LINKED_OLD, URI_ONLY_OLD, UNUSED_RECENT]);
  });
});
