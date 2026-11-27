import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, sql } from './helpers.js';

const A = 'token-visitor-aaaa';
const B = 'token-visitor-bbbb';
const MIN = 60e3;
const D = '2027-03-05'; // Friday
let t;
beforeEach(async () => { t = await setup(); });
afterEach(() => t.close());
after(() => sql.end());

test('healthz answers when the database answers', async () => {
  const r = await t.call('/healthz');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
});

test('availability lists Friday and Saturday slots, validates input', async () => {
  const days = await t.avail('2027-03-01', '2027-03-07');
  assert.deepEqual(days, { [D]: ['09:30', '14:30', '17:30'], '2027-03-06': ['09:30', '14:30', '17:30'] });
  assert.equal((await t.call('/api/availability?service=nope&from=2027-03-01&to=2027-03-07')).status, 422);
  assert.equal((await t.call('/api/availability?service=femme&from=bad&to=2027-03-07')).status, 422);
});

test('two visitors, same slot: the second hold is refused', async () => {
  assert.equal((await t.hold(A, D, '09:30')).status, 200);
  const r = await t.hold(B, D, '09:30');
  assert.equal(r.status, 409);
  assert.deepEqual(r.body, { error: 'slot_unavailable' });
});

test('a held slot is hidden from others but visible to its holder', async () => {
  await t.hold(A, D, '09:30');
  assert.ok(!(await t.avail(D, D, B))[D].includes('09:30'));
  assert.ok(!(await t.avail(D, D))[D].includes('09:30'));
  assert.ok((await t.avail(D, D, A))[D].includes('09:30'));
});

test('refresh keeps the hold: same token and slot keeps the same expiry', async () => {
  const first = await t.hold(A, D, '09:30');
  t.clock.advance(4 * MIN);
  const again = await t.hold(A, D, '09:30');
  assert.equal(again.status, 200);
  assert.equal(again.body.expiresAt, first.body.expiresAt);
  assert.equal(Date.parse(first.body.expiresAt), Date.parse('2027-03-01T10:10:00Z'));
});

test('abandoned hold expires after 10 minutes and the slot returns', async () => {
  await t.hold(A, D, '09:30');
  t.clock.advance(9 * MIN);
  assert.ok(!(await t.avail(D, D, B))[D].includes('09:30'));
  t.clock.advance(2 * MIN);
  assert.ok((await t.avail(D, D, B))[D].includes('09:30'));
  assert.equal((await t.hold(B, D, '09:30')).status, 200);
});

test('changing slot releases the old one', async () => {
  await t.hold(A, D, '09:30');
  await t.hold(A, D, '14:30');
  assert.ok((await t.avail(D, D, B))[D].includes('09:30'));
  assert.ok(!(await t.avail(D, D, B))[D].includes('14:30'));
  assert.equal((await sql`select count(*)::int n from holds`)[0].n, 1);
});

test('DELETE and POST (sendBeacon) release a hold', async () => {
  await t.hold(A, D, '09:30');
  assert.equal((await t.call(`/api/holds/${A}`, { method: 'DELETE' })).status, 204);
  assert.ok((await t.avail(D, D, B))[D].includes('09:30'));
  await t.hold(A, D, '09:30');
  assert.equal((await t.call(`/api/holds/${A}`, { method: 'POST' })).status, 204);
  assert.ok((await t.avail(D, D, B))[D].includes('09:30'));
});

test('two tabs, same token: one hold only, the last pick wins', async () => {
  await t.hold(A, D, '09:30'); // tab 1
  await t.hold(A, D, '17:30'); // tab 2
  assert.equal((await sql`select count(*)::int n from holds where token = ${A}`)[0].n, 1);
  assert.ok((await t.avail(D, D, B))[D].includes('09:30'));
});

test('hold expired and slot still free: confirm silently re-grabs it', async () => {
  await t.hold(A, D, '09:30');
  t.clock.advance(15 * MIN);
  const r = await t.book(A, D, '09:30');
  assert.equal(r.status, 201);
  assert.equal((await sql`select count(*)::int n from holds`)[0].n, 0);
});

