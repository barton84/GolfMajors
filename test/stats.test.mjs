// Career records built from finished tournaments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStats, posNumber } from '../lib/stats.mjs';

// A tournament, written the way the app stores one: a final leaderboard plus the picks that made it.
function draft(id, year, major, teams) {
  const picks = [];
  const built = teams.map((t, i) => {
    const managerId = `m${i}`;
    (t.picks || []).forEach((p) => picks.push({ round: p.round, managerId, name: p.name, key: p.key || p.name.toLowerCase().replace(/[^a-z]/g, '') }));
    return {
      managerId,
      manager: t.name,
      rank: t.rank,
      draftPos: t.draftPos || i + 1,
      strokes: t.strokes ?? null,
      lineup: (t.picks || []).filter((p) => !p.bench && !p.replaced).map((p) => ({ ...p, key: p.key || p.name.toLowerCase().replace(/[^a-z]/g, '') })),
      bench: (t.picks || []).filter((p) => p.bench).map((p) => ({ ...p, key: p.key || p.name.toLowerCase().replace(/[^a-z]/g, '') })),
      replaced: (t.picks || []).filter((p) => p.replaced).map((p) => ({ ...p, key: p.key || p.name.toLowerCase().replace(/[^a-z]/g, '') })),
    };
  });
  return { id, year, major, name: `${year} ${major}`, picks, final: { leaderboard: { teams: built } } };
}
const g = (round, name, pos, extra = {}) => ({ round, name, pos, status: pos === '-' ? 'cut' : 'active', ...extra });

test('a place is a place whether or not it is tied', () => {
  assert.equal(posNumber('T12'), 12);
  assert.equal(posNumber('3'), 3);
  assert.equal(posNumber('-'), null);
  assert.equal(posNumber(''), null);
  assert.equal(posNumber(null), null);
});

test('wins, podiums and averages come out of the finishes', () => {
  const s = buildStats([
    draft('a', 2024, 'The Masters', [{ name: 'Ann', rank: 1 }, { name: 'Bob', rank: 2 }, { name: 'Cal', rank: 3 }]),
    draft('b', 2025, 'The Open', [{ name: 'Bob', rank: 1 }, { name: 'Ann', rank: 3 }, { name: 'Cal', rank: 2 }]),
  ]);
  assert.equal(s.tournaments, 2);
  assert.equal(s.managers, 3);
  const ann = s.career.find((c) => c.name === 'Ann');
  assert.equal(ann.played, 2);
  assert.equal(ann.wins, 1);
  assert.equal(ann.third, 1);
  assert.equal(ann.avgFinish, 2);
  assert.equal(ann.best, 1);
  assert.equal(ann.worst, 3);
});

test('a small field is worth less than a big one', () => {
  const s = buildStats([
    draft('a', 2024, 'The Masters', [{ name: 'Ann', rank: 1 }, { name: 'Bob', rank: 2 }]),
    draft('b', 2025, 'The Open', [{ name: 'Cal', rank: 1 }, ...Array.from({ length: 9 }, (_, i) => ({ name: `P${i}`, rank: i + 2 }))]),
  ]);
  // Both won once, but a win over nine others rates the same at the top of the scale, while the
  // runner-up in a field of two is middling rather than nearly first.
  assert.equal(s.career.find((c) => c.name === 'Ann').rating, 100);
  assert.equal(s.career.find((c) => c.name === 'Cal').rating, 100);
  assert.equal(s.career.find((c) => c.name === 'Bob').rating, 0);
  assert.equal(s.career.find((c) => c.name === 'P0').rating, 89);
});

test('head to head counts each pair once and a tie goes to neither', () => {
  const s = buildStats([
    draft('a', 2024, 'The Masters', [{ name: 'Ann', rank: 1 }, { name: 'Bob', rank: 2 }]),
    draft('b', 2025, 'The Open', [{ name: 'Ann', rank: 2 }, { name: 'Bob', rank: 1 }]),
    draft('c', 2026, 'The Open', [{ name: 'Ann', rank: 1 }, { name: 'Bob', rank: 1 }]),
  ]);
  assert.equal(s.h2h.length, 1);
  const p = s.h2h[0];
  assert.equal(p.aWins, 1);
  assert.equal(p.bWins, 1);
  assert.equal(p.ties, 1);
});

