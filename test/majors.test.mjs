// Which tournaments count as majors, and keeping the records apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAJOR_TITLES, majorName, isMajorName, isMajorDraft, byMajorOrder, knownTournament } from '../lib/majors.mjs';

test('the four are majors however they are spelled', () => {
  for (const n of ['The Masters', 'masters', 'PGA', 'pga championship', 'US Open', 'u.s. open', 'The Open', 'open championship']) {
    assert.equal(isMajorName(n), true, n);
  }
});

test('The Players and anything else are not, by default', () => {
  assert.equal(isMajorName('The Players'), false);
  assert.equal(isMajorName('the players championship'), false);
  assert.equal(isMajorName('Biltmore Championship Asheville'), false);
  assert.equal(isMajorName('Other'), false);
  assert.equal(isMajorName(''), false);
  assert.equal(isMajorName(undefined), false);
});

test('spellings land on one name', () => {
  assert.equal(majorName('us open'), 'U.S. Open');
  assert.equal(majorName('  THE OPEN CHAMPIONSHIP '), 'The Open');
  assert.equal(majorName('Biltmore'), 'Biltmore', 'anything unknown is left alone');
  assert.equal(knownTournament('Biltmore'), null);
  assert.equal(knownTournament('masters'), 'The Masters');
});

test('a tournament that has been told what it is overrides its name', () => {
  // This is the 2023 Players: a regular event by name, but the group counted that one.
  assert.equal(isMajorDraft({ major: 'The Players', isMajor: true }), true);
  // And the other way: a Masters the group decided not to count.
  assert.equal(isMajorDraft({ major: 'The Masters', isMajor: false }), false);
  // No flag at all falls back to the name, which is what every old record does.
  assert.equal(isMajorDraft({ major: 'The Masters' }), true);
  assert.equal(isMajorDraft({ major: 'The Players' }), false);
  assert.equal(isMajorDraft(undefined), false);
});

test('majors sort in the order they are played, then the rest', () => {
  const list = ['Biltmore', 'The Open', 'The Players', 'The Masters', 'U.S. Open', 'PGA Championship'];
  assert.deepEqual([...list].sort(byMajorOrder), [...MAJOR_TITLES, 'Biltmore', 'The Players']);
});

// And end to end: creating, flagging, and the three scopes coming apart.
process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

let token;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const sheet = (year, tournament, winner) => ({
  year, tournament, rounds: 2, par: 72,
  managers: [winner, 'Walker'],
  picks: [
    { round: 1, slot: 1, manager: winner, name: 'One', key: 'one' },
    { round: 1, slot: 2, manager: 'Walker', name: 'Two', key: 'two' },
    { round: 2, slot: 1, manager: 'Walker', name: 'Three', key: 'three' },
    { round: 2, slot: 2, manager: winner, name: 'Four', key: 'four' },
  ],
  standings: [{ manager: winner, rank: 1, strokes: 550 }, { manager: 'Walker', rank: 2, strokes: 560 }],
  golfers: [
    { key: 'one', name: 'One', rounds: [68, 68, 68, 68], pos: '1', status: 'active' },
    { key: 'two', name: 'Two', rounds: [70, 70, 70, 70], pos: 'T4', status: 'active' },
    { key: 'three', name: 'Three', rounds: [72, 72, 72, 72], pos: 'T9', status: 'active' },
    { key: 'four', name: 'Four', rounds: [71, 71, 71, 71], pos: 'T6', status: 'active' },
  ],
});

test('setup: two majors and one Players', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  for (const [y, t, w] of [[2021, 'The Masters', 'Ann'], [2022, 'The Open', 'Ann'], [2023, 'The Players', 'Bob']]) {
    assert.equal((await call('POST', '/admin/import-history', { tournament: sheet(y, t, w), replace: true }, true)).status, 200);
  }
});

test('the three scopes come apart, and the majors are the default view', async () => {
  const s = (await call('GET', '/stats')).data;
  assert.equal(s.all.tournaments, 3);
  assert.equal(s.majors.tournaments, 2);
  assert.equal(s.regular.tournaments, 1);
  assert.equal(s.majors.career.find((c) => c.name === 'Ann').wins, 2);
  assert.equal(s.regular.career.find((c) => c.name === 'Bob').wins, 1);
  assert.ok(!s.majors.career.some((c) => c.name === 'Bob'), 'Bob has never played a major');
  assert.equal(s.all.career.find((c) => c.name === 'Ann').played, 2);
});

