export function ah(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[i]}`;
}

export function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US');
}

export function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return '—';
  if (n < 1) return `${n.toFixed(2)} ms`;
  if (n < 1000) return `${n.toFixed(1)} ms`;
  return `${(n / 1000).toFixed(2)} s`;
}

export function timeAgo(date) {
  if (!date) return '—';
  const then = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (!Number.isFinite(then)) return '—';
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

export function formatUptime(seconds) {
  const n = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(n / 86400);
  const hours = Math.floor((n % 86400) / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${n % 60}s`;
  return `${n}s`;
}

export function truncate(text, max = 160) {
  const value = String(text);
  return value.length > max ? `${value.slice(0, max).slice(0, -1)}…` : value;
}

export function displayCell(value) {
  if (value === null || value === undefined) {
    return { isNull: true, text: 'NULL', full: 'NULL', isLong: false };
  }
  let text;
  if (value instanceof Date) text = value.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '');
  else if (Buffer.isBuffer(value)) text = `\\x${value.toString('hex')}`;
  else if (typeof value === 'object') {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  } else text = String(value);
  const isLong = text.length > 160 || text.includes('\n');
  return {
    isNull: false,
    text: isLong ? truncate(text.replace(/\n/g, ' ⏎ '), 160) : text,
    full: truncate(text, 4000),
    isLong,
  };
}

export function encodeKey(obj) {
  const json = JSON.stringify(obj, (key, value) => {
    if (value && typeof value === 'object' && value.type === 'Buffer' && Array.isArray(value.data)) {
      return { __buf: Buffer.from(value.data).toString('hex') };
    }
    return value;
  });
  return Buffer.from(json, 'utf8').toString('base64url');
}

export function decodeKey(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'), (key, item) => {
      if (item && typeof item === 'object' && typeof item.__buf === 'string' && Object.keys(item).length === 1) {
        return Buffer.from(item.__buf, 'hex');
      }
      return item;
    });
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function intParam(value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

export function pick(obj, keys) {
  const out = {};
  for (const key of keys) if (obj[key] !== undefined) out[key] = obj[key];
  return out;
}

export function buildUrl(base, params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${base}?${qs}` : base;
}

export function enc(value) {
  return encodeURIComponent(String(value ?? ''));
}

export function safeFilename(name) {
  return String(name).replace(/[^a-zA-Z0-9._-]+/g, '-');
}
