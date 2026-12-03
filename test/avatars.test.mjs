// Manager photos and the roster. A photo belongs to the person, like their PIN, so it follows
// them from one tournament to the next, and the admin can set one on anyone's behalf.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

let token, d, d2;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, data: type.startsWith('application/json') ? await res.json() : await res.arrayBuffer() };
}
// a one pixel PNG, which is a real image as far as the server is concerned
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const dataUrl = `data:image/png;base64,${PNG}`;
const mid = (draft, name) => draft.managers.find((m) => m.name === name).id;

test('setup', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Masters', managers: [{ name: 'Walker', pin: '1111' }, { name: 'Cody', pin: '2222' }, { name: 'Pete', pin: '3333' }] }, true)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Scottie Scheffler\nRory McIlroy\nJon Rahm\nXander Schauffele' }, true)).data;
});

test('nobody has a photo until they put one up', async () => {
  const pub = (await call('GET', `/draft/${d.id}`)).data;
  assert.ok(pub.managers.every((m) => m.avatar === null));
  assert.equal((await call('GET', '/avatar/walker')).status, 404);
});

test('a manager sets their own, and it is served back as an image', async () => {
  const r = await call('POST', `/draft/${d.id}/avatar`, { managerId: mid(d, 'Walker'), pin: '1111', image: dataUrl });
  assert.equal(r.status, 200);
  assert.equal(r.data.avatar.slug, 'walker');

  const pub = (await call('GET', `/draft/${d.id}`)).data;
  const walker = pub.managers.find((m) => m.name === 'Walker');
  assert.equal(walker.avatar.slug, 'walker');
  assert.ok(walker.avatar.v > 0, 'and a version the app can cache by');
  assert.equal(pub.managers.find((m) => m.name === 'Cody').avatar, null);

  const img = await call('GET', `/avatar/walker?v=${walker.avatar.v}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.equal(Buffer.from(img.data).toString('base64'), PNG, 'the same bytes come back');
});

test('the photo is the person, not the tournament', async () => {
  d2 = (await call('POST', '/admin/drafts', { year: 2027, major: 'PGA Championship', managers: [{ name: 'Walker' }, { name: 'Cody' }] }, true)).data;
  const pub = (await call('GET', `/draft/${d2.id}`)).data;
  assert.equal(pub.managers.find((m) => m.name === 'Walker').avatar.slug, 'walker', 'it followed him to the next major');
});

test('somebody else cannot change your photo', async () => {
  assert.equal((await call('POST', `/draft/${d.id}/avatar`, { managerId: mid(d, 'Walker'), pin: '2222', image: dataUrl })).status, 403);
  assert.equal((await call('POST', `/draft/${d.id}/avatar`, { managerId: mid(d, 'Walker'), pin: '1111', image: 'data:text/html;base64,aGk=' })).status, 400, 'and it has to be an image');
  const huge = `data:image/png;base64,${'A'.repeat(400 * 1024)}`;
  assert.equal((await call('POST', `/draft/${d.id}/avatar`, { managerId: mid(d, 'Walker'), pin: '1111', image: huge })).status, 413);
});

test('the admin can set one for somebody, and take it away again', async () => {
  assert.equal((await call('POST', '/admin/people', { name: 'Pete', action: 'avatar', image: dataUrl }, true)).status, 200);
  const list = (await call('GET', '/admin/people', null, true)).data.people;
  assert.equal(list.find((p) => p.name === 'Pete').avatar.slug, 'pete');

  await call('POST', `/draft/${d.id}/avatar`, { managerId: mid(d, 'Walker'), pin: '1111', remove: true });
  assert.equal((await call('GET', `/draft/${d.id}`)).data.managers.find((m) => m.name === 'Walker').avatar, null);
  assert.equal((await call('GET', '/avatar/walker')).status, 404, 'and the file is gone');
});

test('the roster holds people who have never played yet', async () => {
  assert.equal((await call('POST', '/admin/people', { name: 'Zac', action: 'add' }, true)).status, 200);
  const list = (await call('GET', '/admin/people', null, true)).data.people;
  const zac = list.find((p) => p.name === 'Zac');
  assert.ok(zac, 'he is on the list');
  assert.deepEqual(zac.tournaments, [], 'without having played one');
  assert.equal((await call('POST', '/admin/people', { name: 'Zac', action: 'add' }, true)).status, 409, 'and he only goes on once');
});

test('ticking someone in, and out again before the draft starts', async () => {
  const names = (x) => x.managers.map((m) => m.name).sort();
  let now = (await call('POST', `/admin/draft/${d.id}/managers`, { managers: [...d.managers.map((m) => ({ id: m.id, name: m.name })), { name: 'Zac' }] }, true)).data;
  assert.deepEqual(names(now), ['Cody', 'Pete', 'Walker', 'Zac']);
  now = (await call('POST', `/admin/draft/${d.id}/managers`, { managers: now.managers.filter((m) => m.name !== 'Zac').map((m) => ({ id: m.id, name: m.name })) }, true)).data;
  assert.deepEqual(names(now), ['Cody', 'Pete', 'Walker']);
  d = now;
});

test('taking someone out mid draft is refused until it is confirmed, then it cleans up after itself', async () => {
  await call('POST', `/admin/draft/${d.id}/status`, { status: 'drafting' }, true);
  let live = (await call('GET', `/draft/${d.id}`)).data;
  for (let i = 0; i < 3; i++) {
    live = (await call('POST', `/draft/${d.id}/pick`, { managerId: live.onClock.managerId, golferKey: live.field.find((g) => !live.picks.some((p) => p.key === g.key)).key }, true)).data;
  }
  assert.equal(live.picks.length, 3);
  const victim = live.picks[0].managerId;
  const keep = live.managers.filter((m) => m.id !== victim).map((m) => ({ id: m.id, name: m.name }));

  const refused = await call('POST', `/admin/draft/${d.id}/managers`, { managers: keep }, true);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /already have picks/);
  assert.equal((await call('GET', `/draft/${d.id}`)).data.managers.length, 3, 'and nothing changed');

  const done = (await call('POST', `/admin/draft/${d.id}/managers`, { managers: keep, force: true }, true)).data;
  assert.equal(done.managers.length, 2);
  assert.ok(!done.picks.some((p) => p.managerId === victim), 'their picks went with them');
  assert.deepEqual(done.picks.map((p) => p.n), done.picks.map((_, i) => i + 1), 'and the rest are numbered again from one');
});
