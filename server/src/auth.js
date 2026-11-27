import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';

// Password hash format: scrypt$<salt base64url>$<hash base64url>
export function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${scryptSync(password, salt, 32).toString('base64url')}`;
}

export function verifyPassword(password, stored) {
  const [kind, salt, hash] = String(stored ?? '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = scryptSync(String(password), Buffer.from(salt, 'base64url'), want.length);
  return timingSafeEqual(got, want);
}

const sign = (secret, value) => createHmac('sha256', secret).update(value).digest('base64url');

/** Stateless session token: "<expiry ms>.<hmac>". ponytail: logout only clears the cookie, no server-side revocation. */
export function makeSession(secret, now, ttlMs) {
  const exp = String(+now + ttlMs);
  return `${exp}.${sign(secret, exp)}`;
}

export function checkSession(secret, token, now) {
  const [exp, mac] = String(token ?? '').split('.');
  if (!exp || !mac) return false;
  const want = Buffer.from(sign(secret, exp));
  const got = Buffer.from(mac);
  return got.length === want.length && timingSafeEqual(got, want) && +exp > +now;
}

/** In-memory sliding-window limiter. ponytail: per instance, fine for one Railway service. */
export function limiter(max, windowMs) {
  const hits = new Map();
  return (key, now) => {
    const recent = (hits.get(key) ?? []).filter((t) => t > +now - windowMs);
    if (recent.length >= max) { hits.set(key, recent); return false; }
    recent.push(+now);
    hits.set(key, recent);
    return true;
  };
}
