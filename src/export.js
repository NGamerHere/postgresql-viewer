import { query, ident, qualified, sqlLiteral } from './db.js';
import { listRelations, listSchemas, tableDetails, databaseStats } from './introspect.js';

function header(database, kind) {
  return [
    `-- Postgres Studio ${kind} dump`,
    `-- Database: ${database}`,
    `-- Generated: ${new Date().toISOString()}`,
    '',
    'SET statement_timeout = 0;',
    'SET client_encoding = \'UTF8\';',
    'SET standard_conforming_strings = on;',
    'SET check_function_bodies = false;',
    '',
  ].join('\n');
}

function createTableSql(schema, table, details, { includeConstraints = true } = {}) {
  const lines = [];
  for (const column of details.columns) {
    if (column.generated === 's') {
      lines.push(`${ident(column.name)} ${column.type} GENERATED ALWAYS AS (${column.default_value}) STORED`);
      continue;
    }
    let line = `${ident(column.name)} ${column.type}`;
    if (column.identity) {
      line += ` GENERATED ${column.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`;
    }
    if (column.not_null) line += ' NOT NULL';
    if (column.default_value && !column.identity) line += ` DEFAULT ${column.default_value}`;
    lines.push(line);
  }
  if (includeConstraints) {
    const pk = details.constraints.find((constraint) => constraint.type === 'p');
    if (pk) lines.push(`CONSTRAINT ${ident(pk.name)} ${pk.definition}`);
  }
  const comment = details.relation.comment
    ? `\nCOMMENT ON TABLE ${qualified(schema, table)} IS ${sqlLiteral(details.relation.comment)};`
    : '';
  const columnComments = details.columns
    .filter((column) => column.comment)
    .map(
      (column) =>
        `\nCOMMENT ON COLUMN ${qualified(schema, table)}.${ident(column.name)} IS ${sqlLiteral(column.comment)};`
    )
    .join('');
  return `CREATE TABLE ${qualified(schema, table)} (\n  ${lines.join(',\n  ')}\n);${comment}${columnComments}`;
}

function textLiteral(value, type) {
  if (value === null || value === undefined) return 'NULL';
  return `${sqlLiteral(value)}::${type}`;
}

function insertStatements(schema, table, details) {
  return async (conn, database) => {
    const columns = details.columns.filter((column) => column.generated !== 's');
    if (!columns.length) return '';
    const selectList = columns.map((column) => `${ident(column.name)}::text AS ${ident(column.name)}`).join(', ');
    const { rows } = await query(conn, database, `SELECT ${selectList} FROM ${qualified(schema, table)}`);
    if (!rows.length) return '';
    const hasAlwaysIdentity = columns.some((column) => column.identity === 'a');
    const override = hasAlwaysIdentity ? ' OVERRIDING SYSTEM VALUE' : '';
    const columnList = columns.map((column) => ident(column.name)).join(', ');
    const statements = [];
    const batchSize = 50;
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize);
      const values = batch
        .map((row) => `(${columns.map((column) => textLiteral(row[column.name], column.type)).join(', ')})`)
        .join(',\n  ');
      statements.push(
        `INSERT INTO ${qualified(schema, table)} (${columnList})${override} VALUES\n  ${values};`
      );
    }
    return statements.join('\n\n');
  };
}

function sequenceSql(seq) {
  const parts = [
    `CREATE SEQUENCE ${qualified(seq.schema, seq.name)}`,
    `  START WITH ${seq.start_value}`,
    `  INCREMENT BY ${seq.increment_by}`,
    `  MINVALUE ${seq.min_value}`,
    `  MAXVALUE ${seq.max_value}`,
    `  CACHE ${seq.cache_size}`,
  ];
  if (seq.cycle) parts.push('  CYCLE');
  return `${parts.join('\n')};`;
}

async function sequenceDetails(conn, database, schema, name) {
  const { rows } = await query(
    conn,
    database,
    `SELECT sequencename AS name, schemaname AS schema, start_value, min_value, max_value,
            increment_by, cycle, cache_size, last_value
       FROM pg_sequences
      WHERE schemaname = $1 AND sequencename = $2`,
    [schema, name]
  );
  return rows[0] || null;
}

async function ownedSequences(conn, database, schema, table) {
  const { rows } = await query(
    conn,
    database,
    `SELECT s.relname AS name, n.nspname AS schema
       FROM pg_class t
       JOIN pg_namespace tn ON tn.oid = t.relnamespace
       JOIN pg_depend d ON d.refobjid = t.oid AND d.classid = 'pg_class'::regclass
       JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
       JOIN pg_namespace n ON n.oid = s.relnamespace
      WHERE tn.nspname = $1 AND t.relname = $2 AND d.deptype IN ('a', 'i')
      ORDER BY s.relname`,
    [schema, table]
  );
  return rows;
}

