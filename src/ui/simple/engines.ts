import { rangeEnd } from '../../core/config';
import type { UiState } from '../params';

/** The engines of the simple mode's cards, in order: from the plainest to the wildest. */
export const SIMPLE_ENGINES: { id: string; icon: string; minRpm: number; minPedal?: number }[] = [
  { id: 'yamaha_sr500', icon: '🏍️', minRpm: 1000 },
  { id: 'mazda_skyactiv_20', icon: '🚗', minRpm: 800 },
  { id: 'vw_15etsi', icon: '🌀', minRpm: 1000 },
  { id: 'psa_dw10cted4', icon: '⛽', minRpm: 1000 },
  // The V8 has the fewest cylinders of the three Formula 1 engines, so it is the quickest to compute.
  // With the pedal shut at these speeds a point takes hundreds of cycles to settle: the slider stops short of it.
  { id: 'cosworth_ca2006', icon: '🏎️', minRpm: 4000, minPedal: 0.05 },
];

export const RPM_STEP = 100, PEDAL_STEP = 0.01;
/** From here the pedal is flat out: at the control and in what is said of the engine. */
export const FLAT_OUT = 1 - PEDAL_STEP / 2;

/** How far the two controls go for the engine loaded; always wide enough for where it is running. */
export function controlRange(s: UiState): { rpm: [number, number]; pedal: [number, number] } {
  const e = SIMPLE_ENGINES.find((x) => x.id === s.presetId);
  const { rpm, throttle } = s.config.operating;
  const top = Math.floor(rangeEnd(s.config) / RPM_STEP) * RPM_STEP;
  return {
    rpm: [Math.min(e?.minRpm ?? 1000, rpm), Math.max(top, rpm)],
    pedal: [Math.min(e?.minPedal ?? 0, throttle), 1],
  };
}
