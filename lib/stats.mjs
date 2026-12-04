// Career records across every finished tournament. Everything here is derived from the final
// leaderboards, so a tournament drafted in the app and one read in from an old spreadsheet both
// count the same way.
import { personKey } from './people.mjs';

// "T12" and "12" are the same place; "-" and "" mean they went home after Friday.
export function posNumber(pos) {
  const t = String(pos ?? '').trim().replace(/^T/i, '');
  if (!t || t === '-') return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

const MAJOR_ORDER = ['The Masters', 'PGA Championship', 'U.S. Open', 'The Open', 'The Players'];
const majorName = (m) => {
  const t = String(m || '').trim();
  if (/^us open$/i.test(t) || /^u\.?s\.?\s*open$/i.test(t)) return 'U.S. Open';
  if (/^(the )?open( championship)?$/i.test(t)) return 'The Open';
  if (/^(the )?masters$/i.test(t)) return 'The Masters';
  if (/^pga( championship)?$/i.test(t)) return 'PGA Championship';
  if (/^(the )?players( championship)?$/i.test(t)) return 'The Players';
  return t || 'Other';
};

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);
const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);

// Finishing first in a field of four is not the same as first in a field of ten, so every finish
// also gets a 0-100 rating: 100 for a win, 0 for last, and the midpoint when there are two of you.
function rating(rank, field) {
  if (!field || field < 2) return 50;
  return (100 * (field - rank)) / (field - 1);
}

// One row per manager per tournament, flattened out of the stored drafts.
function flatten(drafts) {
  const rows = [];
  for (const d of drafts) {
    const teams = d?.final?.leaderboard?.teams;
    if (!Array.isArray(teams) || !teams.length) continue;
    const field = teams.length;
    const tournament = { id: d.id, name: d.name, year: d.year ?? null, major: majorName(d.major) };
    // One row per pick, keyed on the round it was made in. A golfer who withdrew and was replaced
    // appears in the lineup under the substitute's round and again in `replaced` under his own, so
    // going by round keeps each pick once and keeps the withdrawal on the books.
    const picked = new Map();
    for (const p of d.picks || []) {
      if (!p.round) continue;
      if (!picked.has(p.managerId)) picked.set(p.managerId, []);
      picked.get(p.managerId).push(p);
    }
    for (const t of teams) {
      const byRound = new Map();
      for (const g of [...(t.replaced || []), ...(t.bench || []), ...(t.lineup || [])]) {
        if (g && g.round) byRound.set(g.round, g);
      }
      const mine = picked.get(t.managerId) || [];
      const source = mine.length ? mine : [...byRound.values()].map((g) => ({ round: g.round, name: g.name, key: g.key }));
      const picks = source
        .map((p) => {
          const g = byRound.get(p.round) || {};
          const pos = posNumber(g.pos);
          return {
            round: p.round,
            name: g.name || p.name,
            key: g.key || p.key,
            pos,
            madeCut: (g.status || 'active') === 'active' && pos !== null,
            status: g.status || 'active',
            counting: !!g.counting,
          };
        })
        .sort((a, b) => a.round - b.round);
      rows.push({
        tournament,
        manager: t.manager,
        key: personKey(t.manager),
        rank: t.rank,
        field,
        rating: rating(t.rank, field),
        draftPos: t.draftPos || null,
        strokes: Number.isFinite(t.strokes) ? t.strokes : null,
        picks,
      });
    }
  }
  return rows;
}

function careerTable(rows) {
  const by = new Map();
  for (const r of rows) {
    let m = by.get(r.key);
    if (!m) by.set(r.key, (m = { key: r.key, name: r.manager, played: 0, wins: 0, second: 0, third: 0, ranks: [], ratings: [], years: new Set() }));
    m.name = r.manager;
    m.played++;
    m.ranks.push(r.rank);
    m.ratings.push(r.rating);
    if (r.tournament.year) m.years.add(r.tournament.year);
    if (r.rank === 1) m.wins++;
    else if (r.rank === 2) m.second++;
    else if (r.rank === 3) m.third++;
  }
  return [...by.values()]
    .map((m) => ({
      key: m.key,
      name: m.name,
      played: m.played,
      wins: m.wins,
      second: m.second,
      third: m.third,
      podiums: m.wins + m.second + m.third,
      winPct: pct(m.wins, m.played),
      avgFinish: round1(mean(m.ranks)),
      best: Math.min(...m.ranks),
      worst: Math.max(...m.ranks),
      rating: Math.round(mean(m.ratings)),
      years: [...m.years].sort(),
    }))
    .sort((a, b) => b.wins - a.wins || b.rating - a.rating || a.name.localeCompare(b.name));
}

