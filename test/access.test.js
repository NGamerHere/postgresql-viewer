import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ejs from 'ejs';
import { Accounts, verifyPassword, parseGrants, canAccess } from '../src/accounts.js';
import { viewerRoute } from '../src/access.js';
import { config } from '../src/config.js';
import { createApp } from '../src/app.js';
import pg from 'pg';

test('every EJS template compiles', () => {
  for (const file of fs.readdirSync('views', { recursive: true }).filter(f => f.endsWith('.ejs'))) {
    ejs.compile(fs.readFileSync(path.join('views', file), 'utf8'), { filename: file });
  }
});
test('viewer route policy is deny by default', () => {
  for (const url of ['/databases', '/api/tree/', '/db/stage', '/db/stage/t/orders/browse', '/db/stage/t/orders/structure'])
    assert.equal(viewerRoute('GET', url), true);
  for (const url of ['/admin', '/server', '/connect', '/db/stage/sql', '/db/stage/export/download', '/db/stage/t/orders/import', '/db/stage/t/orders/edit', '/db/stage/t/orders/delete'])
    assert.equal(viewerRoute('GET', url), false);
  assert.equal(viewerRoute('POST', '/db/stage/t/orders/browse'), false);
  assert.deepEqual(parseGrants('stage\nanalytics\nstage'), ['stage','analytics']);
  assert.equal(canAccess({enabled:true,role:'viewer',databases:['stage']}, 'prod'), false);
});
test('account persistence and HTTP authorization / revocation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const accounts = new Accounts(dir);
  await accounts.bootstrap('owner', 'owner-password-123');
  assert.equal(await verifyPassword('wrong', accounts.get('owner').passwordHash), false);
  assert.equal(await verifyPassword('owner-password-123', accounts.get('owner').passwordHash), true);
  assert.ok(!fs.readFileSync(accounts.filename,'utf8').includes('owner-password-123'));
  assert.equal(new Accounts(dir).get('owner').role, 'admin');
  config.hasDefaultConnection = false;
  config.viewerConnection = { host:'localhost', port:5432, user:'test_reader', password:'test', database:'postgres', readOnly:true };
  config.secureCookies = false;
  config.publicOrigin = '';
  // Mock the PostgreSQL transport; actual Express routes and sessions are exercised.
  const calls = [];
  const original = pg.Pool.prototype.query;
  pg.Pool.prototype.query = async function(sql, params) {
    calls.push({sql, params});
    if (sql.includes('FROM pg_database d')) return {rows: [
      {name:'stage',size_bytes:1,owner:'owner',encoding:'UTF8',is_template:false},
      {name:'prod',size_bytes:2,owner:'owner',encoding:'UTF8',is_template:false},
    ].filter(row => !params?.[0] || params[0].includes(row.name))};
    return {rows:[]};
  };
  t.after(() => {pg.Pool.prototype.query = original;});
  const server = createApp(accounts).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (url, {cookie, body, badOrigin, method = body ? 'POST' : 'GET'} = {}) =>
    fetch(origin + url, {method, redirect:'manual', headers:{
      ...(cookie ? {cookie} : {}), ...(body ? {'content-type':'application/x-www-form-urlencoded', origin:badOrigin || origin} : {}),
    }, ...(body ? {body:new URLSearchParams(body)} : {})});
  const signin = async (username,password) => {
    const res = await request('/login',{body:{username,password}});
    assert.equal(res.status,302);
    return res.headers.get('set-cookie').split(';')[0];
  };
  assert.equal((await request('/db/prod')).status,302);
  assert.equal((await request('/api/tree?db=prod')).status,401);
  const loginPage = await request('/login');
  assert.equal(loginPage.status,200);
  assert.equal(loginPage.headers.get('referrer-policy'),'same-origin');
  const admin = await signin('owner','owner-password-123');
  const panel = await request('/admin',{cookie:admin});
  assert.equal(panel.status,200);
  assert.match(await panel.text(),/Access management/);
  const newUser = {username:'reader',password:'reader-password-123',databases:'stage'};
  assert.equal((await request('/admin/users',{cookie:admin,body:newUser,badOrigin:'https://evil.invalid'})).status,403);
  assert.equal((await request('/admin/users',{cookie:admin,body:newUser})).status,302);
  const viewer = await signin('reader','reader-password-123');
  const list = await request('/api/databases',{cookie:viewer});
  assert.equal(list.status,200);
  assert.deepEqual((await list.json()).databases.map(d=>d.name),['stage']);
  const page = await request('/databases',{cookie:viewer});
  assert.equal(page.status,200);
  assert.match(await page.text(),/Your databases/);
  const before = calls.length;
  for (const url of ['/db/prod','/db/%70rod','/db/prod/t/orders/browse','/api/tree?db=prod','/api/tree/?db=prod','/api/tree?db[]=stage','/db/stage/sql','/db/stage/export/download','/db/stage/t/orders/export/download','/server/','/admin','/connect'])
    assert.equal((await request(url,{cookie:viewer})).status,403, url);
  assert.equal((await request('/db/stage/t/orders/delete',{cookie:viewer,body:{key:'1'}})).status,403);
  assert.equal(calls.length,before);
  assert.equal((await request('/admin/users/reader',{cookie:admin,body:{databases:'prod',enabled:'on'}})).status,302);
  assert.equal((await request('/api/databases',{cookie:viewer})).status,401);
  const next = await signin('reader','reader-password-123');
  assert.equal((await request('/db/stage',{cookie:next})).status,403);
  assert.equal((await request('/admin/users/reader',{cookie:admin,body:{databases:'prod'}})).status,302);
  assert.equal((await request('/api/databases',{cookie:next})).status,401);
  assert.equal((await request('/login',{body:{username:'reader',password:'reader-password-123'}})).status,401);
  assert.ok(accounts.recentAudit().some(e=>e.action==='update viewer access'));
});
