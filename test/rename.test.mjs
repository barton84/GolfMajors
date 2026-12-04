// Changing somebody's name without losing what they have done.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');
const { renameInDraft } = await import('../lib/people.mjs');

let token, a, b;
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

test('setup: two tournaments, a PIN and a photo', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  a = (await call('POST', '/admin/drafts', { year: 2024, major: 'The Masters', managers: [{ name: 'Woofter', pin: '9999' }, { name: 'Cody' }] }, true)).data;
  b = (await call('POST', '/admin/drafts', { year: 2025, major: 'The Open', managers: [{ name: 'Woofter' }, { name: 'Walker' }] }, true)).data;
  await call('POST', '/admin/people', { name: 'Woofter', action: 'avatar', image: `data:image/png;base64,${PNG}` }, true);
  await call('PUT', '/admin/winners', { winners: [
    { year: 2024, tournament: 'The Masters', winner: 'Woofter', runnerUp: 'Cody' },
    { year: 2025, tournament: 'The Open', winner: 'Walker/Woofter*', runnerUp: 'Woofter' },
    { year: 2023, tournament: 'The Open', winner: 'Cody', runnerUp: 'Walker' },
  ] }, true);
});

test('a preview says what will change and changes nothing', async () => {
  const r = await call('POST', '/admin/rename-person', { from: 'Woofter', to: 'Erik' }, true);
  assert.equal(r.status, 200);
  assert.equal(r.data.plan.from, 'Woofter');
  assert.equal(r.data.plan.to, 'Erik');
  assert.equal(r.data.plan.tournaments.length, 2);
  assert.equal(r.data.plan.winnerRows, 2);
  assert.equal(r.data.plan.keepsPin, true);
  assert.equal(r.data.plan.keepsPhoto, true);
  assert.deepEqual(await names(a.id), ['Woofter', 'Cody']);
});

test('it refuses a name somebody else already uses', async () => {
  const pre = await call('POST', '/admin/rename-person', { from: 'Woofter', to: 'Cody' }, true);
  assert.equal(pre.data.plan.taken, true);
  assert.equal(pre.data.plan.takenName, 'Cody');
  const r = await call('POST', '/admin/rename-person', { from: 'Woofter', to: 'Cody', apply: true }, true);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Merge/);
  assert.deepEqual(await names(a.id), ['Woofter', 'Cody']);
});

test('renaming rewrites every tournament and the winners list', async () => {
  const r = await call('POST', '/admin/rename-person', { from: 'Woofter', to: 'Erik', apply: true }, true);
  assert.equal(r.status, 200);
  assert.deepEqual(await names(a.id), ['Erik', 'Cody']);
  assert.deepEqual(await names(b.id), ['Erik', 'Walker']);

  const { winners } = (await call('GET', '/history')).data;
  assert.equal(winners[0].winner, 'Erik');
  assert.equal(winners[1].winner, 'Walker/Erik*', 'the shared-win marker survives');
  assert.equal(winners[1].runnerUp, 'Erik');
  assert.equal(winners[2].winner, 'Cody', 'everybody else is left alone');
});

test('the old name is gone and the new one has the history', async () => {
  const people = (await call('GET', '/admin/people', null, true)).data.people.map((p) => p.name);
  assert.ok(!people.includes('Woofter'));
  const erik = await person('Erik');
  assert.equal(erik.tournaments.length, 2);
  assert.equal(erik.hasPin, true);
});

test('the PIN still works under the new name', async () => {
  const d = (await call('GET', `/draft/${a.id}`)).data;
  const mid = d.managers.find((m) => m.name === 'Erik').id;
  const ok = await call('POST', `/draft/${a.id}/watchlist`, { managerId: mid, pin: '9999', keys: [] });
  assert.equal(ok.status, 200);
  const bad = await call('POST', `/draft/${a.id}/watchlist`, { managerId: mid, pin: '0000', keys: [] });
  assert.equal(bad.status, 403, 'and a wrong one is still refused');
});

