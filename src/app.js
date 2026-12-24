import express from 'express';
import session from 'express-session';
import { BoundedSessionStore } from './session-store.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { attachLocals, requireConnection } from './middleware.js';
import pagesRouter from './routes/pages.js';
import tableRouter from './routes/table.js';
import sqlRouter from './routes/sql.js';
import manageRouter from './routes/manage.js';
import { authorize, sameOrigin } from './access.js';
import { accountRouter } from './routes/accounts.js';
import apiRouter from './routes/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

export function createApp(accounts) {
  if (!accounts) throw new Error("Account store is required.");
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));

  app.use(express.static(path.join(root, 'public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));
  app.use(express.json({ limit: '10mb' }));

  app.use(
    session({
      name: 'pgstudio.sid',
      store: new BoundedSessionStore(config.maxSessions),
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        sameSite: 'strict',
        secure: config.secureCookies,
        maxAge: 1000 * 60 * config.sessionMinutes,
      },
    })
  );

  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    if (!sameOrigin(req, config)) return res.status(403).send('Invalid request origin.');
    const identity = req.session.identity;
    const user = identity && accounts.get(identity.username);
    if (user?.enabled && user.revision === identity.revision) req.account = user;
    else if (identity) {
      delete req.session.identity;
      delete req.session.conn;
    }
    res.locals.account = req.account ? { username: req.account.username, role: req.account.role } : null;
    res.locals.isAdmin = req.account?.role === 'admin';
    res.locals.features = { allowManualConnection: config.allowManualConnection, allowAdminSql: config.allowAdminSql, allowAdminImport: config.allowAdminImport, allowAdminExport: config.allowAdminExport };
    if (req.account) {
      const actor = req.account.username;
      // Never log SQL, query strings, credentials or row contents.
      accounts.audit(actor, req.method, req.path, 'requested');
    }
    next();
  });
  app.use(attachLocals);
  app.use(accountRouter(accounts, config));
  app.use(authorize(accounts, config));

  app.use(pagesRouter);
  app.use('/api', requireConnection, apiRouter);
  app.use(requireConnection, tableRouter);
  app.use(requireConnection, sqlRouter);
  app.use(requireConnection, manageRouter);

  app.use((req, res) => {
    res.status(404).render('error', {
      title: 'Not found',
      page: 'error',
      status: 404,
      message: `The page "${req.path}" does not exist.`,
      detail: '',
      stack: '',
    });
  });

  app.use((err, req, res, next) => {
    if (!res.locals.icon) return res.status(err.status || 500).send('Request failed.');
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    console.error(`[${status}] ${req.method} — ${err.code || 'request failed'}`);
    const message = req.account?.role === 'admin' ? err.message : 'The request could not be completed.';
    if (req.path.startsWith('/api') || req.get('accept')?.includes('application/json')) {
      return res.status(status).json({ ok: false, error: message, detail: req.account?.role === 'admin' ? err.detail || '' : '' });
    }
    res.status(status).render('error', {
      title: status === 404 ? 'Not found' : 'Something went wrong',
      page: 'error',
      status,
      message: message || 'Unexpected server error',
      detail: req.account?.role === 'admin' && process.env.NODE_ENV !== 'production' ? err.detail || '' : '',
      stack: req.account?.role === 'admin' && process.env.NODE_ENV !== 'production' ? err.stack || '' : '',
    });
  });

  return app;
}

