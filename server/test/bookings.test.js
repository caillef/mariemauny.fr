import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, sql } from './helpers.js';
import { isServable } from '../src/static.js';
import { hashPassword, verifyPassword } from '../src/auth.js';

const A = 'token-visitor-aaaa';
const B = 'token-visitor-bbbb';
const D = '2027-03-05';
let t;
beforeEach(async () => { t = await setup(); });
afterEach(() => t.close());
after(() => sql.end());

test('booking stores the data, consent text and timestamp, and returns id/service/start/end', async () => {
  await t.hold(A, D, '09:30');
  const r = await t.book(A, D, '09:30');
  assert.equal(r.status, 201);
  assert.equal(r.body.service, 'femme');
  assert.equal(r.body.start, '2027-03-05T08:30:00.000Z');
  assert.equal(r.body.end, '2027-03-05T10:00:00.000Z');
  const [row] = await sql`select * from bookings where id = ${r.body.id}`;
  assert.equal(row.prenom, 'Camille');
  assert.match(row.consent_text, /Marie Mauny/);
  assert.equal(+row.consent_at, t.clock.ms);
  assert.equal(row.reminder_skipped, false);
  assert.equal((await sql`select count(*)::int n from holds`)[0].n, 0);
  assert.ok(!(await t.avail(D, D))[D].includes('09:30'));
});

test('idempotent: the same key twice gives the same booking and one row, one pair of mails', async () => {
  const body = { token: A, idempotencyKey: 'same-key-12345', service: 'femme', date: D, time: '09:30', ...t.person() };
  const r1 = await t.call('/api/bookings', { method: 'POST', json: body });
  const r2 = await t.call('/api/bookings', { method: 'POST', json: body });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  assert.equal(r2.body.id, r1.body.id);
  assert.equal((await sql`select count(*)::int n from bookings`)[0].n, 1);
  assert.equal(t.brevo.calls.length, 2);
});

test('concurrent bookings of one slot: exactly one wins', async () => {
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => t.book(`token-race-${i}-xxxxxx`, D, '14:30')));
  const codes = results.map((r) => r.status).sort();
  assert.deepEqual(codes, [201, 409, 409, 409, 409, 409]);
  assert.equal((await sql`select count(*)::int n from bookings`)[0].n, 1);
});

test('the database itself refuses two bookings with the same start', async () => {
  await t.book(A, D, '09:30');
  await assert.rejects(sql`insert into bookings (service, start_at, end_at, prenom, email, tel, consent_text, consent_at, idempotency_key, created_at)
    select service, start_at, end_at, prenom, email, tel, consent_text, consent_at, 'other', created_at from bookings`, /duplicate key/);
});

test('validation errors give 422 with French messages per field', async () => {
  const r = await t.book(A, D, '09:30', { prenom: '', email: 'nope', tel: '', consent: false });
  assert.equal(r.status, 422);
  assert.deepEqual(Object.keys(r.body.errors).sort(), ['consent', 'email', 'prenom', 'tel']);
  assert.match(r.body.errors.email, /e-mail|email/i);
  assert.equal((await sql`select count(*)::int n from bookings`)[0].n, 0);
});

test('honeypot filled: rejected, nothing stored, no mail', async () => {
  const r = await t.book(A, D, '09:30', { website: 'http://spam.example' });
  assert.equal(r.status, 422);
  assert.equal((await sql`select count(*)::int n from bookings`)[0].n, 0);
  assert.equal(t.brevo.calls.length, 0);
});

test('unknown service is refused', async () => {
  assert.equal((await t.book(A, D, '09:30', { service: 'nope' })).status, 422);
});

test('mail failure never fails the booking: mail_error is stored and flagged for the admin', async () => {
  t.brevo.status = 500;
  const r = await t.book(A, D, '09:30');
  assert.equal(r.status, 201);
  const [row] = await sql`select mail_error from bookings`;
  assert.match(row.mail_error, /500/);
  assert.ok(!row.mail_error.includes('test-brevo-key'));
  const cookie = await t.login();
  const list = await t.call('/api/admin/bookings', { cookie });
  assert.equal(list.body.bookings[0].mailError, true);
});

test('successful mails leave mail_error empty and send both messages', async () => {
  await t.book(A, D, '09:30');
  assert.equal((await sql`select mail_error from bookings`)[0].mail_error, null);
  assert.equal(t.brevo.calls.length, 2);
});

