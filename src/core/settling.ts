/**
 * Why a point is slow to settle, or never does, from its cycle-by-cycle log: the turbo still
 * spooling or coasting down (and where it is heading), a turbo or an engine that oscillates
 * instead of settling, a rotor running away towards bursting, knock control still searching.
 * Works on a partial log too (live, while the point runs).
 */
import { compressorOf, type EngineConfig } from './config';
import { FUELS } from './thermo/fuels';
import type { SettleLog } from './simulator';

/** Cycles looked at to judge the trend. */
const WINDOW = 24;
/** The first cycles move from the starting guess, not from the engine: left out. */
const SKIP = 6;
/** Compressor tip speed where aluminium wheels burst, m/s (as the diagnostics). */
/** Cycles the geometric approach is fitted on, and cycles summed into one step. */
const LONG_WINDOW = 60;
const BLOCK = 4;
/** What the convergence test asks: relative change per cycle (turbo: 0.3 × 1e-3). */
const SETTLED = { turbo: 3e-4, imep: 1e-3 };

export interface Trend {
  last: number;
  /** Mean change per cycle over the window, relative to the last value. */
  rate: number;
  /** Swings up and down instead of moving one way. */
  oscillating: boolean;
  /** Oscillation: lowest and highest values in the window, period in cycles, and whether it dies out. */
  low: number;
  high: number;
  period: number;
  decaying: boolean;
  /** One-way approach that slows down geometrically: where it ends and in how many more cycles. */
  projected?: number;
  cyclesLeft?: number;
  /** One-way change that does not slow down. */
  runaway: boolean;
}

/** Trend of the last cycles of a series; undefined while there are too few. */
export function trend(series: number[], settled: number): Trend | undefined {
  const x = series.slice(SKIP).slice(-WINDOW);
  if (x.length < 12) return undefined;
  const last = x[x.length - 1];
  const scale = Math.max(Math.abs(last), 1e-12);
  const d = x.slice(1).map((v, i) => v - x[i]);
  // Sign changes of the steps that are not negligible.
  const big = d.filter((v) => Math.abs(v) / scale > settled / 4);
  let flips = 0;
  for (let i = 1; i < big.length; i++) if (Math.sign(big[i]) !== Math.sign(big[i - 1])) flips++;
  const low = Math.min(...x), high = Math.max(...x);
  const half = Math.floor(x.length / 2);
  const spread = (a: number[]) => Math.max(...a) - Math.min(...a);
  const rate = (last - x[0]) / (x.length - 1) / scale;
  const oscillating = flips >= 4 && (high - low) / scale > 2 * settled;
  const t: Trend = { last, rate, oscillating, low, high, period: oscillating ? (2 * (x.length - 1)) / flips : 0, decaying: spread(x.slice(half)) < 0.7 * spread(x.slice(0, half)), runaway: false };
  if (!oscillating) {
    // Geometric approach: the steps shrink by a factor r per cycle. Fitted on a longer
    // stretch (a slow turbo needs it), with the steps summed in blocks of 4 so the
    // pulsation from cycle to cycle does not count.
    const y = series.slice(SKIP).slice(-LONG_WINDOW);
    const blocks: number[] = [];
    for (let i = y.length - 1; i - BLOCK >= 0; i -= BLOCK) blocks.unshift(y[i] - y[i - BLOCK]);
    if (blocks.length >= 4 && blocks.every((v) => v !== 0 && Math.sign(v) === Math.sign(blocks[0]))) {
      const n = blocks.length;
      const lx = blocks.map((_, i) => i), ly = blocks.map((v) => Math.log(Math.abs(v)));
      const mx = (n - 1) / 2, my = ly.reduce((a, v) => a + v, 0) / n;
      const slope = lx.reduce((a, v, i) => a + (v - mx) * (ly[i] - my), 0) / lx.reduce((a, v) => a + (v - mx) ** 2, 0);
      const r = Math.exp(slope / BLOCK);
      const step = blocks[n - 1] / BLOCK;
      if (r < 0.998) {
        t.projected = last + (step * r) / (1 - r);
        const now = Math.abs(step) / scale;
        t.cyclesLeft = now > settled ? Math.ceil(Math.log(settled / now) / Math.log(r)) : 0;
      } else if (rate > settled) t.runaway = true;
    }
  }
  return t;
}

export type SettleNoteId =
  | 'turboSpooling'
  | 'turboCoasting'
  | 'turboRunaway'
  | 'turboStarved'
  | 'turboWouldBurst'
  | 'turboOscillating'
  | 'wastegateHunting'
  | 'engineOscillating'
  | 'engineDrifting'
  | 'knockSearching';

export interface SettleNote {
  id: SettleNoteId;
  values: Record<string, number>;
  /** Heading for damage (a rotor running away towards bursting). */
  damage?: boolean;
}

/** Half the peak-to-peak swing, % of the middle value. */
const swing = (t: Trend) => (100 * (t.high - t.low)) / Math.max(Math.abs(t.high + t.low), 1e-12);

