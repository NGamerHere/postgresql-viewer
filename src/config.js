import 'dotenv/config';

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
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
  sessionSecret: process.env.SESSION_SECRET || 'postgres-studio-local-secret-change-me',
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
