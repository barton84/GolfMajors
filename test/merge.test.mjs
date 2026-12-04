// Merging two records for one person. Names drift: the spreadsheets spell someone one way and
// the app another, and the history import then creates a second record for the same person.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

let token, a, b, both;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.startsWith('application/json') ? await res.json() : await res.arrayBuffer() };
}
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const names = async (id) => (await call('GET', `/draft/${id}`)).data.managers.map((m) => m.name);
const person = async (name) => (await call('GET', '/admin/people', null, true)).data.people.find((p) => p.name === name);

test('setup: two tournaments under Barton, one under Eric', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  a = (await call('POST', '/admin/drafts', { year: 2024, major: 'The Masters', managers: [{ name: 'Barton' }, { name: 'Cody' }] }, true)).data;
  b = (await call('POST', '/admin/drafts', { year: 2025, major: 'PGA Championship', managers: [{ name: 'Barton' }, { name: 'Walker' }] }, true)).data;
  both = (await call('POST', '/admin/drafts', { year: 2026, major: 'The Open', managers: [{ name: 'Eric', pin: '4444' }, { name: 'Cody' }] }, true)).data;
  await call('POST', '/admin/people', { name: 'Barton', action: 'avatar', image: `data:image/png;base64,${PNG}` }, true);
  await call('PUT', '/admin/winners', { winners: [
    { year: 2024, tournament: 'The Masters', winner: 'Barton', runnerUp: 'Cody' },
    { year: 2025, tournament: 'PGA Championship', winner: 'Walker/Barton*', runnerUp: 'Barton' },
    { year: 2026, tournament: 'The Open', winner: 'Cody', runnerUp: 'Eric' },
  ] }, true);
});

test('a preview says what would move and changes nothing', async () => {
  const r = await call('POST', '/admin/merge-people', { from: 'Barton', into: 'Eric' }, true);
  assert.equal(r.status, 200);
  const p = r.data.plan;
  assert.equal(p.from, 'Barton');
  assert.equal(p.into, 'Eric');
  assert.equal(p.tournaments.length, 2);
  assert.equal(p.winnerRows, 2);
  assert.equal(p.photoMoves, true);
  assert.equal(p.pinMoves, false);
  assert.deepEqual(p.clashes, []);
  assert.deepEqual(await names(a.id), ['Barton', 'Cody']);
  assert.ok(await person('Barton'));
});

test('it refuses when both names played the same tournament', async () => {
  const clash = (await call('POST', '/admin/drafts', { year: 2023, major: 'U.S. Open', managers: [{ name: 'Barton' }, { name: 'Eric' }] }, true)).data;
  const pre = await call('POST', '/admin/merge-people', { from: 'Barton', into: 'Eric' }, true);
  assert.deepEqual(pre.data.plan.clashes, [clash.name]);
  const r = await call('POST', '/admin/merge-people', { from: 'Barton', into: 'Eric', apply: true }, true);
  assert.equal(r.status, 409);
  assert.deepEqual(await names(clash.id), ['Barton', 'Eric']);
  await call('POST', `/admin/draft/${clash.id}/managers`, { managers: [{ name: 'Eric' }, { name: 'Cody' }] }, true);
});

test('applying renames them everywhere and leaves one record', async () => {
  const r = await call('POST', '/admin/merge-people', { from: 'Barton', into: 'Eric', apply: true }, true);
  assert.equal(r.status, 200);
  assert.deepEqual(await names(a.id), ['Eric', 'Cody']);
  assert.deepEqual(await names(b.id), ['Eric', 'Walker']);
  assert.deepEqual(await names(both.id), ['Eric', 'Cody']);

  const people = (await call('GET', '/admin/people', null, true)).data.people.map((p) => p.name);
  assert.ok(!people.includes('Barton'));
  assert.ok(people.includes('Eric'));
  const eric = await person('Eric');
  assert.equal(eric.tournaments.length, 4);
});

test('the winners list keeps its tie and shared-win notation', async () => {
  const { winners } = (await call('GET', '/history')).data;
  assert.equal(winners[0].winner, 'Eric');
  assert.equal(winners[1].winner, 'Walker/Eric*');
  assert.equal(winners[1].runnerUp, 'Eric');
  assert.equal(winners[2].runnerUp, 'Eric');
});

