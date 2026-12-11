import express from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { query, runSql, withTransaction, closePool, ident } from '../db.js';
import { databaseStats, listSchemas } from '../introspect.js';
import { dumpDatabase } from '../export.js';
import { ah, safeFilename } from '../utils.js';
import { flash } from '../middleware.js';

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxImportBytes },
});

const TYPE_PATTERN =
  /^[A-Za-z_][A-Za-z0-9_.]*(?:\s+[A-Za-z_][A-Za-z0-9_.]*)*(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?(?:\s*\[\s*\])*$/;

const COLUMN_TYPES = [
  { value: 'bigint', label: 'bigint' },
  { value: 'bigserial', label: 'bigserial' },
  { value: 'boolean', label: 'boolean' },
  { value: 'bytea', label: 'bytea' },
  { value: 'character varying', label: 'character varying' },
  { value: 'character', label: 'character' },
  { value: 'date', label: 'date' },
  { value: 'double precision', label: 'double precision' },
  { value: 'integer', label: 'integer' },
  { value: 'interval', label: 'interval' },
  { value: 'json', label: 'json' },
  { value: 'jsonb', label: 'jsonb' },
  { value: 'money', label: 'money' },
  { value: 'numeric', label: 'numeric' },
  { value: 'real', label: 'real' },
  { value: 'serial', label: 'serial' },
  { value: 'smallint', label: 'smallint' },
  { value: 'text', label: 'text' },
  { value: 'time', label: 'time' },
  { value: 'timestamp', label: 'timestamp' },
  { value: 'timestamptz', label: 'timestamptz' },
  { value: 'uuid', label: 'uuid' },
  { value: 'inet', label: 'inet' },
  { value: 'cidr', label: 'cidr' },
  { value: 'macaddr', label: 'macaddr' },
  { value: 'xml', label: 'xml' },
];

function validType(type) {
  return TYPE_PATTERN.test(String(type || '').trim());
}

function maintenanceDatabase(conn, target) {
  const primary = conn.database || 'postgres';
  if (primary !== target) return primary;
  return 'template1';
}

router.post(
  '/databases/create',
  ah(async (req, res) => {
    const conn = req.session.conn;
    const name = String(req.body.name || '').trim();
    const owner = String(req.body.owner || '').trim();
    const encoding = String(req.body.encoding || '').trim();
    if (!name) {
      flash(req, 'error', 'A database name is required.');
      return res.redirect('/databases');
    }
    if (encoding && !/^[A-Za-z0-9_-]+$/.test(encoding)) {
      flash(req, 'error', 'Invalid encoding name.');
      return res.redirect('/databases');
    }
    let sql = `CREATE DATABASE ${ident(name)}`;
    if (owner) sql += ` OWNER ${ident(owner)}`;
    if (encoding) sql += ` ENCODING '${encoding}' TEMPLATE template0`;
    try {
      await query(conn, conn.database || 'postgres', sql);
      flash(req, 'success', `Database ${name} created.`);
      res.redirect(`/db/${encodeURIComponent(name)}`);
    } catch (err) {
      flash(req, 'error', err.message);
      res.redirect('/databases');
    }
  })
);

router.post(
  '/databases/:db/drop',
  ah(async (req, res) => {
    const conn = req.session.conn;
    const target = req.params.db;
    const maintenance = maintenanceDatabase(conn, target);
    try {
      await closePool(conn, target);
      const force = req.body.force === 'on' ? ' WITH (FORCE)' : '';
      await query(conn, maintenance, `DROP DATABASE ${ident(target)}${force}`);
      flash(req, 'success', `Database ${target} dropped.`);
      res.redirect('/databases');
    } catch (err) {
      flash(req, 'error', err.message);
      res.redirect(`/db/${encodeURIComponent(target)}`);
    }
  })
);

router.post(
  '/db/:db/create-schema',
  ah(async (req, res) => {
    const db = req.params.db;
    const name = String(req.body.name || '').trim();
    if (!name) {
      flash(req, 'error', 'A schema name is required.');
      return res.redirect(`/db/${encodeURIComponent(db)}`);
    }
    try {
      await query(req.session.conn, db, `CREATE SCHEMA ${ident(name)}`);
      flash(req, 'success', `Schema ${name} created.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(`/db/${encodeURIComponent(db)}`);
  })
);

router.post(
  '/db/:db/drop-schema',
  ah(async (req, res) => {
    const db = req.params.db;
    const name = String(req.body.name || '').trim();
    try {
      await query(
        req.session.conn,
        db,
        `DROP SCHEMA ${ident(name)}${req.body.cascade === 'on' ? ' CASCADE' : ''}`
      );
      flash(req, 'success', `Schema ${name} dropped.`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect(`/db/${encodeURIComponent(db)}`);
  })
);

router.get(
  '/db/:db/new-table',
  ah(async (req, res) => {
    const db = req.params.db;
    const schemas = await listSchemas(req.session.conn, db);
    res.render('new-table', {
      title: 'New table',
      page: 'database',
      db,
      schema: req.query.schema || 'public',
      table: null,
      schemas,
      types: COLUMN_TYPES,
    });
  })
);

router.post(
  '/db/:db/create-table',
  ah(async (req, res) => {
    const conn = req.session.conn;
    const db = req.params.db;
    const schema = String(req.body.schema || 'public');
    const table = String(req.body.table || '').trim();
    const count = Math.min(Math.max(parseInt(req.body.count, 10) || 0, 1), 100);
    const fallback = `/db/${encodeURIComponent(db)}/new-table?schema=${encodeURIComponent(schema)}`;

    if (!table) {
      flash(req, 'error', 'A table name is required.');
      return res.redirect(fallback);
    }

    const lines = [];
    const primaryKey = [];
    for (let i = 0; i < count; i += 1) {
      const name = String(req.body[`c_name_${i}`] || '').trim();
      if (!name) continue;
      let type = String(req.body[`c_type_${i}`] || 'text').trim();
      const length = String(req.body[`c_len_${i}`] || '').trim();
      if (length && !type.includes('(') && /^\d+(\s*,\s*\d+)?$/.test(length)) {
        type = `${type}(${length})`;
      }
      if (!validType(type)) {
        flash(req, 'error', `Invalid type "${type}" for column ${name}.`);
        return res.redirect(fallback);
      }
      const isPk = req.body[`c_pk_${i}`] === 'on';
      const notNull = req.body[`c_notnull_${i}`] === 'on' || isPk;
      const defaultValue = String(req.body[`c_default_${i}`] || '').trim();
      let line = `${ident(name)} ${type}`;
      if (defaultValue) line += ` DEFAULT ${defaultValue}`;
      if (notNull) line += ' NOT NULL';
      lines.push(line);
      if (isPk) primaryKey.push(name);
    }

    if (!lines.length) {
      flash(req, 'error', 'Add at least one column.');
      return res.redirect(fallback);
    }
    if (primaryKey.length) {
      lines.push(`CONSTRAINT ${ident(`${table}_pkey`)} PRIMARY KEY (${primaryKey.map(ident).join(', ')})`);
    }

    try {
      await query(
        conn,
        db,
        `CREATE TABLE ${ident(schema)}.${ident(table)} (\n  ${lines.join(',\n  ')}\n)`
      );
      flash(req, 'success', `Table ${schema}.${table} created.`);
      res.redirect(
        `/db/${encodeURIComponent(db)}/t/${encodeURIComponent(table)}/structure?schema=${encodeURIComponent(schema)}`
      );
    } catch (err) {
      flash(req, 'error', err.message);
      res.redirect(fallback);
    }
  })
);

router.get(
  '/db/:db/export',
  ah(async (req, res) => {
    const db = req.params.db;
    const [stats, schemas] = await Promise.all([
      databaseStats(req.session.conn, db),
      listSchemas(req.session.conn, db),
    ]);
    res.render('export', {
      title: 'Export database',
      page: 'database',
      db,
      schema: req.query.schema || '',
      table: null,
      stats,
      schemas,
      format: 'sql',
      structure: true,
      data: true,
      scope: 'database',
    });
  })
);

router.get(
  '/db/:db/export/download',
  ah(async (req, res) => {
    const db = req.params.db;
    const content = await dumpDatabase(req.session.conn, db, {
      structure: req.query.structure === '1',
      data: req.query.data === '1',
      schema: req.query.schema || null,
    });
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(db)}.sql"`);
    res.send(content);
  })
);

router.get(
  '/db/:db/import',
  ah(async (req, res) => {
    res.render('import', {
      title: 'Import SQL',
      page: 'database',
      db: req.params.db,
      schema: req.query.schema || '',
      table: null,
      scope: 'database',
    });
  })
);

router.post(
  '/db/:db/import',
  upload.single('file'),
  ah(async (req, res) => {
    const conn = req.session.conn;
    const db = req.params.db;
    const sql = req.file ? req.file.buffer.toString('utf8') : String(req.body.sql || '');
    if (!sql.trim()) {
      flash(req, 'error', 'Nothing to import — paste SQL or choose a .sql file.');
      return res.redirect(`/db/${encodeURIComponent(db)}/import`);
    }
    try {
      if (req.body.transaction === 'on') {
        await withTransaction(conn, db, (client) => client.query(sql));
      } else {
        await runSql(conn, db, sql);
      }
      flash(req, 'success', 'SQL imported successfully.');
      res.redirect(`/db/${encodeURIComponent(db)}`);
    } catch (err) {
      flash(req, 'error', `Import failed: ${err.message}`);
      res.redirect(`/db/${encodeURIComponent(db)}/import`);
    }
  })
);

export default router;
