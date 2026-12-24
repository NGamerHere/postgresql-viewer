import { query, ident, qualified } from './db.js';
import { encodeKey, decodeKey } from './utils.js';

const SYSTEM_SCHEMA_FILTER = `n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'`;
const RELATION_KINDS = `('r','p','v','m','S','f')`;

export function kindLabel(kind) {
  return (
    {
      r: 'table',
      p: 'partitioned table',
      v: 'view',
      m: 'materialized view',
      S: 'sequence',
      f: 'foreign table',
    }[kind] || 'relation'
  );
}

export function kindIcon(kind) {
  return (
    {
      r: 'table',
      p: 'table',
      v: 'view',
      m: 'view',
      S: 'sequence',
      f: 'table',
    }[kind] || 'table'
  );
}

export async function listDatabases(conn, allowed = null) {
  const { rows } = await query(
    conn,
    conn.database || 'postgres',
    `SELECT d.datname AS name,
            pg_get_userbyid(d.datdba) AS owner,
            pg_encoding_to_char(d.encoding) AS encoding,
            d.datcollate AS collate,
            d.datctype AS ctype,
            pg_database_size(d.datname) AS size_bytes,
            d.datistemplate AS is_template,
            d.datallowconn AS allow_conn,
            obj_description(d.oid, 'pg_database') AS comment
       FROM pg_database d
      WHERE ($1::text[] IS NULL OR d.datname::text = ANY($1::text[]))
      ORDER BY d.datname`, [allowed]
  );
  return rows.map((row) => ({ ...row, size_bytes: Number(row.size_bytes) }));
}

export async function serverInfo(conn) {
  const { rows } = await query(
    conn,
    conn.database || 'postgres',
    `SELECT version() AS version,
            current_setting('server_version') AS server_version,
            current_setting('server_version_num') AS server_version_num,
            pg_postmaster_start_time() AS start_time,
            current_setting('max_connections') AS max_connections,
            current_setting('data_directory') AS data_directory,
            current_setting('listen_addresses') AS listen_addresses,
            (SELECT count(*)::int FROM pg_stat_activity) AS connections,
            (SELECT count(*)::int FROM pg_stat_activity WHERE datname IS NOT NULL) AS active_connections,
            inet_server_addr()::text AS server_addr,
            inet_server_port() AS server_port,
            current_database() AS current_database,
            pg_size_pretty(pg_database_size(current_database())) AS current_database_size`
  );
  const info = rows[0] || {};
  const uptimeSeconds = info.start_time ? Math.floor((Date.now() - new Date(info.start_time).getTime()) / 1000) : 0;
  return { ...info, uptimeSeconds };
}

export async function serverActivity(conn, limit = 12) {
  const { rows } = await query(
    conn,
    conn.database || 'postgres',
    `SELECT pid, datname AS database, usename AS "user",
            application_name, client_addr::text AS client_addr,
            state, backend_start, query_start,
            wait_event_type, wait_event,
            left(regexp_replace(coalesce(query, ''), '\\s+', ' ', 'g'), 220) AS query
       FROM pg_stat_activity
      WHERE pid <> pg_backend_pid()
      ORDER BY backend_start DESC
      LIMIT $1`,
    [limit]
  );
  return rows;
}

export async function databaseStats(conn, database) {
  const { rows } = await query(
    conn,
    database,
    `SELECT
       (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE ${SYSTEM_SCHEMA_FILTER} AND c.relkind IN ('r','p')) AS tables,
       (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE ${SYSTEM_SCHEMA_FILTER} AND c.relkind IN ('v','m')) AS views,
       (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE ${SYSTEM_SCHEMA_FILTER} AND c.relkind = 'S') AS sequences,
       (SELECT count(*)::int FROM pg_namespace n WHERE ${SYSTEM_SCHEMA_FILTER}) AS schemas,
       (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE ${SYSTEM_SCHEMA_FILTER}) AS functions,
       pg_database_size(current_database()) AS size_bytes,
       pg_size_pretty(pg_database_size(current_database())) AS size_pretty,
       current_database() AS database,
       pg_get_userbyid((SELECT datdba FROM pg_database WHERE datname = current_database())) AS owner,
       pg_encoding_to_char((SELECT encoding FROM pg_database WHERE datname = current_database())) AS encoding`
  );
  return rows[0] || {};
}

