// Auto draft: the app picking the top of a manager's list for them when their turn comes up.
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
const keyOf = (name) => d.field.find((g) => g.name === name).key;
const picksFor = (draft, name) => draft.picks.filter((p) => p.managerId === mid(name)).map((p) => p.name);

test('setup: two managers, two rounds, a six man field', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Masters', managers: [{ name: 'Walker', pin: '1111' }, { name: 'Cody', pin: '2222' }], settings: { starters: 2, rounds: 2, counting: 2 } }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy\nJon Rahm\nLudvig Aberg\nXander Schauffele\nCollin Morikawa' }, true)).data;
  assert.equal(d.field.length, 6);
  assert.equal(d.totalPicks, 4);
});

test('the switch is off by default and saves with the list', async () => {
  const r = await call('POST', `/draft/${d.id}/watchlist`, { managerId: mid('Walker'), pin: '1111' });
  assert.equal(r.data.auto, false);
  const saved = await call('POST', `/draft/${d.id}/watchlist`, { managerId: mid('Walker'), pin: '1111', keys: [keyOf('Jon Rahm'), keyOf('Rory McIlroy')] });
  assert.equal(saved.data.auto, false, 'saving a list does not switch it on');
});

test('a list with the switch off is never drafted from', async () => {
  d = (await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true)).data;
  assert.equal(d.picks.length, 0, 'Walker is up but nothing was taken for him');
  assert.equal(d.onClock.managerId, mid('Walker'));
});

test('switching it on while you are already up picks for you right away', async () => {
  const r = await call('POST', `/draft/${d.id}/watchlist`, { managerId: mid('Walker'), pin: '1111', auto: true });
  assert.equal(r.data.auto, true);
  d = (await call('GET', `/draft/${d.id}`)).data;
  assert.deepEqual(picksFor(d, 'Walker'), ['Jon Rahm'], 'took the top of his list, not the top of the field');
  assert.equal(d.onClock.managerId, mid('Cody'), 'and it stopped there, because Cody has not switched it on');
});

test("someone else's pick rolls on to the next manager who has it on, skipping no turns", async () => {
  // Cody has it on with a list of two. Walker still has it on with Rory left.
  await call('POST', `/draft/${d.id}/watchlist`, { managerId: mid('Cody'), pin: '2222', keys: [keyOf('Scottie Scheffler'), keyOf('Jon Rahm'), keyOf('Ludvig Aberg')], auto: true });
  d = (await call('GET', `/draft/${d.id}`)).data;
  // Cody's turn, then the snake brings it back to Cody, then Walker: all three are automatic.
  assert.deepEqual(picksFor(d, 'Cody'), ['Scottie Scheffler', 'Ludvig Aberg'], 'Jon Rahm was gone, so it moved down his list');
  assert.deepEqual(picksFor(d, 'Walker'), ['Jon Rahm', 'Rory McIlroy']);
  assert.equal(d.picks.length, 4);
  assert.equal(d.status, 'live', 'the draft closed itself out');
  assert.ok(d.picks.every((p) => p.byAuto), 'every pick is marked as automatic');
});

test('an empty or used up list hands the turn back rather than guessing', async () => {
  const other = (await call('POST', '/admin/drafts', { year: 2027, major: 'U.S. Open', managers: [{ name: 'Maldy', pin: '3333' }, { name: 'Zac', pin: '4444' }], settings: { starters: 1, rounds: 1, counting: 1 } }, true)).data;
  const full = (await call('POST', `/admin/draft/${other.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy' }, true)).data;
  const maldy = full.managers.find((m) => m.name === 'Maldy').id;
  // Switched on with nothing on the list
  await call('POST', `/draft/${other.id}/watchlist`, { managerId: maldy, pin: '3333', keys: [], auto: true });
  const open = (await call('POST', `/admin/draft/${other.id}/status`, { status: 'drafting' }, true)).data;
  assert.equal(open.picks.length, 0);
  assert.equal(open.onClock.managerId, maldy, 'still his turn, to pick by hand');
});

test('undoing an automatic pick switches that manager off, so the undo sticks', async () => {
  const t = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Open', managers: [{ name: 'Pete', pin: '5555' }, { name: 'Barton', pin: '6666' }], settings: { starters: 1, rounds: 1, counting: 1 } }, true)).data;
  const full = (await call('POST', `/admin/draft/${t.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy' }, true)).data;
  const pete = full.managers.find((m) => m.name === 'Pete').id;
  const scottie = full.field.find((g) => g.name === 'Scottie Scheffler').key;
  await call('POST', `/draft/${t.id}/watchlist`, { managerId: pete, pin: '5555', keys: [scottie], auto: true });
  const open = (await call('POST', `/admin/draft/${t.id}/status`, { status: 'drafting' }, true)).data;
  assert.equal(open.picks.length, 1, 'taken for Pete');
  const back = (await call('POST', `/admin/draft/${t.id}/undo`, {}, true)).data;
  assert.equal(back.picks.length, 0, 'and it stays undone');
  assert.equal(back.onClock.managerId, pete);
  const list = await call('POST', `/draft/${t.id}/watchlist`, { managerId: pete, pin: '5555' });
  assert.equal(list.data.auto, false);
  assert.deepEqual(list.data.keys, [scottie], 'his list is untouched');
});
