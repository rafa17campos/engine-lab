/**
 * The wave lab's Rust core (rust/wave-lab): one-dimensional gas dynamics of a pipe. There is
 * no TypeScript version of it, and nothing it gives reaches the engine simulator.
 */
interface Exports {
  memory: WebAssembly.Memory;
  pulse_run(length: number, dLeft: number, dRight: number, t: number, gamma: number, leftOpen: number, rightOpen: number, p0: number, pulse: number, centre: number, halfWidth: number, duration: number, cells: number, frames: number): number;
  out_ptr(): number;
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

export type WaveLab = (s: PulseSpec) => PulseRun | null;

export async function loadWaveLab(module: BufferSource | Response | Promise<Response>): Promise<WaveLab> {
  const { instance } = module instanceof ArrayBuffer || ArrayBuffer.isView(module) ? await WebAssembly.instantiate(module as BufferSource, {}) : await WebAssembly.instantiateStreaming(module as Response, {});
  const w = instance.exports as unknown as Exports;
  return (s) => {
    const g = GASES[s.gas];
    const n = w.pulse_run(s.length, s.dLeft, s.dRight, g.t, g.gamma, Number(s.leftOpen), Number(s.rightOpen), AMBIENT, s.pulse, HALF_WIDTH * s.length, HALF_WIDTH * s.length, s.duration, CELLS, FRAMES);
    if (n !== CELLS * FRAMES) return null;
    return { cells: CELLS, frames: FRAMES, duration: s.duration, c0: soundSpeed(s.gas), p: new Float32Array(w.memory.buffer, w.out_ptr(), n).slice() };
  };
}