test('hold expired and slot taken meanwhile: slot_taken, nothing stored', async () => {
  await t.hold(A, D, '09:30');
  t.clock.advance(15 * MIN);
  assert.equal((await t.book(B, D, '09:30')).status, 201);
  const r = await t.book(A, D, '09:30');
  assert.equal(r.status, 409);
  assert.deepEqual(r.body, { error: 'slot_taken' });
  assert.equal((await sql`select count(*)::int n from bookings`)[0].n, 1);
});

test('hold expired and someone else holds it now: slot_taken', async () => {
  await t.hold(A, D, '09:30');
  t.clock.advance(15 * MIN);
  await t.hold(B, D, '09:30');
  assert.equal((await t.book(A, D, '09:30')).status, 409);
});

test('Marie blocks a held slot: the visitor cannot confirm it', async () => {
  const cookie = await t.login();
  await t.hold(A, D, '09:30');
  assert.equal((await t.call('/api/admin/blocks', { method: 'POST', json: { date: D, time: '09:30' }, cookie })).status, 204);
  assert.ok(!(await t.avail(D, D, A))[D].includes('09:30'));
  assert.equal((await t.book(A, D, '09:30')).status, 409);
});

test('overlap: a 1h30 booking at 09:30 hides a one-off 10:00 slot the same day', async () => {
  const cookie = await t.login();
  await t.call('/api/admin/slots', { method: 'POST', json: { date: D, time: '10:00' }, cookie });
  assert.ok((await t.avail(D, D))[D].includes('10:00'));
  await t.book(A, D, '09:30');
  assert.ok(!(await t.avail(D, D))[D].includes('10:00'));
  assert.equal((await t.book(B, D, '10:00')).status, 409);
});

test('a hold also hides overlapping slots from others', async () => {
  const cookie = await t.login();
  await t.call('/api/admin/slots', { method: 'POST', json: { date: D, time: '10:00' }, cookie });
  await t.hold(A, D, '09:30');
  assert.ok(!(await t.avail(D, D, B))[D].includes('10:00'));
  assert.ok((await t.avail(D, D, A))[D].includes('10:00')); // the holder's own hold never hides anything from them
});

test('48 h and 6 month limits are re-checked on hold and on confirm', async () => {
  await t.hold(A, D, '09:30');
  t.clock.set('2027-03-04T09:00:00Z'); // 23h30 before the slot
  assert.equal((await t.book(A, D, '09:30')).status, 409);
  t.clock.set('2027-03-01T10:00:00Z');
  assert.equal((await t.hold(A, '2027-09-03', '09:30')).status, 409); // beyond 6 months
  assert.equal((await t.book(A, '2027-09-03', '09:30')).status, 409);
  t.clock.set('2027-03-03T10:00:00Z'); // 46h30 before Friday 2027-03-05 09:30 Paris
  assert.equal((await t.hold(B, D, '09:30')).status, 409);
});

test('hold flood: the same IP cannot hold more than 5 slots with new tokens', async () => {
  const slots = [['2027-03-05', '09:30'], ['2027-03-05', '14:30'], ['2027-03-05', '17:30'], ['2027-03-06', '09:30'], ['2027-03-06', '14:30'], ['2027-03-06', '17:30']];
  const codes = [];
  for (const [i, [d, h]] of slots.entries()) codes.push((await t.hold(`flood-token-${i}-xxxx`, d, h, { ip: '9.9.9.9' })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
  assert.equal((await t.hold('other-ip-token-xxxx', '2027-03-06', '17:30', { ip: '8.8.8.8' })).status, 200);
});

test('holds are validated', async () => {
  assert.equal((await t.hold(A, D, '10:15')).status, 409); // not a slot
  assert.equal((await t.call('/api/holds', { method: 'POST', json: { token: 'x', service: 'femme', date: D, time: '09:30' } })).status, 422);
  assert.equal((await t.hold(A, 'nope', '09:30')).status, 422);
});
