import { config } from './config.js';
import {
  buildUrl,
  displayCell,
  enc,
  formatBytes,
  formatDuration,
  formatNumber,
  formatUptime,
  timeAgo,
} from './utils.js';
import { kindIcon, kindLabel } from './introspect.js';

export function attachLocals(req, res, next) {
  res.locals.appName = config.appName;
  res.locals.version = '1.1.0';
  res.locals.flash = req.session.flash || null;
  if (req.session.flash) delete req.session.flash;
  res.locals.conn = req.session.conn || null;
  res.locals.currentPath = req.path;

  const dbMatch = req.path.match(/^\/db\/([^/]+)/);
  res.locals.currentDb = dbMatch ? decodeURIComponent(dbMatch[1]) : '';
  res.locals.db = res.locals.currentDb;
  res.locals.schema = null;
  res.locals.table = null;
  res.locals.page = '';
  res.locals.tabs = null;
  res.locals.details = null;

  res.locals.icon = (name, className = '') =>
    `<svg class="icon${className ? ` ${className}` : ''}" aria-hidden="true"><use href="/icons.svg#i-${name}"></use></svg>`;

  res.locals.displayCell = displayCell;
  res.locals.formatBytes = formatBytes;
  res.locals.formatNumber = formatNumber;
  res.locals.formatDuration = formatDuration;
  res.locals.formatUptime = formatUptime;
  res.locals.timeAgo = timeAgo;
  res.locals.kindIcon = kindIcon;
  res.locals.kindLabel = kindLabel;
  res.locals.buildUrl = buildUrl;
  res.locals.enc = enc;

  res.locals.dbUrl = (db) => `/db/${enc(db)}`;
  res.locals.tableUrl = (db, schema, table, tab = '', extra = {}) => {
    const base = `/db/${enc(db)}/t/${enc(table)}${tab ? `/${tab}` : ''}`;
    return buildUrl(base, { schema, ...extra });
  };
  res.locals.tableTabUrl = (db, schema, table, tab, extra = {}) =>
    res.locals.tableUrl(db, schema, table, tab, extra);

  next();
}

export function requireConnection(req, res, next) {
  if (!req.session.conn) {
    const target = encodeURIComponent(req.originalUrl);
    return res.redirect(config.allowManualConnection ? `/connect?next=${target}` : '/admin');
  }
  next();
}

export function flash(req, type, message) {
  req.session.flash = { type, message };
}

export function isAjax(req) {
  return req.path.startsWith('/api') || req.get('accept')?.includes('application/json');
}

