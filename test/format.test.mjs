// Format can be corrected after the draft, because the standings are worked out from the picks.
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
const save = (settings) => call('POST', `/admin/draft/${d.id}/settings`, { settings }, true);

test('setup: a two manager draft with three rounds in the books', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Masters', managers: [{ name: 'Walker' }, { name: 'Cody' }], settings: { rounds: 4, starters: 3, counting: 2 } }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'A A\nB B\nC C\nD D\nE E\nF F\nG G\nH H' }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true)).data;
  for (let i = 0; i < 6; i++) {
    const live = (await call('GET', `/draft/${d.id}`)).data;
    await call('POST', `/draft/${d.id}/pick`, { managerId: live.onClock.managerId, golferKey: live.field.find((f) => !live.picks.some((p) => p.key === f.key)).key }, true);
  }
  d = (await call('GET', `/admin/draft/${d.id}`, null, true)).data;
  assert.equal(d.picks.length, 6);
  assert.equal(Math.max(...d.picks.map((p) => p.round)), 3);
});

test('the scoring format can be changed with picks on the board', async () => {
  const r = await save({ starters: 2, counting: 1, penalty: 90 });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.starters, 2);
  assert.equal(r.data.settings.counting, 1);
  assert.equal(r.data.settings.penalty, 90);
  assert.equal(r.data.picks.length, 6, 'and the picks are untouched');
});

test('rounds can grow, so a short draft can be extended', async () => {
  const r = await save({ rounds: 6 });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.rounds, 6);
  assert.equal(r.data.totalPicks, 12);
});

test('rounds cannot shrink past a round that has already been drafted', async () => {
  const r = await save({ rounds: 2 });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /round 3 has already been drafted/);
  assert.equal((await call('GET', `/admin/draft/${d.id}`, null, true)).data.settings.rounds, 6, 'nothing changed');
});

test('shrinking back to exactly what was drafted is allowed', async () => {
  const r = await save({ rounds: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.rounds, 3);
});

test('the impossible combinations are still tidied up', async () => {
  const r = await save({ rounds: 3, starters: 9, counting: 9 });
  assert.equal(r.data.settings.starters, 3, 'more starters than rounds drafted makes no sense');
  assert.equal(r.data.settings.counting, 3, 'nor more counting scores than starters');
});

test('and the cut settings go along for the ride', async () => {
  const r = await save({ hasCut: false, cut: { top: 50, ties: false } });
  assert.equal(r.data.settings.hasCut, false);
  assert.deepEqual(r.data.settings.cut, { top: 50, ties: false });
});
