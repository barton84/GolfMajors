// A manager changes their own name from Account, behind their PIN.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
const { handle } = await import('../lib/api.mjs');

let token, a, b;
async function call(method, path, body, admin = false) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers.authorization = `Bearer ${token}`;
  const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json() };
}
const mgr = (d, name) => d.managers.find((m) => m.name === name);
const names = async (id) => (await call('GET', `/draft/${id}`)).data.managers.map((m) => m.name);

test('setup', async () => {
  token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  a = (await call('POST', '/admin/drafts', { year: 2024, major: 'The Masters', managers: [{ name: 'Woofter', pin: '1234' }, { name: 'Cody' }] }, true)).data;
  b = (await call('POST', '/admin/drafts', { year: 2025, major: 'The Open', managers: [{ name: 'Woofter' }, { name: 'Cody' }] }, true)).data;
});

test('a wrong PIN changes nothing', async () => {
  const r = await call('POST', `/draft/${a.id}/rename`, { managerId: mgr(a, 'Woofter').id, pin: '0000', name: 'Erik' });
  assert.equal(r.status, 403);
  assert.deepEqual(await names(a.id), ['Woofter', 'Cody']);
});

test('somebody with no PIN has to set one first', async () => {
  const r = await call('POST', `/draft/${a.id}/rename`, { managerId: mgr(a, 'Cody').id, pin: '', name: 'Codes' });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /PIN first/);
});

test('a name somebody else uses is refused', async () => {
  const r = await call('POST', `/draft/${a.id}/rename`, { managerId: mgr(a, 'Woofter').id, pin: '1234', name: 'cody' });
  assert.equal(r.status, 409);
});

test('the right PIN renames them everywhere, and the PIN still works afterwards', async () => {
  const r = await call('POST', `/draft/${a.id}/rename`, { managerId: mgr(a, 'Woofter').id, pin: '1234', name: '  Erik  ' });
  assert.equal(r.status, 200);
  assert.equal(r.data.name, 'Erik');
  assert.deepEqual(await names(a.id), ['Erik', 'Cody']);
  assert.deepEqual(await names(b.id), ['Erik', 'Cody']);
  const bb = (await call('GET', `/draft/${b.id}`)).data;
  const v = await call('POST', `/draft/${b.id}/verify-pin`, { managerId: mgr(bb, 'Erik').id, pin: '1234' });
  assert.equal(v.data.ok, true);
  const again = await call('POST', `/draft/${b.id}/rename`, { managerId: mgr(bb, 'Erik').id, pin: '1234', name: 'Woofter' });
  assert.equal(again.status, 200);
  assert.deepEqual(await names(a.id), ['Woofter', 'Cody']);
});
