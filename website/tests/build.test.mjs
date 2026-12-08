import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';

test('production build contains only public assets and resolves local references', async () => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, SITE_URL: 'https://production.example', VERCEL_ENV: 'production', DATABASE_URL: 'secret-must-not-leak' } });
  const files = await readdir('dist', { recursive: true });
  for (const file of files) {
    assert.ok(!/node_modules|server\/|api\/|db\/|\.env|schema\.sql|package\.json|tests\//.test(file), file);
    if (!/\.(html|css|js|xml|txt|webmanifest)$/.test(file)) continue;
    const text = await readFile(`dist/${file}`, 'utf8');
    assert.ok(!/localhost|127\.0\.0\.1|secret-must-not-leak|https:\/\/xmaps.navigators.app/.test(text), file);
    if (file.endsWith('.html')) {
      assert.match(text, /rel="canonical" href="https:\/\/production.example\//);
      assert.match(text, /name="twitter:card"/);
      assert.match(text, /property="og:url"/);
    }
    for (const match of text.matchAll(/(?:src|href)=["']([^"']+)["']|url\(["']?([^)'"\s]+)["']?\)/g)) {
      const path = (match[1] || match[2]).split('#')[0].split('?')[0];
      if (!path || /^(?:https?:|data:|mailto:)/.test(path)) continue;
      await access(resolve(dirname(`dist/${file}`), path));
    }
  }
  assert.equal(await readFile('dist/styles.css', 'utf8'), await readFile('styles.css', 'utf8'));
  assert.equal(await readFile('dist/app.js', 'utf8'), await readFile('app.js', 'utf8'));
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, SITE_URL: 'https://production.example', VERCEL_ENV: 'preview' } });
  assert.match(await readFile('dist/index.html', 'utf8'), /noindex, nofollow/);
  assert.match(await readFile('dist/robots.txt', 'utf8'), /Disallow: \//);
  assert.throws(() => execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, SITE_URL: 'http://localhost:3000' }, stdio: 'pipe' }));
});
