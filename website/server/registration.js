import { createHmac } from 'node:crypto';

export const CONSENT_TEXT = 'Launch updates and release notifications for X MAPS only. No spam.';

export function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (typeof body.email !== 'string' || /[\r\n\0]/.test(body.email)) return null;
  const email = body.email.trim().toLowerCase();
  const [local, domain, extra] = email.split('@');
  if (!local || !domain || extra !== undefined || email.length > 254 || local.length > 64) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  if (body.consent !== true || !['android', 'ios', 'both'].includes(body.platform)) return null;
  if (body.website !== undefined && (typeof body.website !== 'string' || body.website.trim())) return null;
  return { email, platform: body.platform };
}

export async function register(sql, registration, ip, secret) {
  const key = createHmac('sha256', secret).update(ip).digest('hex');
  await sql`DELETE FROM website_registration_limits WHERE window_start < now() - interval '1 day'`;
  const [limit] = await sql`
    INSERT INTO website_registration_limits (key) VALUES (${key})
    ON CONFLICT (key) DO UPDATE SET
      attempts = CASE WHEN website_registration_limits.window_start <= now() - interval '1 minute'
        THEN 1 ELSE LEAST(website_registration_limits.attempts + 1, 9) END,
      window_start = CASE WHEN website_registration_limits.window_start <= now() - interval '1 minute'
        THEN now() ELSE website_registration_limits.window_start END
    RETURNING attempts`;
  if (limit.attempts > 8) return false;
  await sql`
    INSERT INTO website_preregistrations (email, platform, consent_accepted, consent_text)
    VALUES (${registration.email}, ${registration.platform}, true, ${CONSENT_TEXT})
    ON CONFLICT (email) DO NOTHING`;
  return true;
}

export function createHandler(getSql, env = process.env) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ detail: 'Method not allowed.' });
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return res.status(415).json({ detail: 'Send JSON content.' });
    }
    if (Number(req.headers['content-length']) > 4096) {
      return res.status(413).json({ detail: 'Submission too large.' });
    }
    let body;
    try {
      const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (!raw || Buffer.byteLength(raw) > 4096) return res.status(413).json({ detail: 'Submission too large.' });
      body = JSON.parse(raw);
    } catch {
      return res.status(400).json({ detail: 'Invalid submission.' });
    }
    const registration = validate(body);
    if (!registration) return res.status(400).json({ detail: 'Enter a valid email, select a platform and accept launch updates.' });
    try {
      if (!env.DATABASE_URL || !env.RATE_LIMIT_SECRET || env.RATE_LIMIT_SECRET.length < 32) throw new Error('Missing server configuration');
      const ip = String(req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
      if (!await register(getSql(), registration, ip, env.RATE_LIMIT_SECRET)) {
        res.setHeader('Retry-After', '60');
        return res.status(429).json({ detail: 'Too many registration attempts. Please wait a minute before trying again.' });
      }
      return res.status(201).json({
        status: 'registered',
        message: "Thanks for joining the X MAPS journey. We'll let you know when it's time to explore.",
        email_notification_sent: false,
        email_delivery_note: "You're on the list. We'll email you when X MAPS is ready."
      });
    } catch {
      return res.status(503).json({ detail: 'Unable to save registration right now. Please try again.' });
    }
  };
}
