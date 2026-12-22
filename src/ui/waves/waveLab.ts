/**
 * The wave lab's Rust core (rust/wave-lab): one-dimensional gas dynamics of a pipe, and of a
 * cylinder between two. There is no TypeScript version of it, and nothing it gives reaches the
 * engine simulator.
 */
import { EngineConfig, ValveSpec } from '../../core/config';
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

/** One operating point of the cylinder with its two pipes. Pressures in Pa. */
export interface EngineRun {
  filling: number;
  imep: number;
  cycles: number;
  settled: boolean;
  /** Crank degrees, -180 to 540, and the pressures there: pipes next to the valves, cylinder. */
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
/** As in the simulator: Darcy friction factor and temperature of the exhaust runner's wall (K). */
const FRICTION = 0.02, EXHAUST_WALL = 600;

/** Why the one-dimensional cylinder cannot do this engine, or null if it can. */
export function unfit(c: EngineConfig): 'cylinders' | 'turbo' | 'diesel' | 'egr' | 'runners' | null {
  if (c.cylinders.count !== 1) return 'cylinders';
  if (c.turbo?.enabled) return 'turbo';
  if (c.fuel.id === 'diesel') return 'diesel';
  if (c.egr && c.egr.opening > 0) return 'egr';
  if (!((c.intake.runnerLength ?? 0) > 0 && (c.exhaust.runnerLength ?? 0) > 0)) return 'runners';
  return null;
}

/**
 * The simulator's operating point as figures for `engine` (order: engine_of in lib.rs). The pipes
 * end in the plenum and the collector at the mean pressure and temperature the simulator found
 * there; the burn, its angle and its heat are the simulator's too, so only the pipes differ.
 */
export function engineFigures(c: EngineConfig, r: CycleResult): number[] {
  const valve = (v: ValveSpec) => [v.count, v.diameter, v.maxLift, v.open, v.close, v.cd];
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  // Without enough air part of the fuel stays unburned.
  const burned = c.combustion.efficiency * Math.min(1, r.emissions.lambda);
  return [
    c.cylinders.bore, c.cylinders.stroke, c.cylinders.rodLength, c.cylinders.compressionRatio,
    ...valve(c.intakeValve), ...valve(c.exhaustValve),
    c.intake.runnerLength ?? 0, c.intake.runnerDiameter ?? 0.04, FRICTION, 0,
    c.exhaust.runnerLength ?? 0, c.exhaust.runnerDiameter ?? 0.035, FRICTION, EXHAUST_WALL,
    c.ambient.pressure, c.ambient.temperature,
    r.meanIntakePressure, r.meanIntakeTemperature,
    mean(r.trace!.exhaustPressure), r.meanExhaustTemperature,
    r.sparkAngle, r.burnDuration, c.combustion.wiebeA, c.combustion.wiebeM, (r.fuelPerCycle * r.lhv * burned) / r.airPerCycle,
    c.heatTransfer.wallTemperature, c.heatTransfer.model === 'woschni' ? c.heatTransfer.multiplier : 0,
    r.rpm,
  ];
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
    new Float64Array(w.memory.buffer, w.in_ptr(), figures.length).set(figures);
    const n = w.engine_run();
    if (n !== 4 + 3 * TRACE) return null;
    const v = Array.from(new Float32Array(w.memory.buffer, w.out_ptr(), n));
    const part = (k: number) => v.slice(4 + k * TRACE, 4 + (k + 1) * TRACE);
    return { filling: v[0], imep: v[1], cycles: v[2], settled: v[3] === 1, theta: Array.from({ length: TRACE }, (_, i) => i - 180), intake: part(0), exhaust: part(1), cylinder: part(2) };
  };
  return { pulse, engine };
}