test('the photo moves to the new name and the old file goes', async () => {
  assert.equal((await call('GET', '/avatar/erik')).status, 200);
  assert.equal((await call('GET', '/avatar/woofter')).status, 404);
  assert.ok((await person('Erik')).avatar);
});

test('a respelling of the same name is allowed and keeps the photo', async () => {
  const r = await call('POST', '/admin/rename-person', { from: 'Erik', to: 'Erik W', apply: true }, true);
  assert.equal(r.status, 200);
  assert.deepEqual(await names(a.id), ['Erik W', 'Cody']);
  assert.equal((await call('GET', '/avatar/erik-w')).status, 200);
  assert.ok((await person('Erik W')).avatar);
  await call('POST', '/admin/rename-person', { from: 'Erik W', to: 'Erik', apply: true }, true);
});

test('renaming to the name they already have does nothing', async () => {
  const r = await call('POST', '/admin/rename-person', { from: 'Erik', to: 'Erik', apply: true }, true);
  assert.equal(r.status, 200);
  assert.equal(r.data.renamed.unchanged, true);
  assert.deepEqual(await names(a.id), ['Erik', 'Cody']);
});

test('extra spaces are tidied rather than kept', async () => {
  const r = await call('POST', '/admin/rename-person', { from: 'Erik', to: '  Erik   Woofter  ' }, true);
  assert.equal(r.data.plan.to, 'Erik Woofter');
});

test('an empty name, an overlong one, and a stranger are all refused', async () => {
  assert.equal((await call('POST', '/admin/rename-person', { from: 'Erik', to: '  ' }, true)).status, 400);
  assert.equal((await call('POST', '/admin/rename-person', { from: 'Erik', to: 'x'.repeat(41) }, true)).status, 400);
  assert.equal((await call('POST', '/admin/rename-person', { from: 'Nobody', to: 'Someone' }, true)).status, 404);
});

test('it needs the admin', async () => {
  assert.equal((await call('POST', '/admin/rename-person', { from: 'Erik', to: 'Nope' })).status, 401);
});

test('a finished tournament keeps its own standings, and those get the new name too', async () => {
  // A tournament read in from the old spreadsheets: the leaderboard, the side bet and the
  // recorded order all carry the manager's name separately from the manager list.
  const sheet = {
    year: 2021, tournament: 'The Open', rounds: 2, par: 71,
    managers: ['Oldname', 'Walker'],
    picks: [
      { round: 1, slot: 1, manager: 'Oldname', name: 'One', key: 'one' },
      { round: 1, slot: 2, manager: 'Walker', name: 'Two', key: 'two' },
      { round: 2, slot: 1, manager: 'Walker', name: 'Three', key: 'three' },
      { round: 2, slot: 2, manager: 'Oldname', name: 'Four', key: 'four' },
    ],
    standings: [{ manager: 'Oldname', rank: 1, strokes: 550 }, { manager: 'Walker', rank: 2, strokes: 560 }],
    golfers: [
      { key: 'one', name: 'One', rounds: [68, 68, 68, 68], pos: '1', status: 'active' },
      { key: 'two', name: 'Two', rounds: [70, 70, 70, 70], pos: 'T4', status: 'active' },
      { key: 'three', name: 'Three', rounds: [72, 72, 72, 72], pos: 'T9', status: 'active' },
      { key: 'four', name: 'Four', rounds: [71, 71, 71, 71], pos: 'T6', status: 'active' },
    ],
  };
  const imported = (await call('POST', '/admin/import-history', { tournament: sheet, replace: true }, true)).data;
  const id = 'hist-2021-the-open';

  const before = (await call('GET', `/draft/${id}`)).data;
  assert.ok(before.final.leaderboard.teams.some((t) => t.manager === 'Oldname'), 'the stored standings start under the old name');

  assert.equal((await call('POST', '/admin/rename-person', { from: 'Oldname', to: 'Fresh', apply: true }, true)).status, 200);

  const after = (await call('GET', `/draft/${id}`)).data;
  assert.deepEqual(after.managers.map((m) => m.name).sort(), ['Fresh', 'Walker']);
  assert.ok(after.final.leaderboard.teams.some((t) => t.manager === 'Fresh'));
  assert.ok(!after.final.leaderboard.teams.some((t) => t.manager === 'Oldname'), 'nothing is still filed under the old name');
  assert.ok(!after.final.recordedOrder.includes('Oldname'));
  assert.ok(after.final.recordedOrder.includes('Fresh'));
  assert.ok(!(after.final.leaderboard.sideBet || []).some((s) => s.manager === 'Oldname'));
  // The golfers on the team carry an owner too.
  const owners = after.final.leaderboard.teams.flatMap((t) => [...t.lineup, ...t.bench, ...(t.replaced || [])].map((g) => g.owner));
  assert.ok(owners.every((o) => o !== 'Oldname'));

  // And the stats, which are built from those stored standings.
  const stats = (await call('GET', '/stats')).data;
  assert.ok(stats.all.career.some((c) => c.name === 'Fresh'));
  assert.ok(!stats.all.career.some((c) => c.name === 'Oldname'));
  assert.equal(imported.imported.winner, 'Oldname', 'the import itself was recorded before the rename');
});

