// Vercel build: the website as static files, the server as one function (Build Output API).
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const out = '../.vercel/output';
const fn = out + '/functions/api.func';
rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });
cpSync('dist', out + '/static', { recursive: true });
await build({
  entryPoints: ['../server/vercel/entry.ts'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: fn + '/index.mjs',
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2));
json(fn + '/.vc-config.json', {
  runtime: 'nodejs24.x',
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  supportsResponseStreaming: true,
  maxDuration: 60,
  regions: ['bom1'],
});
json(out + '/config.json', {
  version: 3,
  routes: [
    { src: '/api/.*', dest: '/api' },
    { handle: 'filesystem' },
    { src: '/[^.]*', dest: '/index.html' },
  ],
});
