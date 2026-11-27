// Brevo transactional mail: templates (French, inline-styled) and the HTTP call.
import { SERVICES } from './rules.js';

export const ADDRESS = '1 Rue Jacqueline Auriol, 85530 La Bruffière';
const C = { blush: '#F7E4DE', shell: '#FFF8F5', terracotta: '#AA4020', ink: '#452C1E', soft: '#6b4a3b', taupe: '#8a6f62' };

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const multiline = (s) => esc(s).replace(/\r?\n/g, '<br>');

const dayFmt = (opts) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', ...opts });
const fmtDay = (d, year) => dayFmt({ weekday: 'long', day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}) }).format(d);
const fmtWeekday = (d) => dayFmt({ weekday: 'long' }).format(d);
const fmtTime = (d) => { const p = dayFmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d); const v = (t) => p.find((x) => x.type === t).value; return `${v('hour').replace(/^0/, '')}h${v('minute')}`; };
const slotRange = (b) => `${fmtTime(b.start)} à ${fmtTime(b.end)}`;

const td = 'font-family:Georgia,serif;';
function layout(config, title, bodyHtml, { logo = true } = {}) {
  return `<!doctype html><html lang="fr"><body style="margin:0;padding:0;background:${C.blush};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.blush};"><tr><td align="center" style="padding:28px 14px;">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:${C.shell};border-radius:16px;"><tr><td style="${td}padding:30px;color:${C.ink};font-size:15px;line-height:1.6;">
${logo ? `<div style="text-align:center;"><img src="${esc(config.publicBaseUrl)}/logo.png" width="92" alt="" style="display:inline-block;margin-bottom:12px;"></div>` : ''}
<h2 style="margin:0 0 6px;text-align:center;font-weight:400;font-size:24px;color:${C.ink};">${title}</h2>
${bodyHtml}
</td></tr></table></td></tr></table></body></html>`;
}

const accent = (s) => `<span style="color:${C.terracotta};font-style:italic;">${s}</span>`;
const p = (html) => `<p style="margin:14px 0 0;color:${C.soft};">${html}</p>`;
const fine = (html) => `<p style="margin:18px 0 0;font-size:12px;color:${C.taupe};text-align:center;">${html}</p>`;
const sign = (s) => `<p style="margin:18px 0 0;font-size:24px;font-style:italic;color:${C.terracotta};">${s}</p>`;
const pay = (html) => `<div style="margin-top:16px;background:#ffffff;border-radius:12px;padding:12px 16px;font-size:14px;color:${C.soft};">${html}</div>`;
function box(rows) {
  const tr = rows.map(([k, v], i) => `<tr><td style="padding:10px 0;${i ? `border-top:1px solid ${C.blush};` : ''}font-size:11px;letter-spacing:2px;text-transform:uppercase;color:${C.taupe};" valign="top">${k}</td><td align="right" style="padding:10px 0;${i ? `border-top:1px solid ${C.blush};` : ''}font-size:14px;color:${C.ink};">${v}</td></tr>`).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;background:${C.blush};border-radius:12px;"><tr><td style="padding:6px 18px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${tr}</table></td></tr></table>`;
}

const sender = (c) => ({ name: c.mailFromName, email: c.mailFromEmail });

/** b: {service, start: Date, end: Date, prenom, email, tel, ville, message} */
export function bookingMails(b, config) {
  const s = SERVICES[b.service];
  const when = `${esc(fmtDay(b.start, true))}<br>${esc(slotRange(b))}`;
  const marie = {
    to: [{ email: config.marieEmail }], replyTo: { email: b.email },
    subject: `Nouveau rendez-vous : ${oneLine(b.prenom)}, ${fmtDay(b.start)} à ${fmtTime(b.start)}`,
    html: layout(config, `Nouveau ${accent('rendez-vous')}`, [
      p(`${esc(b.prenom)} vient de réserver sur le site. Le créneau est déjà bloqué dans votre agenda.`),
      box([
        ['Séance', `${esc(s.name)}, ${s.price} €`], ['Quand', when], ['Prénom', esc(b.prenom)], ['Email', esc(b.email)],
        ['Téléphone', esc(b.tel)], ['Ville', esc(b.ville)], ['Message', b.message ? multiline(b.message) : '(aucun)'],
      ]),
      fine(`Pour annuler ou déplacer : espace Marie, onglet Rendez-vous. En répondant à ce mail, vous écrivez directement à ${esc(b.prenom)}.`),
    ].join(''), { logo: false }),
  };
  const client = {
    to: [{ email: b.email }], replyTo: { email: config.marieEmail },
    subject: `Votre rendez-vous est confirmé : ${fmtDay(b.start)} à ${fmtTime(b.start)}`,
    html: layout(config, `Rendez-vous ${accent('confirmé')}`, [
      p(`Bonjour ${esc(b.prenom)}, c'est avec plaisir que je vous accueille. Voici le récapitulatif de votre rendez-vous.`),
      box([['Séance', esc(s.name)], ['Quand', when], ['Lieu', esc(ADDRESS)], ['Tarif', `${s.price} €`]]),
      pay(`<strong style="font-weight:400;color:${C.ink};">Règlement en fin de séance, par chèque ou en espèces.</strong>`),
      p('Pour déplacer ou annuler le rendez-vous, répondez simplement à ce mail. Vous recevrez un rappel 48 h avant.'),
      sign('À très vite, Marie'),
      fine('Les séances sont des soins de bien-être et de relaxation. Elles ne se substituent en aucun cas à un avis ou à un traitement médical.'),
    ].join('')),
  };
  return [marie, client];
}

export function reminderMail(b, config) {
  const s = SERVICES[b.service];
  return {
    to: [{ email: b.email }], replyTo: { email: config.marieEmail },
    subject: `Rappel : votre rendez-vous ${fmtWeekday(b.start)} à ${fmtTime(b.start)}`,
    html: layout(config, `À ${accent('bientôt')}`, [
      p(`Bonjour ${esc(b.prenom)}, un petit rappel : je vous attends dans deux jours.`),
      box([['Séance', esc(s.name)], ['Quand', `${esc(fmtDay(b.start, true))}<br>${esc(slotRange(b))}`], ['Lieu', esc(ADDRESS)]]),
      pay(`<strong style="font-weight:400;color:${C.ink};">Pensez au règlement : chèque ou espèces,</strong> en fin de séance (${s.price} €).`),
      p('Un empêchement ? Répondez à ce mail, nous trouverons un autre moment.'),
      sign('Marie'),
    ].join('')),
  };
}

export function contactMail(m, config) {
  return {
    to: [{ email: config.marieEmail }], replyTo: { email: m.email },
    subject: `Nouveau message de ${oneLine(m.prenom)}`,
    html: layout(config, `Nouveau ${accent('message')}`, [
      p(`${esc(m.prenom)} vous écrit depuis le formulaire de contact du site.`),
      box([['Prénom', esc(m.prenom)], ['Email', esc(m.email)], ['Téléphone', m.tel ? esc(m.tel) : '(non renseigné)'], ['Message', multiline(m.message)]]),
      fine(`En répondant à ce mail, vous écrivez directement à ${esc(m.prenom)}.`),
    ].join(''), { logo: false }),
  };
}

/** Send one message through Brevo. Throws on any failure; the message never contains the API key. */
export async function sendMail(config, msg) {
  const res = await fetch(`${config.brevoApiUrl}/smtp/email`, {
    method: 'POST',
    headers: { 'api-key': config.brevoApiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: sender(config), to: msg.to, replyTo: msg.replyTo, subject: msg.subject, htmlContent: msg.html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}`);
}
