import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { serveStatic } from '@hono/node-server/serve-static';
import { SERVICES, bookableSlots, candidateSlots, parisToUtc, toParis, skipReminderAtCreation, CONSENT_BOOKING, CONSENT_CONTACT } from './rules.js';
import { verifyPassword, makeSession, checkSession, limiter } from './auth.js';
import { bookingMails, contactMail, sendMail as brevoSend } from './mail.js';
import { isServable, rewritePath, PUBLIC_ROOT } from './static.js';

const HOLD_TTL_MS = 10 * 60e3;
const MAX_HOLDS_PER_IP = 5;
const SESSION_TTL_MS = 12 * 3600e3;
const MAX_RANGE_DAYS = 200;
const LOCK = 42; // one advisory lock serialises every hold and booking write (single practitioner, low traffic)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const validDate = (d) => typeof d === 'string' && DATE_RE.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().startsWith(d);
const parseSlot = (date, time) => (validDate(date) && typeof time === 'string' && TIME_RE.test(time) ? parisToUtc(date, time) : null);
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const iso = (d) => new Date(d).toISOString();

export function createApp({ sql, config, now, sendMail = brevoSend }) {
  const app = new Hono();
  const loginLimit = limiter(5, 15 * 60e3);
  const contactLimit = limiter(5, 3600e3);
  const ipOf = (c) => c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'local';
  const json = async (c) => { const b = await c.req.json().catch(() => null); return b && typeof b === 'object' ? b : {}; };

  // ---- availability state ----
  async function loadState(q, from, to, excludeToken) {
    const t = now();
    const lo = new Date(Date.parse(`${from}T00:00:00Z`) - 2 * 86400e3);
    const hi = new Date(Date.parse(`${to}T00:00:00Z`) + 3 * 86400e3);
    const [extras, blocks, bookings, holds] = await Promise.all([
      q`select start_at from extra_slots where start_at between ${lo} and ${hi}`,
      q`select start_at from blocks where start_at between ${lo} and ${hi}`,
      q`select start_at, end_at from bookings where end_at > ${lo} and start_at < ${hi}`,
      q`select start_at, end_at from holds where expires_at > ${t} and token <> ${excludeToken ?? ''} and end_at > ${lo} and start_at < ${hi}`,
    ]);
    return {
      extras: extras.map((r) => r.start_at),
      blocked: blocks.map((r) => r.start_at),
      busy: [...bookings, ...holds].map((r) => ({ start: r.start_at, end: r.end_at })),
    };
  }

  async function isBookable(q, { service, date, time, token }) {
    const st = await loadState(q, date, date, token);
    return !!bookableSlots({ from: date, to: date, minutes: SERVICES[service].minutes, now: now(), ...st })[date]?.includes(time);
  }

  // ---- routes: public ----
  app.get('/healthz', async (c) => {
    await sql`select 1`;
    return c.json({ ok: true });
  });

  app.get('/api/availability', async (c) => {
    const { service, from, to } = c.req.query();
    if (!SERVICES[service] || !validDate(from) || !validDate(to) || to < from || (Date.parse(to) - Date.parse(from)) / 86400e3 > MAX_RANGE_DAYS) {
      return c.json({ error: 'invalid_query' }, 422);
    }
    const st = await loadState(sql, from, to, c.req.header('x-hold-token'));
    return c.json({ days: bookableSlots({ from, to, minutes: SERVICES[service].minutes, now: now(), ...st }) });
  });

  app.post('/api/holds', async (c) => {
    const b = await json(c);
    const start = parseSlot(b.date, b.time);
    if (typeof b.token !== 'string' || b.token.length < 8 || b.token.length > 100 || !SERVICES[b.service] || !start) return c.json({ error: 'invalid_request' }, 422);
    const ip = ipOf(c);
    const out = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${LOCK})`;
      const t = now();
      await tx`delete from holds where expires_at <= ${t}`;
      const [own] = await tx`select * from holds where token = ${b.token}`;
      if (!(await isBookable(tx, { service: b.service, date: b.date, time: b.time, token: b.token }))) return { status: 409, body: { error: 'slot_unavailable' } };
      if (own && +own.start_at === +start && own.service === b.service) return { status: 200, body: { expiresAt: iso(own.expires_at) } };
      const [{ n }] = await tx`select count(*)::int n from holds where ip = ${ip} and token <> ${b.token}`;
      if (n >= MAX_HOLDS_PER_IP) return { status: 429, body: { error: 'too_many_holds' } };
      const expiresAt = new Date(+t + HOLD_TTL_MS);
      const end = new Date(+start + SERVICES[b.service].minutes * 60e3);
      await tx`insert into holds (token, service, start_at, end_at, ip, expires_at) values (${b.token}, ${b.service}, ${start}, ${end}, ${ip}, ${expiresAt})
        on conflict (token) do update set service = excluded.service, start_at = excluded.start_at, end_at = excluded.end_at, ip = excluded.ip, expires_at = excluded.expires_at`;
      return { status: 200, body: { expiresAt: iso(expiresAt) } };
    });
    return c.json(out.body, out.status);
  });

  const release = async (c) => { await sql`delete from holds where token = ${c.req.param('token')}`; return c.body(null, 204); };
  app.delete('/api/holds/:token', release);
  app.post('/api/holds/:token', release); // navigator.sendBeacon can only POST

  app.post('/api/bookings', async (c) => {
    const b = await json(c);
    const errors = {};
    const p = { prenom: str(b.prenom, 100), email: str(b.email, 200), tel: str(b.tel, 40), ville: str(b.ville, 100), message: str(b.message, 2000) };
    if (!p.prenom) errors.prenom = 'Merci d\'indiquer votre prénom.';
    if (!EMAIL_RE.test(p.email)) errors.email = 'Merci d\'indiquer une adresse e-mail valide.';
    if (!p.tel) errors.tel = 'Merci d\'indiquer votre numéro de téléphone.';
    if (!p.ville) errors.ville = 'Merci d\'indiquer votre ville.';
    if (b.consent !== true) errors.consent = 'Merci d\'accepter le traitement de vos informations.';
    if (b.website) errors.website = 'Requête refusée.';
    if (!SERVICES[b.service]) errors.service = 'Séance inconnue.';
    const start = parseSlot(b.date, b.time);
    if (!start) errors.slot = 'Créneau invalide.';
    if (typeof b.token !== 'string' || b.token.length < 8 || b.token.length > 100) errors.token = 'Session invalide.';
    const key = str(b.idempotencyKey, 100);
    if (key.length < 8) errors.idempotencyKey = 'Clé invalide.';
    if (Object.keys(errors).length) return c.json({ errors }, 422);

    const t = now();
    const end = new Date(+start + SERVICES[b.service].minutes * 60e3);
    let row;
    try {
      row = await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(${LOCK})`;
        const [again] = await tx`select * from bookings where idempotency_key = ${key}`;
        if (again) return { ...again, replay: true };
        await tx`delete from holds where expires_at <= ${t}`;
        if (!(await isBookable(tx, { service: b.service, date: b.date, time: b.time, token: b.token }))) return null;
        const [ins] = await tx`insert into bookings (service, start_at, end_at, prenom, email, tel, ville, message, consent_text, consent_at, idempotency_key, reminder_skipped, created_at)
          values (${b.service}, ${start}, ${end}, ${p.prenom}, ${p.email}, ${p.tel}, ${p.ville}, ${p.message}, ${CONSENT_BOOKING}, ${t}, ${key}, ${skipReminderAtCreation(start, t)}, ${t}) returning *`;
        await tx`delete from holds where token = ${b.token}`;
        return ins;
      });
    } catch (e) {
      if (e.code === '23505') return c.json({ error: 'slot_taken' }, 409); // unique(start_at): last line of defence
      throw e;
    }
    if (!row) return c.json({ error: 'slot_taken' }, 409);
    if (!row.replay) {
      const results = await Promise.allSettled(bookingMails({ ...p, service: b.service, start, end }, config).map((m) => sendMail(config, m)));
      const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason?.message ?? 'mail error');
      if (failed.length) await sql`update bookings set mail_error = ${failed.join('; ').slice(0, 500)} where id = ${row.id}`;
    }
    return c.json({ id: row.id, service: row.service, start: iso(row.start_at), end: iso(row.end_at) }, 201);
  });

  app.post('/api/contact', async (c) => {
    const b = await json(c);
    if (b.website) return c.body(null, 204); // honeypot: pretend it worked
    const m = { prenom: str(b.prenom, 100), email: str(b.email, 200), tel: str(b.tel, 40), message: str(b.message, 5000) };
    const errors = {};
    if (!m.prenom) errors.prenom = 'Merci d\'indiquer votre prénom.';
    if (!EMAIL_RE.test(m.email)) errors.email = 'Merci d\'indiquer une adresse e-mail valide.';
    if (!m.message) errors.message = 'Merci d\'écrire votre message.';
    if (b.consent !== true) errors.consent = 'Merci d\'accepter le traitement de vos informations.';
    if (Object.keys(errors).length) return c.json({ errors }, 422);
    if (!contactLimit(ipOf(c), now())) return c.json({ error: 'rate_limited' }, 429);
    const t = now();
    const [row] = await sql`insert into contact_messages (prenom, email, tel, message, consent_text, consent_at, created_at)
      values (${m.prenom}, ${m.email}, ${m.tel}, ${m.message}, ${CONSENT_CONTACT}, ${t}, ${t}) returning id`;
    try { await sendMail(config, contactMail(m, config)); } catch (e) {
      await sql`update contact_messages set mail_error = ${String(e.message).slice(0, 500)} where id = ${row.id}`;
    }
    return c.body(null, 204);
  });

  // ---- routes: admin ----
  app.post('/api/admin/login', async (c) => {
    if (!loginLimit(ipOf(c), now())) return c.json({ error: 'rate_limited' }, 429);
    const b = await json(c);
    if (typeof b.password !== 'string' || !verifyPassword(b.password, config.adminPasswordHash)) return c.json({ error: 'invalid_credentials' }, 401);
    setCookie(c, 'session', makeSession(config.sessionSecret, now(), SESSION_TTL_MS), {
      httpOnly: true, sameSite: 'Lax', secure: config.production, path: '/', maxAge: SESSION_TTL_MS / 1000,
    });
    return c.body(null, 204);
  });

  app.use('/api/admin/*', async (c, next) => {
    if (c.req.path === '/api/admin/login') return next();
    if (!checkSession(config.sessionSecret, getCookie(c, 'session'), now())) return c.json({ error: 'unauthorized' }, 401);
    return next();
  });

  app.post('/api/admin/logout', (c) => { deleteCookie(c, 'session', { path: '/' }); return c.body(null, 204); });

  app.get('/api/admin/bookings', async (c) => {
    const rows = await sql`select * from bookings where start_at >= ${now()} order by start_at`;
    return c.json({
      bookings: rows.map((r) => ({
        id: r.id, service: r.service, start: iso(r.start_at), end: iso(r.end_at), prenom: r.prenom, email: r.email, tel: r.tel,
        ville: r.ville, message: r.message, mailError: !!(r.mail_error || r.reminder_error), reminderSent: !!r.reminder_sent_at,
      })),
    });
  });

  app.get('/api/admin/week', async (c) => {
    const from = c.req.query('start');
    if (!validDate(from)) return c.json({ error: 'invalid_query' }, 422);
    const to = new Date(Date.parse(`${from}T12:00:00Z`) + 6 * 86400e3).toISOString().slice(0, 10);
    const st = await loadState(sql, from, to);
    const bookings = await sql`select id, prenom, service, start_at, end_at from bookings where end_at > ${new Date(Date.parse(`${from}T00:00:00Z`) - 86400e3)} and start_at < ${new Date(Date.parse(`${to}T00:00:00Z`) + 2 * 86400e3)}`;
    const holds = await sql`select start_at, end_at from holds where expires_at > ${now()}`;
    const extraSet = new Set(st.extras.map(Number));
    const cand = candidateSlots({ from, to, extras: st.extras });
    for (const b of bookings) { const p = toParis(+b.start_at); if (p.date >= from && p.date <= to) cand.set(+b.start_at, p); }
    const within = (list, ms) => list.find((x) => +x.start_at <= ms && ms < +x.end_at);
    const blockedSet = new Set(st.blocked.map(Number));
    const slots = [...cand].sort((a, b) => a[0] - b[0]).map(([ms, { date, time }]) => {
      const booking = within(bookings, ms);
      const status = booking ? 'booked' : blockedSet.has(ms) ? 'blocked' : within(holds, ms) ? 'held' : 'free';
      return { date, time, status, extra: extraSet.has(ms), ...(booking ? { booking: { id: booking.id, prenom: booking.prenom, service: booking.service } } : {}) };
    });
    return c.json({ start: from, end: to, slots });
  });

  const slotOf = async (c) => { const b = await json(c); return parseSlot(b.date, b.time); };
  app.post('/api/admin/slots', async (c) => {
    const s = await slotOf(c);
    if (!s) return c.json({ error: 'invalid_slot' }, 422);
    await sql`insert into extra_slots (start_at) values (${s}) on conflict do nothing`;
    return c.body(null, 204);
  });
  app.delete('/api/admin/slots', async (c) => {
    const s = await slotOf(c);
    if (!s) return c.json({ error: 'invalid_slot' }, 422);
    const [booked] = await sql`select 1 from bookings where start_at = ${s}`;
    if (booked) return c.json({ error: 'slot_booked' }, 409);
    const gone = await sql`delete from extra_slots where start_at = ${s} returning 1`;
    return gone.length ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });
  app.post('/api/admin/blocks', async (c) => {
    const s = await slotOf(c);
    if (!s) return c.json({ error: 'invalid_slot' }, 422);
    await sql`insert into blocks (start_at) values (${s}) on conflict do nothing`;
    return c.body(null, 204);
  });
  app.delete('/api/admin/blocks', async (c) => {
    const s = await slotOf(c);
    if (!s) return c.json({ error: 'invalid_slot' }, 422);
    await sql`delete from blocks where start_at = ${s}`;
    return c.body(null, 204);
  });
  app.delete('/api/admin/bookings/:id', async (c) => {
    const id = c.req.param('id');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: 'not_found' }, 404);
    const gone = await sql`delete from bookings where id = ${id} returning 1`; // no mail to the client, by design
    return gone.length ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });

  // ---- static site (public/ only, clean URLs) ----
  app.use('*', async (c, next) => (isServable(c.req.path) ? next() : c.notFound()));
  app.use('*', serveStatic({ root: `./${path.relative(process.cwd(), path.join(REPO_ROOT, PUBLIC_ROOT))}`, rewriteRequestPath: rewritePath }));

  app.onError((err, c) => {
    console.error('request failed:', err.message);
    return c.json({ error: 'server_error' }, 500);
  });
  return app;
}