export async function listSchemas(conn, database) {
  const { rows } = await query(
    conn,
    database,
    `SELECT n.nspname AS name,
            pg_get_userbyid(n.nspowner) AS owner,
            obj_description(n.oid, 'pg_namespace') AS comment
       FROM pg_namespace n
      WHERE ${SYSTEM_SCHEMA_FILTER}
        ${conn.readOnly ? "AND has_schema_privilege(n.oid, 'USAGE')" : ''}
      ORDER BY n.nspname`
  );
  return rows;
}

export async function listRelations(conn, database, schema = null) {
  const params = [];
  let schemaClause = '';
  if (schema) {
    params.push(schema);
    schemaClause = ` AND n.nspname = $1`;
  }
  const { rows } = await query(
    conn,
    database,
    `SELECT n.nspname AS schema,
            c.relname AS name,
            c.relkind AS kind,
            c.reltuples::bigint AS est_rows,
            pg_total_relation_size(c.oid) AS size_bytes,
            obj_description(c.oid, 'pg_class') AS comment
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${SYSTEM_SCHEMA_FILTER}
        AND c.relkind IN ${RELATION_KINDS}${schemaClause}
        ${conn.readOnly ? "AND c.relkind <> 'S' AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT')" : ''}
      ORDER BY n.nspname, c.relname`,
    params
  );
  return rows.map((row) => ({
    ...row,
    est_rows: Number(row.est_rows),
    size_bytes: Number(row.size_bytes),
    label: kindLabel(row.kind),
  }));
}

export async function resolveSchema(conn, database, table, schemaParam) {
  if (schemaParam) return schemaParam;
  const { rows } = await query(
    conn,
    database,
    `SELECT n.nspname AS schema
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relname = $1
        AND ${SYSTEM_SCHEMA_FILTER}
        AND c.relkind IN ${RELATION_KINDS}
        ${conn.readOnly ? "AND c.relkind <> 'S' AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT')" : ''}
      ORDER BY (n.nspname = 'public') DESC, n.nspname
      LIMIT 1`,
    [table]
  );
  return rows[0]?.schema || 'public';
}

