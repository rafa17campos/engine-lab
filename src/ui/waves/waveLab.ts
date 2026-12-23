/**
 * The wave lab's Rust core (rust/wave-lab): one-dimensional gas dynamics of a pipe, and of an
 * engine's cylinders with their pipes. There is no TypeScript version of it, and nothing it gives reaches the
 * engine simulator.
 */
import { EngineConfig, ValveSpec } from '../../core/config';
import { orificeMassFlow } from '../../core/flow';
import { cylinderBanks, firingOffsets, hasBanks } from '../../core/layout';
import { CycleResult } from '../../core/simulator';

interface Exports {
  memory: WebAssembly.Memory;
  pulse_run(length: number, dLeft: number, dRight: number, t: number, gamma: number, leftOpen: number, rightOpen: number, p0: number, pulse: number, centre: number, halfWidth: number, duration: number, cells: number, frames: number): number;
  out_ptr(): number;
  in_ptr(): number;
  engine_run(): number;
}

export interface PulseSpec {
  /** m */
  length: number;
  dLeft: number;
  dRight: number;
  gas: GasId;
  leftOpen: boolean;
  rightOpen: boolean;
  /** Height of the pulse over the air's pressure, Pa (negative: suction). */
  pulse: number;
  /** s */
  duration: number;
}

export interface PulseRun {
  cells: number;
  frames: number;
  duration: number;
  /** Speed of sound in the gas at rest, m/s. */
  c0: number;
  /** Gauge pressure, Pa, frame by frame. */
  p: Float32Array;
}

/** Air at the temperature of each side; gamma from its specific heat (air tables: 1.007 and 1.136 kJ/kg K). */
export const GASES = {
  intake: { t: 298, gamma: 1.4 },
  exhaust: { t: 973, gamma: 1.34 },
} as const;
export type GasId = keyof typeof GASES;

const R_AIR = 287;
const AMBIENT = 101325;
const CELLS = 240;
const FRAMES = 480;
/** The pulse starts by the left end, over this share of the pipe on each side of its middle. */
const HALF_WIDTH = 0.12;

export const soundSpeed = (gas: GasId) => Math.sqrt(GASES[gas].gamma * R_AIR * GASES[gas].t);

/** One operating point of an engine with one-dimensional pipes. Pressures in Pa. */
export interface EngineRun {
  filling: number;
  imep: number;
  cycles: number;
  settled: boolean;
  /** Means over the cycle. */
  plenum: number;
  collector: number;
  /** Crank degrees, -180 to 540, and the pressures there in cylinder 1: pipes next to the valves, cylinder. */
  theta: number[];
  intake: number[];
  exhaust: number[];
  cylinder: number[];
}

export interface WaveLab {
  pulse(s: PulseSpec): PulseRun | null;
  engine(figures: number[]): EngineRun | null;
}

const TRACE = 721;
const HEADER = 6;
const MAX_CYLINDERS = 16, FIGURES = 51 + 2 * MAX_CYLINDERS;
/** As in the simulator: Darcy friction factor, temperature of the exhaust runner's wall (K), and the banks' collectors and downpipes. */
const FRICTION = 0.02, EXHAUST_WALL = 600, BANK_SHARE = 0.25, DOWNPIPE_LENGTH = 0.4;
/** The one-dimensional model's gas (engine_of in lib.rs). */
const GAMMA = 1.35;

/** Why the one-dimensional model cannot do this engine, or null if it can. */
export function unfit(c: EngineConfig): 'cylinders' | 'turbo' | 'diesel' | 'egr' | 'runners' | null {
  if (c.cylinders.count > MAX_CYLINDERS) return 'cylinders';
  if (c.turbo?.enabled) return 'turbo';
  if (c.fuel.id === 'diesel') return 'diesel';
  if (c.egr && c.egr.opening > 0) return 'egr';
  if (!((c.intake.runnerLength ?? 0) > 0 && (c.exhaust.runnerLength ?? 0) > 0)) return 'runners';
  return null;
}

/** Orifice that lets `flow` (kg/s) through between two pressures, `most` at the largest (m^2). */
const orificeArea = (flow: number, pUp: number, tUp: number, pDown: number, most: number) =>
  Math.min(pUp > pDown ? flow / orificeMassFlow(1, pUp, tUp, R_AIR, GAMMA, pDown) : Infinity, most);

/**
 * The simulator's operating point as figures for `engine` (order: engine_of in lib.rs). The burn,
 * its angle and its heat are the simulator's, and so are the plenum and the collectors; one
 * orifice stands for all there is before the plenum (filter, throttle) and another for all after
 * the collector (catalyst, tailpipe), each with the drop the simulator found at its mean flow.
 */
