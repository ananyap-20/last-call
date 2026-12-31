import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
for (const entry of ['signal', 'room']) {
  await build({
    plugins: process.platform === 'win32' ? [(await import('./local-resolution.mjs')).default] : [],
    entryPoints: [entry + '.jsx'],
    bundle: true,
    minify: true,
    outfile: entry + '.js',
    jsx: 'automatic',
    target: 'es2022',
    legalComments: 'inline',
  });
}
for (const file of [
  'signal.js',
  'room.js',
  'room.css',
  'demo.html',
  'vendor/gsap.min.js',
  'vendor/ScrollTrigger.min.js',
  'story.css',
  'art',
])
  // The PNG files are the full-size originals. The website uses the WebP copies.
  cpSync(file, 'dist/' + file, { recursive: true, filter: (path) => !path.endsWith('.png') });
cpSync('vendor/lettra/LICENSE', 'dist/lettra-license.txt');
let html = readFileSync('index.html', 'utf8');
if (process.env.SITE_URL) {
  const url = new URL(process.env.SITE_URL);
  html = html
    .replaceAll('content="art/social.jpg"', 'content="' + new URL('art/social.jpg', url).href + '"')
    .replace('</head>', '<meta property="og:url" content="' + url.href + '"></head>');
}
for (const [name, parts] of Object.entries({
  river: ['river-clean', 'boat', 'foam', 'leaf'],
  roof: ['roof-clean', 'woman', 'farboat'],
  gate: ['gate-clean', 'crew'],
})) {
  const images = parts.map(
    (n) => 'data:image/webp;base64,' + readFileSync('art/' + n + '.webp').toString('base64'),
  );
  const file = name + '.layer.js';
  writeFileSync(file, 'window.paintLayer("' + name + '",' + JSON.stringify(images) + ')');
  cpSync(file, 'dist/' + file);
}
writeFileSync('dist/index.html', html);
