/**
 * The browser's storage, where failing must not take the page down: while it loads or renders, or in
 * an effect. Reading throws with storage blocked for the site (naming `localStorage` is enough), and
 * writing with it full too.
 */
export function readStored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

/** Kept if it can be, which it tells; otherwise it lasts until the page closes. */
export function store(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; } catch { return false; } // Full or blocked.
}

export function forget(key: string): void {
  try { localStorage.removeItem(key); } catch { /* blocked: there is nothing kept */ }
}