test('contact: stores the message, mails Marie with Reply-To = visitor, honeypot and rate limit', async () => {
  const body = { prenom: 'Léa', email: 'lea@example.test', message: 'Bonjour Marie', consent: true, website: '' };
  assert.equal((await t.call('/api/contact', { method: 'POST', json: body })).status, 204);
  assert.equal((await sql`select count(*)::int n from contact_messages`)[0].n, 1);
  assert.equal(t.brevo.calls.length, 1);
  assert.deepEqual(t.brevo.calls[0].body.replyTo, { email: 'lea@example.test' });
  assert.deepEqual(t.brevo.calls[0].body.to, [{ email: 'marie@example.test' }]);
  // honeypot: looks like success, does nothing
  assert.equal((await t.call('/api/contact', { method: 'POST', json: { ...body, website: 'x' }, ip: '2.2.2.2' })).status, 204);
  assert.equal(t.brevo.calls.length, 1);
  // missing consent
  assert.equal((await t.call('/api/contact', { method: 'POST', json: { ...body, consent: false }, ip: '3.3.3.3' })).status, 422);
  // rate limit: 5 per hour per IP
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await t.call('/api/contact', { method: 'POST', json: body, ip: '4.4.4.4' })).status);
  assert.deepEqual(codes, [204, 204, 204, 204, 204, 429]);
});

test('admin routes need a session', async () => {
  for (const [method, path] of [['GET', '/api/admin/bookings'], ['GET', '/api/admin/week?start=2027-03-01'], ['POST', '/api/admin/blocks'], ['DELETE', `/api/admin/bookings/${crypto.randomUUID()}`]]) {
    assert.equal((await t.call(path, { method, json: method === 'GET' ? undefined : {} })).status, 401, path);
  }
});

test('admin login: wrong password refused, cookie is httpOnly + SameSite=Lax, rate limited', async () => {
  const bad = await t.call('/api/admin/login', { method: 'POST', json: { password: 'nope' } });
  assert.equal(bad.status, 401);
  const ok = await t.call('/api/admin/login', { method: 'POST', json: { password: 'correct-horse-battery' } });
  assert.equal(ok.status, 204);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.ok(!/Secure/i.test(cookie)); // not production
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await t.call('/api/admin/login', { method: 'POST', json: { password: 'nope' }, ip: '7.7.7.7' })).status);
  assert.deepEqual(codes.slice(-3), [429, 429, 429]);
});

test('admin logout clears the session cookie', async () => {
  const cookie = await t.login();
  const r = await t.call('/api/admin/logout', { method: 'POST', cookie });
  assert.equal(r.status, 204);
  assert.match(r.headers.get('set-cookie'), /Max-Age=0|Expires=Thu, 01 Jan 1970/i);
});

test('admin session expires', async () => {
  const cookie = await t.login();
  t.clock.advance(13 * 3600e3);
  assert.equal((await t.call('/api/admin/bookings', { cookie })).status, 401);
});

test('admin: week view shows free, booked, blocked, held and extra slots', async () => {
  const cookie = await t.login();
  await t.call('/api/admin/slots', { method: 'POST', json: { date: '2027-03-03', time: '09:00' }, cookie }); // Wednesday extra
  await t.call('/api/admin/blocks', { method: 'POST', json: { date: D, time: '17:30' }, cookie });
  await t.book(A, D, '09:30');
  await t.hold(B, D, '14:30');
  const r = await t.call('/api/admin/week?start=2027-03-01', { cookie });
  assert.equal(r.status, 200);
  const slot = (date, time) => r.body.slots.find((s) => s.date === date && s.time === time);
  assert.equal(slot(D, '09:30').status, 'booked');
  assert.equal(slot(D, '09:30').booking.prenom, 'Camille');
  assert.equal(slot(D, '14:30').status, 'held');
  assert.equal(slot(D, '17:30').status, 'blocked');
  assert.equal(slot('2027-03-06', '09:30').status, 'free');
  assert.deepEqual([slot('2027-03-03', '09:00').status, slot('2027-03-03', '09:00').extra], ['free', true]);
  assert.equal(slot(D, '09:30').extra, false);
});

