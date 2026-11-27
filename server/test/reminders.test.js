import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, sql } from './helpers.js';
import { sendDueReminders } from '../src/reminders.js';
import { sendMail } from '../src/mail.js';
import { parisToUtc } from '../src/rules.js';

const H = 3600e3;
let t;
let deps;
beforeEach(async () => { t = await setup(); deps = { sql, config: t.config, sendMail }; });
afterEach(() => t.close());
after(() => sql.end());

async function insert(start, over = {}) {
  const end = new Date(+start + 90 * 60e3);
  const [row] = await sql`insert into bookings (service, start_at, end_at, prenom, email, tel, ville, consent_text, consent_at, idempotency_key, reminder_skipped, created_at)
    values ('femme', ${start}, ${end}, 'Camille', 'camille@example.test', '0600000000', 'X', 'c', ${new Date(t.clock.ms)}, ${crypto.randomUUID()}, ${over.skipped ?? false}, ${new Date(t.clock.ms)}) returning *`;
  return row;
}

test('reminder is sent exactly 48 h before, not earlier, with cheque or cash and the address', async () => {
  const start = parisToUtc('2027-03-12', '09:30'); // 08:30Z
  await insert(start);
  assert.equal(await sendDueReminders(deps, new Date(+start - 48 * H - 1000)), 0);
  assert.equal(t.brevo.calls.length, 0);
  assert.equal(await sendDueReminders(deps, new Date(+start - 48 * H)), 1);
  assert.equal(t.brevo.calls.length, 1);
  const body = t.brevo.calls[0].body;
  assert.deepEqual(body.to, [{ email: 'camille@example.test' }]);
  assert.deepEqual(body.replyTo, { email: 'marie@example.test' });
  assert.match(body.subject, /^Rappel/);
  assert.match(body.htmlContent, /chèque ou espèces/);
  assert.match(body.htmlContent, /1 Rue Jacqueline Auriol, 85530 La Bruffière/);
  const [row] = await sql`select reminder_sent_at from bookings`;
  assert.equal(+row.reminder_sent_at, +start - 48 * H);
});

test('idempotent: a second run, and two concurrent runs, never send twice', async () => {
  const start = parisToUtc('2027-03-12', '09:30');
  await insert(start);
  const at = new Date(+start - 30 * H);
  const counts = await Promise.all([sendDueReminders(deps, at), sendDueReminders(deps, at), sendDueReminders(deps, at)]);
  assert.equal(counts.reduce((a, b) => a + b, 0), 1);
  assert.equal(await sendDueReminders(deps, new Date(+at + 15 * 60e3)), 0);
  assert.equal(t.brevo.calls.length, 1);
});

test('never sent for a booking flagged reminder_skipped, nor after the appointment started', async () => {
  const start = parisToUtc('2027-03-12', '09:30');
  await insert(start, { skipped: true });
  assert.equal(await sendDueReminders(deps, new Date(+start - 10 * H)), 0);
  await sql`update bookings set reminder_skipped = false`;
  assert.equal(await sendDueReminders(deps, start), 0);
  assert.equal(t.brevo.calls.length, 0);
});

test('a booking made through the API is reminded when its time comes', async () => {
  const r = await t.book('token-visitor-aaaa', '2027-03-12', '09:30');
  assert.equal(r.status, 201);
  assert.equal((await sql`select reminder_skipped from bookings`)[0].reminder_skipped, false);
  t.brevo.calls.length = 0;
  assert.equal(await sendDueReminders(deps, new Date('2027-03-09T07:00:00Z')), 0); // 49.5 h before
  assert.equal(await sendDueReminders(deps, new Date('2027-03-10T08:30:00Z')), 1);
  assert.equal(await sendDueReminders(deps, new Date('2027-03-10T08:45:00Z')), 0);
  assert.equal(t.brevo.calls.length, 1);
});

test('DST: 48 h are elapsed hours in UTC (Monday 09:00 Paris right after the March change)', async () => {
  const start = parisToUtc('2027-03-29', '09:00'); // 07:00Z, CEST
  await insert(start);
  assert.equal(await sendDueReminders(deps, new Date('2027-03-27T06:59:59Z')), 0);
  assert.equal(await sendDueReminders(deps, new Date('2027-03-27T07:00:00Z')), 1);
});

test('DST: same across the October change', async () => {
  const start = parisToUtc('2027-11-01', '09:00'); // 08:00Z, CET
  await insert(start);
  assert.equal(await sendDueReminders(deps, new Date('2027-10-30T07:59:59Z')), 0);
  assert.equal(await sendDueReminders(deps, new Date('2027-10-30T08:00:00Z')), 1);
});

test('a failed reminder mail is recorded, flagged in the admin list, and not retried', async () => {
  const start = parisToUtc('2027-03-12', '09:30');
  await insert(start);
  t.brevo.status = 500;
  assert.equal(await sendDueReminders(deps, new Date(+start - 40 * H)), 1);
  assert.match((await sql`select reminder_error from bookings`)[0].reminder_error, /500/);
  t.brevo.status = 201;
  assert.equal(await sendDueReminders(deps, new Date(+start - 30 * H)), 0);
  const cookie = await t.login();
  assert.equal((await t.call('/api/admin/bookings', { cookie })).body.bookings[0].mailError, true);
});
