// Taking back your own pick: only the last pick, only your own, only for a few seconds.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle, TAKE_BACK_MS } = await import('../lib/api.mjs');

let token, d;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json() };
}
const mid = (name) => d.managers.find((m) => m.name === name).id;

test('setup: a two-manager draft', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'U.S. Open', managers: [{ name: 'Walker', pin: '1111' }, { name: 'Cody', pin: '2222' }] }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy\nJon Rahm\nXander Schauffele' }, true)).data;
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
});

test('a manager can take back the pick they just made, and is on the clock again', async () => {
  let r = await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Walker'), pin: '1111', golferKey: d.field[0].key });
  assert.equal(r.status, 200);
  r = await call('POST', `/draft/${d.id}/take-back`, { managerId: mid('Walker'), pin: '1111', n: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.picks.length, 0);
  assert.equal(r.data.onClock.managerId, mid('Walker'));
});

test('someone else, a wrong PIN, or an older pick is refused', async () => {
  await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Walker'), pin: '1111', golferKey: d.field[0].key });
  assert.equal((await call('POST', `/draft/${d.id}/take-back`, { managerId: mid('Cody'), pin: '2222', n: 1 })).status, 403);
  assert.equal((await call('POST', `/draft/${d.id}/take-back`, { managerId: mid('Walker'), pin: '9999', n: 1 })).status, 403);
  await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Cody'), pin: '2222', golferKey: d.field[1].key });
  const r = await call('POST', `/draft/${d.id}/take-back`, { managerId: mid('Walker'), pin: '1111', n: 1 });
  assert.equal(r.status, 409, 'not once the next pick is in');
});

test('an admin pick made for someone else cannot be taken back by them', async () => {
  // Snake: Cody picks again at pick 3.
  const r0 = await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Walker'), golferKey: d.field[2].key }, true);
  assert.equal(r0.data.picks.at(-1).managerId, mid('Cody'));
  const r = await call('POST', `/draft/${d.id}/take-back`, { managerId: mid('Cody'), pin: '2222', n: 3 });
  assert.equal(r.status, 403);
});

test('after the window it is too late', async () => {
  const realNow = Date.now;
  const r1 = await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Walker'), pin: '1111', golferKey: d.field[3].key });
  assert.equal(r1.status, 200);
  Date.now = () => realNow() + TAKE_BACK_MS + 1000;
  try {
    const r = await call('POST', `/draft/${d.id}/take-back`, { managerId: mid('Walker'), pin: '1111', n: 4 });
    assert.equal(r.status, 409);
  } finally { Date.now = realNow; }
});
