// The PGA Tour schedule, read from ESPN's season scoreboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseSchedule, scheduleMajor } from '../lib/espn.mjs';

process.env.LOCAL_DEV = '1';
process.env.MOCK_ESPN_SCHEDULE_FILE = new URL('./fixtures/', import.meta.url).pathname + 'espn-schedule-{year}.json';
const { handle } = await import('../lib/api.mjs');
const fixture = (y) => JSON.parse(fs.readFileSync(new URL(`./fixtures/espn-schedule-${y}.json`, import.meta.url)));

test('the four majors are found by name, and nothing else is', () => {
  assert.equal(scheduleMajor('Masters Tournament'), 'masters');
  assert.equal(scheduleMajor('PGA Championship'), 'pga');
  assert.equal(scheduleMajor('U.S. Open'), 'usopen');
  assert.equal(scheduleMajor('The Open'), 'open');
  for (const n of ['RBC Canadian Open', 'Genesis Scottish Open', 'THE PLAYERS Championship', 'Valspar Championship', 'U.S. Senior Open', 'TOUR Championship']) {
    assert.equal(scheduleMajor(n), null, n);
  }
});

test('events parse with dates, TV and a link, and placeholder events are dropped', () => {
  const list = parseSchedule(fixture(2027));
  const amex = list.find((e) => e.name === 'The American Express');
  assert.equal(amex.start, '2027-01-21');
  assert.equal(amex.end, '2027-01-24');
  assert.equal(amex.tv, 'NBC/Golf Chnl/Peacock');
  assert.match(amex.link, /tournamentId=\d+/);
  assert.ok(!list.some((e) => /^TBD/.test(e.name)));
  assert.equal(list.filter((e) => e.major).length, 4);
  assert.ok(list.find((e) => e.name === 'THE PLAYERS Championship').players);
});

test('GET /schedule merges this year and next and leaves out finished events', async () => {
  const res = await handle(new Request('http://x/api/schedule'));
  assert.equal(res.status, 200);
  const { events } = await res.json();
  assert.ok(events.length > 30);
  assert.ok(!events.some((e) => e.state === 'post'));
  const sorted = [...events].sort((a, b) => a.start.localeCompare(b.start));
  assert.deepEqual(events.map((e) => e.id), sorted.map((e) => e.id));
  assert.ok(events.some((e) => e.name === 'Masters Tournament'));
});
