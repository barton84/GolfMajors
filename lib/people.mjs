// Manager PINs belong to the person, not to one tournament.
//
// People are matched by name across tournaments ("Walker" in the Masters is "Walker" in the PGA).
// Each person has one PIN, a random salt, and a count of wrong guesses. After MAX_TRIES wrong
// guesses the person is locked until the admin unlocks them or sets a new PIN.
//
// Older tournaments stored a PIN on each draft's manager record. Those still work: the first
// time a manager logs in with one, it becomes their PIN everywhere.

import { createHash, randomBytes } from 'node:crypto';
import { getStore, update } from './store.mjs';

export const MAX_TRIES = 8;
export const PEOPLE_KEY = 'people';

export const personKey = (name) =>
  String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const hashPin = (key, salt, pin) => createHash('sha256').update(`person:${key}:${salt}:${String(pin ?? '').trim()}`).digest('hex');
export const validPin = (pin) => /^\d{4}$/.test(String(pin ?? '').trim());

export async function getPeople() {
  const { data } = await (await getStore()).get(PEOPLE_KEY);
  return data || {};
}

// "managed" means this record owns the PIN; per-draft legacy PINs are ignored from then on.
function describe(people, m) {
  const p = people[personKey(m.name)];
  const managed = !!p?.managed;
  const hasPin = managed ? !!p.pinHash : !!m.pinHash;
  const failed = p?.failed || 0;
  return { hasPin, locked: failed >= MAX_TRIES, failed, managed };
}
export const pinInfo = describe;

async function writePerson(key, fn) {
  const all = await update(PEOPLE_KEY, (cur) => {
    const next = { ...(cur || {}) };
    next[key] = fn(next[key] || { name: '', managed: false, pinHash: null, salt: null, failed: 0 });
    return next;
  });
  return all[key];
}

// Check a manager's PIN, counting wrong guesses. legacyHash(pin) computes the old per-draft hash.
// Returns { ok, noPin?, locked?, left? }.
export async function checkPin(m, pin, legacyHash) {
  const key = personKey(m.name);
  const people = await getPeople();
  const p = people[key];
  const info = describe(people, m);
  if (info.locked) return { ok: false, locked: true, left: 0 };
  if (!info.hasPin) return { ok: true, noPin: true };

  // The hash is salted with the person's key, and a key changes when they change their name, so
  // the record remembers which key its hash was made with.
  const ok = info.managed ? p.pinHash === hashPin(p.pinKey || key, p.salt, pin) : m.pinHash === legacyHash(pin);
  if (ok) {
    // Reset the counter, and adopt a legacy PIN as the person's PIN for every tournament.
    if (!info.managed || info.failed) {
      await writePerson(key, (cur) => {
        if (cur.managed) return { ...cur, name: cur.name || m.name, failed: 0 };
        const salt = randomBytes(12).toString('hex');
        return { ...cur, name: m.name, managed: true, salt, pinKey: key, pinHash: hashPin(key, salt, pin), failed: 0, updatedAt: new Date().toISOString() };
      });
    }
    return { ok: true };
  }
  const after = await writePerson(key, (cur) => ({ ...cur, name: cur.name || m.name, failed: (cur.failed || 0) + 1, lastFailedAt: new Date().toISOString() }));
  const left = Math.max(0, MAX_TRIES - after.failed);
  return { ok: false, locked: left === 0, left };
}

export async function setPin(name, pin, { by = 'admin' } = {}) {
  if (!validPin(pin)) throw Object.assign(new Error('PIN must be exactly 4 digits.'), { status: 400 });
  const key = personKey(name);
  if (!key) throw Object.assign(new Error('Missing name.'), { status: 400 });
  const salt = randomBytes(12).toString('hex');
  return writePerson(key, (cur) => ({ ...cur, name: cur.name || String(name).trim(), managed: true, salt, pinKey: key, pinHash: hashPin(key, salt, pin), failed: 0, updatedAt: new Date().toISOString(), setBy: by }));
}

export async function clearPin(name) {
  const key = personKey(name);
  return writePerson(key, (cur) => ({ ...cur, name: cur.name || String(name).trim(), managed: true, salt: null, pinKey: null, pinHash: null, failed: 0, updatedAt: new Date().toISOString(), setBy: 'admin' }));
}

export async function unlock(name) {
  const key = personKey(name);
  return writePerson(key, (cur) => ({ ...cur, name: cur.name || String(name).trim(), failed: 0 }));
}

// ---------- photos ----------
// A manager's photo belongs to the person, like their PIN, so it follows them from one major to
// the next. The image itself lives in its own blob rather than on the person record, because the
// draft payload is polled every couple of seconds and must stay small. The record only carries
// the time it last changed, which is enough for the app to know there is one and to cache it.
export const personSlug = (name) => personKey(name).replace(/ /g, '-') || 'unknown';
export const avatarKey = (slug) => `avatar/${slug}`;
const AVATAR_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const MAX_AVATAR_BYTES = 160 * 1024;

