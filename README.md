# Postgres Studio

A self-hosted PostgreSQL workbench with an invite-only, administrator-managed access model. Browse and filter records, inspect schemas, and administer PostgreSQL from a web interface.

## What's new in 1.1

- Mandatory application login; no public registration or implicit access from environment credentials.
- Owner administration page at `/admin`: create viewers, change database grants, reset passwords, disable/re-enable accounts, inspect runtime settings and see recent audit events.
- Database allowlists enforced on both pages and APIs, including direct URLs. Restricted users cannot use the SQL editor, import, export, database connection editor or any write operation.
- Separate PostgreSQL viewer credentials, read-only connection settings, and relation discovery based on PostgreSQL schema/SELECT permissions.
- Salted scrypt password hashes, session regeneration at login, revision-based session revocation on account updates, login throttling, same-origin enforcement for writes and cookie security settings.
- Configurable pool limits, statement timeout, session idle timeout, TLS verification, and optional admin features.

## Quick start

Requires Node.js 22+ (use a supported LTS release in production), npm and PostgreSQL.

```bash
npm ci
cp .env.example .env
chmod 600 .env
# Edit .env with a strong initial ADMIN_PASSWORD, SESSION_SECRET,
# and the PostgreSQL credentials for your deployment.
npm start
```

Open http://127.0.0.1:3000 and sign in using ADMIN_USERNAME and ADMIN_PASSWORD.
The initial password must be at least 12 characters. It is only used to create
the first administrator; subsequent restarts load the existing account store.
Remove ADMIN_PASSWORD from the environment after initialization. Change the
owner password from **My account**.

Existing installations must configure this first administrator before
starting the new version. If no configured PostgreSQL connection exists, you
can still open the administration page; set PGHOST/PGUSER/PGPASSWORD/PGDATABASE
(or DATABASE_URL), or explicitly enable manual connections for administrators.

## PostgreSQL access

Do **not** use the PostgreSQL superuser, a table owner, or the administrator's
database account for viewers. Create a separate role using psql as an authorized
database administrator. Adapt names and grants to your environment:

```sql
CREATE ROLE studio_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE studio_reader SET default_transaction_read_only = on;
GRANT CONNECT ON DATABASE postgres TO studio_reader;
GRANT CONNECT ON DATABASE app_stage TO studio_reader;
```

Set a unique password interactively in psql with `\password studio_reader`.
Connect to the target database (`\c app_stage`) and grant only the objects that
should be available to viewers:

```sql
GRANT USAGE ON SCHEMA public TO studio_reader;
GRANT SELECT ON TABLE public.orders TO studio_reader;
```

Repeat for each permitted relation. Configure PGVIEWER_USER and PGVIEWER_PASSWORD,
then restart. PGVIEWER_DATABASE is the metadata/maintenance database used for
database discovery and must be accessible to that role. The viewer connects
to the PostgreSQL server configured by PGHOST/PGPORT or DATABASE_URL; it never
inherits an administrator's manually entered connection. Review inherited and
PUBLIC privileges, view/function trust, row-level security and default privileges
with your DBA. Granting SELECT on views can expose underlying data; only expose
trusted relations.

1. Log in as the application administrator and open **Access management**.
2. Create a viewer with an initial password and exact allowed database names
   (one per line); an empty list grants access to no databases.
3. The viewer logs in using their own account. They can browse records and
   inspect structure of readable relations inside assigned databases.
4. To revoke access, remove a database name or uncheck **Account enabled** and
   save. All previous sessions become invalid on their next request; data
   already delivered and requests already in progress are not recalled.

| Capability | Owner | Viewer |
| --- | --- | --- |
| User and grant management | Yes | No |
| Database discovery | All visible to admin PG role | Assigned databases |
| Browse and structure | PostgreSQL role permits | Assigned DB + viewer PG SELECT |
| Raw SQL / import / export | Configurable | No |
| Insert, update, delete, DDL | PostgreSQL role permits | No |
| Server activity | Yes | No |
| Manual server connections | Opt-in | No |

