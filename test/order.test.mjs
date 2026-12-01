// Draft order: how it was decided is recorded, and everyone can see it.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

let token, d;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json() };
}
const order = (x) => x.order.map((id) => x.managers.find((m) => m.id === id).name);

test('setup', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Open', managers: ['Walker', 'Cody', 'Pete', 'Maldy', 'Zac', 'Erik'].map((name) => ({ name })) }, true)).data;
  assert.equal(d.orderSet, undefined, 'nothing claimed before anyone sets it');
});

test('randomizing records that it was the app that did it', async () => {
  d = (await call('POST', `/admin/draft/${d.id}/order`, { randomize: true }, true)).data;
  assert.equal(d.orderSet.how, 'random');
  assert.equal(d.orderSet.rolls, 1);
  assert.ok(Date.now() - new Date(d.orderSet.at).getTime() < 5000);
  assert.deepEqual([...order(d)].sort(), ['Cody', 'Erik', 'Maldy', 'Pete', 'Walker', 'Zac'], 'everyone is still in there exactly once');
});

test('re-rolls are counted rather than quietly overwritten', async () => {
  d = (await call('POST', `/admin/draft/${d.id}/order`, { randomize: true }, true)).data;
  assert.equal(d.orderSet.rolls, 2);
  d = (await call('POST', `/admin/draft/${d.id}/order`, { randomize: true }, true)).data;
  assert.equal(d.orderSet.rolls, 3);
});

test('setting it by hand says so, and keeps the re-roll count', async () => {
  const flipped = [...d.order].reverse();
  d = (await call('POST', `/admin/draft/${d.id}/order`, { order: flipped }, true)).data;
  assert.equal(d.orderSet.how, 'manual');
  assert.equal(d.orderSet.rolls, 3, 'the earlier randomizing is still on the record');
  assert.deepEqual(d.order, flipped);
});

test('saving the same order again does not restamp it', async () => {
  const before = d.orderSet.at;
  await new Promise((r) => setTimeout(r, 5));
  d = (await call('POST', `/admin/draft/${d.id}/order`, { order: [...d.order] }, true)).data;
  assert.equal(d.orderSet.at, before);
});

test('every manager can see it, not just the admin', async () => {
  const pub = (await call('GET', `/draft/${d.id}`)).data;
  assert.deepEqual(pub.orderSet, d.orderSet);
});

test('a bad order is refused and changes nothing', async () => {
  const good = [...d.order];
  const dupe = await call('POST', `/admin/draft/${d.id}/order`, { order: [good[0], ...good.slice(0, 5)] }, true);
  assert.equal(dupe.status, 400);
  assert.deepEqual((await call('GET', `/draft/${d.id}`)).data.order, good);
});

test('once picks are made the order is locked', async () => {
  await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy' }, true);
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  const live = (await call('GET', `/draft/${d.id}`)).data;
  await call('POST', `/draft/${d.id}/pick`, { managerId: live.onClock.managerId, golferKey: live.field[0].key }, true);
  const r = await call('POST', `/admin/draft/${d.id}/order`, { randomize: true }, true);
  assert.equal(r.status, 400);
});