export function engineFigures(c: EngineConfig, r: CycleResult): number[] {
  const n = c.cylinders.count;
  // Cam phasers: the intake cam advances, the exhaust one retards.
  const advance = r.ecu?.camIntake ?? 0, retard = r.ecu?.camExhaust ?? 0;
  const valve = (v: ValveSpec, earlier: number) => [v.count, v.diameter, v.maxLift, v.open + earlier, v.close - earlier, v.cd, Number(v.cam === 'racing'), Number(v.port === 'racing')];
  // Without enough air part of the fuel stays unburned.
  const burned = c.combustion.efficiency * Math.min(1, r.emissions.lambda);
  const inD = c.intake.runnerDiameter ?? 0.04, exD = c.exhaust.runnerDiameter ?? 0.035;
  const { pressure: p0, temperature: t0 } = c.ambient;
  const back = r.trace!.exhaustPressure.reduce((a, b) => a + b, 0) / r.trace!.exhaustPressure.length;
  const perSecond = r.rpm / 120;
  const most = 10 * n * (Math.PI / 4) * Math.max(inD, exD) ** 2;
  const banked = hasBanks(c);
  const figures = [
    c.cylinders.bore, c.cylinders.stroke, c.cylinders.rodLength, c.cylinders.compressionRatio,
    ...valve(c.intakeValve, advance), ...valve(c.exhaustValve, -retard),
    c.intake.runnerLength ?? 0, inD, FRICTION, 0,
    c.exhaust.runnerLength ?? 0, exD, FRICTION, EXHAUST_WALL,
    p0, t0, c.fuel.airShare === undefined ? t0 : r.meanIntakeTemperature,
    c.intake.plenumVolume, orificeArea(r.airPerCycle * perSecond, p0, t0, r.meanIntakePressure, most), r.meanIntakePressure, r.meanIntakeTemperature,
    c.exhaust.plenumVolume, orificeArea((r.airPerCycle + r.fuelPerCycle) * perSecond, back, r.meanExhaustTemperature, p0, most), back, r.meanExhaustTemperature,
    DOWNPIPE_LENGTH, c.exhaust.tailpipeDiameter, banked ? BANK_SHARE : 0,
    r.sparkAngle, r.burnDuration, c.combustion.wiebeA, c.combustion.wiebeM, (r.fuelPerCycle * r.lhv * burned) / r.airPerCycle,
    c.heatTransfer.wallTemperature, c.heatTransfer.model === 'woschni' ? c.heatTransfer.multiplier : 0,
    r.rpm, n, ...firingOffsets(c), ...cylinderBanks(c),
  ];
  return [...figures, ...new Array<number>(Math.max(0, FIGURES - figures.length)).fill(0)];
}

export async function loadWaveLab(module: BufferSource | Response | Promise<Response>): Promise<WaveLab> {
  const { instance } = module instanceof ArrayBuffer || ArrayBuffer.isView(module) ? await WebAssembly.instantiate(module as BufferSource, {}) : await WebAssembly.instantiateStreaming(module as Response, {});
  const w = instance.exports as unknown as Exports;
  const pulse = (s: PulseSpec): PulseRun | null => {
    const g = GASES[s.gas];
    const n = w.pulse_run(s.length, s.dLeft, s.dRight, g.t, g.gamma, Number(s.leftOpen), Number(s.rightOpen), AMBIENT, s.pulse, HALF_WIDTH * s.length, HALF_WIDTH * s.length, s.duration, CELLS, FRAMES);
    if (n !== CELLS * FRAMES) return null;
    return { cells: CELLS, frames: FRAMES, duration: s.duration, c0: soundSpeed(s.gas), p: new Float32Array(w.memory.buffer, w.out_ptr(), n).slice() };
  };
  const engine = (figures: number[]): EngineRun | null => {
    if (figures.length !== FIGURES) return null;
    new Float64Array(w.memory.buffer, w.in_ptr(), figures.length).set(figures);
    const n = w.engine_run();
    if (n !== HEADER + 3 * TRACE) return null;
    const v = Array.from(new Float32Array(w.memory.buffer, w.out_ptr(), n));
    const part = (k: number) => v.slice(HEADER + k * TRACE, HEADER + (k + 1) * TRACE);
    return { filling: v[0], imep: v[1], cycles: v[2], settled: v[3] === 1, plenum: v[4], collector: v[5], theta: Array.from({ length: TRACE }, (_, i) => i - 180), intake: part(0), exhaust: part(1), cylinder: part(2) };
  };
  return { pulse, engine };
}
