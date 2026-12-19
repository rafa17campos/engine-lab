/**
 * Cylinder layout: in line, V (with its bank angle) or boxer, and the crankshaft. The firing
 * intervals come from the geometry: a cylinder is at top dead centre when its crankpin points
 * along its own axis, and a four-stroke fires on one of every two such passes.
 *
 * - inline: the firing order sets the cylinders evenly 720/n apart (the usual crankshafts).
 * - V, crank 'even': split crankpins, offset so the engine fires evenly whatever the bank
 *   angle (as the firing order says).
 * - V, crank 'shared': each pair (one cylinder per bank) shares a pin; the pins as on an
 *   inline engine of half the cylinders. Even firing only at the bank angle that suits it
 *   (720/n), otherwise uneven: a 90° V-twin fires at 270°/450°, a 90° V6 at 90°/150°.
 * - V8, crank 'cross': the cross-plane crank (pins 90° apart); even overall, uneven per bank.
 *   'shared' on a V8 is the flat-plane crank (pins 180° apart).
 * - boxer: banks 180° apart, each pair's pins 180° apart, so opposite pistons move out and
 *   in together.
 *
 * Cylinders 1 to n/2 are bank A, the rest bank B; cylinder k and k + n/2 make a pair.
 */
import type { EngineConfig } from './config';

export type LayoutKind = 'inline' | 'v' | 'boxer';
export type CrankKind = 'even' | 'shared' | 'cross';
export interface Layout {
  kind: LayoutKind;
  /** Angle between the banks, deg (V only). */
  bankAngle?: number;
  crank?: CrankKind;
}

/** Crankpin angles of an inline four-stroke of m cylinders (the usual even-firing cranks). */
const INLINE_PINS: Record<number, number[]> = {
  1: [0],
  2: [0, 180],
  3: [0, 240, 120],
  4: [0, 180, 180, 0],
  5: [0, 144, 288, 72, 216],
  6: [0, 240, 120, 120, 240, 0],
};
const CROSS_PLANE = [0, 90, 270, 180];

/** Whether this many cylinders can be split in two banks: an even count, with pins for half of it. */
export function canHaveBanks(n: number): boolean {
  return n >= 2 && n % 2 === 0 && !!INLINE_PINS[n / 2];
}

/** Two banks, or one. */
export function hasBanks(e: EngineConfig): boolean {
  const l = e.cylinders.layout;
  return !!l && l.kind !== 'inline' && canHaveBanks(e.cylinders.count);
}

/** Bank of each cylinder: 0 (A) or 1 (B). */
export function cylinderBanks(e: EngineConfig): number[] {
  const n = e.cylinders.count;
  return Array.from({ length: n }, (_, i) => (hasBanks(e) && i >= n / 2 ? 1 : 0));
}

/** Angle between the banks, deg: 0 in line, 180 boxer. */
export function bankAngle(e: EngineConfig): number {
  const l = e.cylinders.layout;
  if (!hasBanks(e)) return 0;
  return l!.kind === 'boxer' ? 180 : (l!.bankAngle ?? 90);
}

const mod = (x: number, m: number) => ((x % m) + m) % m;

/** Evenly spaced firing in the firing order (the inline engines and split-pin cranks). */
export function evenOffsets(e: EngineConfig): number[] {
  const n = e.cylinders.count;
  const order = e.cylinders.firingOrder.length === n ? e.cylinders.firingOrder : Array.from({ length: n }, (_, i) => i + 1);
  const offsets = new Array<number>(n).fill(0);
  order.forEach((cyl, slot) => (offsets[cyl - 1] = (slot * 720) / n));
  return offsets;
}

/**
 * Crank angle of each cylinder's firing TDC, 0-720, cylinder 1 at 0. With shared pins (and
 * the boxer's) the geometry fixes each cylinder's TDC within a turn; which of the two turns it
 * fires on is the cam's choice, taken here as the most even firing (largest smallest gap,
 * then smallest largest gap; the first such in a fixed search order).
 */
export function firingOffsets(e: EngineConfig): number[] {
  const l = e.cylinders.layout;
  if (!hasBanks(e) || (l!.kind === 'v' && (l!.crank ?? 'even') === 'even')) return evenOffsets(e);
  const n = e.cylinders.count;
  const m = n / 2;
  const alpha = bankAngle(e);
  const pins = l!.kind === 'v' && l!.crank === 'cross' && m === 4 ? CROSS_PLANE : INLINE_PINS[m];
  const pinB = l!.kind === 'boxer' ? 180 : 0;
  const tdc = Array.from({ length: n }, (_, i) => (i < m ? mod(-alpha / 2 - pins[i], 360) : mod(alpha / 2 - pins[i - m] - pinB, 360)));
  let best: number[] = [];
  let bestMin = -1, bestMax = Infinity;
  const times = new Array<number>(n);
  for (let mask = 0; mask < 1 << (n - 1); mask++) {
    for (let i = 0; i < n; i++) times[i] = tdc[i] + (i > 0 && (mask >> (i - 1)) & 1 ? 360 : 0);
    const s = times.map((t) => mod(t - times[0], 720)).sort((a, b) => a - b);
    let lo = Infinity, hi = 0;
    for (let k = 0; k < n; k++) {
      const gap = (k + 1 < n ? s[k + 1] : s[0] + 720) - s[k];
      lo = Math.min(lo, gap);
      hi = Math.max(hi, gap);
    }
    if (lo > bestMin + 1e-9 || (Math.abs(lo - bestMin) <= 1e-9 && hi < bestMax - 1e-9)) {
      bestMin = lo;
      bestMax = hi;
      best = times.map((t) => mod(t - times[0], 720));
    }
  }
  return best;
}

/** The firing order the offsets give (1-based), from cylinder 1. */
export function firingOrderOf(offsets: number[]): number[] {
  return offsets.map((o, i) => [o, i + 1]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((p) => p[1]);
}

/** Gaps between successive firings, deg, in firing order. */
export function firingIntervals(offsets: number[]): number[] {
  const s = [...offsets].sort((a, b) => a - b);
  return s.map((o, k) => (k + 1 < s.length ? s[k + 1] : s[0] + 720) - o);
}

/** Whether the crankshaft, not the firing order, decides when each cylinder fires. */
export function crankSetsFiring(e: EngineConfig): boolean {
  const l = e.cylinders.layout;
  return hasBanks(e) && !(l!.kind === 'v' && (l!.crank ?? 'even') === 'even');
}

/** Set the layout and, when the crankshaft decides the firing, the firing order it gives. */
export function setLayout(e: EngineConfig, layout: Layout | undefined) {
  e.cylinders.layout = layout && layout.kind !== 'inline' ? layout : undefined;
  if (crankSetsFiring(e)) e.cylinders.firingOrder = firingOrderOf(firingOffsets(e));
}