function majorTable(rows) {
  const majors = [...new Set(rows.map((r) => r.tournament.major))]
    .sort((a, b) => {
      const i = MAJOR_ORDER.indexOf(a), j = MAJOR_ORDER.indexOf(b);
      return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || a.localeCompare(b);
    });
  const played = Object.fromEntries(majors.map((m) => [m, new Set()]));
  const wins = new Map();
  for (const r of rows) {
    played[r.tournament.major].add(r.tournament.id);
    if (r.rank !== 1) continue;
    const k = `${r.key}|${r.tournament.major}`;
    wins.set(k, (wins.get(k) || 0) + 1);
  }
  return {
    majors: majors.map((m) => ({ name: m, played: played[m].size })),
    wins: [...wins.entries()].map(([k, n]) => ({ key: k.split('|')[0], major: k.split('|')[1], wins: n })),
  };
}

// Every pair that has actually met, counted once. A tie on the leaderboard goes to neither.
function headToHead(rows) {
  const byTournament = new Map();
  for (const r of rows) {
    if (!byTournament.has(r.tournament.id)) byTournament.set(r.tournament.id, []);
    byTournament.get(r.tournament.id).push(r);
  }
  const pairs = new Map();
  for (const group of byTournament.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const [a, b] = [group[i], group[j]];
        const [lo, hi] = a.key < b.key ? [a, b] : [b, a];
        const id = `${lo.key}|${hi.key}`;
        let p = pairs.get(id);
        if (!p) pairs.set(id, (p = { a: lo.key, b: hi.key, aName: lo.manager, bName: hi.manager, aWins: 0, bWins: 0, ties: 0, meetings: [] }));
        if (lo.rank < hi.rank) p.aWins++;
        else if (hi.rank < lo.rank) p.bWins++;
        else p.ties++;
        p.meetings.push({ id: lo.tournament.id, name: lo.tournament.name, year: lo.tournament.year, aRank: lo.rank, bRank: hi.rank, field: lo.field });
      }
    }
  }
  for (const p of pairs.values()) p.meetings.sort((x, y) => (y.year || 0) - (x.year || 0) || x.name.localeCompare(y.name));
  return [...pairs.values()].sort((x, y) => y.aWins + y.bWins - (x.aWins + x.bWins));
}

function draftingTable(rows) {
  const by = new Map();
  for (const r of rows) {
    let m = by.get(r.key);
    if (!m) by.set(r.key, (m = { key: r.key, name: r.manager, picks: 0, madeCut: 0, top10: 0, top25: 0, places: [], firstRound: 0, firstRoundCut: 0 }));
    for (const p of r.picks) {
      m.picks++;
      if (p.madeCut) m.madeCut++;
      if (p.pos !== null && p.pos <= 10) m.top10++;
      if (p.pos !== null && p.pos <= 25) m.top25++;
      if (p.pos !== null) m.places.push(p.pos);
      if (p.round === 1) { m.firstRound++; if (!p.madeCut) m.firstRoundCut++; }
    }
  }
  return [...by.values()]
    .map((m) => ({
      key: m.key,
      name: m.name,
      picks: m.picks,
      cutPct: pct(m.madeCut, m.picks),
      top10Pct: pct(m.top10, m.picks),
      top25Pct: pct(m.top25, m.picks),
      avgPlace: round1(mean(m.places)),
      firstRoundCutPct: pct(m.firstRoundCut, m.firstRound),
    }))
    .sort((a, b) => b.cutPct - a.cutPct || a.name.localeCompare(b.name));
}