// Takes a data URL, as the browser produces after it has cropped and shrunk the picture.
export async function setAvatar(name, dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || '').trim());
  if (!m) { const e = new Error('That file is not a JPEG, PNG or WebP image.'); e.status = 400; throw e; }
  const [, type, b64] = m;
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) { const e = new Error('That image is empty.'); e.status = 400; throw e; }
  if (bytes.length > MAX_AVATAR_BYTES) { const e = new Error('That image is too big. Pick a smaller one.'); e.status = 413; throw e; }
  const key = personKey(name);
  const at = new Date().toISOString();
  await (await getStore()).set(avatarKey(personSlug(name)), { type, data: b64, updatedAt: at });
  await writePerson(key, (p) => ({ ...p, name: p.name || name, avatarAt: at }));
  return at;
}

export async function clearAvatar(name) {
  await (await getStore()).del(avatarKey(personSlug(name)));
  await writePerson(personKey(name), (p) => ({ ...p, avatarAt: null }));
}

export async function getAvatar(slug) {
  const { data } = await (await getStore()).get(avatarKey(String(slug || '').toLowerCase()));
  if (!data?.data || !AVATAR_TYPES[data.type]) return null;
  return { type: data.type, bytes: Buffer.from(data.data, 'base64'), updatedAt: data.updatedAt || null };
}

// What the app needs to draw the picture: nothing at all, or the slug and a version to cache by.
export function avatarInfo(people, name) {
  const at = people?.[personKey(name)]?.avatarAt;
  return at ? { slug: personSlug(name), v: Date.parse(at) || 1 } : null;
}

// Someone the admin has added to the list but who has not played yet. They get a record so they
// show up on the roster with a tick box, ready for whichever tournament they first play in.
export async function addPerson(name) {
  const clean = String(name || '').trim();
  if (!clean) { const e = new Error('Missing name.'); e.status = 400; throw e; }
  return writePerson(personKey(clean), (p) => ({ ...p, name: p.name || clean }));
}

// ---------- merging two people ----------
// Names drift. A person shows up as "Barton" in five years of spreadsheets and "Eric" in the
// app, or as "Woofter" one year and "Erik" the next, and the app ends up holding two records
// for one human. Merging moves everything onto one name: their tournaments, their place in the
// winners list, their PIN and their photo.
//
// The surviving record keeps its own PIN and photo where it has them, and inherits the other's
// where it does not. Nothing is deleted until the move has been made.
export async function mergePeople(fromName, intoName, { drafts, winners, apply }) {
  const fromKey = personKey(fromName);
  const intoKey = personKey(intoName);
  if (!fromKey || !intoKey) { const e = new Error('Two names are needed.'); e.status = 400; throw e; }
  if (fromKey === intoKey) { const e = new Error('That is the same person.'); e.status = 400; throw e; }

  const people = await getPeople();
  const from = people[fromKey];
  const into = people[intoKey];
  const keepName = into?.name || intoName;

  // A tournament they both played cannot be merged: two managers would become one and their
  // picks would collide.
  const clashes = [];
  const touched = [];
  for (const d of drafts) {
    const names = (d.managers || []).map((m) => personKey(m.name));
    const hasFrom = names.includes(fromKey);
    if (!hasFrom) continue;
    if (names.includes(intoKey)) clashes.push(d.name);
    else touched.push(d);
  }

  const winnerRows = (winners || []).filter((w) =>
    [w.winner, w.runnerUp, w.sideBet].some((v) => String(v || '').split('/').some((n) => personKey(n.replace('*', '')) === fromKey)));

  const plan = {
    from: from?.name || fromName,
    into: keepName,
    tournaments: touched.map((d) => d.name),
    winnerRows: winnerRows.length,
    clashes,
    pinMoves: !!(from?.pinHash && !into?.pinHash),
    photoMoves: !!(from?.avatarAt && !into?.avatarAt),
    pinKept: !!(from?.pinHash && into?.pinHash),
  };
  if (!apply || clashes.length) return plan;

  // 1. the person record
  const next = { ...(into || { name: keepName, managed: false, pinHash: null, salt: null, failed: 0 }) };
  next.name = keepName;
  if (plan.pinMoves) {
    next.managed = true;
    next.pinHash = from.pinHash;
    next.salt = from.salt;
    next.pinKey = from.pinKey || fromKey;   // hashed under the old key, so it travels with the hash
    next.failed = 0;
    next.updatedAt = new Date().toISOString();
    next.setBy = from.setBy || 'merge';
  }
  if (plan.photoMoves) {
    const store = await getStore();
    const { data: pic } = await store.get(avatarKey(personSlug(fromName)));
    if (pic) {
      await store.set(avatarKey(personSlug(keepName)), pic);
      next.avatarAt = from.avatarAt;
    }
  }
  await update(PEOPLE_KEY, (cur) => {
    const all = { ...(cur || {}) };
    all[intoKey] = next;
    delete all[fromKey];
    return all;
  });
  // 2. the photo file of the name going away
  try { await (await getStore()).del(avatarKey(personSlug(fromName))); } catch {}
  return { ...plan, applied: true, rename: { fromKey, toName: keepName } };
}

