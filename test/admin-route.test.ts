import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../src/db/pool.js';
import { CONTRACT_ID, resetDb, setupApp } from './helpers.js';

const { app, db } = (await setupApp()) as { app: FastifyInstance; db: Db };

const ALICE = 'GADMIN-ALICE';
const BOB = 'GADMIN-BOB';

/** Inserts one row of admin history as the indexer would store it. */
async function change(
  eventId: string,
  admin: string,
  action: 'added' | 'removed',
  ledger: number,
  createdAt: string,
) {
  await db.query(
    `INSERT INTO admin_changes (event_id, contract_id, admin, action, ledger, tx_hash, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [eventId, CONTRACT_ID, admin, action, ledger, `tx-${eventId}`, createdAt],
  );
}

async function getAdmin() {
  const res = await app.inject({ url: '/admin' });
  expect(res.statusCode).toBe(200);
  return res.json() as { admins: string[]; changes: { admin: string; action: string }[] };
}

describe('GET /admin', () => {
  beforeEach(async () => {
    await resetDb(db);
    await db.query('TRUNCATE admin_changes');
  });

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  it('returns no admins and no history when nothing has been indexed', async () => {
    expect(await getAdmin()).toEqual({ admins: [], changes: [] });
  });

  it('lists every address that was added, in sorted order', async () => {
    await change('e1', BOB, 'added', 10, '2026-01-01T00:00:00Z');
    await change('e2', ALICE, 'added', 11, '2026-01-02T00:00:00Z');

    const body = await getAdmin();
    expect(body.admins).toEqual([ALICE, BOB]);
    expect(body.changes.map((c) => [c.admin, c.action])).toEqual([
      [BOB, 'added'],
      [ALICE, 'added'],
    ]);
  });

  it('drops an address once it is removed', async () => {
    await change('e1', ALICE, 'added', 10, '2026-01-01T00:00:00Z');
    await change('e2', BOB, 'added', 11, '2026-01-02T00:00:00Z');
    await change('e3', ALICE, 'removed', 12, '2026-01-03T00:00:00Z');

    const body = await getAdmin();
    expect(body.admins).toEqual([BOB]);
    expect(body.changes).toHaveLength(3);
  });

  it('moves admin rights on a transfer: the old address is removed and the new one added', async () => {
    await change('e1', ALICE, 'added', 10, '2026-01-01T00:00:00Z');
    // Both halves of the transfer land in the same ledger; event ids break the tie in order.
    await change('e2-remove', ALICE, 'removed', 20, '2026-01-05T00:00:00Z');
    await change('e3-add', BOB, 'added', 20, '2026-01-05T00:00:00Z');

    const body = await getAdmin();
    expect(body.admins).toEqual([BOB]);
    expect(body.changes.map((c) => c.action)).toEqual(['added', 'removed', 'added']);
  });
});
