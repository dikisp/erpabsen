// Polyfill browser globals untuk menjalankan service HR di Node (uji otomatis).
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => void store.set(k, String(v)),
  removeItem: (k) => void store.delete(k),
};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.location = { reload() {}, hash: '' };
