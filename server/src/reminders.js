import { MIN_NOTICE_MS } from './rules.js';
import { reminderMail, sendMail as brevoSend } from './mail.js';

/**
 * Send every reminder due at `now`. Rows are claimed with UPDATE ... RETURNING before sending, so concurrent
 * runs or instances never double send. A failed send is recorded in reminder_error and not retried.
 * Returns the number of reminders claimed.
 */
export async function sendDueReminders({ sql, config, sendMail = brevoSend }, now) {
  const rows = await sql`
    update bookings set reminder_sent_at = ${now}
    where id in (
      select id from bookings
      where reminder_sent_at is null and not reminder_skipped and start_at > ${now} and start_at <= ${new Date(+now + MIN_NOTICE_MS)}
      for update skip locked)
    returning *`;
  await Promise.all(rows.map(async (r) => {
    try {
      await sendMail(config, reminderMail({ ...r, start: r.start_at, end: r.end_at }, config));
    } catch (e) {
      await sql`update bookings set reminder_error = ${String(e.message).slice(0, 500)} where id = ${r.id}`;
    }
  }));
  return rows.length;
}

export function startReminderJob(deps, nowFn = () => new Date(), everyMs = 15 * 60e3) {
  const run = () => sendDueReminders(deps, nowFn()).catch((e) => console.error('reminder job failed:', e.message));
  run();
  return setInterval(run, everyMs);
}