export async function tableDetails(conn, database, schema, table) {
  const relationResult = await query(
    conn,
    database,
    `SELECT c.oid,
            c.relkind AS kind,
            c.reltuples::bigint AS est_rows,
            pg_total_relation_size(c.oid) AS size_bytes,
            pg_indexes_size(c.oid) AS index_bytes,
            obj_description(c.oid, 'pg_class') AS comment,
            pg_get_userbyid(c.relowner) AS owner,
            c.relpersistence AS persistence,
            c.relrowsecurity AS row_security,
            c.relispartition AS is_partition
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ${RELATION_KINDS}`,
    [schema, table]
  );
  const relation = relationResult.rows[0];
  if (!relation) {
    const err = new Error(`Relation "${schema}"."${table}" was not found.`);
    err.status = 404;
    throw err;
  }
  relation.est_rows = Number(relation.est_rows);
  relation.size_bytes = Number(relation.size_bytes);
  relation.index_bytes = Number(relation.index_bytes);
  relation.label = kindLabel(relation.kind);

  if (relation.kind === 'S') {
    return { relation, columns: [], primaryKey: [], indexes: [], foreignKeys: [], constraints: [], triggers: [] };
  }

  const [columnsResult, indexesResult, fkResult, constraintsResult, triggersResult] = await Promise.all([
    query(
      conn,
      database,
      `SELECT a.attnum,
              a.attname AS name,
              format_type(a.atttypid, a.atttypmod) AS type,
              a.attnotnull AS not_null,
              pg_get_expr(ad.adbin, ad.adrelid) AS default_value,
              a.attidentity AS identity,
              a.attgenerated AS generated,
              col_description(a.attrelid, a.attnum) AS comment,
              EXISTS (
                SELECT 1 FROM pg_constraint p
                 WHERE p.conrelid = a.attrelid AND p.contype = 'p' AND a.attnum = ANY (p.conkey)
              ) AS is_pk,
              EXISTS (
                SELECT 1 FROM pg_constraint u
                 WHERE u.conrelid = a.attrelid AND u.contype = 'u' AND a.attnum = ANY (u.conkey)
              ) AS is_unique
         FROM pg_attribute a
         LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
        WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [relation.oid]
    ),
    query(
      conn,
      database,
      `SELECT i.relname AS name,
              ix.indisprimary AS is_primary,
              ix.indisunique AS is_unique,
              ix.indisvalid AS is_valid,
              am.amname AS method,
              pg_get_indexdef(ix.indexrelid) AS definition,
              con.conname AS constraint_name,
              a.attname AS column_name
         FROM pg_index ix
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN pg_am am ON am.oid = i.relam
         LEFT JOIN pg_constraint con ON con.conindid = ix.indexrelid
         LEFT JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
         LEFT JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
        WHERE ix.indrelid = $1
        ORDER BY ix.indisprimary DESC, i.relname, k.ord`,
      [relation.oid]
    ),
    query(
      conn,
      database,
      `SELECT con.conname AS name,
              pg_get_constraintdef(con.oid) AS definition,
              fn.nspname AS ref_schema,
              fc.relname AS ref_table,
              (SELECT array_agg(a.attname::text ORDER BY k.ord)
                 FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns,
              (SELECT array_agg(a.attname::text ORDER BY k.ord)
                 FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS ref_columns
         FROM pg_constraint con
         LEFT JOIN pg_class fc ON fc.oid = con.confrelid
         LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
        WHERE con.conrelid = $1 AND con.contype = 'f'
        ORDER BY con.conname`,
      [relation.oid]
    ),
    query(
      conn,
      database,
      `SELECT con.conname AS name,
              con.contype AS type,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
        WHERE con.conrelid = $1
        ORDER BY con.contype, con.conname`,
      [relation.oid]
    ),
    query(
      conn,
      database,
      `SELECT t.tgname AS name,
              t.tgenabled AS enabled,
              pg_get_triggerdef(t.oid) AS definition
         FROM pg_trigger t
        WHERE t.tgrelid = $1 AND NOT t.tgisinternal
        ORDER BY t.tgname`,
      [relation.oid]
    ),
  ]);

  const columns = columnsResult.rows.map((column) => ({
    ...column,
    is_pk: Boolean(column.is_pk),
    is_unique: Boolean(column.is_unique),
    not_null: Boolean(column.not_null),
  }));

  const indexMap = new Map();
  for (const row of indexesResult.rows) {
    if (!indexMap.has(row.name)) {
      indexMap.set(row.name, {
        name: row.name,
        is_primary: row.is_primary,
        is_unique: row.is_unique,
        is_valid: row.is_valid,
        method: row.method,
        definition: row.definition,
        constraint_name: row.constraint_name,
        columns: [],
      });
    }
    if (row.column_name) indexMap.get(row.name).columns.push(row.column_name);
  }

  return {
    relation,
    columns,
    primaryKey: columns.filter((column) => column.is_pk).map((column) => column.name),
    indexes: [...indexMap.values()],
    foreignKeys: fkResult.rows,
    constraints: constraintsResult.rows,
    triggers: triggersResult.rows,
  };
}

const OPERATORS = {
  eq: (col) => `${col} = `,
  neq: (col) => `${col} <> `,
  gt: (col) => `${col} > `,
  gte: (col) => `${col} >= `,
  lt: (col) => `${col} < `,
  lte: (col) => `${col} <= `,
  contains: (col) => `${col}::text ILIKE `,
  starts: (col) => `${col}::text ILIKE `,
  ends: (col) => `${col}::text ILIKE `,
  null: (col) => `${col} IS NULL`,
  notnull: (col) => `${col} IS NOT NULL`,
};

export const FILTER_OPERATORS = [
  { value: 'eq', label: '=' },
  { value: 'neq', label: '≠' },
  { value: 'gt', label: '>' },
  { value: 'gte', label: '≥' },
  { value: 'lt', label: '<' },
  { value: 'lte', label: '≤' },
  { value: 'contains', label: 'contains' },
  { value: 'starts', label: 'starts with' },
  { value: 'ends', label: 'ends with' },
  { value: 'null', label: 'is NULL' },
  { value: 'notnull', label: 'is not NULL' },
];

function normalizeFilters(rawColumns, rawOps, rawValues) {
  const columns = Array.isArray(rawColumns) ? rawColumns : rawColumns ? [rawColumns] : [];
  const ops = Array.isArray(rawOps) ? rawOps : rawOps ? [rawOps] : [];
  const values = Array.isArray(rawValues) ? rawValues : rawValues ? [rawValues] : [];
  const filters = [];
  for (let i = 0; i < columns.length; i += 1) {
    const column = String(columns[i] || '').trim();
    const op = String(ops[i] || 'eq');
    const value = values[i] === undefined ? '' : String(values[i]);
    if (!column || !Object.hasOwn(OPERATORS, op)) continue;
    if (op !== 'null' && op !== 'notnull' && value === '') continue;
    filters.push({ column, op, value });
  }
  return filters;
}

function buildWhere(columns, filters, search) {
  const clauses = [];
  const params = [];
  const validColumns = new Set(columns.map((column) => column.name));

  for (const filter of filters) {
    if (!validColumns.has(filter.column)) continue;
    const qcol = ident(filter.column);
    const builder = OPERATORS[filter.op];
    if (filter.op === 'null' || filter.op === 'notnull') {
      clauses.push(builder(qcol));
      continue;
    }
    params.push(
      filter.op === 'contains'
        ? `%${filter.value}%`
        : filter.op === 'starts'
          ? `${filter.value}%`
          : filter.op === 'ends'
            ? `%${filter.value}`
            : filter.value
    );
    clauses.push(`${builder(qcol)}$${params.length}`);
  }

  if (search) {
    params.push(`%${search}%`);
    const index = params.length;
    clauses.push(
      `(${columns.map((column) => `${ident(column.name)}::text ILIKE $${index}`).join(' OR ')})`
    );
  }

  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

export async function browseTable(conn, database, schema, table, details, options = {}) {
  if (details.relation.kind === 'S') {
    return { rows: [], columns: [], total: 0, page: 1, pageSize: options.pageSize || 50, pages: 0, ...options };
  }

  const columns = details.columns;
  const filters = normalizeFilters(options.filterColumn, options.filterOp, options.filterValue);
  const search = (options.search || '').trim();
  const where = buildWhere(columns, filters, search);
  const source = qualified(schema, table);

  const { rows: countRows } = await query(
    conn,
    database,
    `SELECT count(*)::bigint AS count FROM ${source} ${where.sql}`,
    where.params
  );
  const total = Number(countRows[0]?.count || 0);

  const pageSize = Math.min(Math.max(Number(options.pageSize) || 50, 5), 500);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(Number(options.page) || 1, 1), pages);
  const offset = (page - 1) * pageSize;

  const sortColumn = columns.find((column) => column.name === options.sort);
  const sortDirection = String(options.dir || '').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  let orderBy = '';
  if (sortColumn) {
    orderBy = `ORDER BY ${ident(sortColumn.name)} ${sortDirection} NULLS LAST`;
  } else if (details.primaryKey.length) {
    orderBy = `ORDER BY ${details.primaryKey.map(ident).join(', ')} ASC`;
  } else if (details.relation.kind === 'r' || details.relation.kind === 'p') {
    orderBy = 'ORDER BY ctid ASC';
  }

  const canUseCtid = (details.relation.kind === 'r' || details.relation.kind === 'p') &&
    !columns.some((column) => column.name === '__ps_ctid');
  const selectList = canUseCtid ? `ctid::text AS "__ps_ctid", *` : '*';
  const params = [...where.params, pageSize, offset];
  const limitIndex = params.length - 1;
  const offsetIndex = params.length;

  const { rows } = await query(
    conn,
    database,
    `SELECT ${selectList} FROM ${source} ${where.sql} ${orderBy} LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
    params
  );

  return {
    rows,
    columns,
    total,
    page,
    pageSize,
    pages,
    sort: sortColumn?.name || '',
    dir: sortDirection.toLowerCase(),
    filters,
    search,
    canUseCtid,
  };
}

export function rowKeyFromRow(row, details) {
  if (!row) return null;
  if (details.primaryKey.length) {
    const key = {};
    for (const name of details.primaryKey) key[name] = row[name];
    return encodeKey(key);
  }
  if (row.__ps_ctid) return encodeKey({ __ctid: row.__ps_ctid });
  return null;
}

export function keyWhere(key, details) {
  const decoded = decodeKey(key);
  if (!decoded) return null;
  const clauses = [];
  const params = [];
  if (decoded.__ctid && !details.primaryKey.length) {
    if (details.relation.kind !== 'r' && details.relation.kind !== 'p') return null;
    params.push(String(decoded.__ctid));
    clauses.push(`ctid = $1::tid`);
    return { sql: clauses.join(' AND '), params, decoded };
  }
  if (!details.primaryKey.length) return null;
  for (const name of details.primaryKey) {
    if (!(name in decoded)) return null;
    params.push(decoded[name]);
    clauses.push(`${ident(name)} = $${params.length}`);
  }
  if (!clauses.length) return null;
  return { sql: clauses.join(' AND '), params, decoded };
}

export async function getRow(conn, database, schema, table, details, key) {
  const where = keyWhere(key, details);
  if (!where) throw new Error('This relation has no primary key and cannot be identified row-by-row.');
  const { rows } = await query(
    conn,
    database,
    `SELECT * FROM ${qualified(schema, table)} WHERE ${where.sql} LIMIT 1`,
    where.params
  );
  return rows[0] || null;
}

export async function updateRow(conn, database, schema, table, details, key, values) {
  const where = keyWhere(key, details);
  if (!where) throw new Error('This relation has no primary key and cannot be updated row-by-row.');
  const allowed = new Set(
    details.columns.filter((column) => column.generated !== 's').map((column) => column.name)
  );
  const sets = [];
  const params = [];
  for (const [column, value] of Object.entries(values)) {
    if (!allowed.has(column)) continue;
    params.push(value);
    sets.push(`${ident(column)} = $${params.length}`);
  }
  if (!sets.length) throw new Error('No editable columns were provided.');
  params.push(...where.params);
  const whereSql = where.sql.replace(/\$(\d+)/g, (_, n) => `$${params.length - where.params.length + Number(n)}`);
  const { rows } = await query(
    conn,
    database,
    `UPDATE ${qualified(schema, table)} SET ${sets.join(', ')} WHERE ${whereSql} RETURNING *`,
    params
  );
  return rows[0] || null;
}

export async function deleteRow(conn, database, schema, table, details, key) {
  const where = keyWhere(key, details);
  if (!where) throw new Error('This relation has no primary key and cannot be deleted row-by-row.');
  const { rowCount } = await query(
    conn,
    database,
    `DELETE FROM ${qualified(schema, table)} WHERE ${where.sql}`,
    where.params
  );
  return rowCount;
}

export async function insertRow(conn, database, schema, table, details, values) {
  const allowed = new Set(
    details.columns
      .filter((column) => column.generated !== 's')
      .map((column) => column.name)
  );
  const names = [];
  const params = [];
  for (const [column, value] of Object.entries(values)) {
    if (!allowed.has(column)) continue;
    params.push(value);
    names.push(ident(column));
  }
  const source = qualified(schema, table);
  const returningPk = details.primaryKey.length ? ` RETURNING ${details.primaryKey.map(ident).join(', ')}` : '';
  if (!names.length) {
    const { rows } = await query(conn, database, `INSERT INTO ${source} DEFAULT VALUES${returningPk}`);
    return rows[0] || {};
  }
  const placeholders = params.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await query(
    conn,
    database,
    `INSERT INTO ${source} (${names.join(', ')}) VALUES (${placeholders})${returningPk}`,
    params
  );
  return rows[0] || {};
}


export async function viewerCanReadRelation(conn, database, schema, table) {
  const { rows } = await query(conn, database,
    `SELECT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2
      AND c.relkind IN ('r','p','v','m','f')
      AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT')
    ) AS allowed`, [schema, table]);
  return rows[0]?.allowed === true;
}
