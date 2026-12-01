// Events with no cut: limited fields where everyone plays all four rounds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseEspn } from '../lib/espn.mjs';
import { computeLeaderboard } from '../lib/scoring.mjs';
import { projectWins } from '../lib/winprob.mjs';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

execFileSync('node', [new URL('./make-mock.mjs', import.meta.url).pathname, 'r2']);
const fx = JSON.parse(fs.readFileSync(new URL('./usopen2026.json', import.meta.url)));
const feed = parseEspn(JSON.parse(fs.readFileSync(new URL('./mock-espn-r2.json', import.meta.url))), '401811952');
function draft(settings = {}) {
  const managers = fx.managers.map((name, i) => ({ id: `m${i}`, name }));
  const picks = [];
  fx.grid.forEach((row, r) => row.forEach((name, c) => picks.push({ managerId: `m${c}`, round: r + 1, name })));
  return { managers, order: managers.map((m) => m.id), picks, settings };
}

test('nobody is written off as missing a cut that is never made', () => {
  const lb = computeLeaderboard(draft(), feed);
  const withCut = projectWins(feed, { ...lb, settings: { ...lb.settings, hasCut: true } }, { sims: 4000 });
  const noCut = projectWins(feed, { ...lb, settings: { ...lb.settings, hasCut: false } }, { sims: 4000 });
  assert.equal(withCut.available, true);
  assert.equal(noCut.available, true);
  assert.ok(Math.abs(Object.values(noCut.teams).reduce((a, t) => a + t.win, 0) - 1) < 1e-9);

  // Halfway through round 2 the cut is the biggest thing standing between a trailing team and a
  // comeback. Take it away and the back of the field has more of a chance, not less.
  const back = lb.teams.slice(-3);
  const chanceWith = back.reduce((a, t) => a + withCut.teams[t.managerId].win, 0);
  const chanceWithout = back.reduce((a, t) => a + noCut.teams[t.managerId].win, 0);
  assert.ok(chanceWithout > chanceWith, `trailing teams should do better with no cut (${chanceWithout.toFixed(3)} vs ${chanceWith.toFixed(3)})`);
  assert.notDeepEqual(noCut.teams, withCut.teams);
});

test('the setting sticks, keeps the cut numbers, and the Cut route answers differently', async () => {
  const headers = { 'content-type': 'application/json' };
  const call = async (method, path, body, token) => {
    const h = { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const res = await handle(new Request(`http://x/api${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined }));
    return { status: res.status, data: await res.json() };
  };
  const token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  let d = (await call('POST', '/admin/drafts', {
    year: 2027, major: 'Other', name: 'Limited Field Invitational',
    managers: [{ name: 'Walker' }, { name: 'Cody' }],
    settings: { starters: 2, rounds: 2, counting: 2, hasCut: false, cut: { top: 50, ties: false } },
  }, token)).data;
  assert.equal(d.settings.hasCut, false);
  assert.deepEqual(d.settings.cut, { top: 50, ties: false }, 'the cut numbers are kept for if it is switched back on');

  // and switching it back on restores them rather than resetting to the default
  d = (await call('POST', `/admin/draft/${d.id}/settings`, { settings: { hasCut: true } }, token)).data;
  assert.equal(d.settings.hasCut, true);
  assert.deepEqual(d.settings.cut, { top: 50, ties: false });

  d = (await call('POST', `/admin/draft/${d.id}/settings`, { settings: { hasCut: false } }, token)).data;
  const cut = await call('GET', `/draft/${d.id}/cut`);
  assert.equal(cut.data.noCut, true, 'the Cut route says there is no cut rather than projecting one');
  assert.equal(cut.data.available, false);
  assert.ok(!('lines' in cut.data), 'and no projected cutline comes back');
});

test('the tournament list says whether each one has a cut, so other pages know', async () => {
  const call = async (method, path, body, token) => {
    const h = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const res = await handle(new Request(`http://x/api${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined }));
    return { status: res.status, data: await res.json() };
  };
  const token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  const withCut = (await call('POST', '/admin/drafts', { year: 2028, major: 'The Masters', managers: [{ name: 'A' }, { name: 'B' }] }, token)).data;
  const without = (await call('POST', '/admin/drafts', { year: 2028, major: 'Other', name: 'No Cut Invitational', managers: [{ name: 'A' }, { name: 'B' }], settings: { hasCut: false } }, token)).data;
  const list = (await call('GET', '/drafts')).data.drafts;
  assert.equal(list.find((x) => x.id === withCut.id).hasCut, true);
  assert.equal(list.find((x) => x.id === without.id).hasCut, false);
});
