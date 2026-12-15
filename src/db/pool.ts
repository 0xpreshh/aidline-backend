import pg from 'pg';

pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => v);
pg.types.setTypeParser(1231 as never, pg.types.getTypeParser(1009 as never));
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

export type Db = pg.Pool;

const CONNECTION_ERROR_CODES = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '57P01',
  '57P02',
  '57P03',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

export function isConnectionError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && CONNECTION_ERROR_CODES.has(code);
}

export interface PoolOptions {
  /** Maximum connections in the pool (DATABASE_POOL_MAX). */
  max?: number;
  /** Cancels any query running longer than this (DATABASE_STATEMENT_TIMEOUT_MS). 0 disables it. */
  statementTimeoutMs?: number;
}

export function createPool(connectionString: string, options: PoolOptions = {}): Db {
  const { max = 10, statementTimeoutMs } = options;
  return new pg.Pool({
    connectionString,
    max,
    ...(statementTimeoutMs && statementTimeoutMs > 0
      ? { statement_timeout: statementTimeoutMs }
      : {}),
  });
}
