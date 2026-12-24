import express from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { query, runSql, withTransaction, ident, qualified } from '../db.js';
import {
  browseTable,
  viewerCanReadRelation,
  deleteRow,
  getRow,
  insertRow,
  resolveSchema,
  rowKeyFromRow,
  tableDetails,
  updateRow,
  FILTER_OPERATORS,
} from '../introspect.js';
import { dumpTable, csvTable } from '../export.js';
import { ah, intParam, safeFilename } from '../utils.js';
import { flash } from '../middleware.js';

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxImportBytes },
});

const TYPE_PATTERN =
  /^[A-Za-z_][A-Za-z0-9_.]*(?:\s+[A-Za-z_][A-Za-z0-9_.]*)*(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?(?:\s*\[\s*\])*$/;

function validType(type) {
  return TYPE_PATTERN.test(String(type || '').trim());
}

function backTo(req, fallback) {
  const target = String(req.body.returnTo || '');
  return target.startsWith('/db/') ? target : fallback;
}

function tabList(ctx) {
  const { db, schema, table, details } = ctx;
  const isSequence = details.relation.kind === 'S';
  const q = `?schema=${encodeURIComponent(schema)}`;
  return [
    { key: 'browse', label: 'Browse', icon: 'rows', href: `${ctx.base}/browse${q}`, hidden: isSequence },
    { key: 'structure', label: 'Structure', icon: 'columns', href: `${ctx.base}/structure${q}` },
    { key: 'sql', label: 'SQL', icon: 'terminal', href: `/db/${encodeURIComponent(db)}/sql?table=${encodeURIComponent(table)}&schema=${encodeURIComponent(schema)}` },
    { key: 'insert', label: 'Insert', icon: 'plus', href: `${ctx.base}/insert${q}`, hidden: isSequence },
    { key: 'export', label: 'Export', icon: 'download', href: `${ctx.base}/export${q}` },
    { key: 'import', label: 'Import', icon: 'upload', href: `${ctx.base}/import${q}` },
    { key: 'operations', label: 'Operations', icon: 'settings', href: `${ctx.base}/operations${q}` },
  ];
}

const loadTable = ah(async (req, res, next) => {
  const conn = req.session.conn;
  const db = req.params.db;
  const table = req.params.table;
  const schema = await resolveSchema(conn, db, table, req.query.schema);
  if (req.account.role === 'viewer' && (typeof schema !== 'string' || schema.startsWith('pg_') || schema === 'information_schema')) return res.sendStatus(403);
  if (conn.readOnly && !await viewerCanReadRelation(conn, db, schema, table)) return res.sendStatus(403);
  const details = await tableDetails(conn, db, schema, table);
  const base = `/db/${encodeURIComponent(db)}/t/${encodeURIComponent(table)}`;
  req.ctx = {
    conn,
    db,
    schema,
    table,
    details,
    base,
    title: table,
    tabs: null,
  };
  req.ctx.tabs = tabList(req.ctx).filter(tab => req.account.role === "admin" || ["browse", "structure"].includes(tab.key));
  res.locals.schema = schema;
  res.locals.table = table;
  res.locals.db = db;
  next();
});

router.use('/db/:db/t/:table', loadTable);

function baseView(req, extra = {}) {
  const ctx = req.ctx;
  return {
    title: ctx.table,
    page: 'table',
    db: ctx.db,
    schema: ctx.schema,
    table: ctx.table,
    details: ctx.details,
    tabs: ctx.tabs,
    base: ctx.base,
    ...extra,
  };
}

function fieldKind(column) {
  const type = column.type.toLowerCase();
  if (type === 'boolean') return 'boolean';
  if (type.includes('json')) return 'json';
  if (type.includes('text') || type.startsWith('character varying') || /^character\(/.test(type)) return 'text';
  if (/(int|numeric|decimal|real|double|serial)/.test(type) && !type.includes('interval')) return 'number';
  if (type.includes('bytea')) return 'bytea';
  return 'text';
}

function formValue(value, column) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`;
  if (typeof value === 'object') return JSON.stringify(value, null, 2);
  return String(value);
}

function emptyMeansNull(type) {
  const t = String(type || '').toLowerCase();
  if (t.includes('char') || t.includes('text') || t.includes('citext') || t.includes('bytea')) return false;
  return true;
}

function collectBodyValues(columns, body, { requireInclude }) {
  const values = {};
  columns.forEach((column, index) => {
    if (column.generated === 's') return;
    const include = requireInclude ? body[`inc_${index}`] === 'on' : true;
    if (!include) return;
    if (column.identity === 'a' && requireInclude) return;
    const isNull = body[`null_${index}`] === 'on';
    const raw = body[`val_${index}`] ?? '';
    values[column.name] = isNull || (raw === '' && emptyMeansNull(column.type)) ? null : raw;
  });
  return values;
}

router.get(
  '/db/:db/t/:table/browse',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    if (details.relation.kind === 'S') return res.redirect(`${req.ctx.base}/structure`);

    const page = intParam(req.query.page, 1, 1);
    const pageSize = intParam(req.query.size, 50, 5, 500);
    const result = await browseTable(conn, db, schema, table, details, {
      page,
      pageSize,
      sort: req.query.sort,
      dir: req.query.dir,
      search: req.query.search,
      filterColumn: req.query.f_col,
      filterOp: req.query.f_op,
      filterValue: req.query.f_val,
    });

    const viewRows = result.rows.map((row) => ({
      values: row,
      key: rowKeyFromRow(row, details),
    }));

    const params = new URLSearchParams();
    params.set('schema', schema);
    if (result.search) params.set('search', result.search);
    if (result.sort) {
      params.set('sort', result.sort);
      params.set('dir', result.dir);
    }
    if (result.pageSize !== 50) params.set('size', String(result.pageSize));
    for (const filter of result.filters) {
      params.append('f_col', filter.column);
      params.append('f_op', filter.op);
      params.append('f_val', filter.value);
    }
    const hrefFor = (overrides = {}) => {
      const next = new URLSearchParams(params);
      for (const [key, value] of Object.entries(overrides)) {
        if (value === null || value === undefined || value === '') next.delete(key);
        else next.set(key, String(value));
      }
      const qs = next.toString();
      return `${req.ctx.base}/browse${qs ? `?${qs}` : ''}`;
    };

    const currentUrl = hrefFor({ page: result.page });
    const filterRows = [...result.filters];
    while (filterRows.length < 1) filterRows.push({ column: '', op: 'eq', value: '' });

    res.render('browse', baseView(req, {
      result,
      viewRows,
      hrefFor,
      currentUrl,
      filterRows,
      operators: FILTER_OPERATORS,
    }));
  })
);

router.get(
  '/db/:db/t/:table/structure',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    let sequence = null;
    if (details.relation.kind === 'S') {
      const { rows } = await query(
        conn,
        db,
        `SELECT sequencename AS name, start_value, min_value, max_value, increment_by,
                cycle, cache_size, last_value
           FROM pg_sequences WHERE schemaname = $1 AND sequencename = $2`,
        [schema, table]
      );
      sequence = rows[0] || null;
    }
    res.render('structure', baseView(req, { sequence }));
  })
);

router.get(
  '/db/:db/t/:table/insert',
  ah(async (req, res) => {
    const { details } = req.ctx;
    if (details.relation.kind === 'S' || details.relation.kind === 'v' || details.relation.kind === 'm') {
      flash(req, 'error', 'This relation is not directly writable.');
      return res.redirect(`${req.ctx.base}/structure`);
    }
    res.render('insert', baseView(req, { fieldKind, formValue }));
  })
);

router.post(
  '/db/:db/t/:table/insert',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    const values = collectBodyValues(details.columns, req.body, { requireInclude: true });
    try {
      const inserted = await insertRow(conn, db, schema, table, details, values);
      const pkText = Object.entries(inserted)
        .map(([key, value]) => `${key}=${value}`)
        .join(', ');
      flash(req, 'success', pkText ? `Row inserted (${pkText}).` : 'Row inserted.');
      res.redirect(backTo(req, `${req.ctx.base}/browse?schema=${encodeURIComponent(schema)}`));
    } catch (err) {
      flash(req, 'error', err.message);
      res.redirect(`${req.ctx.base}/insert?schema=${encodeURIComponent(schema)}`);
    }
  })
);

router.get(
  '/db/:db/t/:table/edit',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    const row = await getRow(conn, db, schema, table, details, req.query.key);
    if (!row) {
      flash(req, 'error', 'The requested row was not found.');
      return res.redirect(`${req.ctx.base}/browse?schema=${encodeURIComponent(schema)}`);
    }
    res.render('edit', baseView(req, {
      row,
      rowKey: req.query.key,
      fieldKind,
      formValue,
      returnTo: req.query.returnTo || '',
    }));
  })
);

router.post(
  '/db/:db/t/:table/update',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    const values = collectBodyValues(details.columns, req.body, { requireInclude: false });
    const fallback = `${req.ctx.base}/browse?schema=${encodeURIComponent(schema)}`;
    try {
      await updateRow(conn, db, schema, table, details, req.body.key, values);
      flash(req, 'success', 'Row updated successfully.');
      res.redirect(backTo(req, fallback));
    } catch (err) {
      req.session.flash = { type: 'error', message: err.message };
      res.redirect(`${req.ctx.base}/edit?schema=${encodeURIComponent(schema)}&key=${encodeURIComponent(req.body.key || '')}`);
    }
  })
);

router.post(
  '/db/:db/t/:table/delete',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    const fallback = `${req.ctx.base}/browse?schema=${encodeURIComponent(schema)}`;
    try {
      const count = await deleteRow(conn, db, schema, table, details, req.body.key);
      flash(req, 'success', count ? 'Row deleted.' : 'No rows matched.');
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(backTo(req, fallback));
  })
);

router.get(
  '/db/:db/t/:table/export',
  ah(async (req, res) => {
    res.render('export', baseView(req, {
      format: req.query.format === 'csv' ? 'csv' : 'sql',
      structure: true,
      data: true,
      scope: 'table',
    }));
  })
);

router.get(
  '/db/:db/t/:table/export/download',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    const format = req.query.format === 'csv' ? 'csv' : 'sql';
    const baseName = safeFilename(`${db}_${schema}_${table}`);
    if (format === 'csv') {
      const { content } = await csvTable(conn, db, schema, table, details, {
        limit: req.query.limit,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.csv"`);
      return res.send(content);
    }
    const content = await dumpTable(conn, db, schema, table, {
      structure: req.query.structure === '1',
      data: req.query.data === '1',
    });
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}.sql"`);
    res.send(content);
  })
);

