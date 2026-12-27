/** The measured figures of precision.json (made by scripts/live-check.ts): pairs are [full model, real time]. */
import measured from './precision.json';

/** The manoeuvres driven with both models, in the order they are written. */
export const MOVES = ['floor', 'tip', 'part', 'gears', 'neutral'] as const;
export type MoveName = (typeof MOVES)[number];

export interface Measured {
  /** The map they were measured on (mapSums). */
  map: number[];
  /** What else they were measured on, to tell when they are out of date (see scripts/live-moves.ts). */
  moves: string;
  live: number[];
  full: number[];
  /** Torque difference, rms over the manoeuvres in gear and in neutral, % of the peak. */
  torque: number;
  torqueFree: number;
  /** Full pedal through the gears: speed at the end (km/h) and time to 80 % of the gain (s). */
  speed: number[];
  time: number[];
  /** From flooring the pedal to 90 % of the pull, s. */
  response: number[];
  /** Fuel over all the manoeuvres, % from the full model's. */
  fuel: number;
  manoeuvres: Record<MoveName, { torque: number; end: number[]; time?: number[]; fuel: number }>;
}

export const MEASURED = measured.presets as unknown as Record<string, Measured | undefined>;

/** The manoeuvre whose fuel comes out furthest from the full model's: in the total, those that go up hide those that go down. */
export function worstFuel(p: Measured): { move: MoveName; fuel: number } {
  const move = MOVES.reduce((a, b) => (Math.abs(p.manoeuvres[b].fuel) > Math.abs(p.manoeuvres[a].fuel) ? b : a));
  return { move, fuel: p.manoeuvres[move].fuel };
}