function nonPrimaryConstraints(details) {
  return details.constraints.filter((constraint) => constraint.type !== 'p' && constraint.type !== 'n');
}

function setvalSql(schema, name, value) {
  if (value === null || value === undefined) return '';
  return `SELECT setval(${sqlLiteral(`${ident(schema)}.${ident(name)}`)}, ${value}, true);`;
}

async function viewDefinition(conn, database, schema, name, kind) {
  const { rows } = await query(
    conn,
    database,
    `SELECT pg_get_viewdef(c.oid, true) AS definition
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2`,
    [schema, name]
  );
  const definition = rows[0]?.definition?.trim();
  if (!definition) return '';
  const body = definition.replace(/;$/, '');
  if (kind === 'm') {
    return `CREATE MATERIALIZED VIEW ${qualified(schema, name)} AS\n${body} WITH NO DATA;`;
  }
  return `CREATE OR REPLACE VIEW ${qualified(schema, name)} AS\n${body};`;
}

const SYSTEM_SCHEMA_FILTER = `n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'`;

async function functionDefinitions(conn, database, schema = null) {
  const params = [];
  let schemaClause = '';
  if (schema) {
    params.push(schema);
    schemaClause = ' AND n.nspname = $1';
  }
  const { rows } = await query(
    conn,
    database,
    `SELECT n.nspname AS schema, p.proname AS name, pg_get_functiondef(p.oid) AS definition
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE ${SYSTEM_SCHEMA_FILTER}${schemaClause}
        AND p.prokind IN ('f', 'p', 'w')
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
        )
      ORDER BY n.nspname, p.proname, p.oid`,
    params
  );
  return rows;
}

async function triggerFunctionDefinitions(conn, database, relationOid) {
  const { rows } = await query(
    conn,
    database,
    `SELECT DISTINCT n.nspname AS schema, p.proname AS name, pg_get_functiondef(p.oid) AS definition
       FROM pg_trigger t
       JOIN pg_proc p ON p.oid = t.tgfoid
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE t.tgrelid = $1 AND NOT t.tgisinternal
        AND p.prokind IN ('f', 'p', 'w')
      ORDER BY n.nspname, p.proname`,
    [relationOid]
  );
  return rows;
}

function appendSchema(chunks, seen, schema) {
  if (!schema || schema === 'public' || seen.has(schema)) return;
  seen.add(schema);
  chunks.push(`CREATE SCHEMA IF NOT EXISTS ${ident(schema)};`, '');
}

function appendFunction(chunks, fn) {
  if (!fn.definition) return;
  chunks.push(`${fn.definition.trimEnd()};`, '');
}

export async function dumpTable(conn, database, schema, table, options = {}) {
  const details = await tableDetails(conn, database, schema, table);
  const { structure = true, data = true } = options;
  const chunks = [`-- Table ${qualified(schema, table)}`, ''];
  let owned = [];

  if (details.relation.kind === 'S') {
    appendSchema(chunks, new Set(), schema);
    const seq = await sequenceDetails(conn, database, schema, table);
    if (seq) {
      chunks.push(sequenceSql(seq));
      chunks.push(setvalSql(schema, table, seq.last_value));
    }
    return `${header(database, 'table')}\n${chunks.join('\n')}`;
  }

  if (details.relation.kind === 'v' || details.relation.kind === 'm') {
    const seen = new Set();
    appendSchema(chunks, seen, schema);
    const definition = await viewDefinition(conn, database, schema, table, details.relation.kind);
    if (definition) chunks.push(definition);
    if (details.relation.kind === 'm') {
      for (const index of details.indexes) chunks.push(`${index.definition};`);
      if (data) chunks.push(`REFRESH MATERIALIZED VIEW ${qualified(schema, table)};`);
    }
    return `${header(database, 'table')}\n${chunks.join('\n')}`;
  }

  if (structure) {
    const seen = new Set();
    appendSchema(chunks, seen, schema);
    const triggerFunctions = await triggerFunctionDefinitions(conn, database, details.relation.oid);
    for (const fn of triggerFunctions) appendSchema(chunks, seen, fn.schema);
    for (const fn of triggerFunctions) appendFunction(chunks, fn);

    owned = await ownedSequences(conn, database, schema, table);
    for (const sequence of owned) {
      const seq = await sequenceDetails(conn, database, sequence.schema, sequence.name);
      if (seq) chunks.push(sequenceSql(seq), '');
    }
    chunks.push(createTableSql(schema, table, details), '');
  }

  if (data) {
    const inserts = await insertStatements(schema, table, details)(conn, database);
    if (inserts) chunks.push(inserts, '');
  }

  if (structure) {
    const extraConstraints = nonPrimaryConstraints(details);
    for (const constraint of extraConstraints) {
      chunks.push(
        `ALTER TABLE ${qualified(schema, table)} ADD CONSTRAINT ${ident(constraint.name)} ${constraint.definition};`
      );
    }
    const plainIndexes = details.indexes.filter((index) => !index.constraint_name);
    for (const index of plainIndexes) {
      chunks.push(`${index.definition};`);
    }
    for (const trigger of details.triggers) chunks.push(`${trigger.definition};`);
    chunks.push('');

    for (const sequence of owned) {
      const seq = await sequenceDetails(conn, database, sequence.schema, sequence.name);
      if (seq) chunks.push(setvalSql(sequence.schema, sequence.name, seq.last_value));
    }
  }

  return `${header(database, 'table')}\n${chunks.join('\n')}`;
}

