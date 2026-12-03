// Notifications: who can change whose settings, what gets stored, and who actually gets sent to.
// A throwaway HTTP server stands in for Apple's and Google's push services, so the whole send
// path runs for real apart from the last hop.
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import fs from 'node:fs';
import { createECDH, randomBytes } from 'node:crypto';
import { generateVAPIDKeys } from 'web-push';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const vapid = generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
process.env.VAPID_SUBJECT = 'mailto:test@example.com';
// web-push will only talk to an https endpoint, so the stand-in service uses a throwaway
// self-signed certificate and this one test file accepts it.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const { handle } = await import('../lib/api.mjs');
const { getStore } = await import('../lib/store.mjs');

// --- stand-in push service ---
const hits = [];
let gone = null;                                  // endpoint path that should answer 410
const tls = { key: fs.readFileSync(new URL('./fixtures/test-key.pem', import.meta.url)), cert: fs.readFileSync(new URL('./fixtures/test-cert.pem', import.meta.url)) };
const server = https.createServer(tls, (req, res) => {
  hits.push({ path: req.url, auth: req.headers.authorization || '', encoding: req.headers['content-encoding'], ttl: req.headers.ttl });
  if (gone && req.url === gone) { res.writeHead(410); res.end(); return; }
  res.writeHead(201); res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `https://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const b64 = (b) => Buffer.from(b).toString('base64url');
function fakeDevice(tag) {
  const ec = createECDH('prime256v1');
  ec.generateKeys();
  return { endpoint: `${base}/push/${tag}`, keys: { p256dh: b64(ec.getPublicKey()), auth: b64(randomBytes(16)) } };
}
const pathsHit = () => hits.map((h) => h.path);

let token, d;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json() };
}
const mid = (name) => d.managers.find((m) => m.name === name).id;
const push = (name, pin, body) => call('POST', `/draft/${d.id}/push`, { managerId: mid(name), pin, ...body });

test('setup', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'PGA Championship', managers: [{ name: 'Walker', pin: '1111' }, { name: 'Cody', pin: '2222' }, { name: 'Pete', pin: '3333' }], settings: { starters: 1, rounds: 1, counting: 1 } }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy\nJon Rahm' }, true)).data;
});

test('the server advertises its key so a browser can subscribe', async () => {
  const meta = await call('GET', '/meta');
  assert.equal(meta.data.push.configured, true);
  assert.equal(meta.data.push.publicKey, vapid.publicKey);
  assert.ok(meta.data.push.kinds.some((k) => k.key === 'onClock'));
});

test('your settings are yours: the wrong PIN gets nowhere', async () => {
  assert.equal((await push('Walker', '9999', { action: 'state' })).status, 403);
  assert.equal((await push('Walker', '2222', { action: 'prefs', prefs: { onClock: false } })).status, 403);
});

test('signing up a device, and the defaults that come with it', async () => {
  const dev = fakeDevice('walker-phone');
  const before = await push('Walker', '1111', { action: 'state', endpoint: dev.endpoint });
  assert.equal(before.data.devices, 0);
  assert.equal(before.data.thisDevice, false);
  assert.equal(before.data.prefs.onClock, true, 'everything is on until you say otherwise');

  const after = await push('Walker', '1111', { action: 'subscribe', subscription: dev, endpoint: dev.endpoint });
  assert.equal(after.data.devices, 1);
  assert.equal(after.data.thisDevice, true);

  // a second device for the same person sits alongside the first
  const laptop = fakeDevice('walker-laptop');
  const two = await push('Walker', '1111', { action: 'subscribe', subscription: laptop, endpoint: laptop.endpoint });
  assert.equal(two.data.devices, 2);
});

test('opening the draft tells everyone who signed up, and the first two up get their own alerts', async () => {
  await push('Cody', '2222', { action: 'subscribe', subscription: fakeDevice('cody-phone') });
  // Pete never signs up, so he simply gets nothing
  hits.length = 0;
  d = (await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true)).data;
  const paths = pathsHit();
  assert.equal(paths.filter((p) => p.includes('walker')).length, 4, "both of Walker's devices got the start, and both got his turn");
  assert.equal(paths.filter((p) => p === '/push/cody-phone').length, 2, 'Cody got the start and a heads up that he is next');
  assert.ok(!paths.some((p) => p.includes('pete')));
  assert.ok(hits.every((h) => h.auth.startsWith('vapid t=')), 'every request is signed');
  assert.ok(hits.every((h) => h.encoding === 'aes128gcm'), 'and encrypted');
});

test('switching a kind off stops that kind and nothing else', async () => {
  const r = await push('Cody', '2222', { action: 'prefs', prefs: { upNext: false, nonsense: true } });
  assert.equal(r.data.prefs.upNext, false);
  assert.equal(r.data.prefs.onClock, true);
  assert.ok(!('nonsense' in r.data.prefs), 'made up switches are ignored');

  hits.length = 0;
  const g = d.field[0].key;
  await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Walker'), pin: '1111', golferKey: g });
  // Cody is now on the clock, Pete is up next
  assert.ok(pathsHit().includes('/push/cody-phone'), 'he still wants his own turn');
  hits.length = 0;
  await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Cody'), pin: '2222', golferKey: d.field[1].key });
  assert.ok(!pathsHit().includes('/push/cody-phone'), "and his up next alert stayed off");
});

test('the admin can nudge whoever is holding things up', async () => {
  const r = await call('POST', `/admin/draft/${d.id}/nudge`, {}, true);
  assert.equal(r.data.name, 'Pete');
  assert.equal(r.data.sent, 0, 'Pete has no devices, and the admin is told so');
  const who = await call('GET', `/admin/draft/${d.id}/push`, null, true);
  assert.deepEqual(who.data.managers.map((m) => [m.name, m.devices]), [['Walker', 2], ['Cody', 1], ['Pete', 0]]);
});

test('a device the browser has thrown away is dropped on the next send', async () => {
  gone = '/push/walker-laptop';
  const store = await getStore();
  assert.equal((await store.list('push/walker/')).length, 2);
  await call('POST', `/admin/draft/${d.id}/nudge`, {}, true).catch(() => {});
  // put Walker back on the clock by reopening, then nudge him
  await call('POST', `/draft/${d.id}/pick`, { managerId: mid('Pete'), pin: '3333', golferKey: d.field[2].key });
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  await call('POST', `/admin/draft/${d.id}/undo`, {}, true);
  await call('POST', `/admin/draft/${d.id}/undo`, {}, true);
  await call('POST', `/admin/draft/${d.id}/undo`, {}, true);
  await call('POST', `/admin/draft/${d.id}/nudge`, {}, true);
  assert.equal((await store.list('push/walker/')).length, 1, 'the dead one is gone, the live one stays');
  gone = null;
});

test('signing a device out leaves the other one alone', async () => {
  const r = await push('Walker', '1111', { action: 'unsubscribe', endpoint: `${base}/push/walker-phone` });
  assert.equal(r.data.devices, 0);
  const cody = await push('Cody', '2222', { action: 'state' });
  assert.equal(cody.data.devices, 1);
});

test('pausing a running draft tells the room, so nobody is left staring at nothing', async () => {
  for (const n of ['Walker', 'Cody', 'Pete']) {
    const pin = { Walker: '1111', Cody: '2222', Pete: '3333' }[n];
    await push(n, pin, { action: 'subscribe', subscription: fakeDevice(`${n.toLowerCase()}-pause`) });
  }
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  hits.length = 0;
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'setup' }, true);
  const told = new Set(pathsHit().map((p) => p.split('/')[2].split('-')[0]));
  assert.equal(told.size, 3, 'everyone with a device hears that it stopped');

  // and pausing something that was not running says nothing at all
  hits.length = 0;
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'setup' }, true);
  assert.equal(hits.length, 0);
});

test('starting a paused draft again does not re-announce it to everyone', async () => {
  // Give all three a device, so a genuine start would be three announcements plus the clock.
  for (const n of ['Walker', 'Cody', 'Pete']) {
    const pin = { Walker: '1111', Cody: '2222', Pete: '3333' }[n];
    await push(n, pin, { action: 'subscribe', subscription: fakeDevice(`${n.toLowerCase()}-again`) });
  }
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  const live = (await call('GET', `/draft/${d.id}`)).data;
  await call('POST', `/draft/${d.id}/pick`, { managerId: live.onClock.managerId, golferKey: live.field[0].key }, true);
  const paused = (await call('POST', `/admin/draft/${d.id}/status`, { status: 'setup' }, true)).data;
  assert.ok(paused.picks.length > 0, 'this is a pause, not a fresh draft');

  hits.length = 0;
  const back = (await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true)).data;
  const onClock = back.managers.find((m) => m.id === back.onClock.managerId).name.toLowerCase();
  const paths = pathsHit();
  assert.ok(paths.includes(`/push/${onClock}-again`), 'whoever is up is told it is their turn');
  // Some of them have two devices, so count people rather than requests.
  const told = new Set(paths.map((p) => p.split('/')[2].split('-')[0]));
  assert.equal(told.size, 2, 'just the clock and the one up next, not an announcement to the room');
});
