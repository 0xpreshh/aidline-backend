import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../src/db/pool.js';
import { account, resetDb, setupApp } from './helpers.js';

const { app, db } = (await setupApp()) as { app: FastifyInstance; db: Db };

let eventSeq = 0;
const nextEvent = () => `evt-${++eventSeq}`;

async function seedCampaign(id: string, status = 'active') {
  await db.query(
    `INSERT INTO campaigns
       (id, creator, beneficiary, verifier, kind, metadata_uri, goal, deadline,
        milestones, status, created_ledger, created_at)
     VALUES ($1, $2, $2, $3, 'emergency', 'ipfs://x', '1000', now() + interval '30 days',
             '{500,500}', $4, 1, now() - ($5::int * interval '1 minute'))`,
    [id, account(), account(), status, Number(id)],
  );
}

async function deposit(campaignId: string, sponsor: string, amount: string) {
  await db.query(
    `INSERT INTO sponsor_pool_deposits
       (event_id, ledger, tx_hash, created_at, campaign_id, sponsor, amount, ratio_bps, cap)
     VALUES ($1, 1, 'tx', now(), $2, $3, $4, 5000, $4)`,
    [nextEvent(), campaignId, sponsor, amount],
  );
}

async function match(campaignId: string, sponsor: string, matched: string) {
  await db.query(
    `INSERT INTO sponsor_pool_matches
       (event_id, ledger, tx_hash, created_at, campaign_id, sponsor, donor, donation_amount, matched_amount)
     VALUES ($1, 1, 'tx', now(), $2, $3, $4, $5, $5)`,
    [nextEvent(), campaignId, sponsor, account(), matched],
  );
}

async function returned(campaignId: string, sponsor: string, amount: string) {
  await db.query(
    `INSERT INTO sponsor_pool_returns
       (event_id, ledger, tx_hash, created_at, campaign_id, sponsor, amount)
     VALUES ($1, 1, 'tx', now(), $2, $3, $4)`,
    [nextEvent(), campaignId, sponsor, amount],
  );
}

const ids = async (query: string) => {
  const res = await app.inject({ url: `/campaigns?${query}` });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { items: { id: string }[]; total: number };
  return { ids: body.items.map((c) => c.id).sort(), total: body.total };
};

describe('GET /campaigns?matching', () => {
  beforeEach(async () => {
    await resetDb(db);
  });
  afterAll(async () => {
    await app.close();
    await db.end();
  });

  it('returns only campaigns with an active sponsor pool when matching=true', async () => {
    for (const id of ['1', '2', '3', '4', '5', '6']) await seedCampaign(id);
    const sponsor = account();

    // 1: untouched pool.
    await deposit('1', sponsor, '1000');
    // 2: partly matched, money left.
    await deposit('2', sponsor, '1000');
    await match('2', sponsor, '400');
    // 3: fully matched, nothing left to match.
    await deposit('3', sponsor, '1000');
    await match('3', sponsor, '600');
    await match('3', sponsor, '400');
    // 4: unused balance returned to the sponsor.
    await deposit('4', sponsor, '1000');
    await returned('4', sponsor, '1000');
    // 5: one sponsor returned, another still has an open pool.
    await deposit('5', sponsor, '1000');
    await returned('5', sponsor, '1000');
    await deposit('5', account(), '500');
    // 6: never had a pool.

    expect(await ids('matching=true')).toEqual({ ids: ['1', '2', '5'], total: 3 });
  });

  it('returns the campaigns without an active pool when matching=false', async () => {
    for (const id of ['1', '2', '3']) await seedCampaign(id);
    const sponsor = account();
    await deposit('1', sponsor, '1000');
    await deposit('2', sponsor, '1000');
    await returned('2', sponsor, '1000');

    expect(await ids('matching=false')).toEqual({ ids: ['2', '3'], total: 2 });
  });

  it('does not let one sponsor’s matches use up another sponsor’s pool', async () => {
    await seedCampaign('1');
    const a = account();
    const b = account();
    await deposit('1', a, '1000');
    await deposit('1', b, '1000');
    await match('1', a, '1000');
    await returned('1', b, '1000');

    expect(await ids('matching=true')).toEqual({ ids: [], total: 0 });
  });

  it('combines with the other filters', async () => {
    await seedCampaign('1', 'active');
    await seedCampaign('2', 'completed');
    const sponsor = account();
    await deposit('1', sponsor, '1000');
    await deposit('2', sponsor, '1000');

    expect(await ids('matching=true&status=active')).toEqual({ ids: ['1'], total: 1 });
  });

  it('lists every campaign when matching is left out', async () => {
    await seedCampaign('1');
    await seedCampaign('2');
    await deposit('1', account(), '1000');

    expect(await ids('')).toEqual({ ids: ['1', '2'], total: 2 });
  });

  it.each(['yes', '1', 'TRUE', ''])('rejects matching=%s with a 400', async (value) => {
    const res = await app.inject({ url: `/campaigns?matching=${value}` });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe('matching');
  });
});
