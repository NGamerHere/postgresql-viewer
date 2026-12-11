import express from 'express';
import { runSql } from '../db.js';
import { ah } from '../utils.js';

const router = express.Router();
const MAX_PREVIEW_ROWS = 5000;

router.post(
  '/db/:db/sql',
  ah(async (req, res) => {
    const sql = String(req.body?.sql || '').trim();
    if (!sql) {
      return res.status(400).json({ ok: false, error: 'Enter a SQL statement to run.' });
    }
    try {
      const result = await runSql(req.session.conn, req.params.db, sql);
      const statements = result.statements.map((statement) => {
        const truncated = statement.rows.length > MAX_PREVIEW_ROWS;
        return {
          ...statement,
          rows: truncated ? statement.rows.slice(0, MAX_PREVIEW_ROWS) : statement.rows,
          truncated,
          totalRows: statement.rows.length,
        };
      });
      res.json({ ok: true, elapsedMs: result.elapsedMs, statements });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err.message,
        detail: err.detail || '',
        hint: err.hint || '',
        position: err.position || null,
        code: err.code || '',
      });
    }
  })
);

export default router;
