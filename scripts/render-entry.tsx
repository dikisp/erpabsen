/* eslint-disable */
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import App from '../src/App';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const errors: string[] = [];
const origErr = console.error;
console.error = (...a: any[]) => { errors.push(a.map(String).join(' ').slice(0, 300)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 250) => { for (let i = 0; i < 4; i++) { await act(async () => { await sleep(ms / 4); }); } };

const roles = ['demo-owner', 'demo-hr', 'demo-fin', 'demo-head', 'demo-emp'];
const routes = ['/', '/employees', '/attendance', '/corrections', '/leave', '/overtime', '/payroll', '/slips', '/reports', '/devices', '/schedules', '/settings', '/audit'];
let bad = 0;

for (const role of roles) {
  localStorage.setItem('hmp_demo_user', role);
  document.body.innerHTML = '<div id="root"></div><div id="print-root"></div>';
  const root = createRoot(document.getElementById('root')!);
  (window as any).location.hash = '#/';
  await act(async () => { root.render(<App />); });
  await settle(600);
  for (const r of routes) {
    errors.length = 0;
    await act(async () => { window.location.hash = '#' + r; window.dispatchEvent(new (window as any).HashChangeEvent('hashchange')); });
    await settle(350);
    const text = document.getElementById('root')!.textContent ?? '';
    const forbidden = text.includes('Akses ditolak');
    const h1 = document.querySelector('h1')?.textContent ?? '(tanpa h1)';
    const missing = h1 === '(tanpa h1)' && !forbidden; if (missing) bad++;
    const crashed = errors.filter((e) => !/act\(|not wrapped|ReactDOMTestUtils/.test(e));
    if (crashed.length) bad++;
    console.log(`${crashed.length || missing ? 'ERR ' : 'ok  '} ${role.padEnd(11)} ${r.padEnd(13)} ${forbidden ? '[akses ditolak]' : h1.slice(0, 40)} ${crashed.length ? '\n     ' + crashed.join('\n     ') : ''}`);
  }
  await act(async () => { root.unmount(); });
}
console.log(bad ? `\n${bad} halaman bermasalah` : '\nSemua halaman ter-render tanpa error');
process.exit(bad ? 1 : 0);
