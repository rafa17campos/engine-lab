/**
 * Learned engine maps, kept per engine: in the browser (localStorage) for the engines
 * you learned, and shipped with the site (public/maps) for the presets as they come.
 * The file name is a hash of the map key; the key itself is checked on load, so a map
 * of another engine (or of older physics) is never used by mistake.
 */
import type { EngineMap } from '../core/engineMap';

const PREFIX = 'engine-sim.map.';
const INDEX = 'engine-sim.maps';
const KEEP = 8;

/** FNV-1a, 32 bits, plus the length: a short, stable name for a long key. */
export function mapHash(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, '0')}-${key.length.toString(16)}`;
}

/** The maps shipped with the site (maps/index.json), fetched once. */
let shipped: Promise<Set<string>> | null = null;
function shippedMaps(): Promise<Set<string>> {
  shipped ??= fetch('maps/index.json')
    .then((res) => (res.ok ? res.json() : []))
    .then((names: string[]) => new Set(names))
    .catch(() => new Set<string>());
  return shipped;
}

export async function loadMap(key: string): Promise<EngineMap | null> {
  const hash = mapHash(key);
  try {
    const s = localStorage.getItem(PREFIX + hash);
    if (s) {
      const m = JSON.parse(s) as EngineMap;
      if (m.key === key) return m;
    }
  } catch { /* storage unavailable or corrupt: fall through */ }
  if (!(await shippedMaps()).has(hash)) return null;
  try {
    const res = await fetch(`maps/${hash}.json`);
    if (res.ok) {
      const m = (await res.json()) as EngineMap;
      if (m.key === key) return m;
    }
  } catch { /* not shipped */ }
  return null;
}

export function saveMap(m: EngineMap): void {
  const hash = mapHash(m.key);
  try {
    const index: string[] = JSON.parse(localStorage.getItem(INDEX) ?? '[]').filter((h: string) => h !== hash);
    index.push(hash);
    while (index.length > KEEP) localStorage.removeItem(PREFIX + index.shift());
    localStorage.setItem(PREFIX + hash, JSON.stringify(m));
    localStorage.setItem(INDEX, JSON.stringify(index));
  } catch { /* full or unavailable: the map lives until the page closes */ }
}
