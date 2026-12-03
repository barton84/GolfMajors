// A golfer's recent form, taken from ESPN's athlete overview. The parser is the risky part:
// ESPN's shape is undocumented and the list mixes finished tournaments with ones still to come.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlayerForm, fetchPlayerForm } from '../lib/espn.mjs';

process.env.LOCAL_DEV = '1';
process.env.ADMIN_PASSWORD = 'pw';
process.env.MOCK_ESPN_FORM_FILE = new URL('./fixtures/espn-form.json', import.meta.url).pathname;
const { handle } = await import('../lib/api.mjs');

const raw = await fetchPlayerForm('3702');

test('the bio and the season line come off the profile', () => {
  const f = parsePlayerForm(raw);
  assert.equal(f.bio.name, 'Rickie Fowler');
  assert.equal(f.bio.age, 37);
  assert.equal(f.bio.college, 'Oklahoma State');
  assert.deepEqual(f.season.map((s) => [s.label, s.value, s.rank]), [
    ['Scoring Average', '69.7', '64th'],
    ['Official Money Won', '$4,991,736', '34th'],
    ['FedExCup Points', '1281', '33rd'],
  ]);
});

test('majors are split out from the rest of the tour', () => {
  const f = parsePlayerForm(raw);
  const majors = f.splits.find((s) => s.label === 'Majors');
  assert.equal(majors.events, '3');
  assert.equal(majors.cutsMade, '2');
  assert.equal(majors.earnings, '$193,793');
});

test('finished tournaments come back newest first, with the finish and the score', () => {
  const f = parsePlayerForm(raw);
  assert.equal(f.recent[0].name, 'BMW Championship');
  assert.equal(f.recent[0].position, 'T37');
  assert.equal(f.recent[0].score, '-1');
  assert.equal(f.recent[0].earnings, '$106,000');
  const dates = f.recent.map((r) => r.date);
  assert.deepEqual(dates, [...dates].sort().reverse(), 'newest first');
  assert.ok(f.recent.some((r) => r.position === 'MC'), 'a missed cut is a result too');
});

test('a tournament that has not been played is not shown as a finish', () => {
  const f = parsePlayerForm(raw);
  assert.ok(!f.recent.some((r) => /Baycurrent/.test(r.name)),
    'ESPN lists scheduled events alongside finished ones, with a placeholder position');
  assert.equal(f.recent.length, 6);
});

test('nothing at all comes back as empty rather than throwing', () => {
  const f = parsePlayerForm({});
  assert.deepEqual(f.recent, []);
  assert.deepEqual(f.season, []);
  assert.equal(f.bio, null);
});

test('the route serves it, caches it, and says so when a golfer is not linked to ESPN', async () => {
  const call = async (method, path, body, admin) => {
    const headers = { 'content-type': 'application/json' };
    if (admin) headers.authorization = `Bearer ${admin}`;
    const res = await handle(new Request(`http://x/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    return { status: res.status, data: await res.json() };
  };
  const token = (await call('POST', '/admin/login', { password: 'pw' })).data.token;
  let d = (await call('POST', '/admin/drafts', { year: 2027, major: 'The Masters', managers: [{ name: 'Walker' }, { name: 'Cody' }] }, token)).data;
  d = (await call('POST', `/admin/draft/${d.id}/field`, { source: 'paste', names: 'Rickie Fowler\nSomebody Nobody' }, token)).data;

  // A pasted field has no ESPN ids, so the app says so rather than pretending.
  const none = await call('GET', `/draft/${d.id}/form?key=${d.field[0].key}`);
  assert.equal(none.data.available, false);
  assert.match(none.data.reason, /not linked to ESPN/);

  // Give one of them an id the way a real ESPN field load would.
  const { getStore } = await import('../lib/store.mjs');
  const store = await getStore();
  const { data: draft } = await store.get(`draft/${d.id}`);
  draft.field[0].espnId = '3702';
  await store.set(`draft/${d.id}`, draft);

  const r = await call('GET', `/draft/${d.id}/form?key=${d.field[0].key}`);
  assert.equal(r.data.available, true);
  assert.equal(r.data.recent[0].position, 'T37');
  assert.ok(r.data.updatedAt, 'stamped, so the app can say how old it is');

  const again = await call('GET', `/draft/${d.id}/form?key=${d.field[0].key}`);
  assert.equal(again.data.updatedAt, r.data.updatedAt, 'the second read comes from the cache');
});
