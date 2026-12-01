// The admin usage page: counters only, admin only.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');
const { getStore } = await import('../lib/store.mjs');

let token, d;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json() };
}
const row = (u, name) => u.managers.find((m) => m.name === name);

test('setup', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Open', managers: [{ name: 'Walker', pin: '1111' }, { name: 'Cody' }] }, true)).data;
});

test('only the admin can see it', async () => {
  assert.equal((await call('GET', '/admin/usage')).status, 401);
});

test('opening a page is what records a visit', async () => {
  let u = (await call('GET', '/admin/usage', null, true)).data;
  assert.equal(row(u, 'Walker').lastSeen, null);
  assert.equal(row(u, 'Walker').visits, 0);

  await call('GET', `/draft/${d.id}?who=Walker`);
  u = (await call('GET', '/admin/usage', null, true)).data;
  assert.equal(row(u, 'Walker').visits, 1);
  assert.ok(Date.now() - row(u, 'Walker').lastSeen < 5000);
  assert.equal(row(u, 'Cody').visits, 0, 'nobody else is credited');
});

test('a run of page loads is one visit, not twenty', async () => {
  for (let i = 0; i < 20; i++) await call('GET', `/draft/${d.id}?who=Walker`);
  const u = (await call('GET', '/admin/usage', null, true)).data;
  assert.equal(row(u, 'Walker').visits, 1);
});

test('coming back after a long gap counts as a new visit', async () => {
  const store = await getStore();
  const { data } = await store.get('usage');
  const key = Object.keys(data.people).find((k) => data.people[k].name === 'Walker');
  data.people[key].lastSeen = Date.now() - 60 * 60_000;
  await store.set('usage', data);
  await call('GET', `/draft/${d.id}?who=Walker`);
  const u = (await call('GET', '/admin/usage', null, true)).data;
  assert.equal(row(u, 'Walker').visits, 2);
});

test('it reports what matters for draft night', async () => {
  const u = (await call('GET', '/admin/usage', null, true)).data;
  const w = row(u, 'Walker');
  assert.equal(w.pin.hasPin, true);
  assert.equal(row(u, 'Cody').pin.hasPin, false, 'Cody never set one');
  assert.equal(w.devices, 0);
  assert.equal(w.watchlist, 0);
  assert.equal(w.autoDraft, false);
  assert.equal(typeof w.picks, 'number');
});

test('someone no longer in the tournament is kept separately rather than lost', async () => {
  await call('GET', `/draft/${d.id}?who=Old Teammate`);
  const u = (await call('GET', '/admin/usage', null, true)).data;
  assert.ok(!u.managers.some((m) => m.name === 'Old Teammate'));
  assert.equal(u.others.find((o) => o.name === 'Old Teammate')?.visits, 1);
});

test('a name nobody recognises is still just a name, and nothing else is stored', async () => {
  await call('GET', `/draft/${d.id}?who=${encodeURIComponent('x'.repeat(200))}`);
  const { data } = await (await getStore()).get('usage');
  for (const p of Object.values(data.people)) {
    assert.ok(p.name.length <= 60, 'names are capped');
    assert.deepEqual(Object.keys(p).sort(), ['first', 'lastSeen', 'name', 'visits'], 'counters only');
  }
});
