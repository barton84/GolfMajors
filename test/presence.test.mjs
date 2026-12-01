// Who is in the draft room: a heartbeat that rides on the poll the page already makes.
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
const mid = (name) => d.managers.find((m) => m.name === name).id;
const poll = async (who) => (await call('GET', `/draft/${d.id}${who ? `?here=${who}` : ''}`)).data;

test('setup', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Players', managers: [{ name: 'Walker' }, { name: 'Cody' }, { name: 'Pete' }], settings: { starters: 1, rounds: 1, counting: 1 } }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy\nJon Rahm' }, true)).data;
});

test('nobody is there until somebody looks', async () => {
  assert.deepEqual((await poll()).present, []);
});

test('polling the page is what marks you as here', async () => {
  assert.deepEqual((await poll(mid('Walker'))).present, [mid('Walker')]);
  assert.deepEqual((await poll(mid('Cody'))).present.sort(), [mid('Walker'), mid('Cody')].sort());
  // somebody just watching, without saying who they are, sees the others and adds nobody
  assert.equal((await poll()).present.length, 2);
  assert.ok(!(await poll()).present.includes(mid('Pete')));
});

test('a made up manager id is ignored rather than stored', async () => {
  const r = await poll('not-a-real-manager');
  assert.equal(r.present.length, 2);
  const { data } = await (await getStore()).get(`presence/${d.id}`);
  assert.ok(!('not-a-real-manager' in data.seen));
});

test('the timestamp is only rewritten now and then, not on every poll', async () => {
  const store = await getStore();
  const at = (await store.get(`presence/${d.id}`)).data.seen[mid('Walker')];
  for (let i = 0; i < 5; i++) await poll(mid('Walker'));
  assert.equal((await store.get(`presence/${d.id}`)).data.seen[mid('Walker')], at, 'five more polls, still one write');
});

test('people drop off once they stop polling', async () => {
  const store = await getStore();
  const stale = Date.now() - 60_000;
  await store.set(`presence/${d.id}`, { seen: { [mid('Walker')]: stale, [mid('Cody')]: Date.now() } });
  assert.deepEqual((await poll()).present, [mid('Cody')]);
});

test('once the draft is over the app stops reporting it at all', async () => {
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  assert.ok(Array.isArray((await poll(mid('Cody'))).present), 'reported while drafting');
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'live' }, true);
  assert.equal((await poll(mid('Cody'))).present, undefined);
});

test('a pause keeps the picks and stops anyone picking, and starting again carries on', async () => {
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  const live = (await call('GET', `/draft/${d.id}`)).data;
  await call('POST', `/draft/${d.id}/pick`, { managerId: live.onClock.managerId, golferKey: live.field[0].key }, true);
  const paused = (await call('POST', `/admin/draft/${d.id}/status`, { status: 'setup' }, true)).data;
  assert.equal(paused.picks.length, 1, 'the pick survives the pause');
  assert.equal(paused.onClock, null, 'and nobody can pick while it is paused');
  const back = (await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true)).data;
  assert.equal(back.picks.length, 1);
  assert.ok(back.onClock, 'the clock picks up where it left off');
});
