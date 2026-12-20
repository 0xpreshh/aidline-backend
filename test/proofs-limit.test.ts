import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../src/db/pool.js';
import { MAGIC, multipartBody, resetDb, seedCampaign, setupApp } from './helpers.js';

const { app, db } = (await setupApp({ PROOFS_MAX_PER_MILESTONE: '2' })) as {
  app: FastifyInstance;
  db: Db;
};

afterAll(async () => {
  await app.close();
  await db.end();
});

beforeEach(async () => {
  await resetDb(db);
  await seedCampaign(db);
});

function upload(milestoneIndex: string) {
  return multipartBody([
    { name: 'campaignId', value: '0' },
    { name: 'milestoneIndex', value: milestoneIndex },
    { name: 'note', value: 'Water tanks delivered to 3 camps' },
    {
      name: 'files',
      filename: 'photo.png',
      contentType: 'image/png',
      content: Buffer.concat([MAGIC['image/png'], Buffer.from('DATA')]),
    },
  ]);
}

async function post(milestoneIndex: string) {
  const { payload, headers } = upload(milestoneIndex);
  return app.inject({ method: 'POST', url: '/proofs', payload, headers });
}

describe('POST /proofs per-milestone limit', () => {
  it('answers 409 once a milestone has the configured number of proofs', async () => {
    expect((await post('0')).statusCode).toBe(201);
    expect((await post('0')).statusCode).toBe(201);

    const res = await post('0');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'proof_limit_reached' });

    const { rows } = await db.query(
      'SELECT count(*)::int AS n FROM proofs WHERE campaign_id = 0 AND milestone_index = 0',
    );
    expect(rows[0].n).toBe(2);
  });

  it('counts each milestone separately', async () => {
    await post('0');
    await post('0');
    expect((await post('0')).statusCode).toBe(409);
    expect((await post('1')).statusCode).toBe(201);
  });
});
