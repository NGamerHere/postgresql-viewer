import session from 'express-session';

export class BoundedSessionStore extends session.Store {
  constructor(maxSessions = 5000) {
    super();
    this.maxSessions = maxSessions;
    this.sessions = new Map();
    this.sweep = setInterval(() => this.prune(), 60_000);
    this.sweep.unref();
  }
  prune() {
    const now = Date.now();
    for (const [id, item] of this.sessions) if (item.expires <= now) this.sessions.delete(id);
  }
  get(id, callback) {
    const item = this.sessions.get(id);
    if (!item || item.expires <= Date.now()) {
      this.sessions.delete(id);
      return callback(null, null);
    }
    callback(null, JSON.parse(item.json));
  }
  set(id, value, callback = () => {}) {
    this.prune();
    if (!this.sessions.has(id) && this.sessions.size >= this.maxSessions)
      return callback(new Error('Session capacity reached. Try again later.'));
    const expires = new Date(value.cookie.expires).getTime();
    if (!Number.isFinite(expires)) return callback(new Error('Missing session expiry.'));
    this.sessions.set(id, { json: JSON.stringify(value), expires });
    callback(null);
  }
  touch(id, value, callback = () => {}) {
    const item = this.sessions.get(id);
    if (!item || item.expires <= Date.now()) return callback(null);
    const existing = JSON.parse(item.json);
    existing.cookie = value.cookie;
    this.set(id, existing, callback);
  }
  destroy(id, callback = () => {}) {
    this.sessions.delete(id);
    callback(null);
  }
}
