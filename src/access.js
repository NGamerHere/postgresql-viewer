import { canAccess } from './accounts.js';

// Deliberately allowlist read-only routes. New routes are admin-only by default.
export function viewerRoute(method, pathname) {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return /^\/(?:databases|api\/(?:databases|tree)|db\/[^/]+(?:\/t\/[^/]+\/(?:browse|structure))?)\/?$/.test(pathname);
}

export function authorize(accounts, config) {
  return (req, res, next) => {
    const user = req.account;
    if (!user) return res.sendStatus(401);
    if (user.role === 'admin') {
      if ((!config.allowManualConnection && /^\/connect\/?$/i.test(req.path)) ||
          (!config.allowAdminSql && /\/sql\/?$/i.test(req.path)) ||
          (!config.allowAdminImport && /\/import\/?$/i.test(req.path)) ||
          (!config.allowAdminExport && /\/export(?:\/download)?\/?$/i.test(req.path))) {
        return res.status(403).send('This feature is disabled by configuration.');
      }
      return next();
    }
    if (req.method === 'GET' && (req.path === '/' || req.path === '/server'))
      return res.redirect('/databases');
    if (!config.viewerConnection || !viewerRoute(req.method, req.path))
      return res.status(403).send('Your account does not have access to this operation.');
    const match = req.path.match(/^\/db\/([^/]+)/);
    let database;
    try { database = match ? decodeURIComponent(match[1]) : /^\/api\/tree\/?$/.test(req.path) ? req.query.db : undefined; }
    catch { return res.sendStatus(400); }
    if (database !== undefined && database !== '' && (typeof database !== 'string' || !canAccess(user, database))) {
      accounts.audit(user.username, 'access denied', typeof database === 'string' ? database : '', '403');
      return res.status(403).send('You have not been granted access to this database.');
    }
    // Never use a user's session-supplied connection for a restricted account.
    req.session.conn = { ...config.viewerConnection };
    res.locals.conn = req.session.conn;
    next();
  };
}

export function sameOrigin(req, config) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const expected = config.publicOrigin || `${req.protocol}://${req.get('host')}`;
  return req.get('origin') === expected;
}
