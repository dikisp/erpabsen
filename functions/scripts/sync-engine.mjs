// Menyalin engine murni (tanpa dependensi UI/Firebase) ke functions agar perhitungan payroll
// di backend IDENTIK dengan yang dipakai UI. Jalankan otomatis oleh `npm run build`.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../src/modules/hr');
const dst = path.resolve(here, '../src/hr');
rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
for (const p of ['engine', 'types', 'constants.ts']) cpSync(path.join(src, p), path.join(dst, p), { recursive: true });
rmSync(path.join(dst, 'engine/validators.ts'), { force: true });
console.log('Engine disinkronkan ke functions/src/hr');