test('head to head keeps every meeting so the matchup can be read back', () => {
  const s = buildStats([
    draft('a', 2024, 'The Masters', [{ name: 'Ann', rank: 1 }, { name: 'Bob', rank: 3 }, { name: 'Cal', rank: 2 }]),
    draft('b', 2026, 'The Open', [{ name: 'Ann', rank: 2 }, { name: 'Bob', rank: 1 }]),
  ]);
  const p = s.h2h.find((x) => [x.aName, x.bName].sort().join() === 'Ann,Bob');
  assert.equal(p.meetings.length, 2);
  // Newest first, and each side's own place is on the row.
  assert.deepEqual(p.meetings.map((m) => m.year), [2026, 2024]);
  const first = p.meetings[0];
  const annFirst = p.aName === 'Ann';
  assert.equal(annFirst ? first.aRank : first.bRank, 2);
  assert.equal(annFirst ? first.bRank : first.aRank, 1);
  // Cal only ever played the one, so that pair carries one meeting.
  assert.equal(s.h2h.find((x) => [x.aName, x.bName].sort().join() === 'Ann,Cal').meetings.length, 1);
});

test('picks are counted once each, including a golfer who withdrew and was replaced', () => {
  // Round 3 withdrew before teeing off, so the round 9 bench golfer played in his place. He shows
  // up in the lineup under round 9 and again on the bench, and the withdrawal sits in `replaced`.
  const s = buildStats([draft('a', 2026, 'The Open', [
    {
      name: 'Ann', rank: 1, picks: [
        g(1, 'One', '5'), g(2, 'Two', 'T20'), g(3, 'Gone', '-', { status: 'wd', replaced: true }),
        g(9, 'Sub', 'T30', { bench: true }), g(10, 'Spare', 'T40', { bench: true }),
      ],
    },
  ])]);
  const d = s.drafting[0];
  assert.equal(d.picks, 5, 'five picks, not six');
  assert.equal(d.cutPct, 80, 'only the withdrawal failed to post a place');
});

test('a pick the old spreadsheet has no row for still counts as a pick', () => {
  const d = draft('a', 2026, 'The Open', [{ name: 'Ann', rank: 1, picks: [g(1, 'One', '5')] }]);
  d.picks.push({ round: 2, managerId: 'm0', name: 'Ghost', key: 'ghost' });
  const s = buildStats([d]);
  assert.equal(s.drafting[0].picks, 2);
  assert.equal(s.drafting[0].cutPct, 50);
});

test('steals are late picks that finished high, busts are early picks that went home', () => {
  const s = buildStats([draft('a', 2026, 'The Open', [
    { name: 'Ann', rank: 1, picks: [g(1, 'Flop', '-'), g(7, 'Gem', '2')] },
    { name: 'Bob', rank: 2, picks: [g(1, 'Solid', 'T15'), g(7, 'Nobody', 'T60')] },
  ])]);
  assert.deepEqual(s.steals.map((x) => x.golfer), ['Gem']);
  assert.deepEqual(s.busts.map((x) => x.golfer), ['Flop']);
  assert.equal(s.steals[0].round, 7);
  assert.equal(s.drafting.find((d) => d.name === 'Ann').firstRoundCutPct, 100);
  assert.equal(s.drafting.find((d) => d.name === 'Bob').firstRoundCutPct, 0);
});

test('majors are counted under one spelling each', () => {
  const s = buildStats([
    draft('a', 2025, 'US Open', [{ name: 'Ann', rank: 1 }]),
    draft('b', 2026, 'U.S. Open', [{ name: 'Ann', rank: 1 }]),
    draft('c', 2026, 'The Open Championship', [{ name: 'Ann', rank: 1 }]),
  ]);
  const names = s.majors.majors.map((m) => m.name);
  assert.deepEqual(names.sort(), ['The Open', 'U.S. Open']);
  assert.equal(s.majors.majors.find((m) => m.name === 'U.S. Open').played, 2);
  assert.equal(s.majors.wins.find((w) => w.major === 'U.S. Open').wins, 2);
});

test('each manager gets the golfer they have taken most', () => {
  const s = buildStats([
    draft('a', 2025, 'The Open', [{ name: 'Ann', rank: 1, picks: [g(1, 'Hideki', '5'), g(2, 'Rory', 'T9')] }]),
    draft('b', 2026, 'The Open', [{ name: 'Ann', rank: 1, picks: [g(1, 'Hideki', 'T11'), g(2, 'Jon', '-')] }]),
  ]);
  const fav = s.golfers.favourites.find((f) => f.name === 'Ann');
  assert.equal(fav.golfer, 'Hideki');
  assert.equal(fav.picks, 2);
  const hideki = s.golfers.mostPicked.find((x) => x.name === 'Hideki');
  assert.equal(hideki.picks, 2);
  assert.equal(hideki.avgPlace, 8);
});

