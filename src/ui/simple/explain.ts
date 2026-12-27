import type { EngineConfig } from '../../core/config';
import { diagnoseGeometry, diagnoseResult } from '../../core/diagnostics';
import { KNOCK } from '../../core/ecu';
import type { CycleResult } from '../../core/simulator';

/** A sentence about the engine: a key under `simple.now` and the figures in it. */
export interface Sentence {
  id: string;
  values?: Record<string, number>;
}

/** Below this share of the fuel's energy at the crank, the engine barely does more than turn itself. */
const BARELY = 0.12;
/** Intake pressure over the outside's: from here nearly all the air that fits gets in. */
const NEARLY_ALL = 0.97;
/** And below here the throttle plate is clearly in the way. */
const CHOKED = 0.8;
/** Boost asked for, Pa, from which the turbo is worth a word, and the share of it that counts as reached. */
const SOME_BOOST = 0.1e5, REACHED = 0.85;
/** Boost, Pa, below which it is not worth a figure. */
const NO_BOOST = 0.1e5;
/** Lambda up to which the diesel is on its smoke limit (1.3 on the preset), over the limit asked for. */
const AT_SMOKE_LIMIT = 1.04;
/**
 * And only with the pedal this far down: at part pedal lambda sits at the limit too, where the EGR takes
 * all the air to spare, and there more pedal does bring more fuel.
 */
const ALL_THE_FUEL = 0.9;
/** Spark held back by knock control, degrees, from which it is worth a word. */
const HELD_BACK = 3;

/**
 * What the engine is doing at the point simulated, in one to three sentences: how it gets its air and
 * fuel, then the one thing that stands out most. Only what the result shows.
 */
export function explain(e: EngineConfig, r: CycleResult): Sentence[] {
  const wrong = [...diagnoseGeometry(e), ...diagnoseResult(e, r)];
  // Too little pedal to pull is not a fault, and with it the charge is mostly burned gas.
  const pulls = r.torque >= 0;
  const stalls = pulls ? wrong.filter((d) => d.severity === 'stall') : [];
  if (stalls.some((d) => d.id !== 'tooDiluted') || wrong.some((d) => d.severity === 'impossible')) return [{ id: 'broken' }];
  if (stalls.length) return [{ id: 'rough' }];

  const out: Sentence[] = [];
  const inside = r.meanIntakePressure / e.ambient.pressure;
  const pedal = r.throttle;
  const boost = r.turbo?.boost ?? 0, asked = r.turbo?.target ?? 0;

  if (!pulls) out.push({ id: r.diesel ? 'brakingDiesel' : 'braking' });
  else if (r.diesel) {
    const lambda = Math.min(r.emissions.lambda, r.diesel.trappedLambda ?? Infinity);
    out.push(pedal >= ALL_THE_FUEL && lambda * (r.ecu?.phi ?? e.fuel.equivalenceRatio) < AT_SMOKE_LIMIT ? { id: 'dieselLimit' } : { id: 'dieselLean', values: { air: lambda } });
  } else if (r.brakeEfficiency < BARELY) out.push({ id: 'barely' });
  else if (asked < SOME_BOOST) {
    if (inside < CHOKED) out.push({ id: 'choked', values: { inside: 100 * inside } });
    else if (inside < NEARLY_ALL && pedal < 0.9) out.push({ id: 'partly', values: { inside: 100 * inside } });
    else if (r.turbo && pedal < 0.9) out.push({ id: 'turboWaiting' });
    else out.push({ id: pedal < 0.9 ? 'nearlyAll' : 'wideOpen' });
  }
  if (pulls && asked >= SOME_BOOST) {
    if (boost < NO_BOOST) out.push({ id: 'turboNone' });
    else if (boost < REACHED * asked) out.push({ id: 'turboShort', values: { boost: boost / 1e5 } });
    else out.push({ id: r.diesel ? 'turboDiesel' : 'turbo', values: { boost: boost / 1e5, more: (100 * boost) / e.ambient.pressure } });
  }

  const held = r.ecu?.knockRetard ?? 0;
  const limit = e.ecu?.enabled ? e.ecu.revLimit : Infinity;
  const own = (r.energy.friction + Math.max(r.energy.pumping, 0)) / r.energy.fuel;
  if (pulls && r.knock.occurs && (held < HELD_BACK || held >= KNOCK.maxRetard - 0.5)) out.push({ id: 'knock' });
  else if (r.rpm >= 0.95 * limit) out.push({ id: 'limiter', values: { limit } });
  else if (pulls && held >= HELD_BACK) out.push({ id: 'knockHeld', values: { degrees: held } });
  else if (pulls && r.brakeEfficiency >= BARELY && own >= 0.1) out.push({ id: 'friction', values: { litres: 10 * own } });
  else out.push({ id: 'pace', values: { times: (r.rpm / 120) * e.cylinders.count } });
  return out;
}
