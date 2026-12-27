import { originalEngine } from '../originalEngine';
import { PARAMS, type UiState } from '../params';

type Point = { rpm: number; throttle: number };

/** A "Try this" button: something done to an engine as it comes, at a point where it shows at once. */
export interface Experiment {
  id: string;
  /** Its texts (simple.experiments.items), when several engines tell it differently. */
  text?: string;
  /** Where the engine runs before; and after, if it moves. */
  at: Point;
  to?: Point;
  /** What is changed on the engine. */
  change?: (s: UiState) => void;
  /** Its text says that nothing changes: there is nothing in it to feel at the wheel. */
  nothing?: boolean;
  /** Another speed its text sends to, with the change on. */
  next?: number;
  /** The figure to look at. */
  watch: 'force' | 'power' | 'fuel';
}

const set = (values: Record<string, number | string>) => (s: UiState) => {
  for (const [key, v] of Object.entries(values)) (PARAMS.find((p) => p.key === key)!.set as (s: UiState, v: number | string) => void)(s, v);
};
/** More boost at every speed: the ECU's map is what asks for it. */
const boost = (times: number) => (s: UiState) => {
  s.config.turbo!.boost *= times;
  const map = s.config.ecu?.boost;
  if (map) map.z = map.z.map((v) => v * times);
};

const full = (rpm: number): Point => ({ rpm, throttle: 1 });

/**
 * The experiments of each engine. Each is offered only where the model gives what its text says:
 * tests/simpleExperiments.test.ts runs them all.
 */
export const EXPERIMENTS: Record<string, Experiment[]> = {
  yamaha_sr500: [
    { id: 'barely', at: full(3000), to: { rpm: 3000, throttle: 0.1 }, watch: 'fuel' },
    { id: 'compression', at: full(3000), change: set({ compressionRatio: 12 }), watch: 'fuel' },
    { id: 'premium', at: full(3000), change: set({ octane: 98 }), nothing: true, watch: 'force' },
    { id: 'altitude', at: full(3000), change: set({ altitude: 3000 }), watch: 'force' },
    { id: 'rev', text: 'revSingle', at: full(5000), to: full(7000), watch: 'force' },
  ],
  mazda_skyactiv_20: [
    { id: 'rev', at: full(3000), to: full(6500), watch: 'power' },
    { id: 'barely', at: full(3000), to: { rpm: 3000, throttle: 0.1 }, watch: 'fuel' },
    { id: 'lowCompression', at: full(3000), change: set({ compressionRatio: 9 }), watch: 'fuel' },
    { id: 'raceCams', at: full(2000), change: set({ intakeOpen: 40, intakeClose: 80, exhaustOpen: 75, exhaustClose: 40 }), next: 6500, watch: 'force' },
    { id: 'altitude', at: full(3000), change: set({ altitude: 3000 }), watch: 'force' },
  ],
  vw_15etsi: [
    { id: 'noTurbo', at: full(2500), change: set({ turbo: 'no' }), watch: 'force' },
    { id: 'moreBoost', at: full(2500), change: boost(1.5), watch: 'force' },
    { id: 'tooMuchCompression', at: full(2500), change: set({ compressionRatio: 14 }), watch: 'force' },
    { id: 'noIntercooler', at: full(2500), change: set({ intercooler: 'no' }), watch: 'force' },
    { id: 'altitude', text: 'altitudeTurbo', at: full(2500), change: set({ altitude: 3000 }), watch: 'force' },
  ],
  psa_dw10cted4: [
    { id: 'noTurbo', text: 'noTurboDiesel', at: full(2000), change: set({ turbo: 'no' }), watch: 'force' },
    { id: 'moreBoost', text: 'moreBoostDiesel', at: full(2000), change: boost(1.3), watch: 'force' },
    { id: 'oldInjection', at: full(3700), change: set({ railPressure: 600 }), watch: 'fuel' },
    { id: 'noIntercooler', text: 'noIntercoolerDiesel', at: full(2000), change: set({ intercooler: 'no' }), watch: 'force' },
    { id: 'rev', text: 'revDiesel', at: full(2000), to: full(4800), watch: 'force' },
  ],
  cosworth_ca2006: [
    { id: 'slow', at: full(17000), to: full(6000), watch: 'power' },
    { id: 'roadCams', at: full(19000), change: set({ intakeOpen: 5, intakeClose: 40, exhaustOpen: 40, exhaustClose: 5 }), next: 8000, watch: 'power' },
    { id: 'altitude', text: 'mexico', at: full(17000), change: set({ altitude: 2200 }), watch: 'power' },
    { id: 'premium', text: 'pumpFuel', at: full(17000), change: set({ octane: 95 }), nothing: true, watch: 'power' },
  ],
};

const at = (presetId: string, p: Point): UiState => {
  const s = originalEngine(presetId);
  s.config.operating = { ...p };
  return s;
};
/** The engine an experiment compares with: as it comes, at the experiment's point or at another. */
export const experimentBefore = (presetId: string, x: Experiment, point: Point = x.at) => at(presetId, point);
/** The engine as the experiment leaves it. */
export function experimentAfter(presetId: string, x: Experiment): UiState {
  const s = at(presetId, x.to ?? x.at);
  x.change?.(s);
  return s;
}
