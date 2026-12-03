// Importing the old spreadsheets. The finishing order is the one each sheet recorded; everything
// else is worked out by the app's own scoring, so an old tournament behaves like a live one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildHistoricalDraft, historyId } from '../lib/history.mjs';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

const hist = JSON.parse(fs.readFileSync(new URL('../public/history.json', import.meta.url)));
const find = (y, t) => hist.find((h) => h.year === y && h.tournament === t);

test('the file holds every tournament that was read', () => {
  assert.equal(hist.length, 19);
  assert.ok(hist.every((h) => h.year >= 2022 && h.year <= 2026));
  assert.ok(hist.every((h) => h.managers.length >= 4 && h.picks.length && h.golfers.length && h.standings.length));
});

test('a tournament becomes a real draft, scored the way a live one is', () => {
  const h = find(2023, 'The Open');
  const d = buildHistoricalDraft(h);
  assert.equal(d.id, 'hist-2023-the-open');
  assert.equal(d.name, '2023 The Open');
  assert.equal(d.status, 'final');
  assert.equal(d.historical, true);
  assert.equal(d.managers.length, h.managers.length);
  assert.equal(d.picks.length, h.picks.length);
  assert.equal(d.field.length, h.golfers.length);

  // Every pick points at a golfer in the field, or the standings would be nonsense.
  const keys = new Set(d.field.map((f) => f.key));
  const orphans = d.picks.filter((p) => !keys.has(p.key)).map((p) => p.name);
  assert.deepEqual(orphans, [], 'every pick resolves to a golfer');

  const teams = d.final.leaderboard.teams;
  assert.equal(teams[0].manager, 'Cody', 'Cody won the 2023 Open');
  assert.ok(teams[0].lineup.length, 'and his team is filled in');
  assert.equal(teams[0].lineup.filter((g) => g.counting).length, d.settings.counting);
});

test('the order is the one the spreadsheet recorded, even where the app would rank it differently', () => {
  for (const h of hist) {
    const d = buildHistoricalDraft(h);
    assert.deepEqual(d.final.leaderboard.teams.map((t) => t.manager), h.standings.map((s) => s.manager),
      `${h.file}: teams follow the recorded order`);
    assert.deepEqual(d.final.leaderboard.teams.map((t) => t.rank), h.standings.map((s) => s.rank));
  }
});

test('where the app disagrees with the sheet, both are kept rather than one quietly winning', () => {
  const differing = hist.map(buildHistoricalDraft).filter((d) => !d.final.orderMatches);
  assert.ok(differing.length, 'some do differ');
  for (const d of differing) {
    assert.ok(d.final.recordedOrder.length && d.final.computedOrder.length);
    assert.notDeepEqual(d.final.recordedOrder, d.final.computedOrder);
  }
});

test('the draft board snakes, so pick numbers run the way they were made', () => {
  const d = buildHistoricalDraft(find(2026, 'The Open'));
  const n = d.managers.length;
  const r1 = d.picks.filter((p) => p.round === 1).map((p) => p.managerId);
  const r2 = d.picks.filter((p) => p.round === 2).map((p) => p.managerId);
  assert.deepEqual(r1, d.order, 'round one runs down the order');
  assert.deepEqual(r2, [...d.order].reverse(), 'round two comes back the other way');
  assert.deepEqual(d.picks.map((p) => p.n), d.picks.map((_, i) => i + 1));
  assert.equal(d.picks.length, n * d.settings.rounds);
});

test('every way a tournament is spelled lands on the same id, so winners rows find it', () => {
  assert.equal(historyId(2023, 'Masters'), historyId(2023, 'The Masters'));
  assert.equal(historyId(2025, 'US Open'), historyId(2025, 'U.S. Open'));
  assert.equal(historyId(2024, 'The Open'), historyId(2024, 'The Open Championship'));
  assert.equal(historyId(2023, 'The Players'), 'hist-2023-the-players');
  // and every file in the history lands on an id a winners row could reach
  const winners = JSON.parse(fs.readFileSync(new URL('../data/winners.mjs', import.meta.url)).toString()
    .replace(/^[^[]*/, '').replace(/;?\s*$/, ''));
  const ids = new Set(hist.map((h) => historyId(h.year, h.tournament)));
  const orphans = winners.filter((w) => !ids.has(historyId(w.year, w.tournament)))
    .map((w) => `${w.year} ${w.tournament}`);
  assert.deepEqual(orphans, ['2022 Masters'], 'only the one with no spreadsheet is unmatched');
});

test('the route imports one, refuses to do it twice, and keeps it out of the picker', async () => {
  const call = async (method, path, body, token) => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    return { status: res.status, data: await res.json() };
  };
  const token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  const h = find(2022, 'U.S. Open');

  const pre = await call('POST', '/admin/import-history', { tournament: h, preview: true }, token);
  assert.equal(pre.data.preview.winner, 'Barton');
  assert.equal((await call('GET', `/draft/${historyId(h.year, h.tournament)}`)).status, 404, 'a preview writes nothing');

  const r = await call('POST', '/admin/import-history', { tournament: h }, token);
  assert.equal(r.status, 200);
  assert.equal(r.data.imported.winner, 'Barton');

  const again = await call('POST', '/admin/import-history', { tournament: h }, token);
  assert.equal(again.status, 409, 'it will not silently import twice');
  assert.equal((await call('POST', '/admin/import-history', { tournament: h, replace: true }, token)).status, 200);

  const list = (await call('GET', '/drafts')).data;
  const entry = list.drafts.find((x) => x.id === historyId(h.year, h.tournament));
  assert.equal(entry.historical, true, 'marked so the picker can leave it out');
  assert.notEqual(list.currentId, entry.id, 'and it never becomes the home page tournament');

  const pub = (await call('GET', `/draft/${entry.id}`)).data;
  assert.equal(pub.status, 'final');
  assert.equal(pub.picks.length, h.picks.length);
});