test('every place a finished tournament writes the name is rewritten', () => {
  // Built by hand so each field is definitely populated, which a small import is not.
  const draft = {
    managers: [{ id: 'm1', name: 'Oldname' }, { id: 'm2', name: 'Walker' }],
    final: {
      recordedOrder: ['Oldname', 'Walker'],
      computedOrder: ['Walker', 'Oldname'],
      sideBetWinner: 'Oldname',
      leaderboard: {
        teams: [
          { managerId: 'm1', manager: 'Oldname', lineup: [{ owner: 'Oldname' }], bench: [{ owner: 'Oldname' }], replaced: [{ owner: 'Oldname' }] },
          { managerId: 'm2', manager: 'Walker', lineup: [{ owner: 'Walker' }], bench: [], replaced: [] },
        ],
        sideBet: [{ manager: 'Oldname', golfers: [{ owner: 'Oldname' }] }, { manager: 'Walker', golfers: [{ owner: 'Walker' }] }],
      },
    },
  };
  assert.equal(renameInDraft(draft, 'oldname', 'Fresh'), true);
  assert.equal(JSON.stringify(draft).includes('Oldname'), false, 'the old name is gone from every corner');
  assert.equal(draft.managers[0].name, 'Fresh');
  assert.deepEqual(draft.final.recordedOrder, ['Fresh', 'Walker']);
  assert.deepEqual(draft.final.computedOrder, ['Walker', 'Fresh']);
  assert.equal(draft.final.sideBetWinner, 'Fresh');
  assert.equal(draft.final.leaderboard.teams[0].manager, 'Fresh');
  assert.equal(draft.final.leaderboard.teams[0].bench[0].owner, 'Fresh');
  assert.equal(draft.final.leaderboard.teams[0].replaced[0].owner, 'Fresh');
  assert.equal(draft.final.leaderboard.sideBet[0].golfers[0].owner, 'Fresh');
  // Everyone else is untouched.
  assert.equal(draft.managers[1].name, 'Walker');
  assert.equal(draft.final.leaderboard.teams[1].manager, 'Walker');
  // And a draft that never had them says so.
  assert.equal(renameInDraft({ managers: [{ name: 'Walker' }] }, 'oldname', 'Fresh'), false);
});

test('a tournament still being drafted is renamed too, without a final to touch', () => {
  const live = { managers: [{ id: 'm1', name: 'Oldname' }], picks: [{ managerId: 'm1', name: 'One' }] };
  assert.equal(renameInDraft(live, 'oldname', 'Fresh'), true);
  assert.equal(live.managers[0].name, 'Fresh');
});
