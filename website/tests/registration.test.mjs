import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createHandler, register, validate } from '../server/registration.js';

const good = { email: ' Explorer@Example.COM ', platform: 'android', consent: true, website: '' };
const env = { DATABASE_URL: 'server-only', RATE_LIMIT_SECRET: 'test-secret-'.repeat(4) };
const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
function adapter(db) {
  return async (strings, ...values) => {
    const query = strings.reduce((text, part, i) => text + (i ? `$${i}` : '') + part, '');
    return (await db.query(query, values)).rows;
  };
}
function response() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.code = n; return this; }, json(value) { this.body = value; return this; } };
}
const request = (body = good) => ({ method: 'POST', headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': '192.0.2.1' }, body });

test('email normalization, consent, platform and honeypot validation', () => {
  assert.deepEqual(validate(good), { email: 'explorer@example.com', platform: 'android' });
  for (const email of ['invalid', '.a@example.com', 'a.@example.com', 'a..b@example.com', 'a@-example.com', 'a@example-.com', 'a@exam_ple.com', 'a@example..com', 'a@example.com\r\n', 'a'.repeat(65)+'@example.com', "x@example.com'; DROP TABLE website_preregistrations; --"]) {
    assert.equal(validate({ ...good, email }), null, email);
  }
  for (const patch of [{ consent: false }, { consent: 'true' }, { consent: undefined }, { platform: 'windows' }, { website: 'spam' }, { email: 42 }]) assert.equal(validate({ ...good, ...patch }), null);
});

test('SQL persists across restart, rejects concurrent duplicates and retains consent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xmaps-db-'));
  let db = new PGlite(dir);
  try {
    await db.exec(schema);
    await db.exec(schema);
    const sql = adapter(db);
    await register(sql, validate(good), '192.0.2.1', env.RATE_LIMIT_SECRET);
    await Promise.all(Array.from({ length: 5 }, (_, i) => register(sql, validate({ ...good, email: 'explorer@example.com', platform: 'ios' }), `192.0.2.${i+2}`, env.RATE_LIMIT_SECRET)));
    await db.close();
    db = new PGlite(dir);
    const { rows } = await db.query('SELECT * FROM website_preregistrations');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].email, 'explorer@example.com');
    assert.equal(rows[0].platform, 'android');
    assert.equal(rows[0].consent_accepted, true);
    assert.ok(rows[0].created_at);
    await assert.rejects(db.query("INSERT INTO website_preregistrations (email,platform,consent_accepted,consent_text) VALUES ('BAD@EXAMPLE.COM','both',true,'test')"));
  } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
});

test('handler contracts, persistent rate limiting and expiry', async () => {
  const db = new PGlite();
  try {
    await db.exec(schema);
    await db.exec(`CREATE ROLE xmaps_runtime;
      GRANT USAGE ON SCHEMA public TO xmaps_runtime;
      GRANT INSERT, SELECT (email) ON website_preregistrations TO xmaps_runtime;
      GRANT SELECT, INSERT, UPDATE, DELETE ON website_registration_limits TO xmaps_runtime;
      SET ROLE xmaps_runtime`);
    const handler = createHandler(() => adapter(db), env);
    for (let i = 0; i < 8; i++) {
      const res = response(); await handler(request(), res);
      assert.equal(res.code, 201);
      assert.equal(res.headers['Cache-Control'], 'no-store');
      assert.equal(res.body.status, 'registered');
    }
    const limited = response(); await createHandler(() => adapter(db), env)(request(), limited);
    assert.equal(limited.code, 429); assert.equal(limited.headers['Retry-After'], '60');
    await db.exec("RESET ROLE");
    await db.exec("UPDATE website_registration_limits SET window_start = now() - interval '2 minutes'");
    const reset = response(); await handler(request(), reset); assert.equal(reset.code, 201);
    assert.equal((await db.query('SELECT count(*) FROM website_preregistrations')).rows[0].count, 1);
  } finally { await db.close(); }
});

test('malformed requests and outages never report success or expose secrets', async () => {
  const handler = createHandler(() => { throw new Error('secret connection string'); }, env);
  for (const [req, code] of [
    [{ ...request(), method: 'GET' }, 405],
    [{ ...request(), headers: { 'content-type': 'text/plain' } }, 415],
    [request('{'), 400], [request({ ...good, consent: false }), 400],
    [request('a'.repeat(4097)), 413], [request(), 503]
  ]) {
    const res = response(); await handler(req, res); assert.equal(res.code, code);
    assert.ok(!JSON.stringify(res.body).includes('secret'));
  }
  const res = response(); await createHandler(() => { throw new Error('should not connect'); }, {})(request(), res);
  assert.equal(res.code, 503);
});
