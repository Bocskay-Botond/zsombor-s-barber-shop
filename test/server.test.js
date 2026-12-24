// npm test — a szerver ideiglenes mappába másolt példányát indítja friss adatbázissal,
// így a projektben lévő barber.db-hez sosem nyúl.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fork, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const BASE = 'http://127.0.0.1:8799';
const PASSWORD = 'proba-jelszo-1';
const NOW = '2026-07-06T08:20:00Z'; // hétfő, Budapesten 10:20
const HOUR = 3600e3;

async function start(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barber-teszt-'));
  for (const f of ['server.js', 'db.js', 'public', 'deploy']) fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  const fullEnv = {
    ...process.env, NODE_PATH: path.join(ROOT, 'node_modules'), PORT: '8799', TZ: 'UTC', FAKE_NOW: NOW,
    ADMIN_PASSWORD: PASSWORD, JWT_SECRET: 'csak-teszthez-hasznalt-titok', TRUST_PROXY: 'true', ...env
  };
  const child = fork(path.join(dir, 'server.js'), { cwd: dir, env: fullEnv, execArgv: ['-r', path.join(__dirname, 'preload.js')], silent: true });
  t.after(async () => {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const [{ requestedHost }] = await once(child, 'message');

  const call = async (method, url, body, { token, ip = '198.51.100.1' } = {}) => {
    const r = await fetch(BASE + url, {
      method, body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(token && { Authorization: 'Bearer ' + token }) }
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return {
    dir, call, requestedHost, env: fullEnv,
    login: async (password = PASSWORD) => (await call('POST', '/api/auth/login', { username: 'admin', password })).body.token,
    book: (date, time, service_id, ip) => call('POST', '/api/bookings',
      { guest_name: 'Próba Vendég', email: 'proba@example.com', service_id, booking_date: date, booking_time: time }, { ip }),
    advance: async ms => { child.send(ms); await once(child, 'message'); }
  };
}

test('hibás tömörített kérés nem állítja le a szervert', async t => {
  const s = await start(t);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(BASE + '/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } },
      res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.write(Buffer.concat([zlib.gzipSync('{}'), Buffer.alloc(8)]));
    setTimeout(() => req.end('szemét a tömörített adat után'), 100);
  });
  assert.equal(status, 415);
  await new Promise(r => setTimeout(r, 300)); // a régi kód a válasz után omlott össze
  assert.equal((await s.call('GET', '/api/services')).status, 200);
});

test('UTC-s szerveren is budapesti idő szerint múlt el egy időpont', async t => {
  const s = await start(t);
  const { body } = await s.call('GET', '/api/availability?date=2026-07-06');
  const free = body.slots.filter(x => x.available).map(x => x.time);
  assert.equal(free[0], '10:30');
  assert.equal((await s.book('2026-07-06', '10:00', 2)).status, 400);
  assert.equal((await s.book('2026-07-06', '10:30', 2)).status, 201);
});

test('elutasított foglalás nem éleszthető újra egy átfedő foglalásra', async t => {
  const s = await start(t);
  const token = await s.login();
  const setStatus = (id, status) => s.call('PUT', `/api/admin/bookings/${id}/status`, { status }, { token });
  const a = (await s.book('2026-07-07', '09:00', 3)).body.id; // 90 perc
  assert.equal((await setStatus(a, 'rejected')).status, 200);
  const b = (await s.book('2026-07-07', '09:30', 2)).body.id; // 30 perc, a 90 percen belül
  assert.equal((await setStatus(b, 'confirmed')).status, 200);
  assert.equal((await setStatus(a, 'confirmed')).status, 409);
  assert.equal((await setStatus(b, 'rejected')).status, 200);
  assert.equal((await setStatus(a, 'confirmed')).status, 200); // felszabadult, most már mehet
  assert.equal((await setStatus(9999, 'confirmed')).status, 404);
});

test('egy IP-ről nem foglalható tele a naptár', async t => {
  const s = await start(t);
  let ok = 0;
  for (let day = 7; day <= 17; day++) { // két hét, naponta hat 90 perces időpont, 11 percenként hat kérés
    for (const time of ['09:00', '10:30', '12:00', '13:30', '15:00', '16:30'])
      if ((await s.book(`2026-07-${String(day).padStart(2, '0')}`, time, 3)).status === 201) ok++;
    await s.advance(11 * 60e3);
  }
  assert.ok(ok <= 30, `${ok} foglalás ment át egy IP-ről két óra alatt`);
  assert.equal((await s.book('2026-07-20', '09:00', 3, '198.51.100.2')).status, 201); // más vendég foglalhat
  await s.advance(24 * HOUR);
  assert.equal((await s.book('2026-07-20', '12:00', 3)).status, 201);
});

test('jelszócsere után a régi token érvénytelen, az új él', async t => {
  const s = await start(t);
  const stolen = await s.login();
  const token = await s.login();
  const r = await s.call('PUT', '/api/admin/password', { current_password: PASSWORD, new_password: 'uj-proba-jelszo' }, { token });
  assert.equal(r.status, 200);
  assert.equal((await s.call('GET', '/api/admin/bookings', null, { token: stolen })).status, 401);
  assert.equal((await s.call('GET', '/api/admin/bookings', null, { token: r.body.token })).status, 200);
  assert.ok(await s.login('uj-proba-jelszo'));
});

test('elgépelt jelenlegi jelszó nem 401 (attól az admin felület kiléptet)', async t => {
  const s = await start(t);
  const token = await s.login();
  const r = await s.call('PUT', '/api/admin/password', { current_password: 'rossz', new_password: 'uj-proba-jelszo' }, { token });
  assert.equal(r.status, 400);
  assert.equal((await s.call('GET', '/api/admin/stats', null, { token })).status, 200);
});

test('proxy mögött csak a loopbacken figyel, különben hamis X-Forwarded-For kerülné meg a korlátot', async t => {
  assert.equal((await start(t)).requestedHost, '127.0.0.1');
});

test('mentés futó szerverről és jelszó-visszaállítás adatvesztés nélkül', async t => {
  const s = await start(t);
  await s.book('2026-07-08', '09:00', 2);
  const run = file => execFileSync(process.execPath, [path.join(s.dir, 'deploy', file)], { env: s.env, encoding: 'utf8' });

  run('backup.js');
  const [file] = fs.readdirSync(path.join(s.dir, 'backups'));
  const Database = require('better-sqlite3');
  const copy = new Database(path.join(s.dir, 'backups', file), { readonly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) c FROM bookings').get().c, 1);
  copy.close();

  const old = await s.login();
  const password = run('reset-password.js').match(/[0-9a-f]{16}/)[0];
  assert.equal((await s.call('GET', '/api/admin/stats', null, { token: old })).status, 401);
  const list = await s.call('GET', '/api/admin/bookings', null, { token: await s.login(password) });
  assert.equal(list.body.length, 1);
});

test('admin végpontok token, rossz kulcs és „alg: none” mellett zárva; a publikus válaszban nincs személyes adat', async t => {
  const s = await start(t);
  await s.book('2026-07-08', '09:00', 2);
  const jwt = require('jsonwebtoken');
  const forged = [undefined, 'x', jwt.sign({ id: 1 }, 'csak-teszthez-hasznalt-titokk'), jwt.sign({ id: 1 }, '', { algorithm: 'none' }), jwt.sign({ id: { a: 1 } }, 'k')];
  const routes = [...fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').matchAll(/app\.(get|post|put|delete)\('(\/api\/admin[^']*)'/g)];
  assert.ok(routes.length >= 13);
  for (const [, method, url] of routes)
    for (const token of forged)
      assert.equal((await s.call(method.toUpperCase(), url.replace(':id', '1'), null, { token })).status, 401, `${method} ${url}`);
  for (const url of ['/api/availability?date=2026-07-08', '/api/week-availability?start_date=2026-07-06', '/api/services', '/api/settings/public'])
    assert.doesNotMatch(JSON.stringify((await s.call('GET', url)).body), /Próba|example\.com/);
});