test('admin: add and remove a one-off slot, block and unblock, cancel a booking', async () => {
  const cookie = await t.login();
  const wed = '2027-03-04'; // Thursday
  assert.equal((await t.call('/api/admin/slots', { method: 'POST', json: { date: wed, time: '09:00' }, cookie })).status, 204);
  assert.deepEqual((await t.avail(wed, wed))[wed], ['09:00']);
  assert.equal((await t.call('/api/admin/blocks', { method: 'POST', json: { date: wed, time: '09:00' }, cookie })).status, 204);
  assert.equal((await t.avail(wed, wed))[wed], undefined);
  assert.equal((await t.call('/api/admin/blocks', { method: 'DELETE', json: { date: wed, time: '09:00' }, cookie })).status, 204);
  assert.deepEqual((await t.avail(wed, wed))[wed], ['09:00']);
  assert.equal((await t.call('/api/admin/slots', { method: 'DELETE', json: { date: wed, time: '09:00' }, cookie })).status, 204);
  assert.equal((await t.avail(wed, wed))[wed], undefined);
  assert.equal((await t.call('/api/admin/slots', { method: 'POST', json: { date: wed, time: '25:00' }, cookie })).status, 422);

  const b = await t.book(A, D, '09:30');
  const before = t.brevo.calls.length;
  assert.equal((await t.call(`/api/admin/bookings/${b.body.id}`, { method: 'DELETE', cookie })).status, 204);
  assert.equal(t.brevo.calls.length, before); // no mail to the client
  assert.ok((await t.avail(D, D))[D].includes('09:30'));
  assert.equal((await t.call(`/api/admin/bookings/${b.body.id}`, { method: 'DELETE', cookie })).status, 404);
});

test('admin: upcoming bookings list, past ones excluded', async () => {
  const cookie = await t.login();
  await t.book(A, D, '09:30');
  await t.book(B, '2027-03-06', '09:30');
  const r = await t.call('/api/admin/bookings', { cookie });
  assert.deepEqual(r.body.bookings.map((b) => b.start), ['2027-03-05T08:30:00.000Z', '2027-03-06T08:30:00.000Z']);
  assert.equal(r.body.bookings[0].mailError, false);
  t.clock.set('2027-03-05T12:00:00Z');
  assert.equal((await t.call('/api/admin/bookings', { cookie: await t.login() })).body.bookings.length, 1);
});

test('password hashing verifies and rejects', () => {
  const h = hashPassword('a-b-c');
  assert.ok(verifyPassword('a-b-c', h));
  assert.ok(!verifyPassword('a-b-d', h));
  assert.ok(!verifyPassword('a-b-c', 'garbage'));
});

test('static allowlist: public files yes, dotfiles and traversal never', () => {
  for (const ok of ['/', '/index.html', '/logo.png', '/favicon.ico', '/assets/site.css', '/reserver']) assert.ok(isServable(ok), ok);
  for (const no of ['/.env', '/.env.local', '/.git/config', '/.gitignore', '/assets/.hidden',
    '/%2e%2e/etc/passwd', '/a/../.env', '/%2eenv', '/x%00.png', '/.claude/settings.json', '/a\\b']) assert.ok(!isServable(no), no);
});

test('the HTTP server serves public/ only, never .env or source', async () => {
  for (const p of ['/.env', '/package.json', '/server/src/app.js', '/demo/index.html', '/thoughts/ledgers/CONTINUITY_CLAUDE-booking-system.md',
    '/public/index.html', '/CNAME', '/node_modules/hono/package.json', '/%2e%2e/package.json', '/assets/../../package.json']) {
    assert.equal((await t.call(p)).status, 404, p);
  }
  assert.equal((await t.call('/index.html')).status, 200);
  assert.equal((await t.call('/')).status, 200);
  assert.equal((await t.call('/assets/site.css')).status, 200);
});

test('clean URLs map to their page, no .html needed', async () => {
  for (const [url, marker] of [['/reserver', 'id="bookApp"'], ['/contact', 'id="contactForm"'], ['/admin', 'id="adminApp"'],
    ['/confidentialite', 'Politique de confidentialité'], ['/mentions-legales', 'Mentions légales']]) {
    const r = await t.call(url);
    assert.equal(r.status, 200, url);
    assert.ok(String(r.body).includes(marker), `${url} should contain ${marker}`);
    assert.equal((await t.call(`${url}/`)).status, 200, `${url}/`);
  }
  assert.equal((await t.call('/nope')).status, 404);
});
