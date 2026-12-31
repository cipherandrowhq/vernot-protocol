/** Web Locks as a browser has them, for tests that keep agreements in a browser's storage: import it once. */
export function webLocks() {
  const q = new Map<string, Promise<unknown>>();
  return { request: (n: string, f: () => Promise<void>) => { const p = (q.get(n) ?? Promise.resolve()).then(f); q.set(n, p.catch(() => undefined)); return p; } };
}
Object.defineProperty(globalThis, "navigator", { value: { locks: webLocks() }, configurable: true, writable: true });
