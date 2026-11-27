import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parisToUtc, toParis, bookableSlots, inWindow, reminderDue, skipReminderAtCreation } from '../src/rules.js';

const iso = (d) => d.toISOString();
const H = 3600e3;

test('parisToUtc: winter and summer offsets', () => {
  assert.equal(iso(parisToUtc('2027-01-08', '09:30')), '2027-01-08T08:30:00.000Z');
  assert.equal(iso(parisToUtc('2027-07-09', '09:30')), '2027-07-09T07:30:00.000Z');
});

test('parisToUtc: nonexistent local time (spring gap) is rejected', () => {
  assert.equal(parisToUtc('2027-03-28', '02:30'), null);
});

test('DST March 2027: Friday 09:30 Paris stays 09:30, UTC moves from 08:30 to 07:30', () => {
  // last Sunday of March 2027 is the 28th
  const days = bookableSlots({ from: '2027-03-26', to: '2027-04-03', minutes: 90, now: new Date('2027-03-01T00:00:00Z') });
  assert.deepEqual(days['2027-03-26'], ['09:30', '14:30', '17:30']);
  assert.deepEqual(days['2027-04-02'], ['09:30', '14:30', '17:30']);
  assert.equal(iso(parisToUtc('2027-03-26', '09:30')), '2027-03-26T08:30:00.000Z');
  assert.equal(iso(parisToUtc('2027-04-02', '09:30')), '2027-04-02T07:30:00.000Z');
  assert.deepEqual(toParis(+parisToUtc('2027-04-02', '09:30')), { date: '2027-04-02', time: '09:30' });
});

test('DST October 2027: Friday 09:30 Paris stays 09:30, UTC moves from 07:30 to 08:30', () => {
  // last Sunday of October 2027 is the 31st
  const days = bookableSlots({ from: '2027-10-29', to: '2027-11-06', minutes: 90, now: new Date('2027-10-01T00:00:00Z') });
  assert.deepEqual(days['2027-10-29'], ['09:30', '14:30', '17:30']);
  assert.deepEqual(days['2027-11-05'], ['09:30', '14:30', '17:30']);
  assert.equal(iso(parisToUtc('2027-10-29', '09:30')), '2027-10-29T07:30:00.000Z');
  assert.equal(iso(parisToUtc('2027-11-05', '09:30')), '2027-11-05T08:30:00.000Z');
});

test('only Friday and Saturday recur', () => {
  const days = bookableSlots({ from: '2027-03-08', to: '2027-03-14', minutes: 60, now: new Date('2027-03-01T00:00:00Z') });
  assert.deepEqual(Object.keys(days), ['2027-03-12', '2027-03-13']);
});

test('window: 48 h minimum (inclusive) and 6 months maximum', () => {
  const now = new Date('2027-03-01T10:00:00Z');
  assert.equal(inWindow(new Date(+now + 48 * H - 1), now), false);
  assert.equal(inWindow(new Date(+now + 48 * H), now), true);
  assert.equal(inWindow(new Date('2027-09-01T10:00:00Z'), now), true);
  assert.equal(inWindow(new Date('2027-09-01T10:00:01Z'), now), false);
});

test('slots inside 48 h are hidden', () => {
  // Friday 2027-03-05 09:30 Paris = 08:30Z. Now is Wednesday 10:00Z: 46h30 before.
  const days = bookableSlots({ from: '2027-03-05', to: '2027-03-05', minutes: 90, now: new Date('2027-03-03T10:00:00Z') });
  assert.deepEqual(days['2027-03-05'], ['14:30', '17:30']);
});

test('one-off extra slot at any time of day, deduplicated with recurring', () => {
  const extras = [parisToUtc('2027-03-10', '09:00'), parisToUtc('2027-03-12', '09:30')];
  const days = bookableSlots({ from: '2027-03-10', to: '2027-03-12', minutes: 60, now: new Date('2027-03-01T00:00:00Z'), extras });
  assert.deepEqual(days['2027-03-10'], ['09:00']);
  assert.deepEqual(days['2027-03-12'], ['09:30', '14:30', '17:30']);
});