export async function dumpDatabase(conn, database, options = {}) {
  const { structure = true, data = true, schema: onlySchema = null } = options;
  const [stats, schemaList] = await Promise.all([
    databaseStats(conn, database),
    listSchemas(conn, database),
  ]);
  const relations = (await listRelations(conn, database, onlySchema || null)).filter(
    (relation) => relation.kind !== 'f'
  );
  const chunks = [header(database, 'database')];

  if (structure) {
    const seen = new Set(['public']);
    const schemaNames = onlySchema ? [onlySchema] : schemaList.map((item) => item.name);
    for (const name of schemaNames) appendSchema(chunks, seen, name);

    const functions = await functionDefinitions(conn, database, onlySchema);
    for (const fn of functions) appendFunction(chunks, fn);

    chunks.push(`-- Database owner: ${stats.owner}, encoding: ${stats.encoding}`, '');
  }

  const sequences = relations.filter((relation) => relation.kind === 'S');
  const tables = relations.filter((relation) => relation.kind === 'r' || relation.kind === 'p');
  const views = relations.filter((relation) => relation.kind === 'v' || relation.kind === 'm');

  if (structure) {
    for (const sequence of sequences) {
      const seq = await sequenceDetails(conn, database, sequence.schema, sequence.name);
      if (seq) chunks.push(sequenceSql(seq), '');
    }
    for (const table of tables) {
      const details = await tableDetails(conn, database, table.schema, table.name);
      chunks.push(createTableSql(table.schema, table.name, details), '');
    }
  }

  if (data) {
    for (const table of tables) {
      const details = await tableDetails(conn, database, table.schema, table.name);
      const inserts = await insertStatements(table.schema, table.name, details)(conn, database);
      if (inserts) chunks.push(`-- Data for ${qualified(table.schema, table.name)}`, inserts, '');
    }
  }

  if (structure) {
    for (const table of tables) {
      const details = await tableDetails(conn, database, table.schema, table.name);
      for (const constraint of nonPrimaryConstraints(details)) {
        chunks.push(
          `ALTER TABLE ${qualified(table.schema, table.name)} ADD CONSTRAINT ${ident(constraint.name)} ${constraint.definition};`
        );
      }
      for (const index of details.indexes.filter((index) => !index.constraint_name)) {
        chunks.push(`${index.definition};`);
      }
      for (const trigger of details.triggers) chunks.push(`${trigger.definition};`);
      chunks.push('');
    }
    for (const view of views) {
      const definition = await viewDefinition(conn, database, view.schema, view.name, view.kind);
      if (definition) chunks.push(definition, '');
      if (view.kind === 'm') {
        const details = await tableDetails(conn, database, view.schema, view.name);
        for (const index of details.indexes) chunks.push(`${index.definition};`);
        if (data) chunks.push(`REFRESH MATERIALIZED VIEW ${qualified(view.schema, view.name)};`);
      }
    }
    for (const sequence of sequences) {
      const seq = await sequenceDetails(conn, database, sequence.schema, sequence.name);
      chunks.push(setvalSql(sequence.schema, sequence.name, seq?.last_value));
    }
  }

  chunks.push('', '-- End of dump');
  return chunks.join('\n');
}

export async function csvTable(conn, database, schema, table, details, options = {}) {
  const limit = Number(options.limit) > 0 ? `LIMIT ${Math.floor(Number(options.limit))}` : '';
  const order = details.primaryKey.length
    ? `ORDER BY ${details.primaryKey.map(ident).join(', ')}`
    : '';
  const { rows } = await query(conn, database, `SELECT * FROM ${qualified(schema, table)} ${order} ${limit}`);
  const columns = details.columns.map((column) => column.name);
  const lines = [columns.map(csvHeaderValue).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(row[column])).join(','));
  }
  return { content: lines.join('\n'), rows: rows.length, columns };
}

function csvHeaderValue(value) {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function csvCell(value) {
  if (value === null || value === undefined) return '\\N';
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
