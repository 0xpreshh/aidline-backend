import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../src/db/pool.js';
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

const USED = '00000000-0000-0000-0000-0000000000e1';
const UNUSED = '00000000-0000-0000-0000-0000000000e2';
const OTHER_MILESTONE = '00000000-0000-0000-0000-0000000000e3';

describe('GET /campaigns/:id/proofs', () => {
  it('lists the proofs of every milestone with whether a release used them', async () => {
    const file = (id: string) => ({
      name: 'photo.png',
      type: 'image/png',
      size: 3,
      url: `proofs/${id}/0.png`,
      thumbnailUrl: `proofs/${id}/0.thumb.png`,
    });
    await db.query(
      `INSERT INTO proofs (id, campaign_id, milestone_index, note, files, created_at)
       VALUES
       ($1, 0, 0, 'Used by a release', $2, now() - interval '2 days'),
       ($3, 0, 0, 'Not used yet', $4, now() - interval '1 day'),
       ($5, 0, 1, 'Second milestone', $6, now())`,
      [
        USED,
        JSON.stringify([file(USED)]),
        UNUSED,
        JSON.stringify([file(UNUSED)]),
        OTHER_MILESTONE,
        JSON.stringify([file(OTHER_MILESTONE)]),
      ],
    );
    await db.query(
      `INSERT INTO milestone_releases
         (event_id, campaign_id, index, amount, proof_uri, proof_id, ledger, tx_hash, created_at)
       VALUES ('ev-1', 0, 0, 300, 'http://api.test/proofs/${USED}', $1, 1, 'tx1', now())`,
      [USED],
    );

    const res = await app.inject({ method: 'GET', url: '/campaigns/0/proofs' });
    expect(res.statusCode).toBe(200);
    const { items } = res.json();
    // Newest first within a milestone, so UNUSED (1 day old) comes before USED (2 days old).
    expect(items.map((p: { id: string }) => p.id)).toEqual([UNUSED, USED, OTHER_MILESTONE]);
    expect(items.map((p: { milestoneIndex: number }) => p.milestoneIndex)).toEqual([0, 0, 1]);
    expect(items[0].usedByRelease).toBe(false);
    expect(items[1]).toMatchObject({
      note: 'Used by a release',
      usedByRelease: true,
      files: [{ name: 'photo.png', url: `http://api.test/uploads/proofs/${USED}/0.png` }],
    });
  });

  it('returns 404 for an unknown campaign', async () => {
    const res = await app.inject({ method: 'GET', url: '/campaigns/999/proofs' });
    expect(res.statusCode).toBe(404);
  });
});
