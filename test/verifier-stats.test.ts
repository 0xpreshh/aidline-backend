import { nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../src/db/pool.js';
import { contractStatsCache } from '../src/routes/verifiers.js';
import {
  AidlineContract,
  parseVerifierStats,
  type ChainVerifierStats,
} from '../src/stellar/contract.js';
import { account, CONTRACT_ID, resetDb, setupApp } from './helpers.js';

const sampleStats = (overrides: Partial<ChainVerifierStats> = {}): ChainVerifierStats => ({
  campaignsAssigned: 3,
  milestonesApproved: 7,
  campaignsCompleted: 1,
  campaignsCancelled: 1,
  totalSlashed: 0n,
  ...overrides,
});

/** A reader whose answer each test can change. */
const reader = {
  getVerifierStats: vi.fn<(verifier: string) => Promise<ChainVerifierStats>>(),
};

const { app, db } = (await setupApp({}, { verifierStats: reader })) as {
  app: FastifyInstance;
  db: Db;
};

describe('parseVerifierStats', () => {
  const raw = {
    campaigns_assigned: 4,
    milestones_approved: 9,
    campaigns_completed: 2,
    campaigns_cancelled: 1,
    total_slashed: 250n,
  };

  it('maps the contract struct to camel case fields', () => {
    expect(parseVerifierStats(raw)).toEqual({
      campaignsAssigned: 4,
      milestonesApproved: 9,
      campaignsCompleted: 2,
      campaignsCancelled: 1,
      totalSlashed: 250n,
    });
  });

  it('keeps a slashed total above Number.MAX_SAFE_INTEGER exact', () => {
    const big = BigInt(Number.MAX_SAFE_INTEGER) * 1000n + 7n;
    expect(parseVerifierStats({ ...raw, total_slashed: big }).totalSlashed).toBe(big);
  });

  it('rejects a struct with a missing field instead of returning NaN', () => {
    const partial: Record<string, unknown> = { ...raw };
    delete partial.milestones_approved;
    expect(() => parseVerifierStats(partial)).toThrow(/milestones_approved/);
  });

  it.each([null, undefined, 'stats', 3])('rejects %s', (value) => {
    expect(() => parseVerifierStats(value)).toThrow();
  });
});

describe('AidlineContract.getVerifierStats', () => {
  it('simulates verifier_stats with the address and decodes the struct', async () => {
    const verifier = account();
    const entry = (key: string, val: xdr.ScVal) =>
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
    const retval = xdr.ScVal.scvMap([
      entry('campaigns_assigned', xdr.ScVal.scvU32(2)),
      entry('campaigns_cancelled', xdr.ScVal.scvU32(0)),
      entry('campaigns_completed', xdr.ScVal.scvU32(1)),
      entry('milestones_approved', xdr.ScVal.scvU32(5)),
      entry('total_slashed', nativeToScVal(40n, { type: 'i128' })),
    ]);
    let called: { method: string; args: unknown[] } | undefined;
    const server = {
      simulateTransaction: async (tx: { operations: unknown[] }) => {
        const op = tx.operations[0] as { func: { invokeContract: xdr.InvokeContractArgs } };
        const invoke = op.func.invokeContract;
        called = {
          method: invoke.functionName.toString(),
          args: invoke.args.map((a) => scValToNative(a)),
        };
        return { result: { retval } };
      },
    } as unknown as rpc.Server;

    const contract = new AidlineContract(server, CONTRACT_ID, 'Test SDF Network ; September 2015');
    const stats = await contract.getVerifierStats(verifier);

    expect(called).toEqual({ method: 'verifier_stats', args: [verifier] });
    expect(stats).toEqual({
      campaignsAssigned: 2,
      milestonesApproved: 5,
      campaignsCompleted: 1,
      campaignsCancelled: 0,
      totalSlashed: 40n,
    });
  });

  it('throws when the simulation fails', async () => {
    const server = {
      simulateTransaction: async () => ({ error: 'HostError: boom' }),
    } as unknown as rpc.Server;
    const contract = new AidlineContract(server, CONTRACT_ID, 'Test SDF Network ; September 2015');
    await expect(contract.getVerifierStats(account())).rejects.toThrow(/verifier_stats failed/);
  });
});

describe('contractStatsCache', () => {
  it('reuses a read within the TTL and shares concurrent reads', async () => {
    const getVerifierStats = vi.fn(async () => sampleStats());
    const read = contractStatsCache({ getVerifierStats }, () => {});
    const address = account();
    const [a, b] = await Promise.all([read(address), read(address)]);
    await read(address);
    expect(a).toEqual(b);
    expect(getVerifierStats).toHaveBeenCalledTimes(1);
  });

  it('reads again once the TTL has passed', async () => {
    const getVerifierStats = vi.fn(async () => sampleStats());
    const read = contractStatsCache({ getVerifierStats }, () => {}, { ttlMs: 5 });
    const address = account();
    await read(address);
    await new Promise((r) => setTimeout(r, 20));
    await read(address);
    expect(getVerifierStats).toHaveBeenCalledTimes(2);
  });

  it('keeps addresses apart', async () => {
    const getVerifierStats = vi.fn(async (address: string) =>
      sampleStats({ campaignsAssigned: address.length }),
    );
    const read = contractStatsCache({ getVerifierStats }, () => {});
    await read(account());
    await read(account());
    expect(getVerifierStats).toHaveBeenCalledTimes(2);
  });

  it('resolves to null and reports the error when the read fails', async () => {
    const onError = vi.fn();
    const failure = new Error('rpc down');
    const read = contractStatsCache(
      {
        getVerifierStats: async () => {
          throw failure;
        },
      },
      onError,
    );
    const address = account();
    expect(await read(address)).toBeNull();
    expect(onError).toHaveBeenCalledWith(failure, address);
  });

  it('gives up on a read that is too slow', async () => {
    const onError = vi.fn();
    const read = contractStatsCache({ getVerifierStats: () => new Promise(() => {}) }, onError, {
      timeoutMs: 10,
    });
    expect(await read(account())).toBeNull();
    expect(String(onError.mock.calls[0]?.[0])).toMatch(/timed out/);
  });
});

describe('GET /verifiers/:address contract statistics', () => {
  beforeEach(async () => {
    await resetDb(db);
    reader.getVerifierStats.mockReset();
  });
  afterAll(async () => {
    await app.close();
    await db.end();
  });

  it('adds the contract statistics to a known verifier, amounts as strings', async () => {
    const address = account();
    await db.query(
      `INSERT INTO verifiers (address, active, org_name, country) VALUES ($1, true, 'Relief Org', 'Kenya')`,
      [address],
    );
    reader.getVerifierStats.mockResolvedValue(sampleStats({ totalSlashed: 9007199254740993n }));

    const res = await app.inject({ url: `/verifiers/${address}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      address,
      active: true,
      orgName: 'Relief Org',
      contractStats: {
        campaignsAssigned: 3,
        milestonesApproved: 7,
        campaignsCompleted: 1,
        campaignsCancelled: 1,
        totalSlashed: '9007199254740993',
      },
    });
    expect(reader.getVerifierStats).toHaveBeenCalledWith(address);
  });

  it('adds the statistics to an address with no stored profile', async () => {
    const address = account();
    reader.getVerifierStats.mockResolvedValue(
      sampleStats({
        campaignsAssigned: 0,
        milestonesApproved: 0,
        campaignsCompleted: 0,
        campaignsCancelled: 0,
      }),
    );
    const res = await app.inject({ url: `/verifiers/${address}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      address,
      active: false,
      orgName: null,
      contractStats: {
        campaignsAssigned: 0,
        milestonesApproved: 0,
        campaignsCompleted: 0,
        campaignsCancelled: 0,
        totalSlashed: '0',
      },
    });
  });

  it('caches the statistics briefly', async () => {
    const address = account();
    reader.getVerifierStats.mockResolvedValue(sampleStats());
    await app.inject({ url: `/verifiers/${address}` });
    const second = await app.inject({ url: `/verifiers/${address}` });
    expect(second.json().contractStats.milestonesApproved).toBe(7);
    expect(reader.getVerifierStats).toHaveBeenCalledTimes(1);
  });

  it('omits the statistics without failing the route when the read fails', async () => {
    const address = account();
    await db.query(`INSERT INTO verifiers (address, active, org_name) VALUES ($1, true, 'Org')`, [
      address,
    ]);
    reader.getVerifierStats.mockRejectedValue(new Error('simulation failed'));

    const res = await app.inject({ url: `/verifiers/${address}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ address, active: true, orgName: 'Org' });
    expect(res.json()).not.toHaveProperty('contractStats');
  });

  it('still validates the address before reading the contract', async () => {
    const res = await app.inject({ url: '/verifiers/not-an-address' });
    expect(res.statusCode).toBe(400);
    expect(reader.getVerifierStats).not.toHaveBeenCalled();
  });
});
