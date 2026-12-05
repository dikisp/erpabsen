// Uji render semua halaman untuk setiap peran memakai jsdom. node scripts/render.mjs
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'node_modules/.cache/' + (process.argv[2] ?? 'render-entry.tsx').replace(/\.tsx$/, '') + '.mjs');
const env = Object.fromEntries(['API_KEY', 'PROJECT_ID', 'APP_ID', 'AUTH_DOMAIN', 'STORAGE_BUCKET', 'MESSAGING_SENDER_ID'].map((k) => [`import.meta.env.VITE_FIREBASE_${k}`, 'undefined']));
await build({
  entryPoints: [path.join(root, 'scripts', process.argv[2] ?? 'render-entry.tsx')], outfile: out, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic',
  alias: { '@': path.join(root, 'src') }, loader: { '.css': 'empty' }, logLevel: 'error',
  define: { ...env, 'import.meta.env.VITE_HR_USE_FUNCTIONS': 'undefined', 'import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION': 'undefined', 'process.env.NODE_ENV': '"development"' },
  external: ['jsdom'], banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><div id="print-root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
const g = globalThis;
for (const k of ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Node', 'location', 'HashChangeEvent', 'FileReader', 'Image', 'Event', 'MutationObserver', 'getComputedStyle']) {
  try { Object.defineProperty(g, k, { value: dom.window[k], configurable: true, writable: true }); } catch {}
}
g.window.scrollTo = () => {};
g.window.alert = () => {};
g.requestAnimationFrame = (f) => setTimeout(f, 0);
await import(out);
