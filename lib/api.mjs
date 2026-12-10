import { createHmac, createHash, timingSafeEqual, randomUUID, randomInt } from 'node:crypto';
import { getStore, update } from './store.mjs';
import { fetchEspn, parseEspn, parseHoles, fetchPlayerCard, parsePlayerCard, fetchPlayerForm, parsePlayerForm, fetchSchedule, parseSchedule } from './espn.mjs';
import { computeLeaderboard, managerForPick, DEFAULT_SETTINGS } from './scoring.mjs';
import { nameKey, parseEventId } from './names.mjs';
import seedWinners from '../data/winners.mjs';
import { parseDkCsv, rebuildField } from './dk.mjs';
import { projectCut, cutByManager } from './cut.mjs';
import { projectWins } from './winprob.mjs';
import { getPeople, pinInfo, checkPin, setPin, clearPin, unlock, validPin, personKey, MAX_TRIES, setAvatar, clearAvatar, getAvatar, avatarInfo, addPerson, mergePeople, renamePerson, renameInDraft } from './people.mjs';
import { exportAll, restoreAll, undoLastRestore, getSnapshot, markBackedUp, backupStatus, summarize } from './backup.mjs';
import { buildHistoricalDraft, previewHistorical, historyId } from './history.mjs';
import { buildStats } from './stats.mjs';
import { isMajorDraft, isMajorName } from './majors.mjs';
import { PUSH_KINDS, pushConfigured, publicKey as vapidPublicKey, getPrefs, setPrefs, subscribe as pushSubscribe, unsubscribe as pushUnsubscribe, hasEndpoint, countDevices, sendTo, sendToMany } from './push.mjs';

const MAJORS = ['The Masters', 'PGA Championship', 'U.S. Open', 'The Open', 'The Players', 'Other'];
const DEFAULT_PAYOUTS = [
  { place: '1st Place', prize: '$175' },
  { place: '2nd Place', prize: '$95' },
  { place: '3rd Place', prize: 'Money back' },
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, msg) => { throw new HttpError(status, msg); };
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

