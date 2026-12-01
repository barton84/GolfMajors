// Push notifications.
//
// A subscription belongs to a person, not to a tournament, so it carries over to next year's
// majors the same way PINs do. One person can have several devices; each is stored separately
// and pruned automatically once the browser tells us it is dead.
//
// Nothing here throws. A notification failing is never a reason for a pick to fail, so every
// entry point swallows its errors and reports what happened instead.

import { setVapidDetails, sendNotification } from 'web-push';
import { createHash } from 'node:crypto';
import { getStore } from './store.mjs';
import { personKey } from './people.mjs';

export const PUSH_KINDS = [
  { key: 'draftStart', label: 'Draft starting', help: 'When the admin opens the draft room.' },
  { key: 'onClock', label: "You're on the clock", help: "When it is your turn to pick." },
  { key: 'upNext', label: "You're up next", help: 'One pick before your turn, so you have a minute to get to your phone.' },
  { key: 'cut', label: 'Cut line is set', help: 'After round 2, with how many of your golfers survived.' },
  { key: 'results', label: 'Final results', help: 'When a tournament is finalized.' },
];
const KIND_KEYS = PUSH_KINDS.map((k) => k.key);
export const DEFAULT_PREFS = Object.fromEntries(KIND_KEYS.map((k) => [k, true]));

const slug = (name) => personKey(name).replace(/ /g, '-') || 'unknown';
const subKey = (name, endpoint) => `push/${slug(name)}/${createHash('sha256').update(endpoint).digest('hex').slice(0, 24)}`;
const prefsKey = (name) => `pushprefs/${slug(name)}`;

export const pushConfigured = () => !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
export const publicKey = () => process.env.VAPID_PUBLIC_KEY || null;

function configure() {
  if (!pushConfigured()) return false;
  setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@golfdraft.netlify.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  return true;
}

export async function getPrefs(name) {
  const { data } = await (await getStore()).get(prefsKey(name));
  return { ...DEFAULT_PREFS, ...(data?.prefs || {}) };
}

export async function setPrefs(name, prefs) {
  const clean = {};
  for (const k of KIND_KEYS) if (typeof prefs?.[k] === 'boolean') clean[k] = prefs[k];
  const next = { ...(await getPrefs(name)), ...clean };
  await (await getStore()).set(prefsKey(name), { prefs: next, updatedAt: new Date().toISOString() });
  return next;
}

export async function listDevices(name) {
  const store = await getStore();
  const keys = await store.list(`push/${slug(name)}/`);
  const rows = await Promise.all(keys.map(async (k) => ({ key: k, ...(await store.get(k)).data })));
  return rows.filter((r) => r?.endpoint);
}

export async function countDevices(name) {
  return (await listDevices(name)).length;
}

export async function subscribe(name, subscription, ua = '') {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    throw Object.assign(new Error('That subscription is incomplete.'), { status: 400 });
  }
  await (await getStore()).set(subKey(name, subscription.endpoint), {
    endpoint: subscription.endpoint,
    keys: subscription.keys,
    name,
    ua: String(ua).slice(0, 180),
    createdAt: new Date().toISOString(),
  });
  return countDevices(name);
}

export async function unsubscribe(name, endpoint) {
  if (!endpoint) return countDevices(name);
  await (await getStore()).del(subKey(name, endpoint));
  return countDevices(name);
}

export async function hasEndpoint(name, endpoint) {
  if (!endpoint) return false;
  const { data } = await (await getStore()).get(subKey(name, endpoint));
  return !!data?.endpoint;
}

// Send to every device one person has. `kind` of null skips the preference check, which is what
// the test button uses: if you just asked for a test you get one whatever your switches say.
export async function sendTo(name, kind, note) {
  if (!configure()) return { sent: 0, skipped: 'not configured' };
  if (kind) {
    const prefs = await getPrefs(name);
    if (!prefs[kind]) return { sent: 0, skipped: 'switched off' };
  }
  const devices = await listDevices(name);
  if (!devices.length) return { sent: 0, skipped: 'no devices' };
  const store = await getStore();
  // A hung push service must not hold up a pick, so the send is capped.
  const cap = (p) => Promise.race([p, new Promise((r) => setTimeout(r, note.wait ?? 4000))]);
  const payload = JSON.stringify({ title: note.title, body: note.body, url: note.url || '/', tag: note.tag || kind || 'golf' });
  let sent = 0;
  await cap(Promise.allSettled(devices.map(async (d) => {
    try {
      await sendNotification({ endpoint: d.endpoint, keys: d.keys }, payload, { TTL: note.ttl ?? 1800, urgency: note.urgency || 'high' });
      sent++;
    } catch (e) {
      // 404 and 410 mean the browser threw the subscription away. Anything else is a blip.
      if (e?.statusCode === 404 || e?.statusCode === 410) await store.del(d.key).catch(() => {});
    }
  })));
  return { sent, devices: devices.length };
}

export async function sendToMany(names, kind, noteFor) {
  const out = {};
  await Promise.allSettled([...new Set(names)].map(async (n) => {
    const note = typeof noteFor === 'function' ? await noteFor(n) : noteFor;
    if (note) out[n] = await sendTo(n, kind, note);
  }));
  return out;
}
