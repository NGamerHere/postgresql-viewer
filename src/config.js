import 'dotenv/config';
import crypto from 'node:crypto';

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
};

const defaultConnection = {
  host: process.env.PGHOST || 'localhost',
  port: num(process.env.PGPORT, 5432),
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || '',
  database: process.env.PGDATABASE || 'postgres',
  ssl: process.env.PGSSL === 'true',
};

export const config = {
  port: num(process.env.PORT, 3000),
  host: process.env.HOST || '127.0.0.1',
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  secureCookies: process.env.COOKIE_SECURE === 'true',
  trustProxy: process.env.TRUST_PROXY === 'true',
  publicOrigin: process.env.PUBLIC_ORIGIN || '',
  maxSessions: num(process.env.MAX_SESSIONS, 5000),
  sessionMinutes: Math.min(num(process.env.SESSION_MINUTES, 60), 1440),
  accountDirectory: process.env.ACCOUNT_DIRECTORY || './data',
  adminUsername: process.env.ADMIN_USERNAME || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD,
  allowManualConnection: process.env.ALLOW_MANUAL_CONNECTION === 'true',
  allowAdminSql: process.env.ALLOW_ADMIN_SQL !== 'false',
  allowAdminImport: process.env.ALLOW_ADMIN_IMPORT !== 'false',
  allowAdminExport: process.env.ALLOW_ADMIN_EXPORT !== 'false',
  statementTimeout: num(process.env.STATEMENT_TIMEOUT_MS, 30000),
  poolSize: num(process.env.PG_POOL_SIZE, 4),
  maxPools: num(process.env.PG_MAX_POOLS, 30),
  sslVerify: process.env.PG_SSL_VERIFY !== 'false',
  viewerConnection: process.env.PGVIEWER_USER ? {
    host: defaultConnection.host, port: defaultConnection.port, ssl: defaultConnection.ssl,
    database: process.env.PGVIEWER_DATABASE || 'postgres',
    user: process.env.PGVIEWER_USER, password: process.env.PGVIEWER_PASSWORD || '',
    readOnly: true,
  } : null,
  defaultConnection,
  hasDefaultConnection: Boolean(
    process.env.PGHOST || process.env.PGUSER || process.env.PGPASSWORD || process.env.DATABASE_URL
  ),
  appName: 'Postgres Studio',
  maxImportBytes: num(process.env.MAX_IMPORT_BYTES, 10 * 1024 * 1024),
};

if (process.env.DATABASE_URL) {
  try {
    const url = new URL(process.env.DATABASE_URL);
    defaultConnection.host = decodeURIComponent(url.hostname);
    defaultConnection.port = num(url.port, 5432);
    defaultConnection.user = decodeURIComponent(url.username) || defaultConnection.user;
    defaultConnection.password = decodeURIComponent(url.password) || '';
    defaultConnection.database = url.pathname.replace(/^\//, '') || defaultConnection.database;
    defaultConnection.ssl =
      url.searchParams.get('sslmode') === 'require' || url.searchParams.get('ssl') === 'true';
  } catch {
    // Ignore malformed DATABASE_URL and fall back to individual PG* variables.
  }
}


if (config.viewerConnection) {
  Object.assign(config.viewerConnection, {
    host: defaultConnection.host, port: defaultConnection.port, ssl: defaultConnection.ssl,
  });
  if (config.viewerConnection.user === defaultConnection.user)
    throw new Error('PGVIEWER_USER must be a separate, least-privilege PostgreSQL role.');
}
if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32 || !config.secureCookies || !config.publicOrigin || !config.publicOrigin.startsWith('https://') || !config.sslVerify))
  throw new Error('Production requires a strong SESSION_SECRET, COOKIE_SECURE=true, HTTPS PUBLIC_ORIGIN and TLS certificate verification.');
