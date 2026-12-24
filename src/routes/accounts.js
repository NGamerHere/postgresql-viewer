import express from 'express';
import { ah } from '../utils.js';
import { normalizeName, verifyPassword, parseGrants } from '../accounts.js';

export function accountRouter(accounts, config) {
  const router = express.Router();
  const attempts = new Map();
  const windowMs = 15 * 60 * 1000;
  function rateLimit(req, res, next) {
    const now = Date.now();
    for (const [key, item] of attempts) if (item.until <= now) attempts.delete(key);
    const keys = ['ip:' + req.ip, 'user:' + normalizeName(req.account?.username || req.body.username).slice(0, 64)];
    if (attempts.size >= 10000 || keys.some(k => (attempts.get(k)?.count || 0) >= 10))
      return res.status(429).render('login', { title: 'Sign in', error: 'Too many attempts. Try again in 15 minutes.' });
    for (const key of keys) {
      const entry = attempts.get(key) || { count: 0, until: now + windowMs };
      entry.count++;
      attempts.set(key, entry);
    }
    next();
  }
  router.get('/login', (req, res) => {
    if (req.account) return res.redirect('/');
    res.render('login', { title: 'Sign in', error: '' });
  });
  router.post('/login', rateLimit, ah(async (req, res) => {
    const username = normalizeName(req.body.username).slice(0, 64);
    const user = accounts.get(username);
    const valid = await verifyPassword(req.body.password, user?.passwordHash);
    if (!valid || !user?.enabled || accounts.get(username)?.revision !== user.revision) {
      accounts.audit(username, 'login', '', 'denied');
      return res.status(401).render('login', { title: 'Sign in', error: 'Invalid username or password.' });
    }
    await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
    req.session.identity = { username, revision: user.revision };
    if (user.role === 'admin' && config.hasDefaultConnection) req.session.conn = { ...config.defaultConnection };
    accounts.audit(username, 'login', '', 'success');
    res.redirect('/');
  }));
  router.use((req, res, next) => {
    if (req.account) return next();
    if (req.path.startsWith('/api') || req.method !== 'GET') return res.sendStatus(401);
    res.redirect('/login');
  });
  router.post('/logout', (req, res, next) => {
    accounts.audit(req.account.username, 'logout');
    req.session.destroy(err => {
      if (err) return next(err);
      res.clearCookie('pgstudio.sid');
      res.redirect('/login');
    });
  });
  router.get('/account', (req, res) => res.render('account', { title: 'My account', error: '' }));
  router.post('/account/password', rateLimit, ah(async (req, res) => {
    try {
      await accounts.changePassword(req.account.username, req.body.currentPassword, req.body.password);
      accounts.audit(req.account.username, 'change password');
      req.session.destroy(err => { if (err) return res.sendStatus(500); res.redirect('/login'); });
    } catch (err) {
      res.status(400).render('account', { title: 'My account', error: err.message });
    }
  }));
  router.use('/admin', (req, res, next) => req.account.role === 'admin' ? next() : res.sendStatus(403));
  const render = (res, error = '', status = 200) => res.status(status).render('admin', {
    title: 'Access management', page: 'admin', error, users: accounts.list(),
    events: accounts.recentAudit(), viewerConfigured: Boolean(config.viewerConnection),
    settings: { sessionMinutes: config.sessionMinutes, statementTimeout: config.statementTimeout,
      manual: config.allowManualConnection, sql: config.allowAdminSql, import: config.allowAdminImport,
      export: config.allowAdminExport, tls: config.sslVerify },
  });
  router.get('/admin', (req, res) => render(res));
  router.post('/admin/users', ah(async (req, res) => {
    try {
      const username = normalizeName(req.body.username);
      await accounts.create(username, req.body.password, parseGrants(req.body.databases));
      accounts.audit(req.account.username, 'create viewer', username, 'success');
      res.redirect('/admin');
    } catch (err) { render(res, err.message, 400); }
  }));
  router.post('/admin/users/:username', ah(async (req, res) => {
    try {
      await accounts.update(req.params.username, {
        databases: parseGrants(req.body.databases), enabled: req.body.enabled === 'on', password: req.body.password,
      });
      accounts.audit(req.account.username, 'update viewer access', req.params.username, 'success');
      res.redirect('/admin');
    } catch (err) { render(res, err.message, 400); }
  }));
  return router;
}
