/**
 * A short drive on a map that touches everything the live model does: a pull in a high gear (nothing
 * held back by the tyres), pulling away, the automatic box up and down, the brakes, neutral with the
 * limiter, idle. Its end figures are kept with the
 * measured precision (src/ui/live/precision.json): if they no longer come out the same, the map,
 * the vehicle or the live model has changed and the precision has to be measured again.
 */
import type { EngineConfig } from '../src/core/config';
import { defaultVehicle } from '../src/core/drive';
import type { EngineMap } from '../src/core/engineMap';
import { askGear, LIVE, liveModel, startLive, stepLive } from '../src/core/liveDrive';

/** Metres driven, grams burnt, engine speed after each stretch. */
export function liveProbe(id: string, e: EngineConfig, map: EngineMap): number[] {
  const m = liveModel(e, map, defaultVehicle(id));
  let s = { ...startLive(m, { gear: Math.min(3, m.vehicle.gears.length - 1), rpm: 0.4 * m.revLimit, pedal: 0.2 }), automatic: false };
  const out: number[] = [];
  const go = (seconds: number, pedal: number, brake = 0) => {
    for (let i = 0; i < Math.round(seconds / LIVE.dt); i++) s = stepLive(m, s, { pedal, brake });
    out.push(...[s.distance, 1e3 * s.fuel, s.rpm].map((x) => Number(x.toPrecision(9))));
  };
  go(3, 1);
  s = startLive(m);
  go(5, 1);
  go(3, 0.2);
  go(1, 1);
  go(1, 0, 0.5);
  s = askGear(m, s, 'neutral');
  go(1.5, 1);
  go(3, 0);
  return out;
}

/** Rounding aside (not every machine's last digits agree), the same drive. */
export const sameProbe = (a: number[], b: number[]): boolean => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= 1e-6 * Math.abs(x) + 1e-6);
