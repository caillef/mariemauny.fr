import http from 'node:http';
import { connect, migrate } from '../src/db.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';

export const ADMIN_PASSWORD = 'correct-horse-battery';
const PASSWORD_HASH = hashPassword(ADMIN_PASSWORD);

export const sql = connect(process.env.DATABASE_URL ?? 'postgres://localhost/mariemauny_test');
await migrate(sql);

/** Local stand-in for the Brevo API. Records every call; set `.status` to simulate failures. */
export async function startFakeBrevo() {
  const fake = { calls: [], status: 201 };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      fake.calls.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.writeHead(fake.status, { 'content-type': 'application/json' });
      res.end(fake.status < 300 ? '{"messageId":"x"}' : '{"message":"boom"}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return fake;
}

export const NOW = '2027-03-01T10:00:00Z'; // a Monday, winter time

/** Fresh app + clean tables + controllable clock for one test. */
export async function setup() {
  await sql`truncate bookings, extra_slots, blocks, holds, contact_messages`;
  const brevo = await startFakeBrevo();
  const clock = { ms: Date.parse(NOW), set(iso) { this.ms = Date.parse(iso); }, advance(ms) { this.ms += ms; } };
  const config = {
    brevoApiKey: 'test-brevo-key', brevoApiUrl: brevo.url,
    mailFromEmail: 'contact@example.test', mailFromName: 'Marie Mauny',
    marieEmail: 'marie@example.test', adminPasswordHash: PASSWORD_HASH,
    sessionSecret: 'test-secret', publicBaseUrl: 'https://site.example.test', production: false,
  };
  const now = () => new Date(clock.ms);
  const app = createApp({ sql, config, now });
  let n = 0;
  const call = async (path, { method = 'GET', json, headers = {}, ip = '1.1.1.1', cookie } = {}) => {
    const h = { 'x-forwarded-for': ip, ...headers };
    if (json !== undefined) h['content-type'] = 'application/json';
    if (cookie) h.cookie = cookie;
    const res = await app.request(path, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : undefined });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, headers: res.headers };
  };
  const person = (over = {}) => ({
    prenom: 'Camille', email: 'camille@example.test', tel: '06 12 34 56 78', ville: 'La Bruffière',
    message: 'Bonjour', consent: true, website: '', ...over,
  });
  const book = (token, date, time, over = {}) =>
    call('/api/bookings', {
      method: 'POST',
      json: { token, idempotencyKey: `key-${token}-${++n}`, service: 'femme', date, time, ...person(), ...over },
      ip: over.ip,
    });
  const hold = (token, date, time, over = {}) =>
    call('/api/holds', { method: 'POST', json: { token, service: 'femme', date, time }, ip: over.ip ?? '1.1.1.1' });
  const avail = async (from, to, token, service = 'femme') =>
    (await call(`/api/availability?service=${service}&from=${from}&to=${to}`, { headers: token ? { 'x-hold-token': token } : {} })).body.days;
  const login = async () => {
    const r = await call('/api/admin/login', { method: 'POST', json: { password: ADMIN_PASSWORD } });
    return r.headers.get('set-cookie').split(';')[0];
  };
  return { app, call, book, hold, avail, login, person, brevo, clock, config, sql, close: () => brevo.close() };
}
