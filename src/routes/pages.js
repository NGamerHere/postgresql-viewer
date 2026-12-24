import express from 'express';
import { config } from '../config.js';
import {
  closePoolsForConnection,
  testConnection,
  ident,
} from '../db.js';
import {
  databaseStats,
  listDatabases,
  listRelations,
  listSchemas,
  serverActivity,
  serverInfo,
} from '../introspect.js';
import { ah } from '../utils.js';
import { flash, requireConnection } from '../middleware.js';

const router = express.Router();

function safeNext(value) {
  const target = String(value || '');
  if (target.startsWith('/') && !target.startsWith('//') && !target.includes('\\') && !/[\r\n]/.test(target)) return target;
  return '';
}

function connectionFromBody(body) {
  return {
    host: String(body.host || 'localhost').trim(),
    port: Number(body.port) || 5432,
    user: String(body.user || '').trim(),
    password: String(body.password || ''),
    database: String(body.database || '').trim() || 'postgres',
    ssl: body.ssl === 'on' || body.ssl === 'true',
  };
}

function connectViewModel(req, overrides = {}) {
  return {
    title: 'Connect to server',
    page: 'connect',
    form: {
      host: 'localhost',
      port: 5432,
      user: 'postgres',
      password: '',
      database: 'postgres',
      ssl: false,
      ...(req.session.conn || config.defaultConnection),
      ...(overrides.form || {}),
    },
    error: overrides.error || '',
    next: overrides.next ?? req.query.next ?? '',
    hasDefault: config.hasDefaultConnection,
  };
}

router.get('/', (req, res) => {
  res.redirect(req.session.conn ? '/server' : config.allowManualConnection ? '/connect' : '/admin');
});

router.get('/connect', (req, res) => {
  res.render('connect', connectViewModel(req));
});

router.post(
  '/connect',
  ah(async (req, res) => {
    const conn = connectionFromBody(req.body);
    if (!conn.user) {
      return res.status(400).render('connect', connectViewModel(req, {
        form: conn,
        error: 'A username is required.',
        next: req.body.next,
      }));
    }
    try {
      const info = await testConnection(conn);
      const previous = req.session.conn;
      await new Promise((resolve, reject) =>
        req.session.regenerate((err) => (err ? reject(err) : resolve()))
      );
      req.session.identity = { username: req.account.username, revision: req.account.revision };
      req.session.conn = conn;
      if (previous) await closePoolsForConnection(previous).catch(() => {});
      flash(req, 'success', `Connected to ${info.host || conn.host}:${info.port || conn.port} as ${conn.user}`);
      res.redirect(safeNext(req.body.next) || '/server');
    } catch (err) {
      res.status(400).render('connect', connectViewModel(req, {
        form: conn,
        error: err.message,
        next: req.body.next,
      }));
    }
  })
);

router.post(
  '/disconnect',
  ah(async (req, res) => {
    const conn = req.session.conn;
    if (conn) await closePoolsForConnection(conn).catch(() => {});
    req.session.destroy(() => {
      res.redirect('/login');
    });
  })
);

router.use(['/server', '/databases', '/db'], requireConnection);

router.get(
  '/server',
  ah(async (req, res) => {
    const conn = req.session.conn;
    const [info, databases, activity] = await Promise.all([
      serverInfo(conn),
      listDatabases(conn),
      serverActivity(conn).catch(() => []),
    ]);
    const totalSize = databases.reduce((sum, db) => sum + (db.size_bytes || 0), 0);
    res.render('server', {
      title: 'Server overview',
      page: 'server',
      db: '',
      schema: null,
      table: null,
      info,
      databases,
      activity,
      totalSize,
    });
  })
);

router.get(
  '/databases',
  ah(async (req, res) => {
    const conn = req.session.conn;
    const databases = await listDatabases(conn, req.account.role === 'viewer' ? req.account.databases : null);
    const totalSize = databases.reduce((sum, db) => sum + (db.size_bytes || 0), 0);
    res.render('databases', {
      title: 'Databases',
      page: 'databases',
      db: '',
      schema: null,
      table: null,
      databases,
      totalSize,
    });
  })
);

router.get(
  '/db/:db',
  ah(async (req, res) => {
    const conn = req.session.conn;
    const db = req.params.db;
    const [stats, schemas, relations] = await Promise.all([
      databaseStats(conn, db),
      listSchemas(conn, db),
      listRelations(conn, db),
    ]);

    const groups = new Map();
    for (const schema of schemas) {
      groups.set(schema.name, {
        name: schema.name,
        owner: schema.owner,
        comment: schema.comment,
        tables: [],
        views: [],
        sequences: [],
        size: 0,
      });
    }
    for (const relation of relations) {
      let group = groups.get(relation.schema);
      if (!group) {
        group = {
          name: relation.schema,
          owner: '',
          comment: '',
          tables: [],
          views: [],
          sequences: [],
          size: 0,
        };
        groups.set(relation.schema, group);
      }
      group.size += relation.size_bytes;
      if (relation.kind === 'v' || relation.kind === 'm') group.views.push(relation);
      else if (relation.kind === 'S') group.sequences.push(relation);
      else group.tables.push(relation);
    }

    res.render('database', {
      title: db,
      page: 'database',
      db,
      schema: null,
      table: null,
      stats,
      groups: [...groups.values()],
      relationCount: relations.length,
    });
  })
);

router.get('/db/:db/sql', (req, res) => {
  const table = typeof req.query.table === 'string' ? req.query.table : '';
  const schema = typeof req.query.schema === 'string' && req.query.schema ? req.query.schema : 'public';
  let initialSql = typeof req.query.sql === 'string' ? req.query.sql : '';
  if (!initialSql && table) {
    initialSql = `SELECT *\n  FROM ${ident(schema)}.${ident(table)}\n LIMIT 100;`;
  }
  res.render('sql', {
    title: 'SQL editor',
    page: 'sql',
    db: req.params.db,
    schema: null,
    table: null,
    initialSql,
  });
});

export default router;