test('marking one Players a major moves it, and leaves later ones alone', async () => {
  const id = 'hist-2023-the-players';
  assert.equal((await call('POST', `/admin/draft/${id}/settings`, { isMajor: true }, true)).status, 200);
  const s = (await call('GET', '/stats')).data;
  assert.equal(s.cached, false, 'the cache knows the flag changed');
  assert.equal(s.majors.tournaments, 3);
  assert.equal(s.regular.tournaments, 0);
  assert.equal(s.majors.career.find((c) => c.name === 'Bob').wins, 1);

  // A later Players is still a regular event.
  await call('POST', '/admin/import-history', { tournament: sheet(2024, 'The Players', 'Bob'), replace: true }, true);
  const after = (await call('GET', '/stats')).data;
  assert.equal(after.majors.tournaments, 3);
  assert.equal(after.regular.tournaments, 1);
});

test('Past Winners says which rows were majors', async () => {
  await call('PUT', '/admin/winners', { winners: [
    { year: 2021, tournament: 'The Masters', winner: 'Ann', draftId: 'hist-2021-the-masters' },
    { year: 2023, tournament: 'The Players', winner: 'Bob', draftId: 'hist-2023-the-players' },
    { year: 2024, tournament: 'The Players', winner: 'Bob', draftId: 'hist-2024-the-players' },
    { year: 2019, tournament: 'Some Scramble', winner: 'Walker' },
  ] }, true);
  const { winners } = (await call('GET', '/history')).data;
  assert.equal(winners.find((w) => w.year === 2021).isMajor, true);
  assert.equal(winners.find((w) => w.year === 2023).isMajor, true, 'the one that was flagged');
  assert.equal(winners.find((w) => w.year === 2024).isMajor, false, 'the one that was not');
  assert.equal(winners.find((w) => w.year === 2019).isMajor, false, 'no tournament to ask, so it goes by name');
});

test('a new draft is a major or not depending on what you pick', async () => {
  const a = (await call('POST', '/admin/drafts', { year: 2027, major: 'U.S. Open', managers: [] }, true)).data;
  assert.equal(a.isMajor, true);
  const b = (await call('POST', '/admin/drafts', { year: 2027, major: 'Other', name: '2027 Biltmore', managers: [] }, true)).data;
  assert.equal(b.isMajor, false);
  // And the admin can say otherwise.
  const c = (await call('POST', '/admin/drafts', { year: 2027, major: 'Other', name: '2027 Club Champs', isMajor: true, managers: [] }, true)).data;
  assert.equal(c.isMajor, true);
  const listed = (await call('GET', '/drafts')).data.drafts.find((d) => d.id === c.id);
  assert.equal(listed.isMajor, true, 'the list carries it, so pages can tag it without loading each one');
});

test('changing which tournament it is resets the default', async () => {
  const d = (await call('POST', '/admin/drafts', { year: 2028, major: 'The Masters', managers: [] }, true)).data;
  assert.equal(d.isMajor, true);
  const moved = (await call('POST', `/admin/draft/${d.id}/settings`, { major: 'Other' }, true)).data;
  assert.equal(moved.isMajor, false);
  const back = (await call('POST', `/admin/draft/${d.id}/settings`, { major: 'The Open' }, true)).data;
  assert.equal(back.isMajor, true);
  // Unless it is told in the same breath.
  const pinned = (await call('POST', `/admin/draft/${d.id}/settings`, { major: 'Other', isMajor: true }, true)).data;
  assert.equal(pinned.isMajor, true);
});

test('index entries saved before the flag existed still read as majors', async () => {
  // Live data from before 2026.12.04.4 has index entries with no isMajor at all. Reading that as
  // false tagged every imported major as Regular on Past Winners.
  const { getStore } = await import('../lib/store.mjs');
  const store = await getStore();
  const { data: idx } = await store.get('index');
  await store.set('index', { ...idx, drafts: idx.drafts.map(({ isMajor, ...e }) => e) });
  const { winners } = (await call('GET', '/history')).data;
  assert.equal(winners.find((w) => w.year === 2021).isMajor, true, 'a Masters with no flag is a major');
  assert.equal(winners.find((w) => w.year === 2024).isMajor, false, 'a Players with no flag is not');
  const listed = (await call('GET', '/drafts')).data.drafts;
  assert.equal(listed.find((d) => d.id === 'hist-2021-the-masters').isMajor, true, 'the list fills it in too');
});
