import pg from 'pg';
import crypto from 'node:crypto';
import { config } from './config.js';

const { Pool, Client } = pg;

const pools = new Map();

function connectionKey(conn) {
  const password = crypto.createHash('sha256').update(String(conn.password || '')).digest('hex').slice(0, 16);
  return JSON.stringify([conn.host, conn.port, conn.user, password, Boolean(conn.ssl), Boolean(conn.readOnly)]);
}

export function makePool(conn, database) {
  return new Pool({
    host: conn.host,
    port: Number(conn.port) || 5432,
    user: conn.user,
    password: conn.password || undefined,
    database,
    ssl: conn.ssl ? { rejectUnauthorized: config.sslVerify } : false,
    max: config.poolSize,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'Postgres Studio',
    statement_timeout: config.statementTimeout,
    options: conn.readOnly ? "-c default_transaction_read_only=on" : undefined,
  });
}

export function getPool(conn, database) {
  if (!conn) throw new Error('Not connected to a PostgreSQL server.');
  const key = `${connectionKey(conn)}||${database}`;
  let entry = pools.get(key);
  if (!entry || entry.pool.ended) {
    if (pools.size >= config.maxPools) {
      const idle = [...pools.entries()].find(([, e]) => e.pool.totalCount === e.pool.idleCount && e.pool.waitingCount === 0);
      if (!idle) throw new Error('Connection pool limit reached. Try again later.');
      pools.delete(idle[0]);
      void idle[1].pool.end().catch(() => {});
    }
    const pool = makePool(conn, database);
    pool.on('error', (err) => {
      console.error(`[pg] idle client error on "${database}": ${err.message}`);
    });
    entry = { pool, connKey: connectionKey(conn), database };
    pools.set(key, entry);
  }
  return entry.pool;
}

export async function closePool(conn, database) {
  const key = `${connectionKey(conn)}||${database}`;
  const entry = pools.get(key);
  if (!entry) return;
  pools.delete(key);
  await entry.pool.end().catch(() => {});
}

export async function closeAllPools() {
  const entries = [...pools.values()];
  pools.clear();
  await Promise.all(entries.map((entry) => entry.pool.end().catch(() => {})));
}

export async function closePoolsForConnection(conn) {
  const connKey = connectionKey(conn);
  const entries = [...pools.entries()].filter(([, entry]) => entry.connKey === connKey);
  for (const [key, entry] of entries) {
    pools.delete(key);
    await entry.pool.end().catch(() => {});
  }
}

export async function query(conn, database, text, params = []) {
  const pool = getPool(conn, database);
  return pool.query(text, params);
}

export async function testConnection(conn) {
  const client = new Client({
    host: conn.host,
    port: Number(conn.port) || 5432,
    user: conn.user,
    password: conn.password || undefined,
    database: conn.database || 'postgres',
    ssl: conn.ssl ? { rejectUnauthorized: config.sslVerify } : false,
    connectionTimeoutMillis: 10_000,
    application_name: 'Postgres Studio',
  });
  try {
    await client.connect();
    const { rows } = await client.query(
      `select version() as version,
              current_setting('server_version') as server_version,
              current_database() as database,
              current_user as "user",
              inet_server_addr()::text as host,
              inet_server_port() as port`
    );
    return { ok: true, ...rows[0] };
  } finally {
    await client.end().catch(() => {});
  }
}

export async function runSql(conn, database, sql) {
  const pool = getPool(conn, database);
  const client = await pool.connect();
  try {
    const started = process.hrtime.bigint();
    const raw = await client.query(sql);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
    const results = Array.isArray(raw) ? raw : [raw];
    return {
      elapsedMs,
      statements: results.map((result) => ({
        command: result.command || '',
        rowCount: typeof result.rowCount === 'number' ? result.rowCount : null,
        rows: result.rows || [],
        fields: (result.fields || []).map((field) => ({
          name: field.name,
          dataTypeID: field.dataTypeID,
        })),
      })),
    };
  } finally {
    client.release(true);
  }
}

export async function withTransaction(conn, database, fn) {
  const pool = getPool(conn, database);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function ident(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function qualified(schema, table) {
  return `${ident(schema)}.${ident(table)}`;
}

export function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (Buffer.isBuffer(value)) return `'\\x${value.toString('hex')}'::bytea`;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object') return `'${escapeSqlString(JSON.stringify(value))}'::jsonb`;
  const text = String(value);
  if (text === '') return "''";
  return `'${escapeSqlString(text)}'`;
}

export function escapeSqlString(text) {
  return String(text).replace(/'/g, "''");
}

export function csvValue(value) {
  if (value === null || value === undefined) return '';
  let text;
  if (value instanceof Date) text = value.toISOString();
  else if (Buffer.isBuffer(value)) text = `\\x${value.toString('hex')}`;
  else if (typeof value === 'object') text = JSON.stringify(value);
  else text = String(value);
  if (/[",\n\r]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(columns, rows) {
  const lines = [columns.map(csvValue).join(',')];
  for (const row of rows) {
    lines.push(columns.map((col) => csvValue(row[col])).join(','));
  }
  return lines.join('\n');
}

