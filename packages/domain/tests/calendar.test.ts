import test from 'node:test';
import assert from 'node:assert/strict';
import type { Calendar } from '@sacty/contracts/automation';
import { validCalendar, upcoming, dueSlot } from '../src/automation/calendar.js';

const daily: Calendar = { zone: 'Asia/Tokyo', time: '06:30', frequency: 'daily' };
function check(spec: Partial<Calendar>, from: string, expected: string[]) {
  const rule = { ...daily, ...spec };
  assert.deepEqual(
    upcoming(rule, Date.parse(from)).map((n) => new Date(n).toISOString().slice(0, 16)),
    expected,
  );
  for (const text of expected) {
    const instant = Date.parse(text + 'Z');
    assert.equal(dueSlot(rule, 0, instant), instant);
    assert.equal(dueSlot(rule, instant, instant), undefined);
  }
}
test('zone and day boundary, week across year end, and one catch-up after an outage', () => {
  check({}, '2027-01-02T21:30Z', ['2027-01-03T21:30', '2027-01-04T21:30', '2027-01-05T21:30']);
  check({ frequency: 'weekly', weekday: 7 }, '2026-12-25T12:00Z', [
    '2026-12-26T21:30',
    '2027-01-02T21:30',
    '2027-01-09T21:30',
  ]);
  assert.equal(
    dueSlot(daily, Date.parse('2020-02-01Z'), Date.parse('2027-01-10T21:29Z')),
    Date.parse('2027-01-09T21:30Z'),
  );
});
test('a short month uses its last day and the original day returns next month', () => {
  for (const day of ['last', 31] as const)
    check({ zone: 'UTC', frequency: 'monthly', day }, '2028-01-15T10:00Z', [
      '2028-01-31T06:30',
      '2028-02-29T06:30',
      '2028-03-31T06:30',
    ]);
  check({ zone: 'UTC', frequency: 'monthly', day: 30 }, '2027-01-30T06:30Z', [
    '2027-02-28T06:30',
    '2027-03-30T06:30',
    '2027-04-30T06:30',
  ]);
});
test('a skipped minute advances to the boundary, repeated local minutes occur exactly once', () => {
  const zone = 'America/New_York';
  check({ zone, time: '02:30' }, '2026-03-07T00:00Z', [
    '2026-03-07T07:30',
    '2026-03-08T07:00',
    '2026-03-09T06:30',
  ]);
  check({ zone, time: '01:30' }, '2026-10-31T00:00Z', [
    '2026-10-31T05:30',
    '2026-11-01T05:30',
    '2026-11-02T06:30',
  ]);
  assert.equal(
    dueSlot(
      { ...daily, zone, time: '01:30' },
      Date.parse('2026-11-01T05:30Z'),
      Date.parse('2026-11-01T06:30Z'),
    ),
    undefined,
  );
  check({ zone: 'Australia/Lord_Howe', time: '02:15' }, '2026-10-02T14:00Z', [
    '2026-10-02T15:45',
    '2026-10-03T15:30',
    '2026-10-04T15:15',
  ]);
});
test('invalid schedules never fall back to a server default', () => {
  for (const spec of [
    { zone: 'no/place' },
    { zone: '' },
    { zone: '+0900' },
    { time: '25:01' },
    { time: '12:61' },
    { day: 0 },
    { weekday: 8 },
    { frequency: 'monthly' },
    { frequency: 'weekly', weekday: 0 },
  ] as const)
    assert.equal(validCalendar({ ...daily, ...spec }), false);
});
