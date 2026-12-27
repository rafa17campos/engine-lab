/**
 * Learned engine maps, kept per engine: in the browser (localStorage) for the engines
 * you learned, and shipped with the site (public/maps) for the presets as they come.
 * The file name is a hash of the map key; the key itself is checked on load, so a map
 * of another engine (or of older physics) is never used by mistake.
 */
import type { EngineConfig } from '../core/config';
import { type EngineMap, mapFits, mapKey, type MapPoint } from '../core/engineMap';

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

/**
 * What driving reads of a map, added up: a few numbers that tell one map from another. Not a hash:
 * learned again on another computer or browser a map comes out the same but for the last digits
 * (a millionth at most), and it is still the same map. Each place weighs differently, so that a
 * change up here and down there does not go unseen.
 */
export function mapSums(map: EngineMap): number[] {
  const over = (value: (p: MapPoint) => number) => map.points.reduce((a, row, i) => a + row.reduce((b, p, k) => b + value(p) * (1 + i + k / row.length), 0), 0);
  return [
    over((p) => p.torque), over((p) => p.fuel), over((p) => p.air), over((p) => p.exhaustT), over((p) => p.boost),
    map.motoring.reduce((a, x, i) => a + x * (1 + i), 0), map.turbo.reduce((a, x, i) => a + (x.tau + x.immediate) * (1 + i), 0),
  ].map((x) => Number(x.toPrecision(8)));
}
/** The same but for those last digits. */
export const sameSums = (a: number[], b: number[]): boolean => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= 1e-5 * Math.abs(x));

/** The maps shipped with the site (maps/index.json), fetched once. */
let shipped: Promise<Set<string>> | null = null;
function shippedMaps(): Promise<Set<string>> {
  shipped ??= fetch('maps/index.json')
    .then((res) => (res.ok ? res.json() : []))
    .then((names: string[]) => new Set(names))
    .catch(() => new Set<string>());
  return shipped;
}

/** Those learned since the page opened, by their key: the browser may have no room for them. The newest last. */
const session = new Map<string, EngineMap>();

export async function loadMap(key: string): Promise<EngineMap | null> {
  const fresh = session.get(key);
  if (fresh) return fresh;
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

/** The map kept or shipped for this very engine, if it covers its whole range (one learned before may not). */
export async function mapFor(e: EngineConfig): Promise<EngineMap | null> {
  const m = await loadMap(mapKey(e));
  return m && mapFits(e, m) ? m : null;
}

/** How things stand for an engine and its map, by its key. */
export type MapStatus = 'ready' | 'checking' | 'none' | 'learning' | 'learningOther' | 'stale';

/** `checked`: a map of this engine has been looked for; `learning`: the engine being learned, if any. */
export function mapStatus(map: { key: string } | null, key: string, checked: boolean, learning: string | null): MapStatus {
  if (learning === key) return 'learning';
  if (map?.key === key) return 'ready';
  if (!checked) return 'checking';
  if (learning !== null) return 'learningOther';
  return map ? 'stale' : 'none';
}

/**
 * Which map stays in hand when one has been learned: the new one, unless another engine (`key`) is on
 * screen by then with its own in hand. The one learned is kept anyway, for when its engine is back.
 */
export const mapInHand = (now: EngineMap | null, learned: EngineMap, key: string): EngineMap =>
  (now?.key === key && learned.key !== key ? now : learned);

export function saveMap(m: EngineMap): void {
  session.delete(m.key);
  session.set(m.key, m);
  if (session.size > KEEP) session.delete(session.keys().next().value!);
  const hash = mapHash(m.key);
  try {
    const index: string[] = JSON.parse(localStorage.getItem(INDEX) ?? '[]').filter((h: string) => h !== hash);
    index.push(hash);
    while (index.length > KEEP) localStorage.removeItem(PREFIX + index.shift());
    localStorage.setItem(PREFIX + hash, JSON.stringify(m));
    localStorage.setItem(INDEX, JSON.stringify(index));
  } catch { /* full or unavailable: it lasts until the page closes */ }
}