// Someone's name changes: a nickname becomes a first name, a spelling is corrected, a surname
// changes. The person stays the same, so their tournaments, winners rows, PIN and photo come with
// them. If the new name already belongs to somebody else that is a merge, not a rename, and this
// says so rather than quietly joining two people together.
export async function renamePerson(fromName, toName, { drafts, winners, apply }) {
  const fromKey = personKey(fromName);
  const to = String(toName || '').trim().replace(/\s+/g, ' ');
  const toKey = personKey(to);
  if (!fromKey) { const e = new Error('Who are we renaming?'); e.status = 400; throw e; }
  if (!toKey) { const e = new Error('A new name is needed.'); e.status = 400; throw e; }
  if (to.length > 40) { const e = new Error('That name is too long.'); e.status = 400; throw e; }

  const people = await getPeople();
  const person = people[fromKey];
  const sameKey = fromKey === toKey;
  // Somebody who has played but never set a PIN has no record of their own, so the names in use
  // are the records plus every manager on every tournament. Missing one of those would quietly
  // turn two people into one.
  const inUse = new Map();
  for (const [k, p] of Object.entries(people)) inUse.set(k, p.name);
  for (const d of drafts || []) for (const m of d.managers || []) if (!inUse.has(personKey(m.name))) inUse.set(personKey(m.name), m.name);
  const taken = !sameKey && inUse.has(toKey);
  if (!person && !(drafts || []).some((d) => (d.managers || []).some((m) => personKey(m.name) === fromKey))) {
    const e = new Error(`There is nobody called ${fromName}.`);
    e.status = 404;
    throw e;
  }

  const current = person?.name || fromName;
  const tournaments = drafts.filter((d) => (d.managers || []).some((m) => personKey(m.name) === fromKey)).map((d) => d.name);
  const winnerRows = (winners || []).filter((w) =>
    [w.winner, w.runnerUp, w.sideBet].some((v) => String(v || '').split('/').some((n) => personKey(n.replace('*', '')) === fromKey)));

  const plan = {
    from: current,
    to,
    unchanged: current === to,
    tournaments,
    winnerRows: winnerRows.length,
    taken,
    takenName: taken ? inUse.get(toKey) : null,
    keepsPin: !!person?.pinHash,
    keepsPhoto: !!person?.avatarAt,
  };
  if (!apply || taken || plan.unchanged) return plan;

  // The photo is filed under a slug made from the name, so it moves house too.
  const store = await getStore();
  const oldSlug = personSlug(current);
  const newSlug = personSlug(to);
  if (person?.avatarAt && oldSlug !== newSlug) {
    const { data: pic } = await store.get(avatarKey(oldSlug));
    if (pic) await store.set(avatarKey(newSlug), pic);
  }
  await update(PEOPLE_KEY, (cur) => {
    const all = { ...(cur || {}) };
    const rec = { ...(all[fromKey] || { managed: false, pinHash: null, salt: null, failed: 0 }), name: to };
    // Their PIN was hashed against the old key, so keep that key with it rather than locking them out.
    if (rec.pinHash && !rec.pinKey) rec.pinKey = fromKey;
    delete all[fromKey];
    all[toKey] = rec;
    return all;
  });
  if (person?.avatarAt && oldSlug !== newSlug) {
    try { await store.del(avatarKey(oldSlug)); } catch {}
  }
  return { ...plan, applied: true, rename: { fromKey, toName: to } };
}

// A finished tournament keeps its own copy of the standings, with the manager's name written into
// the teams, the side bet and the recorded order. Renaming the person has to reach all of it, or
// the old name lives on in every past leaderboard.
export function renameInDraft(draft, fromKey, toName) {
  let hit = false;
  const swap = (v) => {
    if (typeof v !== 'string' || personKey(v) !== fromKey) return v;
    hit = true;
    return toName;
  };
  const swapGolfers = (list) => (Array.isArray(list) ? list.forEach((g) => { if (g && g.owner) g.owner = swap(g.owner); }) : undefined);

  (draft.managers || []).forEach((m) => { m.name = swap(m.name); });

  const f = draft.final;
  if (f) {
    const lb = f.leaderboard;
    if (lb) {
      (lb.teams || []).forEach((t) => {
        t.manager = swap(t.manager);
        swapGolfers(t.lineup);
        swapGolfers(t.bench);
        swapGolfers(t.replaced);
      });
      (lb.sideBet || []).forEach((s) => {
        s.manager = swap(s.manager);
        swapGolfers(s.golfers);
      });
    }
    if (Array.isArray(f.recordedOrder)) f.recordedOrder = f.recordedOrder.map(swap);
    if (Array.isArray(f.computedOrder)) f.computedOrder = f.computedOrder.map(swap);
    if (typeof f.sideBetWinner === 'string') f.sideBetWinner = swap(f.sideBetWinner);
    else if (f.sideBetWinner && typeof f.sideBetWinner === 'object') f.sideBetWinner.manager = swap(f.sideBetWinner.manager);
  }
  return hit;
}
