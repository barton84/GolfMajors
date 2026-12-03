// Tournaments from before the app existed.
//
// Five years of results lived in a spreadsheet per tournament. Those were read once, checked
// against the winners the app already knew about, and turned into the file this reads. Bringing
// one in builds a real tournament record: the draft board, every pick, every golfer's rounds and
// a final leaderboard, so an old major opens like any other.
//
// The finishing order is the one the spreadsheet recorded, because that is the result the league
// remembers and what the winners list already agrees with. Everything else is worked out by the
// app's own scoring, so each team's lineup and which six counted are consistent with how a live
// tournament is scored. Where the two disagree, both are kept and the difference is reported.

import { randomUUID } from 'node:crypto';
import { computeLeaderboard, DEFAULT_SETTINGS } from './scoring.mjs';
import { nameKey } from './names.mjs';

// The same tournament is written several ways across the spreadsheets and the winners list:
// "Masters" and "The Masters", "US Open" and "U.S. Open". They all have to land on one id, or a
// winners row will not find the tournament it belongs to.
const MAJOR_NAMES = {
  'the masters': 'The Masters', masters: 'The Masters',
  'pga championship': 'PGA Championship', pga: 'PGA Championship',
  'u.s. open': 'U.S. Open', 'us open': 'U.S. Open', 'the u.s. open': 'U.S. Open',
  'the open': 'The Open', 'the open championship': 'The Open', 'open championship': 'The Open',
  'the players': 'The Players', players: 'The Players', 'the players championship': 'The Players',
};
export const majorOf = (t) => MAJOR_NAMES[String(t).trim().toLowerCase()] || String(t).trim();
export const historyId = (year, tournament) =>
  `hist-${year}-${majorOf(tournament).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

export function buildHistoricalDraft(h, { people = {} } = {}) {
  const tournament = majorOf(h.tournament);
  const name = `${h.year} ${tournament}`;
  const id = historyId(h.year, h.tournament);

  // The draft board's column order is the draft order.
  const managers = h.managers.map((n) => ({ id: randomUUID().slice(0, 8), name: n, pinHash: null }));
  const idOf = new Map(managers.map((m) => [m.name, m.id]));

  const settings = {
    ...DEFAULT_SETTINGS,
    rounds: h.rounds,
    starters: Math.min(DEFAULT_SETTINGS.starters, h.rounds),
    counting: Math.min(DEFAULT_SETTINGS.counting, h.rounds),
    par: h.par || null,
    hasCut: true,
  };

  const field = h.golfers.map((g, i) => ({
    key: nameKey(g.name), name: g.name, espnId: null, teeTime: null, sortOrder: i,
  }));

  // Picks go in the order they would have been made: round by round, and a snake turns around
  // on the even rounds.
  const picks = [];
  for (let r = 1; r <= h.rounds; r++) {
    const slots = h.picks.filter((p) => p.round === r).sort((a, b) => a.slot - b.slot);
    const ordered = r % 2 === 0 ? [...slots].reverse() : slots;
    for (const p of ordered) {
      picks.push({
        n: picks.length + 1, round: r, managerId: idOf.get(p.manager),
        name: p.name, key: nameKey(p.name), espnId: null, teeTime: null,
        at: null, imported: true,
      });
    }
  }

  const draft = {
    id, name, major: MAJOR_NAMES[String(h.tournament).trim().toLowerCase()] ? tournament : 'Other', year: h.year,
    historical: true, importedFrom: h.file, eventInput: '', espnEventId: null,
    entryFee: '', payouts: [], sideBet: { entry: '', payout: '' },
    settings, managers, order: managers.map((m) => m.id),
    status: 'final', picks, field, overrides: {}, showSalaries: false,
    createdAt: new Date(Date.UTC(h.year, 0, 1)).toISOString(),
  };

  // Score it the way a live tournament is scored, then put the teams back into the order the
  // spreadsheet recorded.
  const feed = { event: { state: 'post', par: h.par || 72 }, golfers: h.golfers.map((g) => ({ ...g, key: nameKey(g.name) })) };
  const lb = computeLeaderboard(draft, feed);
  const recorded = h.standings.map((s) => s.manager);
  const computed = lb.teams.map((t) => t.manager);
  const byName = new Map(lb.teams.map((t) => [t.manager, t]));
  const teams = [];
  for (const s of h.standings) {
    const t = byName.get(s.manager);
    if (!t) continue;
    teams.push({ ...t, rank: s.rank, recordedStrokes: s.strokes ?? null });
    byName.delete(s.manager);
  }
  // Anyone the spreadsheet left out goes on the end rather than vanishing.
  for (const t of byName.values()) teams.push({ ...t, rank: teams.length + 1 });
  teams.forEach((t) => { t.tiedOnScore = teams.some((o) => o !== t && o.rank === t.rank); });

  draft.final = {
    leaderboard: { ...lb, teams },
    sideBetWinner: null,
    finalizedAt: new Date().toISOString(),
    imported: true,
    recordedOrder: recorded,
    computedOrder: computed,
    orderMatches: JSON.stringify(recorded) === JSON.stringify(computed),
    incompleteScores: !!h.incompleteScores,
    note: h.note || null,
  };
  return draft;
}

// What a payload would do, without doing it.
export function previewHistorical(h) {
  const d = buildHistoricalDraft(h);
  return {
    id: d.id, name: d.name, year: d.year, tournament: d.major,
    managers: d.managers.length, picks: d.picks.length, golfers: d.field.length,
    winner: d.final.leaderboard.teams[0]?.manager || null,
    orderMatches: d.final.orderMatches,
    incompleteScores: d.final.incompleteScores,
    note: d.final.note,
  };
}
