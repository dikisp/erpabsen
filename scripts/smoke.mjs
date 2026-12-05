// Uji otomatis: (1) unit engine murni, (2) service end-to-end di atas LocalDb. Jalankan: node scripts/smoke.mjs
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envKeys = ['API_KEY', 'PROJECT_ID', 'APP_ID', 'AUTH_DOMAIN', 'STORAGE_BUCKET', 'MESSAGING_SENDER_ID'];
const define = Object.fromEntries([...envKeys.map((k) => [`import.meta.env.VITE_FIREBASE_${k}`, 'undefined']), ['import.meta.env.VITE_HR_USE_FUNCTIONS', 'undefined'], ['import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION', 'undefined']]);
let failed = 0;
for (const name of ['engine-entry', 'smoke-entry']) {
  const outfile = path.join(root, `node_modules/.cache/${name}.mjs`);
  await build({
    entryPoints: [path.join(root, `scripts/${name}.ts`)], outfile, bundle: true, platform: 'node', format: 'esm',
    inject: [path.join(root, 'scripts/polyfill.js')], alias: { '@': path.join(root, 'src') }, define, logLevel: 'error',
    external: ['firebase/*', 'jspdf', 'read-excel-file/*'],
  });
  console.log(`\n===== ${name} =====`);
  failed += spawnSync('node', [outfile], { stdio: 'inherit' }).status ? 1 : 0;
}
process.exit(failed);