test('blocked slot is hidden', () => {
  const blocked = [parisToUtc('2027-03-12', '14:30')];
  const days = bookableSlots({ from: '2027-03-12', to: '2027-03-12', minutes: 60, now: new Date('2027-03-01T00:00:00Z'), blocked });
  assert.deepEqual(days['2027-03-12'], ['09:30', '17:30']);
});

test('overlap: a 1h30 booking at 09:30 hides a one-off 10:00 slot but not 11:00', () => {
  const start = parisToUtc('2027-03-12', '09:30');
  const busy = [{ start, end: new Date(+start + 90 * 60e3) }];
  const extras = [parisToUtc('2027-03-12', '10:00'), parisToUtc('2027-03-12', '11:00')];
  const days = bookableSlots({ from: '2027-03-12', to: '2027-03-12', minutes: 60, now: new Date('2027-03-01T00:00:00Z'), extras, busy });
  assert.deepEqual(days['2027-03-12'], ['11:00', '14:30', '17:30']);
});

test('overlap: a long service is hidden when it would run into a later booking', () => {
  const start = parisToUtc('2027-03-12', '11:00');
  const busy = [{ start, end: new Date(+start + 60 * 60e3) }];
  const extras = [parisToUtc('2027-03-12', '10:00')];
  const now = new Date('2027-03-01T00:00:00Z');
  const long = bookableSlots({ from: '2027-03-12', to: '2027-03-12', minutes: 90, now, extras, busy });
  const short = bookableSlots({ from: '2027-03-12', to: '2027-03-12', minutes: 60, now, extras, busy });
  assert.ok(!long['2027-03-12'].includes('10:00'));
  assert.ok(short['2027-03-12'].includes('10:00'));
});

test('reminder due: exactly 48 h before, not after start, once, not skipped', () => {
  const start = new Date('2027-03-12T08:30:00Z');
  const b = { start, reminderSentAt: null, reminderSkipped: false };
  assert.equal(reminderDue(b, new Date(+start - 48 * H - 1)), false);
  assert.equal(reminderDue(b, new Date(+start - 48 * H)), true);
  assert.equal(reminderDue(b, new Date(+start - 1)), true);
  assert.equal(reminderDue(b, start), false);
  assert.equal(reminderDue({ ...b, reminderSentAt: new Date() }, new Date(+start - 24 * H)), false);
  assert.equal(reminderDue({ ...b, reminderSkipped: true }, new Date(+start - 24 * H)), false);
});

test('reminder 48 h is real elapsed time across DST (UTC arithmetic)', () => {
  // Monday 2027-03-29 09:00 Paris (CEST) = 07:00Z. 48 h earlier is Saturday 07:00Z = 08:00 Paris (CET).
  const start = parisToUtc('2027-03-29', '09:00');
  const b = { start, reminderSentAt: null, reminderSkipped: false };
  assert.equal(reminderDue(b, new Date('2027-03-27T06:59:59Z')), false);
  assert.equal(reminderDue(b, new Date('2027-03-27T07:00:00Z')), true);
  // Monday 2027-11-01 09:00 Paris (CET) = 08:00Z. 48 h earlier is Saturday 08:00Z = 10:00 Paris (CEST).
  const s2 = parisToUtc('2027-11-01', '09:00');
  assert.equal(reminderDue({ ...b, start: s2 }, new Date('2027-10-30T07:59:59Z')), false);
  assert.equal(reminderDue({ ...b, start: s2 }, new Date('2027-10-30T08:00:00Z')), true);
});

test('skipReminderAtCreation: booked less than 48 h before the appointment', () => {
  const start = new Date('2027-03-12T08:30:00Z');
  assert.equal(skipReminderAtCreation(start, new Date(+start - 48 * H + 1)), true);
  assert.equal(skipReminderAtCreation(start, new Date(+start - 48 * H)), false);
});
