import { useEffect, useState } from 'react';

/** Router hash ringan (tanpa dependensi) — cocok untuk build satu-file & ERP host. */
const read = () => (window.location.hash.replace(/^#/, '') || '/').split('?')[0];

export function useRoute(): string {
  const [path, setPath] = useState(read);
  useEffect(() => {
    const h = () => {
      setPath(read());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return path;
}

export const navigate = (to: string) => {
  window.location.hash = to;
};
