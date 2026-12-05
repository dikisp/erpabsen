/* eslint-disable */
// Klik semua tombol di tiap halaman (membuka modal/drawer, kirim form kosong) dan tangkap error runtime.
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import App from '../src/App';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(window as any).confirm = () => false;
(window as any).prompt = () => null;
const errors: string[] = [];
console.error = (...a: any[]) => { errors.push(a.map(String).join(' ').slice(0, 400)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 120) => { await act(async () => { await sleep(ms); }); };
const roles = (process.env.ROLES ?? 'demo-owner,demo-hr,demo-fin,demo-head,demo-emp').split(',');
const routes = ['/', '/employees', '/attendance', '/corrections', '/leave', '/overtime', '/payroll', '/slips', '/reports', '/devices', '/schedules', '/settings', '/audit'];
let bad = 0, clicks = 0;

for (const role of roles) {
  localStorage.setItem('hmp_demo_user', role);
  document.body.innerHTML = '<div id="root"></div><div id="print-root"></div>';
  const root = createRoot(document.getElementById('root')!);
  window.location.hash = '#/';
  await act(async () => { root.render(<App />); });
  await settle(700);
  for (const r of routes) {
    await act(async () => { window.location.hash = '#' + r; window.dispatchEvent(new (window as any).HashChangeEvent('hashchange')); });
    await settle(250);
    if ((document.querySelector('main')?.textContent ?? '').includes('Akses ditolak')) continue;
    errors.length = 0;
    const count = () => document.querySelectorAll('main button, main [role="tab"]').length;
    const n = count();
    for (let i = 0; i < Math.min(n, 60); i++) {
      const btns = Array.from(document.querySelectorAll('main button')) as HTMLButtonElement[];
      const b = btns[i];
      if (!b || b.disabled) continue;
      try {
        await act(async () => { b.click(); });
        await settle(60);
        clicks++;
        // isi & kirim form kosong di modal (jalur validasi): klik tombol terakhir di footer modal
        const modal = document.querySelector('[role="dialog"]');
        if (modal) {
          const footerBtns = Array.from(modal.querySelectorAll('button')).filter((x) => !x.getAttribute('aria-label')) as HTMLButtonElement[];
          const primary = footerBtns[footerBtns.length - 1];
          if (primary && !primary.disabled && !/Batal|Tutup/.test(primary.textContent ?? '')) { await act(async () => { primary.click(); }); await settle(80); clicks++; }
        }
        await act(async () => { window.dispatchEvent(new (window as any).KeyboardEvent('keydown', { key: 'Escape' })); });
        await settle(30);
      } catch (e) { errors.push('EXC ' + (e as Error).message); }
    }
    const crashed = errors.filter((e) => !/act\(|not wrapped|ReactDOMTestUtils|Not implemented|navigation/.test(e));
    if (crashed.length) bad++;
    console.log(`${crashed.length ? 'ERR ' : 'ok  '} ${role.padEnd(11)} ${r.padEnd(13)} ${n} tombol${crashed.length ? '\n     ' + [...new Set(crashed)].slice(0, 4).join('\n     ') : ''}`);
  }
  await act(async () => { root.unmount(); });
}
console.log(bad ? `\n${bad} halaman bermasalah (${clicks} klik)` : `\nSemua interaksi aman (${clicks} klik)`);
process.exit(bad ? 1 : 0);
