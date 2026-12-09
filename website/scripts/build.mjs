import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const url = new URL(process.env.SITE_URL || '');
if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash || /^(localhost|127\.|\[::1\])/.test(url.hostname)) {
  throw new Error('SITE_URL must be the public HTTPS origin, with no path, credentials or query.');
}
const files = ['index.html', 'privacy.html', 'terms.html', 'contact.html', 'analytics.js', 'app.js', 'styles.css',
  'robots.txt', 'sitemap.xml', 'site.webmanifest', 'favicon.ico', 'favicon-16x16.png',
  'favicon-32x32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'og-image.png', 'og-image.webp'];
await rm('dist', { recursive: true, force: true });
await mkdir('dist');
await cp('assets', 'dist/assets', { recursive: true });
for (const file of files) {
  if (/\.(html|xml|txt)$/.test(file)) {
    let content = (await readFile(file, 'utf8')).replaceAll('https://xmaps.navigators.app', url.origin);
    if (process.env.VERCEL_ENV === 'preview') {
      if (file.endsWith('.html')) content = content.replace('</head>', '  <meta name="robots" content="noindex, nofollow">\n</head>');
      if (file === 'robots.txt') content = 'User-agent: *\nDisallow: /\n';
    }
    await writeFile(`dist/${file}`, content);
  } else await cp(file, `dist/${file}`);
}
console.log(`Built static website for ${url.origin}`);
