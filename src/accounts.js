import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const namePattern = /^[a-z0-9][a-z0-9_.-]{2,63}$/;
export const normalizeName = value => String(value ?? '').trim().toLowerCase();
export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 256)
    throw new Error('Password must be at least 12 characters and at most 256 bytes.');
}
export async function hashPassword(password) {
  validatePassword(password);
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64);
  return salt + ':' + hash.toString('hex');
}
const dummyHash = '0'.repeat(32) + ':' + '0'.repeat(128);
export async function verifyPassword(password, encoded = dummyHash) {
  if (typeof password !== 'string' || Buffer.byteLength(password) > 256) return false;
  const [salt, hash] = encoded.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await scrypt(password, salt, 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
export function parseGrants(value) {
  const grants = [...new Set(String(value ?? '').split(/\r?\n/).map(v => v.trim()).filter(Boolean))];
  if (grants.length > 100 || grants.some(v => Buffer.byteLength(v) > 63 || /[\x00-\x1f]/.test(v)))
    throw new Error('Enter at most 100 valid database names, one per line.');
  return grants;
}
export function canAccess(user, db) {
  return Boolean(user?.enabled && (user.role === 'admin' || user.databases.includes(db)));
}
export class Accounts {
  constructor(directory) {
    this.directory = path.resolve(directory);
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.filename = path.join(this.directory, 'accounts.json');
    this.auditFile = path.join(this.directory, 'audit.jsonl');
    this.users = fs.existsSync(this.filename) ? JSON.parse(fs.readFileSync(this.filename, 'utf8')) : [];
    if (!Array.isArray(this.users)) throw new Error('Invalid account store.');
  }
  save(users) {
    const temp = this.filename + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(users, null, 2), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, this.filename);
      this.users = users;
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  async bootstrap(username, password) {
    if (this.users.length) {
      if (!this.users.some(u => u.role === 'admin' && u.enabled)) throw new Error('No enabled administrator.');
      return;
    }
    username = normalizeName(username);
    if (!namePattern.test(username)) throw new Error('Set ADMIN_USERNAME to a valid account name.');
    const passwordHash = await hashPassword(password);
    this.save([{ username, passwordHash, role: 'admin', enabled: true, databases: [], revision: crypto.randomUUID() }]);
  }
  get(username) { return this.users.find(u => u.username === username); }
  list() { return this.users.map(({ passwordHash, revision, ...u }) => u); }
  async create(username, password, databases) {
    username = normalizeName(username);
    if (!namePattern.test(username)) throw new Error('Username must contain 3–64 letters, numbers, dots, underscores or hyphens.');
    const passwordHash = await hashPassword(password);
    if (this.get(username)) throw new Error('Username already exists.');
    this.save([...this.users, { username, passwordHash, role: 'viewer', databases, enabled: true, revision: crypto.randomUUID() }]);
  }
  async update(username, { databases, enabled, password }) {
    const existing = this.get(username);
    if (!existing || existing.role !== 'viewer') throw new Error('Viewer account not found.');
    const hash = password ? await hashPassword(password) : null;
    const current = this.get(username);
    if (!current || current.revision !== existing.revision) throw new Error('Account changed; reload and retry.');
    this.save(this.users.map(u => u.username === username
      ? { ...u, databases, enabled, passwordHash: hash || u.passwordHash, revision: crypto.randomUUID() } : u));
  }
  async changePassword(username, currentPassword, newPassword) {
    const existing = this.get(username);
    if (!existing || !await verifyPassword(currentPassword, existing.passwordHash)) throw new Error('Current password is incorrect.');
    const passwordHash = await hashPassword(newPassword);
    if (this.get(username)?.revision !== existing.revision) throw new Error('Account changed; reload and retry.');
    this.save(this.users.map(u => u.username === username ? { ...u, passwordHash, revision: crypto.randomUUID() } : u));
  }
  audit(actor, action, target = '', status = '') {
    fs.appendFileSync(this.auditFile, JSON.stringify({ time: new Date().toISOString(), actor, action, target, status }) + '\n', { mode: 0o600 });
  }
  recentAudit() {
    if (!fs.existsSync(this.auditFile)) return [];
    // Read only the tail of the file, even for long-running installations.
    const fd = fs.openSync(this.auditFile, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - 256 * 1024);
      const buffer = Buffer.alloc(size - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      const lines = buffer.toString('utf8').trim().split('\n');
      if (start) lines.shift();
      return lines.slice(-200).reverse().flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    } finally { fs.closeSync(fd); }
  }
}
