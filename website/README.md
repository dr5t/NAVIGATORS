# X MAPS website deployment

The website remains plain HTML, CSS and JavaScript. Styles, fonts, imagery, staircase preloader, cursor trail and animation code are preserved. Only `website/` is a Vercel project; the Android app, Python API, navigation engine, datasets and models are not imported or bundled. The build copies an explicit public-file list into `dist/`; server code, SQL, environment files and test dependencies are never public assets.

## Exact Vercel settings

| Setting | Value |
| --- | --- |
| Root Directory | `website` |
| Framework Preset | Other |
| Node.js | 24.x |
| Install Command | `npm ci` |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Include source files outside Root Directory | Disabled |

`vercel.json` supplies build settings and security headers. Vercel automatically builds `api/v1/preregistrations.js` as a Node.js Function at `/api/v1/preregistrations`; no SPA catch-all rewrite is needed. Keep `.html` URLs for the existing legal/contact pages.

## Environment variables

Set these in Vercel Project Settings → Environment Variables before building. Do not commit values, put them in browser code, or use public environment-variable prefixes.

| Variable | Scope | Value |
| --- | --- | --- |
| `SITE_URL` | Build | Canonical production HTTPS origin, e.g. `https://xmaps.navigators.app`, without a path. Use the actual configured domain. This is public metadata. |
| `DATABASE_URL` | Function only | Neon PostgreSQL connection string copied from the Connect dialog, with `sslmode=require`. Mark Sensitive. |
| `RATE_LIMIT_SECRET` | Function only | At least 32 random characters; generate with `openssl rand -hex 32`. Mark Sensitive. |

Use separate Neon branches/databases and secrets for Preview and Production. Preview builds retain the production canonical origin but add `noindex, nofollow` and disallow crawling. Enable Vercel Deployment Protection for previews as well. `VERCEL_ENV` is provided automatically. No SMTP secret is needed: this endpoint saves registrations and does not send immediate confirmation email.

For local checks, copy `.env.example` to `.env.local` and supply real values privately. Node can load it with `node --env-file=.env.local scripts/build.mjs`. `npm run build` reads environment variables already exported by the shell or Vercel.

## Database setup

The existing database is `data/navigators.db`, a local SQLite file. Vercel's ephemeral filesystem is unsuitable for its durable storage, so the website uses a minimal Neon database. The local registration table contained zero rows when inspected; no local data was migrated or modified. If another deployed backend already has registrations, export/import those separately before switching traffic, preserving consent, status and timestamps; never reset unsubscribed records.

1. Create a Neon project near the chosen Vercel Function region (Vercel defaults to Washington, D.C.). Set an appropriate retention/restore policy for the production database.
2. In the Neon SQL Editor, run `db/schema.sql` on both the production database and the isolated preview database. It is safe to rerun.
3. Create a dedicated runtime login through Neon. Grant schema usage, `INSERT` and `SELECT (email)` on `website_preregistrations`, and `SELECT, INSERT, UPDATE, DELETE` on `website_registration_limits`. The function does not need to read registration addresses or perform DDL. For example, after creating the `xmaps_runtime` login:

   ```sql
   GRANT USAGE ON SCHEMA public TO xmaps_runtime;
   GRANT INSERT, SELECT (email) ON website_preregistrations TO xmaps_runtime;
   GRANT SELECT, INSERT, UPDATE, DELETE ON website_registration_limits TO xmaps_runtime;
   ```

4. Set `DATABASE_URL` to that login's Neon connection string. Keep owner/migration credentials out of the Vercel runtime.

The function validates email syntax, explicit consent, platform and the honeypot. Emails are trimmed and lowercased; the primary key and `ON CONFLICT DO NOTHING` prevent duplicate rows even with simultaneous requests. Repeat submissions retain the original platform and status and return the same success response. No preference-update endpoint is exposed; the website does not use one. SQL is parameterized. A database-backed eight-per-minute IP limit works across function instances; only keyed IP hashes are stored, with old buckets pruned on later valid requests. Add Vercel Firewall rules if additional bot protection is needed.

## Verification and deployment

Run from `website/`:

```sh
npm ci
npm test
SITE_URL=https://xmaps.navigators.app npm run build
```

Tests execute the actual registration SQL in embedded PostgreSQL (PGlite), including persistence after closing/reopening the database, duplicate submissions, constraints, rate-limit expiry, HTTP validation and safe failure responses. Build checks verify local asset references, unchanged CSS/JS copies, metadata, preview indexing and public-output exclusions. These tests do not establish a live Neon or deployed Vercel connection.

Only after explicit deployment authorization:

1. Push the reviewed changes and import the repository into Vercel, selecting the settings above. Do not deploy the repository root.
2. Provision the databases, apply the schema and set scoped environment variables before triggering the first build.
3. Deploy a preview using its separate database. Check the preloader, cursor trail, all buttons, mobile layout, fonts, images and legal links. Submit a test registration twice and verify one row in the preview database. Check invalid input, database failure messaging and rate limiting.
4. Add the intended production domain in Vercel, configure its DNS, set the matching production `SITE_URL`, and deploy production after approval. Verify `/sitemap.xml`, `/robots.txt`, favicons, social-image URLs and an authorized registration against the production database.

Do not use a static-only local server to test registration; it cannot execute Vercel Functions. `vercel dev` can run the function locally once the project is linked and private development variables are supplied.

References: [Vercel Node.js Functions](https://vercel.com/docs/functions/runtimes/node-js), [Vercel configuration](https://vercel.com/docs/project-configuration/vercel-json), [Neon serverless driver](https://neon.com/docs/serverless/serverless-driver).
