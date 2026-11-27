import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, sql } from './helpers.js';
import { bookingMails, reminderMail, contactMail, esc } from '../src/mail.js';
import { parisToUtc } from '../src/rules.js';

const config = { mailFromEmail: 'contact@example.test', mailFromName: 'Marie Mauny', marieEmail: 'marie@example.test', publicBaseUrl: 'https://site.example.test' };
const start = parisToUtc('2027-03-05', '09:30');
const booking = {
  service: 'femme', start, end: new Date(+start + 90 * 60e3),
  prenom: '<script>alert(1)</script>', email: 'camille@example.test', tel: '06 12 34 56 78', ville: 'La "Bruffière" & co', message: '<img src=x onerror=alert(1)>',
};
const ADDRESS = '1 Rue Jacqueline Auriol, 85530 La Bruffière';

test('esc escapes the five HTML characters', () => {
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('booking mails: Marie notification and client confirmation, French, Reply-To crossed', () => {
  const [marie, client] = bookingMails(booking, config);
  assert.deepEqual(marie.to, [{ email: 'marie@example.test' }]);
  assert.deepEqual(marie.replyTo, { email: 'camille@example.test' });
  assert.match(marie.subject, /^Nouveau rendez-vous : .*vendredi 5 mars à 9h30$/);
  assert.match(marie.html, /Séance pour les femmes, 75 €/);
  assert.match(marie.html, /9h30 à 11h00/);
  assert.deepEqual(client.to, [{ email: 'camille@example.test' }]);
  assert.deepEqual(client.replyTo, { email: 'marie@example.test' });
  assert.equal(client.subject, 'Votre rendez-vous est confirmé : vendredi 5 mars à 9h30');
  assert.match(client.html, new RegExp(ADDRESS));
  assert.match(client.html, /chèque ou en espèces/);
  assert.match(client.html, /vendredi 5 mars 2027/);
  assert.match(client.html, /https:\/\/site\.example\.test\/logo\.png/);
});

test('mails use the site palette, inline styles, no scripts', () => {
  const [, client] = bookingMails(booking, config);
  for (const c of ['#F7E4DE', '#FFF8F5', '#AA4020', '#452C1E']) assert.ok(client.html.includes(c), c);
  assert.ok(!/<style|border-left/i.test(client.html));
});

test('reminder mail: address, cheque or cash, price', () => {
  const m = reminderMail(booking, config);
  assert.deepEqual(m.to, [{ email: 'camille@example.test' }]);
  assert.match(m.subject, /^Rappel : votre rendez-vous vendredi à 9h30$/);
  assert.match(m.html, new RegExp(ADDRESS));
  assert.match(m.html, /chèque ou espèces/);
  assert.match(m.html, /75 €/);
});

test('contact mail goes to Marie with Reply-To = visitor', () => {
  const m = contactMail({ prenom: 'Léa', email: 'lea@example.test', tel: '', message: 'Bonjour\nMarie' }, config);
  assert.deepEqual(m.to, [{ email: 'marie@example.test' }]);
  assert.deepEqual(m.replyTo, { email: 'lea@example.test' });
  assert.match(m.subject, /Léa/);
  assert.match(m.html, /Bonjour<br>Marie/);
});

test('every user-supplied field is HTML-escaped in every mail', () => {
  const evil = { ...booking, ville: '<b>v</b>', tel: '<i>t</i>' };
  const all = [...bookingMails(evil, config), reminderMail(evil, config), contactMail({ prenom: '<script>x</script>', email: 'a@b.test', tel: '<u>', message: '<script>y</script>' }, config)];
  for (const m of all) {
    assert.ok(!/<script/i.test(m.html), m.subject);
    assert.ok(!/<img src=x|<b>v|<i>t|<u>/.test(m.html), m.subject);
  }
  assert.match(all[0].html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('subjects cannot carry line breaks', () => {
  const [marie] = bookingMails({ ...booking, prenom: 'A\r\nBcc: x@y.test' }, config);
  assert.ok(!/[\r\n]/.test(marie.subject));
});

let t;
beforeEach(async () => { t = await setup(); });
afterEach(() => t.close());
after(() => sql.end());

test('Brevo call: POST /smtp/email with api-key header and the documented body', async () => {
  await t.book('token-visitor-aaaa', '2027-03-05', '09:30', { prenom: 'Camille' });
  assert.equal(t.brevo.calls.length, 2);
  const [first, second] = t.brevo.calls;
  assert.equal(first.method, 'POST');
  assert.equal(first.url, '/smtp/email');
  assert.equal(first.headers['api-key'], 'test-brevo-key');
  assert.deepEqual(first.body.sender, { name: 'Marie Mauny', email: 'contact@example.test' });
  assert.deepEqual(first.body.to, [{ email: 'marie@example.test' }]);
  assert.deepEqual(first.body.replyTo, { email: 'camille@example.test' });
  assert.match(first.body.htmlContent, /Nouveau/);
  assert.deepEqual(second.body.to, [{ email: 'camille@example.test' }]);
  assert.deepEqual(second.body.replyTo, { email: 'marie@example.test' });
  assert.match(second.body.subject, /confirmé/);
});

test('one failing mail does not stop the other, both are attempted', async () => {
  t.brevo.status = 400;
  const r = await t.book('token-visitor-aaaa', '2027-03-05', '09:30');
  assert.equal(r.status, 201);
  assert.equal(t.brevo.calls.length, 2);
});

test('unreachable Brevo: booking still succeeds with mail_error', async () => {
  await t.brevo.close();
  const r = await t.book('token-visitor-aaaa', '2027-03-05', '09:30');
  assert.equal(r.status, 201);
  assert.ok((await sql`select mail_error from bookings`)[0].mail_error);
});
