
import sql from 'mssql';
import { config } from './config.js';

let poolPromise = null;

function buildConfig() {
  const c = {
    server: config.db.server,
    database: config.db.database,
    user: config.db.user,
    password: config.db.password,
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    options: {
      encrypt: config.db.encrypt,
      trustServerCertificate: config.db.trustServerCertificate,
      enableArithAbort: true,
    },
    requestTimeout: 120000,
    connectionTimeout: 30000,
  };

  if (config.db.instanceName) c.options.instanceName = config.db.instanceName;
  else if (config.db.port) c.port = config.db.port;
  return c;
}

export async function getPool() {
  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(buildConfig())
      .connect()
      .then((pool) => {
        console.log(`[db] connected to ${config.db.server}/${config.db.database}`);
        return pool;
      })
      .catch((err) => {
        poolPromise = null;
        throw err;
      });
  }
  return poolPromise;
}

export async function query(text, params = {}) {
  const pool = await getPool();
  const request = pool.request();
  for (const [key, value] of Object.entries(params)) {
    request.input(key, normalizeParam(value));
  }
  const result = await request.query(text);
  return result;
}

export async function rows(text, params = {}) {
  return (await query(text, params)).recordset || [];
}

export async function first(text, params = {}) {
  const r = await rows(text, params);
  return r[0] || null;
}

export async function scalar(text, params = {}) {
  const row = await first(text, params);
  if (!row) return null;
  return Object.values(row)[0];
}

export async function transaction(fn) {
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  const run = async (text, params = {}) => {
    const request = new sql.Request(tx);
    for (const [key, value] of Object.entries(params)) {
      request.input(key, normalizeParam(value));
    }
    const result = await request.query(text);
    return result.recordset || [];
  };
  try {
    const out = await fn(run);
    await tx.commit();
    return out;
  } catch (err) {
    try { await tx.rollback(); } catch {  }
    throw err;
  }
}

function normalizeParam(value) {
  if (value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return value;
}

export { sql };
