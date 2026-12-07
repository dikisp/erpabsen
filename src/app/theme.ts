import { useCallback, useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'homypack_theme';
const listeners = new Set<() => void>();

let currentTheme: Theme = readInitialTheme();

function readInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Abaikan jika storage diblokir
  }
  return 'light';
}

export function applyTheme(next: Theme, suppressTransition = false) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  let styleEl: HTMLStyleElement | null = null;
  if (suppressTransition) {
    styleEl = document.createElement('style');
    styleEl.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
    document.head.appendChild(styleEl);
  }
  root.classList.toggle('dark', next === 'dark');
  root.style.colorScheme = next;
  if (suppressTransition && styleEl) {
    void window.getComputedStyle(root).opacity;
    requestAnimationFrame(() => styleEl?.remove());
  }
}

export function initTheme() {
  currentTheme = readInitialTheme();
  applyTheme(currentTheme, false);
}

export function setTheme(next: Theme) {
  currentTheme = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Abaikan jika storage diblokir
  }
  applyTheme(next, true);
  for (const fn of listeners) fn();
}

export function useTheme() {
  const theme = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => currentTheme,
    () => 'light' as Theme,
  );
  const toggle = useCallback(() => setTheme(currentTheme === 'dark' ? 'light' : 'dark'), []);
  return { theme, setTheme, toggle };
}
