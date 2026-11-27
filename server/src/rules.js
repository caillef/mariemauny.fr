// Pure booking rules. No I/O, no clock: callers pass `now`.
// Recurring slots are Europe/Paris wall-clock times, converted to UTC instants per concrete day.

export const SERVICES = {
  femme: { id: 'femme', name: 'Séance pour les femmes', minutes: 90, price: 75 },
  maman: { id: 'maman', name: 'Séance jeune maman', minutes: 90, price: 75 },
  enfant: { id: 'enfant', name: 'Séance pour les enfants', minutes: 60, price: 50 },
  bebe: { id: 'bebe', name: 'Atelier massage bébé', minutes: 60, price: 60 },
};

const RECURRING = { 5: ['09:30', '14:30', '17:30'], 6: ['09:30', '14:30', '17:30'] }; // Friday, Saturday
export const MIN_NOTICE_MS = 48 * 3600e3;
export const MAX_MONTHS = 6;

const PARIS = 'Europe/Paris';
const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: PARIS, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function parisParts(ms) {
  const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, wall: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) };
}

export function toParis(ms) {
  const { date, time } = parisParts(ms);
  return { date, time };
}

const offsetMs = (ms) => { const s = Math.floor(ms / 1000) * 1000; return parisParts(s).wall - s; };

/** Paris wall-clock date + time to a UTC Date, or null if that local time does not exist (spring gap). */
export function parisToUtc(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const ms = wall - offsetMs(wall - offsetMs(wall));
  const back = parisParts(ms);
  return back.date === date && back.time === time ? new Date(ms) : null;
}

export const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const dow = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

export function maxBookable(now) {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() + MAX_MONTHS);
  return d;
}

export const inWindow = (start, now) => +start >= +now + MIN_NOTICE_MS && +start <= +maxBookable(now);
export const overlaps = (aStart, aEnd, bStart, bEnd) => +aStart < +bEnd && +bStart < +aEnd;

/** Every slot start (recurring plus one-off extras) in [from, to], ignoring window, blocks and bookings. Map ms -> {date, time}. */
export function candidateSlots({ from, to, extras = [] }) {
  const cand = new Map();
  for (let date = from; date <= to; date = addDays(date, 1)) {
    for (const time of RECURRING[dow(date)] ?? []) {
      const start = parisToUtc(date, time);
      if (start) cand.set(+start, { date, time });
    }
  }
  for (const e of extras) {
    const p = toParis(+e);
    if (p.date >= from && p.date <= to) cand.set(+e, p);
  }
  return cand;
}

/**
 * Bookable slots per Paris day for a service of `minutes`.
 * extras/blocked: Date[] of slot starts. busy: [{start, end}] (bookings and other people's holds).
 */
export function bookableSlots({ from, to, minutes, now, extras = [], blocked = [], busy = [] }) {
  const blockedSet = new Set(blocked.map(Number));
  const days = {};
  for (const [ms, { date, time }] of [...candidateSlots({ from, to, extras })].sort((a, b) => a[0] - b[0])) {
    const start = new Date(ms);
    const end = new Date(ms + minutes * 60e3);
    if (!inWindow(start, now) || blockedSet.has(ms) || busy.some((b) => overlaps(start, end, b.start, b.end))) continue;
    (days[date] ??= []).push(time);
  }
  return days;
}

export const reminderDue = (b, now) =>
  !b.reminderSentAt && !b.reminderSkipped && +now >= +b.start - MIN_NOTICE_MS && +b.start > +now;

export const skipReminderAtCreation = (start, now) => +start - +now < MIN_NOTICE_MS;

export const CONSENT_BOOKING = "J'accepte que ces informations soient utilisées par Marie Mauny pour gérer mon rendez-vous. Elles ne sont ni revendues ni transmises à des tiers.";
export const CONSENT_CONTACT = "J'accepte que ces informations soient utilisées par Marie Mauny pour me recontacter. Elles ne sont ni revendues ni transmises à des tiers.";
