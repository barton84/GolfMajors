// The admin's league-wide switches, such as swiping between tabs on phones.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

let token;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json() };
}

test('swiping is on until the admin turns it off, and only the admin can', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  await call('POST', '/admin/drafts', { year: 2027, major: 'The Masters', managers: [{ name: 'Cody' }, { name: 'Pete' }] }, true);
  assert.notEqual((await call('GET', '/drafts')).data.prefs?.swipeTabs, false);

  assert.equal((await call('POST', '/admin/prefs', { swipeTabs: false })).status, 401);
  const off = await call('POST', '/admin/prefs', { swipeTabs: false }, true);
  assert.equal(off.status, 200);
  assert.equal(off.data.prefs.swipeTabs, false);
  const idx = (await call('GET', '/drafts')).data;
  assert.equal(idx.prefs.swipeTabs, false);
  assert.equal(idx.drafts.length, 1);

  assert.equal((await call('POST', '/admin/prefs', { swipeTabs: 'no' }, true)).status, 400);
  assert.equal((await call('POST', '/admin/prefs', { swipeTabs: true }, true)).data.prefs.swipeTabs, true);
  assert.equal((await call('GET', '/drafts')).data.prefs.swipeTabs, true);
});
