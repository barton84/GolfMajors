// Reactions on picks: one of a fixed set of emoji, toggled per person, PIN protected.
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
const mid = (name) => d.managers.find((m) => m.name === name).id;

test('setup: a draft with one pick', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Open Championship', managers: [{ name: 'Walker', pin: '1111' }, { name: 'Cody', pin: '2222' }] }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy\nJon Rahm' }, true)).data;
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  d = (await call('POST', `/draft/${d.id}/pick`, { golferKey: d.field[0].key }, true)).data;
  assert.equal(d.picks.length, 1);
});

test('reacting adds your name, and reacting again takes it off', async () => {
  let r = await call('POST', `/draft/${d.id}/react`, { managerId: mid('Cody'), pin: '2222', n: 1, emoji: '🔥' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.picks[0].rx, { '🔥': ['Cody'] });
  r = await call('POST', `/draft/${d.id}/react`, { managerId: mid('Walker'), pin: '1111', n: 1, emoji: '🔥' });
  assert.deepEqual(r.data.picks[0].rx, { '🔥': ['Cody', 'Walker'] });
  r = await call('POST', `/draft/${d.id}/react`, { managerId: mid('Cody'), pin: '2222', n: 1, emoji: '🔥' });
  r = await call('POST', `/draft/${d.id}/react`, { managerId: mid('Walker'), pin: '1111', n: 1, emoji: '🔥' });
  assert.equal(r.data.picks[0].rx, undefined, 'no empty reaction object left behind');
});

test('a wrong PIN, an unknown emoji or a missing pick is refused', async () => {
  assert.equal((await call('POST', `/draft/${d.id}/react`, { managerId: mid('Cody'), pin: '9999', n: 1, emoji: '🔥' })).status, 403);
  assert.equal((await call('POST', `/draft/${d.id}/react`, { managerId: mid('Cody'), pin: '2222', n: 1, emoji: '💩' })).status, 400);
  assert.equal((await call('POST', `/draft/${d.id}/react`, { managerId: mid('Cody'), pin: '2222', n: 7, emoji: '🔥' })).status, 404);
});

test('a reaction does not move the draft along', async () => {
  const before = (await call('GET', `/draft/${d.id}`)).data;
  await call('POST', `/draft/${d.id}/react`, { managerId: mid('Cody'), pin: '2222', n: 1, emoji: '🐐' });
  const after = (await call('GET', `/draft/${d.id}`)).data;
  assert.equal(after.picks.length, before.picks.length);
  assert.deepEqual(after.onClock, before.onClock);
});