/** What is keeping the point from settling, most telling first. */
export function settleNotes(log: SettleLog, e: EngineConfig): SettleNote[] {
  const out: SettleNote[] = [];
  const pct = (v: number) => v * 100;
  const ts = log.turboSpeed && trend(log.turboSpeed, SETTLED.turbo);
  if (ts) {
    const D = e.turbo?.compressorDiameter ?? 0;
    // Tip speed the wheel bursts at (cast or machined, see COMPRESSOR_DATA).
    const BURST_TIP = e.turbo ? compressorOf(e.turbo, !!FUELS[e.fuel.id]?.compressionIgnition).maxTip : Infinity;
    const tip = (rpm: number) => (rpm * Math.PI * D) / 60;
    const krpm = (v: number) => v / 1000;
    // The controller can still bleed the turbine unless the wastegate (or vanes) is already wide
    // open: only then is a rotor heading past bursting speed out of its hands.
    const gate = log.wastegate?.[log.wastegate.length - 1] ?? 0;
    const helpless = gate > 0.98;
    // A turbo swinging far less than the engine just follows it: the engine note says it.
    const imNow = trend(log.imep, SETTLED.imep);
    const follows = !!imNow?.oscillating && swing(imNow) > 5 * swing(ts);
    if (ts.oscillating && follows) {
      // reported as the engine's oscillation below
    } else if (ts.oscillating) {
      out.push({ id: 'turboOscillating', values: { mid: krpm((ts.low + ts.high) / 2), amp: swing(ts), period: ts.period, decaying: ts.decaying ? 1 : 0 }, damage: D > 0 && tip(ts.high) > BURST_TIP });
    } else if (ts.runaway) {
      // Cycles until the wheel bursts at this pace, if it is speeding up.
      const burstRpm = (BURST_TIP * 60) / (Math.PI * Math.max(D, 1e-6));
      const toBurst = ts.rate > 0 && D > 0 ? Math.log(burstRpm / ts.last) / Math.log(1 + ts.rate) : Infinity;
      if (toBurst < 400 && helpless) out.push({ id: 'turboWouldBurst', values: { krpm: krpm(ts.last), rate: pct(ts.rate), cycles: Math.max(0, toBurst), burst: krpm(burstRpm) }, damage: true });
      else out.push({ id: 'turboRunaway', values: { krpm: krpm(ts.last), rate: pct(ts.rate) } });
    } else if (Math.abs(ts.rate) > SETTLED.turbo / 3) {
      const values: Record<string, number> = { krpm: krpm(ts.last), rate: pct(Math.abs(ts.rate)) };
      if (ts.projected !== undefined) values.projected = krpm(ts.projected);
      if (ts.cyclesLeft !== undefined) values.cyclesLeft = ts.cyclesLeft;
      const damage = helpless && ts.projected !== undefined && D > 0 && tip(ts.projected) > BURST_TIP;
      if (damage) { values.tip = tip(ts.projected!); values.burst = BURST_TIP; }
      out.push({ id: ts.rate > 0 ? 'turboSpooling' : 'turboCoasting', values, damage });
      // Coasting down with the wastegate (or vanes) shut: the exhaust cannot drive it any harder.
      if (ts.rate < 0 && gate < 0.02) out.push({ id: 'turboStarved', values: { krpm: krpm(ts.projected ?? ts.last) } });
    }
  }
  const wg = log.wastegate && trend(log.wastegate.map((v) => v + 1), 0.01);
  if (wg?.oscillating && wg.high - wg.low > 0.05) out.push({ id: 'wastegateHunting', values: { low: pct(wg.low - 1), high: pct(wg.high - 1), period: wg.period } });
  const im = trend(log.imep, SETTLED.imep);
  const turboLeads = !!ts?.oscillating && !(im?.oscillating && swing(im) > 5 * swing(ts));
  if (im && !turboLeads) {
    const bar = (v: number) => v / 1e5;
    // Knock control moving the spark swings the engine too: that note says it.
    const searching = !!log.knockRetard && new Set(log.knockRetard.slice(-WINDOW)).size > 1;
    if (im.oscillating && !searching) out.push({ id: 'engineOscillating', values: { mid: bar((im.low + im.high) / 2), amp: swing(im), period: im.period, decaying: im.decaying ? 1 : 0 } });
    else if (!ts && Math.abs(im.rate) > SETTLED.imep / 3) {
      const values: Record<string, number> = { imep: bar(im.last), rate: pct(im.rate) };
      if (im.cyclesLeft !== undefined) values.cyclesLeft = im.cyclesLeft;
      out.push({ id: 'engineDrifting', values });
    }
  }
  const kr = log.knockRetard;
  if (kr && kr.length > SKIP) {
    const recent = kr.slice(-WINDOW);
    if (Math.max(...recent) !== Math.min(...recent)) out.push({ id: 'knockSearching', values: { retard: kr[kr.length - 1] } });
  }
  return out;
}

/** A point running longer than this many cycles starts explaining itself (a typical one settles in 15-60). */
export const SLOW_POINT_CYCLES = 40;

/**
 * The point shown in the app keeps going past the usual cycle limit, until it settles or the
 * user stops it; this is only a backstop for a point left running unattended.
 */
export const POINT_MAX_CYCLES = 5000;