Application grants are database-level. PostgreSQL relation privileges/RLS
apply to the shared viewer role, not individually to application usernames.
If different users require distinct table/column/row policies within a
database, use separate deployments/DB roles or extend the account model
before sharing that database. Database summary counts and accessible relation
structure can reveal schema metadata. Viewers can still copy or screenshot
data they can see; blocking the export endpoint is not data-loss prevention.

## Configuration

| Variable | Default / purpose |
| --- | --- |
| ADMIN_USERNAME | admin (first run) |
| ADMIN_PASSWORD | Required on first run |
| SESSION_SECRET | Random per process if omitted; persistent 32+ character secret required in production |
| ACCOUNT_DIRECTORY | ./data; persistent private directory |
| HOST / PORT | 127.0.0.1 / 3000 |
| SESSION_MINUTES | 60 minute idle timeout (max 1440) |
| MAX_SESSIONS | 5000 in-memory sessions; expired sessions are periodically removed |
| PUBLIC_ORIGIN | Exact browser origin, without a trailing slash; required in production |
| COOKIE_SECURE | false locally; true for HTTPS |
| TRUST_PROXY | false; enable only behind one trusted reverse proxy |
| PGHOST / PGPORT / PGDATABASE | Target PostgreSQL server |
| PGUSER / PGPASSWORD | Admin PostgreSQL connection |
| DATABASE_URL | Optional alternative for admin connection |
| PGSSL | false locally; true for TLS |
| PG_SSL_VERIFY | true; certificate validation |
| PGVIEWER_USER / PGVIEWER_PASSWORD | Dedicated read-only role (required to enable viewers) |
| PGVIEWER_DATABASE | postgres (metadata connection) |
| ALLOW_MANUAL_CONNECTION | false; administrator only |
| ALLOW_ADMIN_SQL | true; enable SQL editor |
| ALLOW_ADMIN_IMPORT | true; enable import routes |
| ALLOW_ADMIN_EXPORT | true; enable export routes |
| STATEMENT_TIMEOUT_MS | 30000 |
| PG_POOL_SIZE / PG_MAX_POOLS | 4 / 30 |
| MAX_IMPORT_BYTES | 10485760 |

Feature toggles restrict the corresponding UI and server endpoints; they are
not SQL privilege boundaries for the administrator. Use PostgreSQL grants if
you need to prevent particular operations.

## Deployment notes

- Use HTTPS and a trusted reverse proxy. Set NODE_ENV=production,
  PUBLIC_ORIGIN=https://your-host, COOKIE_SECURE=true, SESSION_SECRET to a
  securely generated value, and TRUST_PROXY=true **only** if the service is
  reachable exclusively through a single trusted proxy. Production startup
  rejects weak/missing session configuration or disabled certificate verification.
- Restrict network access to trusted users (VPN/private network preferred) and
  restrict PostgreSQL connections to the application host.
- Use a dedicated service user. Store .env and ACCOUNT_DIRECTORY outside the
  public web directory, backed up securely and readable only by that user.
- The account file and audit JSONL are local, single-process storage. Run **one
  instance** with a persistent volume; do not share this store between workers.
  Sessions and login throttles are in-memory, reset on restart, and not suitable
  for horizontally scaled deployments. Add a shared session and account store
  before scaling. Rotate and protect audit files; the UI displays the latest
  200 events. Request entries record attempts, not guaranteed SQL success.
- Keep dependencies updated. Use a staging database and test authorization
  with real PostgreSQL grants before exposing production data.

## Tests

```bash
npm test
```

The tests exercise EJS compilation, account persistence, route authorization,
login, origin checks, user provisioning, grant changes and disabling accounts
through the HTTP server. PostgreSQL transport is mocked; test actual database
roles, RLS, TLS and queries against your own staging database before deployment.