// A steal is a golfer nobody wanted who went on to finish near the top; a bust is the opposite.
function stealsAndBusts(rows, limit = 8) {
  const steals = [], busts = [];
  for (const r of rows) {
    for (const p of r.picks) {
      const where = { manager: r.manager, key: r.key, round: p.round, golfer: p.name, pos: p.pos, tournament: r.tournament };
      if (p.pos !== null && p.round >= 5 && p.pos <= 10) steals.push(where);
      if (!p.madeCut && p.round <= 2) busts.push(where);
    }
  }
  steals.sort((a, b) => a.pos - b.pos || b.round - a.round);
  busts.sort((a, b) => a.round - b.round || (b.tournament.year || 0) - (a.tournament.year || 0));
  return { steals: steals.slice(0, limit), busts: busts.slice(0, limit) };
}

function golferTable(rows, minPicks = 4, limit = 12) {
  const by = new Map();
  const byManager = new Map();
  for (const r of rows) {
    for (const p of r.picks) {
      if (!p.key) continue;
      let g = by.get(p.key);
      if (!g) by.set(p.key, (g = { key: p.key, name: p.name, picks: 0, madeCut: 0, places: [], wins: 0 }));
      g.name = p.name;
      g.picks++;
      if (p.madeCut) g.madeCut++;
      if (p.pos !== null) g.places.push(p.pos);
      if (p.pos === 1) g.wins++;

      const mk = `${r.key}|${p.key}`;
      const m = byManager.get(mk) || { key: r.key, name: r.manager, golfer: p.name, golferKey: p.key, picks: 0 };
      m.picks++;
      byManager.set(mk, m);
    }
  }
  const all = [...by.values()].map((g) => ({
    key: g.key, name: g.name, picks: g.picks,
    cutPct: pct(g.madeCut, g.picks),
    avgPlace: round1(mean(g.places)),
    wins: g.wins,
  }));
  const eligible = all.filter((g) => g.picks >= minPicks && g.avgPlace !== null);
  const favourites = new Map();
  for (const m of byManager.values()) {
    const cur = favourites.get(m.key);
    if (!cur || m.picks > cur.picks || (m.picks === cur.picks && m.golfer.localeCompare(cur.golfer) < 0)) favourites.set(m.key, m);
  }
  return {
    mostPicked: [...all].sort((a, b) => b.picks - a.picks || (a.avgPlace ?? 999) - (b.avgPlace ?? 999) || a.name.localeCompare(b.name)).slice(0, limit),
    best: [...eligible].sort((a, b) => a.avgPlace - b.avgPlace || b.picks - a.picks).slice(0, limit),
    worst: [...eligible].sort((a, b) => b.avgPlace - a.avgPlace || b.picks - a.picks).slice(0, limit),
    favourites: [...favourites.values()].sort((a, b) => b.picks - a.picks || a.name.localeCompare(b.name)),
  };
}

// Does picking first actually help? One row per draft slot.
function draftPosTable(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r.draftPos) continue;
    const p = by.get(r.draftPos) || { pos: r.draftPos, n: 0, wins: 0, ratings: [] };
    p.n++;
    p.ratings.push(r.rating);
    if (r.rank === 1) p.wins++;
    by.set(r.draftPos, p);
  }
  return [...by.values()]
    .sort((a, b) => a.pos - b.pos)
    .map((p) => ({ pos: p.pos, n: p.n, wins: p.wins, rating: Math.round(mean(p.ratings)) }));
}

export function buildStats(drafts) {
  const rows = flatten(drafts);
  const tournaments = [...new Map(rows.map((r) => [r.tournament.id, r.tournament])).values()]
    .sort((a, b) => (b.year || 0) - (a.year || 0) || a.name.localeCompare(b.name));
  return {
    tournaments: tournaments.length,
    managers: new Set(rows.map((r) => r.key)).size,
    picks: rows.reduce((s, r) => s + r.picks.length, 0),
    years: [...new Set(tournaments.map((t) => t.year).filter(Boolean))].sort(),
    career: careerTable(rows),
    majors: majorTable(rows),
    h2h: headToHead(rows),
    drafting: draftingTable(rows),
    ...stealsAndBusts(rows),
    golfers: golferTable(rows),
    draftPos: draftPosTable(rows),
    list: tournaments,
  };
}
