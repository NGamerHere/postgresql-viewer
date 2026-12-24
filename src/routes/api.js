import express from 'express';
import { listDatabases, listRelations, listSchemas } from '../introspect.js';
import { ah } from '../utils.js';

const router = express.Router();

router.get(
  '/databases',
  ah(async (req, res) => {
    const databases = await listDatabases(req.session.conn, req.account.role === 'viewer' ? req.account.databases : null);
    res.set('Cache-Control', 'no-store');
    res.json({
      ok: true,
      databases: databases.map((db) => ({
        name: db.name,
        size: db.size_bytes,
        owner: db.owner,
        encoding: db.encoding,
      })),
    });
  })
);

router.get(
  '/tree',
  ah(async (req, res) => {
    const conn = req.session.conn;
    const db = String(req.query.db || '');
    res.set('Cache-Control', 'no-store');
    if (!db) {
      const databases = await listDatabases(conn, req.account.role === 'viewer' ? req.account.databases : null);
      return res.json({
        ok: true,
        scope: 'server',
        databases: databases.map((item) => ({
          name: item.name,
          size: item.size_bytes,
          owner: item.owner,
          template: item.is_template,
        })),
      });
    }

    const [schemas, relations] = await Promise.all([
      listSchemas(conn, db),
      listRelations(conn, db),
    ]);

    const grouped = new Map(
      schemas.map((schema) => [
        schema.name,
        { name: schema.name, owner: schema.owner, comment: schema.comment, relations: [] },
      ])
    );
    for (const relation of relations) {
      if (!grouped.has(relation.schema)) {
        grouped.set(relation.schema, {
          name: relation.schema,
          owner: '',
          comment: '',
          relations: [],
        });
      }
      grouped.get(relation.schema).relations.push({
        name: relation.name,
        kind: relation.kind,
        label: relation.label,
        rows: relation.est_rows,
        size: relation.size_bytes,
      });
    }

    res.json({ ok: true, scope: 'database', database: db, schemas: [...grouped.values()] });
  })
);

export default router;