test('the photo follows them and the old one is gone', async () => {
  assert.equal((await call('GET', '/avatar/eric')).status, 200);
  assert.equal((await call('GET', '/avatar/barton')).status, 404);
  assert.ok((await person('Eric')).avatar);
});

test('an own PIN is not overwritten by the record being merged in', async () => {
  // Eric set a PIN at setup; Barton never had one, so nothing should have changed here.
  const eric = await person('Eric');
  assert.equal(eric.hasPin, true);
});

test('it will not merge a name into itself, or a name that is not there', async () => {
  assert.equal((await call('POST', '/admin/merge-people', { from: 'Eric', into: 'eric' }, true)).status, 400);
  assert.equal((await call('POST', '/admin/merge-people', { from: 'Eric', into: '' }, true)).status, 400);
});

test('it needs the admin', async () => {
  assert.equal((await call('POST', '/admin/merge-people', { from: 'Eric', into: 'Cody' })).status, 401);
});

test('a PIN carried over by a merge still works under the surviving name', async () => {
  const d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Players', managers: [{ name: 'Oldname', pin: '7777' }, { name: 'Cody' }] }, true)).data;
  // Newname has no PIN of its own, so Oldname's travels across.
  await call('POST', '/admin/drafts', { year: 2027, major: 'The Masters', managers: [{ name: 'Newname' }, { name: 'Walker' }] }, true);
  const r = await call('POST', '/admin/merge-people', { from: 'Oldname', into: 'Newname', apply: true }, true);
  assert.equal(r.status, 200);
  assert.equal(r.data.merged.pinMoves, true);

  const fresh = (await call('GET', `/draft/${d.id}`)).data;
  const mid = fresh.managers.find((m) => m.name === 'Newname').id;
  assert.equal((await call('POST', `/draft/${d.id}/watchlist`, { managerId: mid, pin: '7777', keys: [] })).status, 200);
  assert.equal((await call('POST', `/draft/${d.id}/watchlist`, { managerId: mid, pin: '1111', keys: [] })).status, 403);
});

test('a merge also reaches the standings stored on a finished tournament', async () => {
  const sheet = {
    year: 2020, tournament: 'The Masters', rounds: 2, par: 72,
    managers: ['Spellingone', 'Walker'],
    picks: [
      { round: 1, slot: 1, manager: 'Spellingone', name: 'One', key: 'one' },
      { round: 1, slot: 2, manager: 'Walker', name: 'Two', key: 'two' },
      { round: 2, slot: 1, manager: 'Walker', name: 'Three', key: 'three' },
      { round: 2, slot: 2, manager: 'Spellingone', name: 'Four', key: 'four' },
    ],
    standings: [{ manager: 'Spellingone', rank: 1, strokes: 550 }, { manager: 'Walker', rank: 2, strokes: 560 }],
    golfers: [
      { key: 'one', name: 'One', rounds: [68, 68, 68, 68], pos: '1', status: 'active' },
      { key: 'two', name: 'Two', rounds: [70, 70, 70, 70], pos: 'T4', status: 'active' },
      { key: 'three', name: 'Three', rounds: [72, 72, 72, 72], pos: 'T9', status: 'active' },
      { key: 'four', name: 'Four', rounds: [71, 71, 71, 71], pos: 'T6', status: 'active' },
    ],
  };
  await call('POST', '/admin/import-history', { tournament: sheet, replace: true }, true);
  // Spellingtwo plays a different year, so there is no clash.
  await call('POST', '/admin/drafts', { year: 2020, major: 'The Open', managers: [{ name: 'Spellingtwo' }, { name: 'Walker' }] }, true);

  assert.equal((await call('POST', '/admin/merge-people', { from: 'Spellingone', into: 'Spellingtwo', apply: true }, true)).status, 200);

  const after = (await call('GET', '/draft/hist-2020-the-masters')).data;
  assert.ok(after.managers.some((m) => m.name === 'Spellingtwo'));
  assert.ok(after.final.leaderboard.teams.some((t) => t.manager === 'Spellingtwo'));
  assert.ok(!after.final.leaderboard.teams.some((t) => t.manager === 'Spellingone'));
  assert.ok(!after.final.recordedOrder.includes('Spellingone'));
});
