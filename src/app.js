import express from 'express';
import session from 'express-session';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { attachLocals, requireConnection } from './middleware.js';
import pagesRouter from './routes/pages.js';
import tableRouter from './routes/table.js';
import sqlRouter from './routes/sql.js';
import manageRouter from './routes/manage.js';
import apiRouter from './routes/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));

  app.use(express.static(path.join(root, 'public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));
  app.use(express.json({ limit: '10mb' }));

  app.use(
    session({
      name: 'pgstudio.sid',
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: true,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 1000 * 60 * 60 * 12,
      },
    })
  );

  app.use((req, res, next) => {
    if (!req.session.conn && config.hasDefaultConnection) {
      req.session.conn = { ...config.defaultConnection };
    }
    next();
  });

  app.use(attachLocals);

  app.use(pagesRouter);
  app.use(requireConnection, tableRouter);
  app.use(requireConnection, sqlRouter);
  app.use(requireConnection, manageRouter);
  app.use('/api', requireConnection, apiRouter);

  app.use((req, res) => {
    res.status(404).render('error', {
      title: 'Not found',
      page: 'error',
      status: 404,
      message: `The page "${req.path}" does not exist.`,
      detail: '',
    });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    console.error(`[${status}] ${req.method} ${req.originalUrl} — ${err.message}`);
    if (req.path.startsWith('/api') || req.get('accept')?.includes('application/json')) {
      return res.status(status).json({ ok: false, error: err.message, detail: err.detail || '' });
    }
    res.status(status).render('error', {
      title: status === 404 ? 'Not found' : 'Something went wrong',
      page: 'error',
      status,
      message: err.message || 'Unexpected server error',
      detail: process.env.NODE_ENV === 'production' ? '' : err.detail || '',
      stack: process.env.NODE_ENV === 'production' ? '' : err.stack || '',
    });
  });

  return app;
}
