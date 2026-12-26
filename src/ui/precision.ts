import { useSyncExternalStore } from 'react';

/**
 * How the app computes: 'quick' runs points on `quickOptions` (src/core/backend.ts), each from where
 * the one before it settled, and the dyno every 250 rpm; 'full' is the model as it is, never from an
 * earlier run, for checking one. Kept in the browser. Maps, live pedal, turbo response and routes
 * always run full; the ECU calibration searches part pedal in quick and the rest in full
 * (src/core/calibrate.ts).
 */
export type Precision = 'quick' | 'full';
const STORAGE = 'engine-lab-precision';
let current: Precision = (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE) === 'full') ? 'full' : 'quick';
const listeners = new Set<() => void>();

export const getPrecision = (): Precision => current;
export const isQuick = () => current === 'quick';

export function setPrecision(p: Precision) {
  if (p === current) return;
  current = p;
  try { localStorage.setItem(STORAGE, p); } catch { /* private mode */ }
  listeners.forEach((l) => l());
}

export function usePrecision(): [Precision, (p: Precision) => void] {
  const p = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, getPrecision);
  return [p, setPrecision];
}