// ---------- auth ----------
function secret() {
  const s = process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD;
  if (!s) fail(500, 'ADMIN_PASSWORD is not set in Netlify environment variables.');
  return s;
}
const sign = (payload) => createHmac('sha256', secret()).update(payload).digest('base64url');
function makeToken() {
  const exp = String(Date.now() + 30 * 24 * 3600 * 1000);
  return `${exp}.${sign(`admin.${exp}`)}`;
}
function isAdmin(req) {
  const h = req.headers.get('authorization') || '';
  const token = h.replace(/^Bearer\s+/i, '');
  const [exp, sig] = token.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  if (!process.env.SESSION_SECRET && !process.env.ADMIN_PASSWORD) return false;
  const expected = Buffer.from(sign(`admin.${exp}`));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
const requireAdmin = (req) => { if (!isAdmin(req)) fail(401, 'Admin login required.'); };
const lockedMsg = `Too many wrong PINs. This manager is locked. Ask the admin to unlock you.`;
const wrongPinMsg = (left) => (left <= 3 ? `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left before you're locked out.` : 'Wrong PIN.');
const pinHash = (draftId, managerId, pin) => createHash('sha256').update(`${draftId}:${managerId}:${String(pin).trim()}`).digest('hex');

// ---------- helpers ----------
const draftKey = (id) => `draft/${id}`;
const watchKey = (draftId, managerId) => `watch/${draftId}/${managerId}`;
const WATCH_MAX = 60;
export const REACTIONS = ['🔥', '😂', '🤮', '🐐', '👀', '💩', '👍', '👎', '💀', '🤡', '🤯', '👴', '💪', '🤬', '👬'];
async function loadDraft(id) {
  const store = await getStore();
  const { data } = await store.get(draftKey(id));
  if (!data) fail(404, 'Draft not found.');
  return data;
}
function publicDraft(d, people = {}) {
  const { managers, dk, espnField, pastedField, dkStatus, linkIssues, ...rest } = d;
  return {
    ...rest,
    isMajor: isMajorDraft(d),
    managers: managers.map((m) => ({ id: m.id, name: m.name, hasPin: pinInfo(people, m).hasPin, avatar: avatarInfo(people, m.name) })),
    onClock: onClock(d),
    totalPicks: d.managers.length * d.settings.rounds,
  };
}
function adminDraft(d, people = {}) {
  const { dk, espnField, pastedField } = d;
  const pub = publicDraft(d, people);
  pub.managers = pub.managers.map((m) => {
    const info = pinInfo(people, d.managers.find((x) => x.id === m.id));
    return { ...m, locked: info.locked, failed: info.failed };
  });
  return {
    ...pub,
    dkStatus: d.dkStatus || null,
    linkIssues: d.linkIssues || [],
    sources: { espn: espnField?.length || 0, paste: pastedField?.length || 0, dk: dk?.rows?.length || 0 },
  };
}
const ownerOfPick = (d, n) => (n < d.managers.length * d.settings.rounds ? d.order[managerForPick(n, d.order.length)] : null);
function onClock(d) {
  if (d.status !== 'drafting') return null;
  const n = d.picks.length;
  const total = d.managers.length * d.settings.rounds;
  if (n >= total) return null;
  const slot = managerForPick(n, d.order.length);
  return { pick: n + 1, round: Math.floor(n / d.order.length) + 1, managerId: d.order[slot] };
}
async function saveIndexEntry(d) {
  await update('index', (idx) => {
    const i = idx || { currentId: null, drafts: [] };
    // hasCut rides along so pages that only have the index entry, such as Past Winners, still
    // know whether this tournament has a Cut tab.
    const entry = { id: d.id, name: d.name, major: d.major, year: d.year, status: d.status, hasCut: d.settings?.hasCut !== false, isMajor: isMajorDraft(d), createdAt: d.createdAt, updatedAt: d.updatedAt || d.createdAt };
    // Tournaments brought in from the old spreadsheets are marked, so the picker at the top of
    // every page stays short while the history is still there to open.
    if (d.historical) entry.historical = true;
    const pos = i.drafts.findIndex((x) => x.id === d.id);
    if (pos >= 0) i.drafts[pos] = entry;
    else i.drafts.unshift(entry);
    if (!i.currentId && !d.historical) i.currentId = d.id;
    return i;
  });
}
// A rename, admin's or the manager's own: every tournament, the winners list, the PIN record
// (which keeps the key its hash was made with) and the photo.
async function renameEverywhere(from, to, apply, takenHint) {
  const store = await getStore();
  const { data: index } = await store.get('index');
  const drafts = [];
  for (const e of index?.drafts || []) {
    const { data } = await store.get(draftKey(e.id));
    if (data) drafts.push(data);
  }
  const winners = await getWinners();
  const plan = await renamePerson(from, to, { drafts, winners, apply });
  if (!apply) return plan;
  if (plan.taken) fail(409, `${plan.takenName} already uses that name. ${takenHint}`);
  if (plan.unchanged) return plan;
  await applyPersonRename(drafts, plan.rename.fromKey, plan.rename.toName);
  return plan;
}

// Changing who a name belongs to touches three places: the manager on every tournament they
// played, the winners list, and the visit counters. Merging and renaming both come through here.
async function applyPersonRename(drafts, fromKey, toName) {
  const touched = [];
  for (const d of drafts) {
    if (!(d.managers || []).some((m) => personKey(m.name) === fromKey)) continue;
    await mutateDraft(d.id, (dd) => (renameInDraft(dd, fromKey, toName) ? dd : undefined));
    touched.push(d.name);
  }
  // A winners row can hold "Walker/Barton*", so each name is swapped in place and the notation left alone.
  const swap = (v) => String(v || '').split('/').map((n) => {
    const star = n.includes('*');
    const clean = n.replace('*', '').trim();
    return personKey(clean) === fromKey ? toName + (star ? '*' : '') : n;
  }).join('/');
  await update('winners', (w) => (w || []).map((row) => ({
    ...row, winner: swap(row.winner), runnerUp: row.runnerUp ? swap(row.runnerUp) : row.runnerUp, sideBet: row.sideBet ? swap(row.sideBet) : row.sideBet,
  })));
  await update(USAGE_KEY, (u) => {
    const cur = u?.people || {};
    if (!cur[fromKey]) return undefined;
    const toKey = personKey(toName);
    const a = cur[fromKey];
    const b = cur[toKey];
    const merged = b
      ? { ...b, visits: (b.visits || 0) + (a.visits || 0), lastSeen: Math.max(b.lastSeen || 0, a.lastSeen || 0) }
      : a;
    const people = { ...cur, [toKey]: merged };
    delete people[fromKey];
    return { ...(u || {}), people };
  });
  return touched;
}
async function mutateDraft(id, fn) {
  const next = await update(draftKey(id), async (d) => {
    if (!d) fail(404, 'Draft not found.');
    const r = await fn(d);
    if (r === undefined) return undefined;
    r.updatedAt = new Date().toISOString();
    return r;
  });
  await saveIndexEntry(next);
  return next;
}

// The PGA Tour schedule for this year and next, from ESPN. It changes rarely, so it is kept for a
// week, and an old copy is served if ESPN can't be reached. Only events that haven't ended
// are returned; a two day grace keeps a Sunday finish showing into Monday.
const SCHEDULE_TTL = 7 * 86_400_000;
async function getSchedule(now = new Date()) {
  const store = await getStore();
  const { data: cache } = await store.get('espn-schedule');
  let events = cache?.events;
  let at = cache?.at || 0;
  if (!events || Date.now() - at > SCHEDULE_TTL) {
    try {
      const y = now.getUTCFullYear();
      const lists = await Promise.all([y, y + 1].map(async (yr) => parseSchedule(await fetchSchedule(yr))));
      const seen = new Set();
      events = lists.flat().filter((e) => (seen.has(e.id) ? false : seen.add(e.id))).sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
      if (!events.length) throw new Error('ESPN schedule was empty');
      at = Date.now();
      await store.set('espn-schedule', { at, events });
    } catch (e) {
      if (!events) throw e;
    }
  }
  const cutoff = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  return { at, events: events.filter((e) => e.state === 'in' || (e.state !== 'post' && e.end >= cutoff) || e.end >= now.toISOString().slice(0, 10)) };
}

async function getFeed(eventId, { force = false } = {}) {
  if (!eventId) return { feed: null, error: null };
  const store = await getStore();
  const key = `espn/${eventId}`;
  const { data: cache } = await store.get(key);
  const age = cache ? Date.now() - cache.at : Infinity;
  const ttl = cache?.feed?.event?.state === 'in' ? 60_000 : 5 * 60_000;
  if (cache && age < ttl && !force) return { feed: cache.feed, fetchedAt: cache.at };
  try {
    const { json: raw, url } = await fetchEspn(eventId);
    const feed = parseEspn(raw, eventId);
    const entry = { at: Date.now(), url, feed };
    await store.set(key, entry);
    try {
      const holes = parseHoles(raw, eventId);
      if (holes) await store.set(`espn-holes/${eventId}`, { at: entry.at, ...holes });
    } catch (e) {
      console.error('hole parse failed', e);
    }
    return { feed, fetchedAt: entry.at };
  } catch (e) {
    if (cache) return { feed: cache.feed, fetchedAt: cache.at, error: `Showing saved scores. ESPN error: ${e.message}` };
    return { feed: null, error: `Could not reach ESPN: ${e.message}` };
  }
}

// Auto draft: when it is a manager's turn and they have asked the app to pick for them, take the
// top golfer still available on their list. Runs on the server so it works with their phone shut,
// and keeps going while the next manager up also has it switched on.
// How long after a pick its manager can still take it back (the room shows 5 seconds).
export const TAKE_BACK_MS = 9000;

async function runAutoPicks(id) {
  const store = await getStore();
  let d = await loadDraft(id);
  for (let guard = 0; guard < 300; guard++) {
    const clock = onClock(d);
    if (!clock) return d;
    const { data } = await store.get(watchKey(id, clock.managerId));
    if (!data?.auto || !data.keys?.length) return d;
    const taken = new Set(d.picks.map((p) => p.key));
    const key = data.keys.find((k) => !taken.has(k));
    const g = key && d.field.find((f) => f.key === key);
    if (!g) return d;                                    // nothing left on their list
    const before = d.picks.length;
    try {
      d = await mutateDraft(id, (dd) => {
        const c = onClock(dd);
        // Someone picked while we were reading: leave it alone and re-check on the next pass.
        if (!c || c.managerId !== clock.managerId || dd.picks.some((p) => p.key === g.key)) return undefined;
        dd.picks.push({ n: dd.picks.length + 1, round: c.round, managerId: c.managerId, name: g.name, key: g.key, espnId: g.espnId || null, teeTime: g.teeTime || null, at: new Date().toISOString(), byAuto: true });
        if (dd.picks.length >= dd.managers.length * dd.settings.rounds) dd.status = 'live';
        return dd;
      });
    } catch (e) {
      return d;
    }
    if (d.picks.length === before) return d;              // nothing changed, stop
  }
  return d;
}

const ordinalRank = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const mgrNameById = (d, id) => d.managers.find((m) => m.id === id)?.name || '';
const draftUrl = (d, view) => `/#/d/${d.id}/${view}`;

// Tell whoever is up, and whoever is one pick behind them. Never throws: a notification problem
// must not turn into a failed pick.
async function notifyClock(d, { force = false } = {}) {
  try {
    if (!pushConfigured() || d.status !== 'drafting') return;
    const c = onClock(d);
    if (!c) return;
    const url = draftUrl(d, 'draft');
    const picked = d.picks.length;
    const notes = [];
    notes.push([mgrNameById(d, c.managerId), 'onClock', {
      title: "You're on the clock",
      body: `${d.name}, round ${c.round}, pick ${c.pick}. Tap to make your pick.`,
      url, tag: force ? `nudge-${picked}` : `clock-${picked}`,
    }]);
    const nextId = ownerOfPick(d, picked + 1);
    if (nextId && nextId !== c.managerId) {
      notes.push([mgrNameById(d, nextId), 'upNext', {
        title: "You're up next",
        body: `${mgrNameById(d, c.managerId)} is picking now. You're after them.`,
        url, tag: `next-${picked}`, urgency: 'normal',
      }]);
    }
    await Promise.allSettled(notes.map(([name, kind, note]) => name && sendTo(name, kind, note)));
  } catch {}
}

// Fires once per tournament, on the first page load after ESPN says the cut is in.
async function announceCut(d, byManager) {
  try {
    const store = await getStore();
    const key = `notified/${d.id}/cut`;
    const { data } = await store.get(key);
    if (data?.at) return;
    await store.set(key, { at: new Date().toISOString() });
    const counts = new Map(byManager.map((t) => [t.manager, t]));
    await notifyAll(d, 'cut', (name) => {
      const t = counts.get(name);
      if (!t) return null;
      const made = t.golfers.filter((g) => g.pct >= 0.5).length;
      return {
        title: 'The cut is in',
        body: `${made} of your ${t.golfers.length} made it at ${d.name}.`,
        url: draftUrl(d, 'cut'),
        tag: `cut-${d.id}`,
        urgency: 'normal',
      };
    });
  } catch {}
}

async function notifyAll(d, kind, noteFor, { skip = [] } = {}) {
  try {
    if (!pushConfigured()) return;
    const names = d.managers.map((m) => m.name).filter((n) => !skip.includes(n));
    await sendToMany(names, kind, noteFor);
  } catch {}
}

// ---------- usage ----------
// One small record per person: when they were last here and how many separate visits they have
// made. Written at most once a minute per person, piggybacked on a page load the app already
// makes, so it costs nothing extra. Admin only, and it holds no detail beyond these counters.
const USAGE_KEY = 'usage';
const STATS_KEY = 'stats-v2';
const USAGE_EVERY = 60_000;      // at most one write per person per minute
const NEW_VISIT_AFTER = 30 * 60_000;  // a gap this long counts as coming back

async function noteUsage(name) {
  try {
    if (!name) return;
    const key = personKey(name);
    if (!key) return;
    const store = await getStore();
    const { data } = await store.get(USAGE_KEY);
    const row = data?.people?.[key];
    const now = Date.now();
    if (row && now - row.lastSeen < USAGE_EVERY) return;
    await update(USAGE_KEY, (cur) => {
      const people = { ...(cur?.people || {}) };
      const was = people[key];
      people[key] = {
        name: String(name).trim().slice(0, 60),
        lastSeen: now,
        first: was?.first || now,
        visits: !was || now - was.lastSeen > NEW_VISIT_AFTER ? (was?.visits || 0) + 1 : was.visits,
      };
      return { people };
    });
  } catch {}
}

// ---------- who is in the draft room ----------
// One small blob per tournament holding {managerId: last seen}. Someone counts as here if they
// have polled in the last PRESENT_FOR, which means closing the app drops them off on its own.
const presenceKey = (id) => `presence/${id}`;
const HEARTBEAT = 20_000;     // how often one person's timestamp is rewritten at most
const PRESENT_FOR = 50_000;   // how long since their last poll still counts as being here

async function presence(id, here, d) {
  try {
    const store = await getStore();
    const key = presenceKey(id);
    let { data } = await store.get(key);
    const now = Date.now();
    const seen = data?.seen || {};
    const known = here && d.managers.some((m) => m.id === here);
    if (known && now - (seen[here] || 0) > HEARTBEAT) {
      await update(key, (cur) => {
        const next = { ...(cur?.seen || {}) };
        next[here] = now;
        for (const [k, t] of Object.entries(next)) if (now - t > 10 * 60_000) delete next[k];
        return { seen: next };
      });
      seen[here] = now;
    }
    return Object.entries(seen).filter(([, t]) => now - t < PRESENT_FOR).map(([k]) => k);
  } catch {
    return [];
  }
}

// Win chance per manager. Recomputed only when ESPN scores or the draft itself change.
async function winChance(d, feed, lb, fetchedAt) {
  if (!feed || !lb.teams.length) return null;
  try {
    const store = await getStore();
    const key = `winprob/${d.id}`;
    const { data: cached } = await store.get(key);
    if (cached && cached.at === fetchedAt && cached.v === (d.updatedAt || d.createdAt)) return cached.wp;
    const paid = Math.max(1, Math.min((d.payouts || []).length || 3, lb.teams.length - 1));
    const wp = projectWins(feed, lb, { paid });
    await store.set(key, { at: fetchedAt, v: d.updatedAt || d.createdAt, wp });
    return wp;
  } catch (e) {
    console.error('win chance failed', e);
    return null;
  }
}

// Every golfer in the tournament, tagged with the manager who drafted him (if anyone).
export function buildFieldBoard(d, feed, subs = new Map()) {
  const starters = d.settings?.starters ?? DEFAULT_SETTINGS.starters;
  const byId = new Map();
  const byKey = new Map();
  for (const p of d.picks || []) {
    const owner = { managerId: p.managerId, round: p.round, backup: p.round > starters, pickKey: p.key, subFor: subs.get(p.key) || null };
    if (p.espnId) byId.set(p.espnId, owner);
    byKey.set(nameKey(p.name), owner);
  }
  const seen = new Set();
  const state = feed?.event?.state || 'pre';
  const rows = [];
  const src = feed?.golfers?.length ? feed.golfers : (d.field || []).map((f, i) => ({ ...f, status: 'active', pos: '', toPar: null, today: '', thru: '', rounds: [null, null, null, null], sortOrder: i + 1 }));
  for (const g of src) {
    const owner = (g.espnId && byId.get(g.espnId)) || byKey.get(g.key) || null;
    if (owner) seen.add(owner.pickKey);
    const o = d.overrides?.[g.key];
    rows.push({
      key: owner?.pickKey || g.key, name: g.name, espnId: g.espnId || null, pos: g.pos || '', status: o?.status || g.status, toPar: g.toPar ?? null,
      today: g.today || '', thru: g.thru || '', teeTime: g.teeTime || null, rounds: g.rounds || [null, null, null, null], currentStrokes: g.currentStrokes || 0, sortOrder: g.sortOrder ?? rows.length + 1, owner,
    });
  }
  // Drafted golfers ESPN no longer lists (withdrew before the event) still appear
  for (const p of d.picks || []) {
    if (seen.has(p.key)) continue;
    rows.push({ key: p.key, name: p.name, espnId: p.espnId || null, pos: '-', status: state === 'pre' ? 'active' : 'wd', toPar: null, today: '', thru: '', teeTime: p.teeTime || null, rounds: [null, null, null, null], sortOrder: 10000 + p.n, owner: { managerId: p.managerId, round: p.round, backup: p.round > starters, pickKey: p.key, subFor: subs.get(p.key) || null } });
  }
  return { event: feed?.event || { state }, golfers: rows };
}

async function getAliases() {
  const { data } = await (await getStore()).get('aliases');
  return data || {};
}

async function getWinners() {
  const store = await getStore();
  const { data } = await store.get('winners');
  return data || seedWinners;
}

function cleanSettings(s = {}) {
  const out = { ...DEFAULT_SETTINGS };
  for (const k of ['rounds', 'starters', 'counting', 'penalty']) if (s[k] !== undefined && s[k] !== '') out[k] = Math.max(1, parseInt(s[k], 10) || DEFAULT_SETTINGS[k]);
  out.par = s.par ? parseInt(s.par, 10) || null : null;
  const top = parseInt(s.cut?.top, 10);
  out.cut = { top: Number.isFinite(top) && top > 0 ? Math.min(200, top) : 65, ties: s.cut?.ties !== false };
  // Limited field events play all four rounds. The cut numbers are kept either way, so switching
  // it back on restores what was set rather than starting from the default.
  out.hasCut = s.hasCut !== false && s.hasCut !== 'false';
  if (out.starters > out.rounds) out.starters = out.rounds;
  if (out.counting > out.starters) out.counting = out.starters;
  return out;
}

// ---------- routes ----------
export async function handle(req) {
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/(\.netlify\/functions\/api|api)/, '') || '/';
    const parts = path.split('/').filter(Boolean);
    const method = req.method.toUpperCase();
    const body = method === 'GET' ? {} : await req.json().catch(() => ({}));

    // Public
    if (method === 'GET' && path === '/meta') return json({ majors: MAJORS, defaults: { settings: DEFAULT_SETTINGS, payouts: DEFAULT_PAYOUTS }, push: { configured: pushConfigured(), publicKey: vapidPublicKey(), kinds: PUSH_KINDS } });
    if (method === 'GET' && path === '/drafts') {
      const { data } = await (await getStore()).get('index');
      // Entries saved before the index carried isMajor have no flag at all, and reading that as
      // false turned every imported major into a regular event. The same rule as the tournament
      // itself fills it in: its own flag if it has one, otherwise its name.
      if (!data) return json({ currentId: null, drafts: [] });
      return json({ ...data, drafts: (data.drafts || []).map((d) => ({ ...d, isMajor: isMajorDraft(d) })) });
    }
    if (method === 'GET' && path === '/schedule') {
      try { return json(await getSchedule()); }
      catch (e) { return json({ error: 'The schedule could not be loaded from ESPN right now.' }, 502); }
    }
    if (method === 'GET' && path === '/history') {
      // Each row says whether it was a major, taken from the tournament itself where there is one
      // and from the name otherwise, so Past Winners can count the two apart.
      const winners = await getWinners();
      const { data: index } = await (await getStore()).get('index');
      const byId = new Map((index?.drafts || []).map((d) => [d.id, d]));
      return json({
        winners: winners.map((w) => {
          const entry = byId.get(w.draftId) || byId.get(historyId(w.year, w.tournament));
          return { ...w, isMajor: entry ? isMajorDraft(entry) : isMajorName(w.tournament) };
        }),
      });
    }

    // Career records. Reading nineteen tournaments on every visit would be slow, so the answer is
    // kept and only rebuilt when a tournament has actually changed. All three scopes are built at
    // once and sent together, so switching between them is instant on a phone.
    if (method === 'GET' && path === '/stats') {
      const store = await getStore();
      const { data: index } = await store.get('index');
      const finals = (index?.drafts || []).filter((d) => d.status === 'final');
      const sig = finals.map((d) => `${d.id}:${d.updatedAt || ''}:${isMajorDraft(d) ? 'M' : 'r'}`).sort().join('|');
      const { data: cached } = await store.get(STATS_KEY);
      // Photos are left out of the cache so a new one shows up right away.
      const withFaces = async (bundle) => {
        const people = await getPeople();
        const avatars = {};
        for (const c of bundle.all.career) {
          const a = avatarInfo(people, c.name);
          if (a) avatars[c.key] = a;
        }
        return { ...bundle, avatars };
      };
      if (cached?.sig === sig) return json({ ...(await withFaces(cached.bundle)), cached: true });
      const drafts = [];
      for (const e of finals) {
        const { data } = await store.get(draftKey(e.id));
        if (data) drafts.push(data);
      }
      const bundle = {
        all: buildStats(drafts),
        majors: buildStats(drafts.filter((d) => isMajorDraft(d))),
        regular: buildStats(drafts.filter((d) => !isMajorDraft(d))),
      };
      await store.set(STATS_KEY, { sig, bundle, builtAt: new Date().toISOString() });
      return json({ ...(await withFaces(bundle)), cached: false });
    }

    // A manager's photo. The version in the query string changes whenever the photo does, so
    // this can be cached hard and still never go stale.
    if (method === 'GET' && parts[0] === 'avatar' && parts[1]) {
      const pic = await getAvatar(parts[1].replace(/\.(jpg|jpeg|png|webp)$/, ''));
      if (!pic) return new Response('Not found', { status: 404 });
      return new Response(pic.bytes, {
        status: 200,
        headers: {
          'content-type': pic.type,
          'cache-control': url.searchParams.get('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=60',
        },
      });
    }

    if (parts[0] === 'draft' && parts[1]) {
      const id = parts[1];
      if (method === 'GET' && parts.length === 2) {
        const d = await loadDraft(id);
        const here = url.searchParams.get('here');
        await noteUsage(url.searchParams.get('who') || d.managers.find((m) => m.id === here)?.name);
        const pub = publicDraft(d, await getPeople());
        // Who is in the draft room. This rides on the poll the page is already making, so it
        // costs no extra requests, and a heartbeat is only written every HEARTBEAT ms per person.
        if (d.status === 'setup' || d.status === 'drafting') pub.present = await presence(id, here, d);
        return json(pub);
      }

      if (method === 'GET' && parts[2] === 'scores') {
        const d = await loadDraft(id);
        if (d.status === 'final' && d.final?.leaderboard) return json({ ...d.final.leaderboard, final: true, sideBetWinner: d.final.sideBetWinner });
        const force = url.searchParams.get('refresh') === '1' && isAdmin(req);
        const { feed, error, fetchedAt } = await getFeed(d.espnEventId, { force });
        const lb = computeLeaderboard(d, feed);
        return json({ ...lb, winProb: await winChance(d, feed, lb, fetchedAt), error, fetchedAt, final: false });
      }

      if (method === 'GET' && parts[2] === 'cut') {
        const d = await loadDraft(id);
        const { feed, error, fetchedAt } = await getFeed(d.espnEventId);
        // Limited field events play all four rounds, so there is nothing to project.
        if (d.settings?.hasCut === false) return json({ noCut: true, available: false, reason: 'There is no cut at this event.' });
        if (!feed) return json({ available: false, reason: error || 'No scores yet.', fetchedAt });
        const store = await getStore();
        const rule = d.settings?.cut || { top: 65, ties: true };
        const key = `cut/${d.espnEventId}/${rule.top}${rule.ties ? 't' : ''}`;
        const { data: cached } = await store.get(key);
        let cut = cached && cached.at === fetchedAt ? cached.cut : null;
        if (!cut) {
          cut = projectCut(feed, rule);
          await store.set(key, { at: fetchedAt, cut });
        }
        const byManager = cutByManager(computeLeaderboard(d, feed), cut);
        if (cut.final && pushConfigured()) await announceCut(d, byManager);
        return json({ ...cut, rule, managers: byManager, fetchedAt, error });
      }

      if (method === 'GET' && parts[2] === 'field') {
        const d = await loadDraft(id);
        const { feed, error, fetchedAt } = await getFeed(d.espnEventId);
        // Backups currently subbed into a lineup get a SUB tag instead of BU
        const subs = new Map();
        for (const t of computeLeaderboard(d, feed).teams) for (const g of t.lineup) if (g.subFor) subs.set(g.pickKey, g.subFor);
        return json({ ...buildFieldBoard(d, feed, subs), error, fetchedAt });
      }

      // A golfer's recent form: what their last dozen tournaments came to. Finishes only change
      // once a week, so this is kept for half a day and costs ESPN one request per golfer.
      if (method === 'GET' && parts[2] === 'form') {
        const d = await loadDraft(id);
        const key = url.searchParams.get('key');
        const pick = d.picks.find((p) => p.key === key || nameKey(p.name) === key) || d.field.find((f) => f.key === key);
        if (!pick) fail(404, 'Golfer not found in this draft.');
        if (!pick.espnId) return json({ name: pick.name, available: false, reason: 'This golfer is not linked to ESPN yet.' });
        const store = await getStore();
        const cacheKey = `espn-form/${pick.espnId}`;
        const { data: cached } = await store.get(cacheKey);
        const FORM_TTL = 12 * 3600_000;
        if (cached && Date.now() - cached.at < FORM_TTL) return json({ name: pick.name, available: true, ...cached.form, updatedAt: cached.at });
        try {
          const form = parsePlayerForm(await fetchPlayerForm(pick.espnId));
          if (!form.recent.length && !form.season.length) {
            return json({ name: pick.name, available: false, reason: 'ESPN has no recent results for this golfer.' });
          }
          const entry = { at: Date.now(), form };
          await store.set(cacheKey, entry);
          return json({ name: pick.name, available: true, ...form, updatedAt: entry.at });
        } catch (e) {
          // A stale answer beats no answer, and this is only ever a nice-to-have.
          if (cached) return json({ name: pick.name, available: true, ...cached.form, updatedAt: cached.at, stale: true });
          return json({ name: pick.name, available: false, reason: `Could not reach ESPN: ${e.message}` });
        }
      }

      // Recent finishes for a batch of golfers, for the strip under each name in the Players
      // list. Reads the same half-day cache as the form sheet, and fetches at most a few new
      // golfers per call so a list scrolled quickly can't fire a hundred ESPN requests at once.
      if (method === 'GET' && parts[2] === 'forms') {
        const d = await loadDraft(id);
        const keys = String(url.searchParams.get('keys') || '').split(',').filter(Boolean).slice(0, 30);
        const store = await getStore();
        const FORM_TTL = 12 * 3600_000;
        let budget = 6;
        const out = {};
        await Promise.all(keys.map(async (key) => {
          const g = d.field.find((f) => f.key === key);
          if (!g?.espnId) { out[key] = null; return; }
          const cacheKey = `espn-form/${g.espnId}`;
          const { data: cached } = await store.get(cacheKey);
          let form = cached?.form || null;
          if ((!cached || Date.now() - cached.at > FORM_TTL) && budget > 0) {
            budget--;
            try {
              form = parsePlayerForm(await fetchPlayerForm(g.espnId));
              await store.set(cacheKey, { at: Date.now(), form });
            } catch {}
          }
          if (!form && budget <= 0) return;           // not fetched yet: the client asks again
          out[key] = form ? form.recent.slice(0, 5).map((r) => r.position || '-') : null;
        }));
        return json({ forms: out });
      }

      if (method === 'GET' && parts[2] === 'scorecard') {
        const d = await loadDraft(id);
        const key = url.searchParams.get('key');
        const pick = d.picks.find((p) => p.key === key || nameKey(p.name) === key) || d.field.find((f) => f.key === key);
        if (!pick) fail(404, 'Golfer not found in this draft.');
        if (!d.espnEventId || !pick.espnId) return json({ name: pick.name, available: false, reason: 'This golfer is not linked to ESPN yet.' });
        const store = await getStore();
        // 1) Per-player scorecard from ESPN, cached for a minute during play
        if (!process.env.MOCK_ESPN_FILE) {
          const cacheKey = `espn-card/${d.espnEventId}/${pick.espnId}`;
          const { data: cached } = await store.get(cacheKey);
          const { data: feedCache } = await store.get(`espn/${d.espnEventId}`);
          const live = feedCache?.feed?.event?.state === 'in';
          const ttl = live ? 60_000 : d.status === 'final' ? 7 * 24 * 3600_000 : 10 * 60_000;
          let card = cached && Date.now() - cached.at < ttl ? cached : null;
          if (!card) {
            try {
              const raw = await fetchPlayerCard(d.espnEventId, pick.espnId, d.year);
              const parsed = parsePlayerCard(raw, feedCache?.feed?.event?.holePars);
              if (parsed) {
                card = { at: Date.now(), ...parsed };
                await store.set(cacheKey, card);
              }
            } catch (e) {
              if (cached) card = cached;
            }
          }
          if (card && !card.empty) return json({ name: pick.name, available: true, pars: card.pars, rounds: card.rounds, updatedAt: card.at });
          if (card?.empty) return json({ name: pick.name, available: false, reason: 'No holes played yet.' });
        }
        // 2) Fallback: hole data included in the leaderboard feed (used by local test data)
        let { data } = await store.get(`espn-holes/${d.espnEventId}`);
        if (!data && d.status !== 'final') { await getFeed(d.espnEventId); ({ data } = await store.get(`espn-holes/${d.espnEventId}`)); }
        const rounds = data?.players?.[pick.espnId] || null;
        if (!rounds || !rounds.some(Boolean)) return json({ name: pick.name, available: false, reason: "Couldn't load this scorecard from ESPN. Try again in a minute." });
        return json({ name: pick.name, available: true, pars: data.pars, rounds, updatedAt: data.at });
      }

      if (method === 'POST' && parts[2] === 'verify-pin') {
        const d = await loadDraft(id);
        const m = d.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        return json(await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin)));
      }

      // Your own photo. Same PIN check as the rest of Account, and the picture has already been
      // cropped and shrunk by the browser before it gets here.
      if (method === 'POST' && parts[2] === 'avatar') {
        const d = await loadDraft(id);
        const m = d.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        if (!isAdmin(req)) {
          const r = await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin));
          if (r.locked) fail(423, lockedMsg);
          if (!r.ok) fail(403, wrongPinMsg(r.left));
        }
        if (body.remove) await clearAvatar(m.name);
        else await setAvatar(m.name, body.image);
        return json({ avatar: avatarInfo(await getPeople(), m.name) });
      }

      // Notification settings. One route, with the action in the body, because every one of
      // these needs the same PIN check and returns the same picture of where things stand.
      if (method === 'POST' && parts[2] === 'push') {
        const d = await loadDraft(id);
        const m = d.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        if (!isAdmin(req)) {
          const r = await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin));
          if (r.locked) fail(423, lockedMsg);
          if (!r.ok) fail(403, wrongPinMsg(r.left));
        }
        if (!pushConfigured() && body.action !== 'state') fail(503, 'Notifications are not set up on the server yet.');
        let testResult = null;
        if (body.action === 'subscribe') await pushSubscribe(m.name, body.subscription, body.ua);
        else if (body.action === 'unsubscribe') await pushUnsubscribe(m.name, body.endpoint);
        else if (body.action === 'prefs') await setPrefs(m.name, body.prefs);
        else if (body.action === 'test') {
          testResult = await sendTo(m.name, null, {
            title: 'Notifications are working',
            body: `This is a test for ${m.name}. You're all set.`,
            url: draftUrl(d, 'account'),
            tag: 'test',
          });
        }
        return json({
          configured: pushConfigured(),
          publicKey: vapidPublicKey(),
          kinds: PUSH_KINDS,
          prefs: await getPrefs(m.name),
          devices: await countDevices(m.name),
          thisDevice: await hasEndpoint(m.name, body.endpoint),
          test: testResult,
        });
      }

      // A manager's private watchlist: golfers they've starred, in their own order.
      // Send keys to save; always returns the saved list. Other managers never see it.
      if (method === 'POST' && parts[2] === 'watchlist') {
        const d = await loadDraft(id);
        const m = d.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        if (!isAdmin(req)) {
          const r = await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin));
          if (r.locked) fail(423, lockedMsg);
          if (!r.ok) fail(403, wrongPinMsg(r.left));
        }
        const store = await getStore();
        const key = watchKey(id, m.id);
        const { data: existing } = await store.get(key);
        if (Array.isArray(body.keys) || typeof body.auto === 'boolean') {
          const inField = new Set(d.field.map((f) => f.key));
          const keys = Array.isArray(body.keys)
            ? [...new Set(body.keys.map(String))].filter((k) => inField.has(k)).slice(0, WATCH_MAX)
            : existing?.keys || [];
          const auto = typeof body.auto === 'boolean' ? body.auto : !!existing?.auto;
          await store.set(key, { keys, auto, updatedAt: new Date().toISOString() });
          // Switching it on when you are already on the clock should pick straight away.
          if (auto && keys.length) await runAutoPicks(id);
          return json({ keys, auto });
        }
        return json({ keys: existing?.keys || [], auto: !!existing?.auto });
      }

      // A manager changes their own PIN. It applies to every tournament they're in.
      if (method === 'POST' && parts[2] === 'change-pin') {
        const d = await loadDraft(id);
        const m = d.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        if (!validPin(body.newPin)) fail(400, 'Your new PIN must be exactly 4 digits.');
        const r = await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin));
        if (r.locked) fail(423, lockedMsg);
        if (!r.ok) fail(403, wrongPinMsg(r.left));
        await setPin(m.name, body.newPin, { by: 'manager' });
        return json({ ok: true });
      }

      // A manager changes their own name, from Account. Same as the admin's rename, behind their
      // PIN, and only once they have one, so nobody can rename somebody else.
      if (method === 'POST' && parts[2] === 'rename') {
        const d = await loadDraft(id);
        const m = d.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        const r = await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin));
        if (r.locked) fail(423, lockedMsg);
        if (r.noPin) fail(403, 'Set a PIN first, under Security, so nobody else can change your name.');
        if (!r.ok) fail(403, wrongPinMsg(r.left));
        const to = String(body.name || '').trim().replace(/\s+/g, ' ');
        if (to.length < 2) fail(400, 'Your name needs at least 2 letters.');
        const plan = await renameEverywhere(m.name, to, true, 'Pick a different one.');
        return json({ ok: true, name: plan.to, unchanged: !!plan.unchanged });
      }

      // A reaction on a pick on the board: one of a short list of emoji, toggled per person.
      if (method === 'POST' && parts[2] === 'react') {
        const d0 = await loadDraft(id);
        const m = d0.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        if (!REACTIONS.includes(body.emoji)) fail(400, 'Unknown reaction.');
        if (!isAdmin(req)) {
          const r = await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin));
          if (r.locked) fail(423, lockedMsg);
          if (!r.ok) fail(403, wrongPinMsg(r.left));
        }
        const next = await mutateDraft(id, (d) => {
          const p = d.picks.find((x) => x.n === Number(body.n));
          if (!p) fail(404, 'That pick is not on the board.');
          const rx = { ...(p.rx || {}) };
          const who = new Set(rx[body.emoji] || []);
          if (who.has(m.name)) who.delete(m.name); else who.add(m.name);
          if (who.size) rx[body.emoji] = [...who]; else delete rx[body.emoji];
          if (Object.keys(rx).length) p.rx = rx; else delete p.rx;
          return d;
        });
        return json(publicDraft(next, await getPeople()));
      }

      // A manager takes back the pick they just made, within a few seconds and only while it is
      // still the last pick on the board. The room shows a 5 second Undo; the server allows a
      // little longer for a slow phone. Nobody is told the clock moved back, because nobody
      // after them has picked yet. An auto pick or an admin pick can't be taken back this way.
      if (method === 'POST' && parts[2] === 'take-back') {
        const d0 = await loadDraft(id);
        const m = d0.managers.find((x) => x.id === body.managerId);
        if (!m) fail(404, 'Manager not found.');
        if (!isAdmin(req)) {
          const r = await checkPin(m, body.pin, (pin) => pinHash(id, m.id, pin));
          if (r.locked) fail(423, lockedMsg);
          if (!r.ok) fail(403, wrongPinMsg(r.left));
        }
        const next = await mutateDraft(id, (d) => {
          const last = d.picks[d.picks.length - 1];
          if (!last || last.n !== Number(body.n)) fail(409, 'Too late, the next pick is already in.');
          if (last.managerId !== m.id || last.byAuto || last.byAdmin) fail(403, "That pick can't be taken back.");
          if (Date.now() - new Date(last.at).getTime() > TAKE_BACK_MS) fail(409, 'Too late to take that pick back. Ask the admin.');
          d.picks.pop();
          if (d.status === 'live') d.status = 'drafting';
          return d;
        });
        return json(publicDraft(next, await getPeople()));
      }

      if (method === 'POST' && parts[2] === 'pick') {
        const admin = isAdmin(req);
        if (!admin) {
          // Check the PIN before touching the draft, so a retry never counts a wrong guess twice.
          const d0 = await loadDraft(id);
          const c0 = onClock(d0);
          const m0 = c0 && d0.managers.find((x) => x.id === c0.managerId);
          if (m0 && body.managerId === c0.managerId) {
            const r = await checkPin(m0, body.pin, (pin) => pinHash(id, m0.id, pin));
            if (r.locked) fail(423, lockedMsg);
            if (!r.ok) fail(403, wrongPinMsg(r.left));
          }
        }
        const next = await mutateDraft(id, (d) => {
          const clock = onClock(d);
          if (!clock) fail(400, d.status === 'drafting' ? 'The draft is complete.' : 'The draft is not open.');
          if (!admin) {
            if (body.managerId !== clock.managerId) fail(403, "It's not your pick.");
          }
          const g = d.field.find((f) => f.key === body.golferKey);
          if (!g) fail(400, 'That golfer is not in the field.');
          if (d.picks.some((p) => p.key === g.key)) fail(409, `${g.name} was already taken.`);
          d.picks.push({ n: d.picks.length + 1, round: clock.round, managerId: clock.managerId, name: g.name, key: g.key, espnId: g.espnId || null, teeTime: g.teeTime || null, at: new Date().toISOString(), byAdmin: admin && body.managerId !== clock.managerId });
          if (d.picks.length >= d.managers.length * d.settings.rounds) d.status = 'live';
          return d;
        });
        const settled = await runAutoPicks(id);
        await notifyClock(settled);
        return json(publicDraft(settled, await getPeople()));
      }
      fail(404, 'Not found.');
    }

    // Admin
    if (method === 'POST' && path === '/admin/login') {
      const pw = process.env.ADMIN_PASSWORD;
      if (!pw) fail(500, 'ADMIN_PASSWORD is not set in Netlify environment variables.');
      const a = Buffer.from(String(body.password || ''));
      const b = Buffer.from(pw);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        await new Promise((r) => setTimeout(r, 600));
        fail(401, 'Wrong password.');
      }
      return json({ token: makeToken() });
    }
    if (parts[0] !== 'admin') fail(404, 'Not found.');
    requireAdmin(req);

    if (method === 'GET' && path === '/admin/check') return json({ ok: true });

    // ----- backup and restore -----
    if (method === 'GET' && path === '/admin/backup') {
      const data = await exportAll();
      await markBackedUp();
      return json(data);
    }
    if (method === 'GET' && path === '/admin/backup/status') return json(await backupStatus());
    if (method === 'POST' && path === '/admin/restore') {
      const result = await restoreAll(body.backup, body.mode);
      return json({ ...result, counts: summarize(body.backup) });
    }
    if (method === 'POST' && path === '/admin/restore/undo') return json(await undoLastRestore());
    if (method === 'GET' && parts[1] === 'snapshot' && parts[2]) return json(await getSnapshot(parts[2]));

    // ----- managers and PINs (a PIN belongs to the person, across every tournament) -----
    if (method === 'GET' && path === '/admin/people') {
      const people = await getPeople();
      const { data: index } = await (await getStore()).get('index');
      const rows = new Map();
      for (const entry of index?.drafts || []) {
        const d = (await (await getStore()).get(draftKey(entry.id))).data;
        for (const m of d?.managers || []) {
          const key = personKey(m.name);
          const row = rows.get(key) || { key, name: m.name, tournaments: [], legacyPin: false };
          row.tournaments.push(d.name);
          if (m.pinHash) row.legacyPin = true;
          rows.set(key, row);
        }
      }
      for (const [key, p] of Object.entries(people)) if (!rows.has(key)) rows.set(key, { key, name: p.name, tournaments: [], legacyPin: false });
      const list = [...rows.values()].map((r) => {
        const p = people[r.key];
        const hasPin = p?.managed ? !!p.pinHash : r.legacyPin;
        return { key: r.key, name: p?.name || r.name, tournaments: r.tournaments, hasPin, locked: (p?.failed || 0) >= MAX_TRIES, failed: p?.failed || 0, updatedAt: p?.updatedAt || null, setBy: p?.setBy || null, avatar: avatarInfo(people, p?.name || r.name) };
      });
      return json({ people: list.sort((a, b) => a.name.localeCompare(b.name)), maxTries: MAX_TRIES });
    }
    // Same person, new name. Their history comes with them.
    if (method === 'POST' && path === '/admin/rename-person') {
      const plan = await renameEverywhere(body.from, body.to, !!body.apply, 'Merge them instead.');
      return json(body.apply ? { renamed: plan } : { plan });
    }

    // Two records, one person. Everything moves onto the surviving name.
    if (method === 'POST' && path === '/admin/merge-people') {
      const store = await getStore();
      const { data: index } = await store.get('index');
      const entries = index?.drafts || [];
      const drafts = [];
      for (const e of entries) {
        const { data } = await store.get(draftKey(e.id));
        if (data) drafts.push(data);
      }
      const winners = await getWinners();
      const plan = await mergePeople(body.from, body.into, { drafts, winners, apply: !!body.apply });
      if (!body.apply) return json({ plan });
      if (plan.clashes?.length) fail(409, `Both names played in ${plan.clashes.join(', ')}. Sort that out first.`);

      await applyPersonRename(drafts, plan.rename.fromKey, plan.rename.toName);
      return json({ merged: plan });
    }

    if (method === 'POST' && path === '/admin/people') {
      const name = String(body.name || '').trim();
      if (!name) fail(400, 'Missing name.');
      if (body.action === 'add') {
        const people = await getPeople();
        if (people[personKey(name)]) fail(409, `${name} is already on the list.`);
        await addPerson(name);
      }
      else if (body.action === 'set') await setPin(name, body.pin);
      else if (body.action === 'clear') await clearPin(name);
      else if (body.action === 'unlock') await unlock(name);
      else if (body.action === 'avatar') await setAvatar(name, body.image);
      else if (body.action === 'avatarClear') await clearAvatar(name);
      else fail(400, 'Unknown action.');
      return json({ ok: true, avatar: avatarInfo(await getPeople(), name) });
    }

    // Bringing one old tournament in from the spreadsheets. One at a time, so a slow connection
    // cannot time out halfway through nineteen of them and leave the job half done.
    if (method === 'POST' && path === '/admin/import-history') {
      const h = body.tournament;
      if (!h?.year || !h?.tournament) fail(400, 'Missing tournament.');
      if (body.preview) return json({ preview: previewHistorical(h) });
      const store = await getStore();
      const id = historyId(h.year, h.tournament);
      const { data: existing } = await store.get(draftKey(id));
      if (existing && !body.replace) fail(409, `${existing.name} is already imported.`);
      const d = buildHistoricalDraft(h, { people: await getPeople() });
      d.updatedAt = new Date().toISOString();
      await store.set(draftKey(id), d);
      await saveIndexEntry(d);
      return json({ imported: previewHistorical(h), replaced: !!existing });
    }

    if (method === 'POST' && path === '/admin/drafts') {
      const id = `${body.year || new Date().getFullYear()}-${String(body.major || 'draft').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 4)}`;
      const d = {
        id,
        name: body.name || `${body.year} ${body.major}`,
        major: body.major || 'Other',
        isMajor: typeof body.isMajor === 'boolean' ? body.isMajor : isMajorName(body.major),
        year: parseInt(body.year, 10) || new Date().getFullYear(),
        eventInput: body.eventInput || '',
        espnEventId: parseEventId(body.eventInput),
        entryFee: body.entryFee ?? '$30',
        payouts: body.payouts || DEFAULT_PAYOUTS,
        sideBet: body.sideBet || { entry: '', payout: '' },
        settings: cleanSettings(body.settings),
        managers: [],
        order: [],
        status: 'setup',
        picks: [],
        field: [],
        overrides: {},
        showSalaries: true,
        createdAt: new Date().toISOString(),
      };
      const incoming = (body.managers || []).filter((m) => m.name?.trim());
      for (const m of incoming) if (m.pin && !validPin(m.pin)) fail(400, `${m.name.trim()}'s PIN must be exactly 4 digits.`);
      // A PIN typed here becomes that person's PIN everywhere. Leave it blank to keep their existing one.
      for (const m of incoming) if (m.pin) await setPin(m.name, m.pin);
      d.managers = incoming.map((m) => ({ id: randomUUID().slice(0, 8), name: m.name.trim(), pinHash: null }));
      d.order = d.managers.map((m) => m.id);
      const store = await getStore();
      await store.set(draftKey(id), d, { onlyIfNew: true });
      await saveIndexEntry(d);
      if (body.makeCurrent !== false) await update('index', (i) => ({ ...i, currentId: id }));
      return json(publicDraft(d, await getPeople()));
    }

    // League-wide switches the admin can flip. They ride along on GET /drafts as index.prefs.
    if (method === 'POST' && path === '/admin/prefs') {
      const change = {};
      if (typeof body.swipeTabs === 'boolean') change.swipeTabs = body.swipeTabs;
      if (!Object.keys(change).length) return json({ error: 'Nothing to change.' }, 400);
      let prefs;
      await update('index', (i) => {
        const idx = i || { currentId: null, drafts: [] };
        prefs = { ...(idx.prefs || {}), ...change };
        return { ...idx, prefs };
      });
      return json({ ok: true, prefs });
    }
    if (method === 'POST' && path === '/admin/current') {
      await update('index', (i) => ({ ...(i || { drafts: [] }), currentId: body.id }));
      return json({ ok: true });
    }

    if (method === 'GET' && path === '/admin/aliases') return json({ aliases: await getAliases() });
    if (method === 'DELETE' && path === '/admin/aliases') {
      await update('aliases', (a) => { const n = { ...(a || {}) }; delete n[nameKey(url.searchParams.get('name'))]; return n; });
      return json({ aliases: await getAliases() });
    }

    if (method === 'PUT' && path === '/admin/winners') {
      if (!Array.isArray(body.winners)) fail(400, 'winners must be a list');
      await (await getStore()).set('winners', body.winners);
      return json({ winners: body.winners });
    }

    // Everything the admin needs to know about whether the group is ready for draft night,
    // in one request: who has a PIN, who can be reached, who has a list, who has been around.
    if (method === 'GET' && path === '/admin/usage') {
      const store = await getStore();
      const { data: usage } = await store.get(USAGE_KEY);
      const { data: index } = await store.get('index');
      const people = await getPeople();
      const draftId = url.searchParams.get('draft') || index?.currentId || index?.drafts?.[0]?.id || null;
      const d = draftId ? (await store.get(draftKey(draftId))).data : null;
      const rows = await Promise.all((d?.managers || []).map(async (m) => {
        const u = usage?.people?.[personKey(m.name)] || null;
        const { data: watch } = await store.get(watchKey(d.id, m.id));
        return {
          id: m.id,
          name: m.name,
          pin: pinInfo(people, m),
          lastSeen: u?.lastSeen || null,
          visits: u?.visits || 0,
          first: u?.first || null,
          devices: await countDevices(m.name),
          prefs: pushConfigured() ? await getPrefs(m.name) : null,
          watchlist: watch?.keys?.length || 0,
          autoDraft: !!watch?.auto,
          picks: (d.picks || []).filter((p) => p.managerId === m.id).length,
        };
      }));
      // Anyone with usage recorded who is not in this tournament, so nothing goes missing.
      const inDraft = new Set((d?.managers || []).map((m) => personKey(m.name)));
      const others = Object.entries(usage?.people || {})
        .filter(([k]) => !inDraft.has(k))
        .map(([, u]) => ({ name: u.name, lastSeen: u.lastSeen, visits: u.visits, first: u.first }))
        .sort((a, b) => b.lastSeen - a.lastSeen);
      return json({
        draft: d ? { id: d.id, name: d.name, status: d.status, totalPicks: d.managers.length * d.settings.rounds, picks: d.picks.length } : null,
        drafts: (index?.drafts || []).map((x) => ({ id: x.id, name: x.name })),
        pushConfigured: pushConfigured(),
        kinds: PUSH_KINDS,
        managers: rows,
        others,
      });
    }

    if (method === 'GET' && path === '/admin/espn-test') {
      const eventId = parseEventId(url.searchParams.get('event'));
      if (!eventId) fail(400, 'Paste an ESPN tournament link or event ID.');
      const { json: raw, url: src } = await fetchEspn(eventId);
      const feed = parseEspn(raw, eventId);
      return json({ source: src, event: feed.event, golferCount: feed.golfers.length, sample: feed.golfers.slice(0, 5), rawCompetitorSample: (raw.events?.[0]?.competitions?.[0]?.competitors || []).slice(0, 1) });
    }

    if (parts[0] === 'admin' && parts[1] === 'draft' && parts[2]) {
      const id = parts[2];
      const action = parts[3];
      // Admin reads a manager's watchlist to pick for someone who couldn't make the draft.
      if (method === 'GET' && action === 'watchlist' && parts[4]) {
        const { data } = await (await getStore()).get(watchKey(id, parts[4]));
        return json({ keys: data?.keys || [] });
      }
      if (method === 'GET' && action === 'push') {
        const d = await loadDraft(id);
        const rows = await Promise.all(d.managers.map(async (m) => ({
          id: m.id, name: m.name, devices: await countDevices(m.name), prefs: await getPrefs(m.name),
        })));
        return json({ configured: pushConfigured(), kinds: PUSH_KINDS, managers: rows });
      }
      if (method === 'POST' && action === 'nudge') {
        const d = await loadDraft(id);
        const c = onClock(d);
        if (!c) fail(400, 'Nobody is on the clock.');
        if (!pushConfigured()) fail(503, 'Notifications are not set up on the server yet.');
        const name = mgrNameById(d, c.managerId);
        const r = await sendTo(name, 'onClock', {
          title: "You're on the clock",
          body: `${d.name}, round ${c.round}, pick ${c.pick}. Everyone is waiting on you.`,
          url: draftUrl(d, 'draft'),
          tag: `nudge-${Date.now()}`,
        });
        return json({ name, ...r });
      }
      if (method === 'GET' && !action) {
        const d = await loadDraft(id);
        return json(adminDraft(d, await getPeople()));
      }
      if (method === 'DELETE' && !action) {
        const store = await getStore();
        await store.del(draftKey(id));
        // Leftovers that only matter to this tournament
        try { for (const k of [...(await store.list(`watch/${id}/`)), `winprob/${id}`]) await store.del(k); } catch {}
        await update('index', (i) => {
          const drafts = (i?.drafts || []).filter((x) => x.id !== id);
          return { drafts, currentId: i?.currentId === id ? drafts[0]?.id || null : i?.currentId };
        });
        return json({ ok: true });
      }

      let autoAfter = false;
      let announce = null;
      let undoneAuto = null;
      const next = await mutateDraft(id, async (d) => {
        switch (action) {
          case 'paid': {
            // Who has paid the entry fee. Kept on the tournament, so each major starts fresh.
            if (!d.managers.some((m) => m.id === body.managerId)) fail(404, 'Manager not found.');
            const paid = { ...(d.paid || {}) };
            if (body.paid) paid[body.managerId] = new Date().toISOString(); else delete paid[body.managerId];
            d.paid = paid;
            return d;
          }
          case 'settings': {
            for (const k of ['name', 'major', 'entryFee', 'payouts', 'sideBet']) if (body[k] !== undefined) d[k] = body[k];
            if (typeof body.showSalaries === 'boolean') d.showSalaries = body.showSalaries;
            // Changing which tournament it is re-reads the default, unless the admin has said
            // otherwise in the same breath.
            if (body.major !== undefined && typeof body.isMajor !== 'boolean') d.isMajor = isMajorName(body.major);
            if (typeof body.isMajor === 'boolean') d.isMajor = body.isMajor;
            if (body.year) d.year = parseInt(body.year, 10);
            if (body.eventInput !== undefined) {
              d.eventInput = body.eventInput;
              d.espnEventId = parseEventId(body.eventInput);
            }
            if (body.settings) {
              // Format can be corrected at any time, including after the draft: the standings are
              // worked out from the picks every time, so they simply follow. The one thing that
              // cannot shrink is rounds, which would leave picks with nowhere to sit.
              const want = parseInt(body.settings.rounds, 10);
              if (d.picks.length && Number.isFinite(want)) {
                const deepest = Math.max(...d.picks.map((p) => p.round));
                if (want < deepest) fail(400, `Rounds cannot go below ${deepest}, because round ${deepest} has already been drafted.`);
              }
              d.settings = cleanSettings({ ...d.settings, ...body.settings });
            }
            return d;
          }
          case 'managers': {
            // body.managers: [{id?, name, pin?}] ; pin '' keeps existing, null clears
            if (body.managers.length > 12) fail(400, 'Too many managers.');
            const rows = body.managers.filter((m) => m.name?.trim());
            for (const m of rows) if (m.pin && !validPin(m.pin)) fail(400, `${m.name.trim()}'s PIN must be exactly 4 digits.`);
            for (const m of rows) {
              if (m.pin) await setPin(m.name, m.pin);
              else if (m.clearPin) await clearPin(m.name);
            }
            const list = rows.map((m) => {
              const existing = d.managers.find((x) => x.id === m.id);
              return { id: existing?.id || randomUUID().slice(0, 8), name: m.name.trim(), pinHash: existing?.pinHash || null };
            });
            const ids = new Set(list.map((m) => m.id));
            // Taking someone out of a draft that has already begun throws their picks away and
            // changes the snake for everyone else, so it only happens when the admin has been
            // told as much and said yes.
            const losing = d.picks.filter((p) => !ids.has(p.managerId));
            if (losing.length && !body.force) fail(409, `${new Set(losing.map((p) => p.managerId)).size} manager(s) already have picks. Confirm to remove them.`);
            if (losing.length) {
              d.picks = d.picks.filter((p) => ids.has(p.managerId)).map((p, i) => ({ ...p, n: i + 1 }));
              if (d.status === 'live' && d.picks.length < list.length * d.settings.rounds) d.status = 'drafting';
            }
            d.managers = list;
            d.order = [...d.order.filter((x) => ids.has(x)), ...[...ids].filter((x) => !d.order.includes(x))];
            return d;
          }
          case 'order': {
            if (d.picks.length) fail(400, 'Draft order is locked once picks are made.');
            // How the order came about is recorded and shown to everyone, so nobody has to take
            // the admin's word for it. Re-rolls are counted rather than quietly overwritten.
            const rolls = d.orderSet?.rolls || 0;
            if (body.randomize) {
              const o = d.managers.map((m) => m.id);
              for (let i = o.length - 1; i > 0; i--) {
                const j = randomInt(i + 1);
                [o[i], o[j]] = [o[j], o[i]];
              }
              d.order = o;
              d.orderSet = { how: 'random', at: new Date().toISOString(), rolls: rolls + 1 };
            } else {
              const ids = d.managers.map((m) => m.id);
              if (body.order?.length !== ids.length || !ids.every((x) => body.order.includes(x))) fail(400, 'Order must include every manager once.');
              const same = d.order.length === body.order.length && d.order.every((x, i) => x === body.order[i]);
              d.order = body.order;
              if (!same) d.orderSet = { how: 'manual', at: new Date().toISOString(), rolls };
            }
            return d;
          }
          case 'field': {
            if (body.source === 'espn') {
              if (!d.espnEventId) fail(400, 'Add the ESPN tournament link first.');
              const { feed, error } = await getFeed(d.espnEventId, { force: true });
              if (!feed?.golfers?.length) fail(502, error || 'ESPN has not posted the field yet.');
              d.espnField = feed.golfers.map((g) => ({ name: g.name, key: g.key, espnId: g.espnId, teeTime: g.teeTime }));
            } else if (body.source === 'paste') {
              const entries = String(body.names || '').split(/\r?\n|,(?=\s*[A-Z])/).map((s) => s.replace(/\t.*$/, '').trim()).filter(Boolean).map((name) => ({ name, key: nameKey(name), espnId: null, teeTime: null }));
              const map = new Map((body.mode === 'append' ? d.pastedField || [] : []).map((f) => [f.key, f]));
              for (const e of entries) map.set(e.key, e);
              d.pastedField = [...map.values()];
            } else if (body.source === 'clear-espn') {
              d.espnField = [];
            } else if (body.source === 'clear-paste') {
              d.pastedField = [];
            }
            d.fieldLoadedAt = new Date().toISOString();
            return rebuildField(d, await getAliases());
          }
          case 'dk': {
            const rows = parseDkCsv(body.csv);
            d.dk = { rows, fileName: String(body.fileName || 'DKSalaries.csv').slice(0, 120), uploadedAt: new Date().toISOString(), ignored: [] };
            return rebuildField(d, await getAliases());
          }
          case 'dk-clear': {
            d.dk = null;
            return rebuildField(d, await getAliases());
          }
          case 'pair': {
            // Pair a DraftKings name (or an unlinked pick) with a field golfer, and remember it for future drafts.
            const from = nameKey(body.fromName);
            if (!from) fail(400, 'Missing name.');
            if (body.ignore) {
              d.dk = d.dk || { rows: [], ignored: [] };
              d.dk.ignored = [...new Set([...(d.dk.ignored || []), from])];
            } else {
              if (!d.field.some((f) => f.key === body.toKey)) fail(400, 'Golfer not in field.');
              await update('aliases', (a) => ({ ...(a || {}), [from]: body.toKey }));
            }
            return rebuildField(d, await getAliases());
          }
          case 'rebuild': {
            return rebuildField(d, await getAliases());
          }
          case 'status': {
            const allowed = ['setup', 'drafting', 'live', 'final'];
            if (!allowed.includes(body.status)) fail(400, 'Bad status.');
            const before = d.status;
            if (body.status === 'drafting') {
              if (d.managers.length < 2) fail(400, 'Add at least 2 managers.');
              if (!d.field.length) fail(400, 'Load the field before starting the draft.');
            }
            if (body.status === 'final' && !d.final) fail(400, 'Use Finalize to close out a tournament.');
            const wasDrafting = before === 'drafting';
            d.status = body.status;
            if (body.status === 'drafting') {
              autoAfter = true;
              // Picks already made means this is a restart after a pause, not the real thing.
              announce = d.picks.length ? 'resume' : 'draftStart';
            }
            // Stopping a running draft is worth telling the room about: people are sitting
            // waiting for their turn and would otherwise just see nothing happen.
            if (body.status === 'setup' && wasDrafting) announce = 'paused';
            return d;
          }
          case 'undo': {
            if (!d.picks.length) fail(400, 'No picks to undo.');
            const gone = d.picks.pop();
            if (d.status === 'live') d.status = 'drafting';
            // Undoing an automatic pick switches that manager's auto draft off, otherwise it would
            // take the same golfer again a moment later and the undo would look like it did nothing.
            if (gone.byAuto) undoneAuto = gone.managerId;
            return d;
          }
          case 'replace-pick': {
            // Replace a drafted golfer for the whole tournament, or swap two drafted golfers between teams.
            const p = d.picks.find((x) => x.n === Number(body.n));
            if (!p) fail(404, 'Pick not found.');
            const g = d.field.find((f) => f.key === body.golferKey);
            if (!g) fail(400, 'Golfer not in field.');
            if (g.key === p.key) fail(400, `${g.name} is already in that spot.`);
            const nameOf = (id) => d.managers.find((m) => m.id === id)?.name || '?';
            const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
            const other = d.picks.find((x) => x.key === g.key && x.n !== p.n);
            const oldGolfer = { name: p.name, key: p.key, espnId: p.espnId || null, teeTime: p.teeTime || null };
            const at = new Date().toISOString();
            d.pickLog = d.pickLog || [];
            if (other) {
              if (!body.swap) fail(409, `${g.name} is already on ${nameOf(other.managerId)}'s team.`);
              Object.assign(other, oldGolfer);
              Object.assign(p, { name: g.name, key: g.key, espnId: g.espnId || null, teeTime: g.teeTime || null });
              d.pickLog.unshift({ at, text: `Swapped ${g.name} (now ${nameOf(p.managerId)}'s ${ord(p.round)} pick) and ${oldGolfer.name} (now ${nameOf(other.managerId)}'s ${ord(other.round)} pick)` });
            } else {
              Object.assign(p, { name: g.name, key: g.key, espnId: g.espnId || null, teeTime: g.teeTime || null });
              d.pickLog.unshift({ at, text: `Replaced ${oldGolfer.name} with ${g.name} as ${nameOf(p.managerId)}'s ${ord(p.round)} pick` });
            }
            d.pickLog = d.pickLog.slice(0, 100);
            return d;
          }
          case 'override': {
            const key = nameKey(body.name);
            d.overrides = d.overrides || {};
            if (body.clear) delete d.overrides[key];
            else d.overrides[key] = { status: body.status || undefined, rounds: body.rounds, started: body.started, toPar: body.toPar, note: body.note || '' };
            return d;
          }
          case 'finalize': {
            const { feed } = await getFeed(d.espnEventId, { force: true });
            const lb = computeLeaderboard(d, feed);
            const sideBetWinner = body.sideBetWinner || (!lb.sideBetTie && lb.sideBet[0]?.manager) || null;
            d.final = { leaderboard: lb, sideBetWinner, finalizedAt: new Date().toISOString() };
            d.status = 'final';
            announce = 'results';
            if (body.recordWinner !== false) {
              const first = lb.teams.filter((t) => t.rank === 1);
              const second = lb.teams.filter((t) => t.rank === (first.length > 1 ? 1 + first.length : 2));
              const row = {
                year: d.year,
                tournament: d.major === 'Other' ? d.name : d.major,
                winner: first.map((t) => t.manager).join('/'),
                winnerDraftPos: first.map((t) => t.draftPos).join('/'),
                runnerUp: first.length > 1 ? null : second.map((t) => t.manager).join('/') || null,
                runnerUpDraftPos: first.length > 1 ? null : second.map((t) => t.draftPos).join('/') || null,
                sideBet: sideBetWinner,
                draftId: d.id,
              };
              await update('winners', (w) => {
                const list = w || structuredClone(seedWinners);
                const idx = list.findIndex((x) => x.draftId === d.id || (x.year === row.year && x.tournament === row.tournament));
                if (idx >= 0) list[idx] = row;
                else list.push(row);
                return list;
              });
            }
            return d;
          }
          default:
            fail(404, 'Unknown action.');
        }
      });
      if (undoneAuto) {
        const store = await getStore();
        const k = watchKey(id, undoneAuto);
        const { data } = await store.get(k);
        if (data?.auto) await store.set(k, { ...data, auto: false, updatedAt: new Date().toISOString() });
      }
      const after = autoAfter ? await runAutoPicks(id) : next;
      if (announce === 'draftStart') {
        await notifyAll(after, 'draftStart', (name) => ({
          title: 'The draft is starting',
          body: `${after.name}. Tap to open the draft room.`,
          url: draftUrl(after, 'draft'),
          tag: `start-${after.id}`,
        }));
      }
      // Either way, whoever is up should hear about it.
      if (announce === 'draftStart' || announce === 'resume') await notifyClock(after);
      if (announce === 'paused') {
        await notifyAll(after, 'draftStart', () => ({
          title: 'The draft is paused',
          body: `${after.name}. The admin is sorting something out. Your picks are safe.`,
          url: draftUrl(after, 'draft'),
          tag: `start-${after.id}`,
          urgency: 'normal',
        }));
      }
      if (announce === 'results') {
        const teams = after.final?.leaderboard?.teams || [];
        const champs = teams.filter((t) => t.rank === 1).map((t) => t.manager).join(' and ');
        await notifyAll(after, 'results', (name) => {
          const mine = teams.find((t) => t.manager === name);
          return {
            title: `${after.name} is final`,
            body: champs ? `${champs} won it.${mine ? ` You finished ${ordinalRank(mine.rank)}.` : ''}` : 'Results are posted.',
            url: draftUrl(after, 'leaderboard'),
            tag: `final-${after.id}`,
            urgency: 'normal',
          };
        });
      }
      return json(adminDraft(after, await getPeople()));
    }
    fail(404, 'Not found.');
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    return json({ error: e.message || 'Server error' }, status);
  }
}
