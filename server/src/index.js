import { serve } from '@hono/node-server';
import { connect, migrate } from './db.js';
import { createApp } from './app.js';
import { startReminderJob } from './reminders.js';

const env = process.env;
const config = {
  brevoApiKey: env.BREVO_API_KEY,
  brevoApiUrl: env.BREVO_API_URL || 'https://api.brevo.com/v3',
  mailFromEmail: env.MAIL_FROM_EMAIL,
  mailFromName: env.MAIL_FROM_NAME || 'Marie Mauny',
  marieEmail: env.MARIE_EMAIL,
  adminPasswordHash: env.ADMIN_PASSWORD_HASH,
  sessionSecret: env.SESSION_SECRET,
  publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  production: env.NODE_ENV === 'production',
};

const missing = ['DATABASE_URL', 'BREVO_API_KEY', 'MAIL_FROM_EMAIL', 'MARIE_EMAIL', 'ADMIN_PASSWORD_HASH', 'SESSION_SECRET', 'PUBLIC_BASE_URL'].filter((k) => !env[k]);
if (missing.length) {
  console.warn(`warning: missing env vars: ${missing.join(', ')}`);
  if (config.production) process.exit(1); // fail fast: a half configured production server would only fail at the first booking or login
}

const sql = connect(env.DATABASE_URL);
await migrate(sql);
const now = () => new Date();
serve({ fetch: createApp({ sql, config, now }).fetch, port: Number(env.PORT) || 3000 }, (i) => console.log(`listening on ${i.port}`));
startReminderJob({ sql, config }, now).unref();