router.get(
  '/db/:db/t/:table/import',
  ah(async (req, res) => {
    res.render('import', baseView(req, { scope: 'table' }));
  })
);

router.post(
  '/db/:db/t/:table/import',
  upload.single('file'),
  ah(async (req, res) => {
    const { conn, db, schema } = req.ctx;
    const sql = req.file ? req.file.buffer.toString('utf8') : String(req.body.sql || '');
    const fallback = `${req.ctx.base}/import?schema=${encodeURIComponent(schema)}`;
    if (!sql.trim()) {
      flash(req, 'error', 'Nothing to import — paste SQL or choose a .sql file.');
      return res.redirect(fallback);
    }
    try {
      if (req.body.transaction === 'on') {
        await withTransaction(conn, db, (client) => client.query(sql));
      } else {
        await runSql(conn, db, sql);
      }
      flash(req, 'success', 'SQL imported successfully.');
      res.redirect(`${req.ctx.base}/browse?schema=${encodeURIComponent(schema)}`);
    } catch (err) {
      flash(req, 'error', `Import failed: ${err.message}`);
      res.redirect(fallback);
    }
  })
);

router.get(
  '/db/:db/t/:table/operations',
  ah(async (req, res) => {
    res.render('operations', baseView(req));
  })
);

router.post(
  '/db/:db/t/:table/truncate',
  ah(async (req, res) => {
    const { conn, db, schema, table } = req.ctx;
    const bits = [];
    if (req.body.restart === 'on') bits.push('RESTART IDENTITY');
    if (req.body.cascade === 'on') bits.push('CASCADE');
    try {
      await query(conn, db, `TRUNCATE TABLE ${qualified(schema, table)} ${bits.join(' ')}`);
      flash(req, 'success', `Table ${schema}.${table} truncated.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(`${req.ctx.base}/browse?schema=${encodeURIComponent(schema)}`);
  })
);

router.post(
  '/db/:db/t/:table/vacuum',
  ah(async (req, res) => {
    const { conn, db, schema, table } = req.ctx;
    try {
      await query(conn, db, `VACUUM (ANALYZE) ${qualified(schema, table)}`);
      flash(req, 'success', `VACUUM ANALYZE completed on ${schema}.${table}.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(`${req.ctx.base}/operations?schema=${encodeURIComponent(schema)}`);
  })
);

router.post(
  '/db/:db/t/:table/drop',
  ah(async (req, res) => {
    const { conn, db, schema, table } = req.ctx;
    try {
      await query(conn, db, `DROP TABLE ${qualified(schema, table)}${req.body.cascade === 'on' ? ' CASCADE' : ''}`);
      flash(req, 'success', `Table ${schema}.${table} dropped.`);
      res.redirect(`/db/${encodeURIComponent(db)}`);
    } catch (err) {
      flash(req, 'error', err.message);
      res.redirect(`${req.ctx.base}/operations?schema=${encodeURIComponent(schema)}`);
    }
  })
);

router.post(
  '/db/:db/t/:table/rename',
  ah(async (req, res) => {
    const { conn, db, schema, table } = req.ctx;
    const newName = String(req.body.newName || '').trim();
    if (!newName) {
      flash(req, 'error', 'Enter a new table name.');
      return res.redirect(`${req.ctx.base}/operations?schema=${encodeURIComponent(schema)}`);
    }
    try {
      await query(conn, db, `ALTER TABLE ${qualified(schema, table)} RENAME TO ${ident(newName)}`);
      flash(req, 'success', `Table renamed to ${newName}.`);
      res.redirect(`/db/${encodeURIComponent(db)}/t/${encodeURIComponent(newName)}/structure?schema=${encodeURIComponent(schema)}`);
    } catch (err) {
      flash(req, 'error', err.message);
      res.redirect(`${req.ctx.base}/operations?schema=${encodeURIComponent(schema)}`);
    }
  })
);

router.post(
  '/db/:db/t/:table/add-column',
  ah(async (req, res) => {
    const { conn, db, schema, table } = req.ctx;
    const name = String(req.body.name || '').trim();
    const type = String(req.body.type || '').trim();
    const fallback = `${req.ctx.base}/structure?schema=${encodeURIComponent(schema)}`;
    if (!name || !validType(type)) {
      flash(req, 'error', 'Provide a valid column name and type.');
      return res.redirect(fallback);
    }
    const bits = [`ALTER TABLE ${qualified(schema, table)} ADD COLUMN ${ident(name)} ${type}`];
    if (String(req.body.default || '').trim()) bits.push(`DEFAULT ${req.body.default}`);
    if (req.body.notnull === 'on') bits.push('NOT NULL');
    try {
      await query(conn, db, bits.join(' '));
      flash(req, 'success', `Column ${name} added.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(fallback);
  })
);

router.post(
  '/db/:db/t/:table/drop-column',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    const column = String(req.body.column || '');
    const fallback = `${req.ctx.base}/structure?schema=${encodeURIComponent(schema)}`;
    if (!details.columns.some((item) => item.name === column)) {
      flash(req, 'error', 'Unknown column.');
      return res.redirect(fallback);
    }
    try {
      await query(
        conn,
        db,
        `ALTER TABLE ${qualified(schema, table)} DROP COLUMN ${ident(column)}${req.body.cascade === 'on' ? ' CASCADE' : ''}`
      );
      flash(req, 'success', `Column ${column} dropped.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(fallback);
  })
);

router.post(
  '/db/:db/t/:table/create-index',
  ah(async (req, res) => {
    const { conn, db, schema, table, details } = req.ctx;
    const fallback = `${req.ctx.base}/structure?schema=${encodeURIComponent(schema)}`;
    const requested = req.body.columns;
    const columns = (Array.isArray(requested) ? requested : requested ? [requested] : [])
      .filter((column) => details.columns.some((item) => item.name === column));
    if (!columns.length) {
      flash(req, 'error', 'Choose at least one column for the index.');
      return res.redirect(fallback);
    }
    const method = ['btree', 'hash', 'gin', 'gist', 'brin', 'spgist'].includes(req.body.method)
      ? req.body.method
      : 'btree';
    const name = String(req.body.name || '').trim() || `${table}_${columns.join('_')}_idx`;
    const unique = req.body.unique === 'on' ? 'UNIQUE ' : '';
    try {
      await query(
        conn,
        db,
        `CREATE ${unique}INDEX ${ident(name)} ON ${qualified(schema, table)} USING ${method} (${columns.map(ident).join(', ')})`
      );
      flash(req, 'success', `Index ${name} created.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(fallback);
  })
);

router.post(
  '/db/:db/t/:table/drop-index',
  ah(async (req, res) => {
    const { conn, db, schema, details } = req.ctx;
    const name = String(req.body.index || '');
    const fallback = `${req.ctx.base}/structure?schema=${encodeURIComponent(schema)}`;
    const index = details.indexes.find((item) => item.name === name);
    if (!index) {
      flash(req, 'error', 'Unknown index.');
      return res.redirect(fallback);
    }
    if (index.constraint_name) {
      flash(req, 'error', 'This index backs a constraint — drop the constraint instead.');
      return res.redirect(fallback);
    }
    try {
      await query(conn, db, `DROP INDEX ${qualified(schema, name)}`);
      flash(req, 'success', `Index ${name} dropped.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(fallback);
  })
);

export default router;