test('draft slot is tracked so the group can see whether it matters', () => {
  const s = buildStats([
    draft('a', 2025, 'The Open', [{ name: 'Ann', rank: 1, draftPos: 1 }, { name: 'Bob', rank: 2, draftPos: 2 }]),
    draft('b', 2026, 'The Open', [{ name: 'Bob', rank: 1, draftPos: 1 }, { name: 'Ann', rank: 2, draftPos: 2 }]),
  ]);
  assert.deepEqual(s.draftPos, [{ pos: 1, n: 2, wins: 2, rating: 100 }, { pos: 2, n: 2, wins: 0, rating: 0 }]);
});

test('a tournament still in progress is left out', () => {
  const live = { id: 'x', year: 2026, major: 'The Open', name: '2026 The Open', picks: [], status: 'drafting' };
  const s = buildStats([live, draft('a', 2025, 'The Open', [{ name: 'Ann', rank: 1 }])]);
  assert.equal(s.tournaments, 1);
});

test('nothing finished yet is not an error', () => {
  const s = buildStats([]);
  assert.equal(s.tournaments, 0);
  assert.deepEqual(s.career, []);
  assert.deepEqual(s.h2h, []);
});

// And the endpoint around it.
test('the endpoint builds, caches, and rebuilds when a tournament changes', async () => {
  process.env.LOCAL_DEV = '1';
  process.env.ADMIN_PASSWORD = 'pw';
  const { handle } = await import('../lib/api.mjs');
  const call = async (method, path, body, token) => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    return { status: res.status, data: await res.json() };
  };
  const token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;

  const empty = await call('GET', '/stats');
  assert.equal(empty.status, 200);
  assert.equal(empty.data.all.tournaments, 0);

  const sheet = {
    year: 2021, tournament: 'The Masters', rounds: 2, par: 72,
    managers: ['Ann', 'Bob'],
    picks: [
      { round: 1, slot: 1, manager: 'Ann', name: 'One', key: 'one' },
      { round: 1, slot: 2, manager: 'Bob', name: 'Two', key: 'two' },
      { round: 2, slot: 1, manager: 'Bob', name: 'Three', key: 'three' },
      { round: 2, slot: 2, manager: 'Ann', name: 'Four', key: 'four' },
    ],
    standings: [{ manager: 'Ann', rank: 1, strokes: 560, score: null }, { manager: 'Bob', rank: 2, strokes: 580, score: null }],
    golfers: [
      { key: 'one', name: 'One', rounds: [70, 70, 70, 70], pos: '1', status: 'active' },
      { key: 'two', name: 'Two', rounds: [75, 75, 75, 75], pos: 'T20', status: 'active' },
      { key: 'three', name: 'Three', rounds: [80, 80, null, null], pos: '-', status: 'cut' },
      { key: 'four', name: 'Four', rounds: [71, 71, 71, 71], pos: 'T4', status: 'active' },
    ],
  };
  assert.equal((await call('POST', '/admin/import-history', { tournament: sheet, replace: true }, token)).status, 200);

  const fresh = await call('GET', '/stats');
  assert.equal(fresh.data.cached, false);
  assert.equal(fresh.data.all.tournaments, 1);
  assert.equal(fresh.data.all.career.find((c) => c.name === 'Ann').wins, 1);
  // The Masters is a major by name, so it lands in that scope and nowhere else.
  assert.equal(fresh.data.majors.tournaments, 1);
  assert.equal(fresh.data.regular.tournaments, 0);

  assert.equal((await call('GET', '/stats')).data.cached, true, 'second visit is served from the cache');

  // Change the tournament and the cache has to give way.
  const changed = { ...sheet, standings: [{ manager: 'Bob', rank: 1, strokes: 560 }, { manager: 'Ann', rank: 2, strokes: 580 }] };
  await call('POST', '/admin/import-history', { tournament: changed, replace: true }, token);
  const again = await call('GET', '/stats');
  assert.equal(again.data.cached, false);
  assert.equal(again.data.all.career.find((c) => c.name === 'Bob').wins, 1);
  assert.equal(again.data.all.career.find((c) => c.name === 'Ann').wins, 0);
});
