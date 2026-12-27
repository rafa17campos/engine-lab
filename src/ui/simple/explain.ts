import type { EngineConfig } from '../../core/config';
import { type Diagnostic, diagnoseGeometry, diagnoseResult, knockAtEdge, LOAD_WARN } from '../../core/diagnostics';
import type { CycleResult } from '../../core/simulator';
import { FLAT_OUT } from './engines';

/** All there is to say of an engine: keys under `simple.now`. */
export const SENTENCES = [
  'broken', 'unsettled', 'rough', 'diluted', 'braking', 'brakingDiesel', 'holdingBack', 'barely', 'choked', 'partly', 'nearlyAll', 'wideOpen',
  'turboWaiting', 'turbo', 'turboDiesel', 'turboShort', 'turboNone', 'turboChoked', 'turboRestricted', 'dieselLean', 'dieselLimit', 'dieselSmoke',
  'knock', 'knockEdge', 'knockHeld', 'limiter', 'friction', 'pace',
] as const;
export type SentenceId = (typeof SENTENCES)[number];

/** A sentence about the engine and the figures in it. */
export interface Sentence {
  id: SentenceId;
  values?: Record<string, number>;
}

/** Below this share of the fuel's energy at the crank, the engine barely does more than turn itself. */
const BARELY = 0.12;
/** Intake pressure over the outside's: from here nearly all the air that fits gets in. */
const NEARLY_ALL = 0.97;
/** And below here the throttle plate is clearly in the way. */
const CHOKED = 0.8;
/** Boost asked for, Pa, from which the turbo is worth a word (and from which the diagnosis checks that it gets there). */
const SOME_BOOST = 0.1e5;
/** Boost, Pa, below which it is not worth a figure. */
const NO_BOOST = 0.1e5;
/** Lambda up to which the diesel is on its smoke limit (1.3 on the preset), over the limit asked for. */
const AT_SMOKE_LIMIT = 1.04;
/** And only with that limit near where smoke starts, in times that lambda: one set far above it keeps fuel back for no smoke. */
const NEAR_SMOKE = 1.15;
/**
 * And only with the pedal this far down: at part pedal lambda sits at the limit too, where the EGR takes
 * all the air to spare, and there more pedal does bring more fuel.
 */
const ALL_THE_FUEL = 0.9;
/** Spark held back by knock control, degrees, from which it is worth a word. */
const HELD_BACK = 3;
/** Pedal from which it cannot be called little, nor be to blame for an engine that does not pull. */
const HALFWAY = 0.5;
/**
 * Share of the fuel burned in time below which the engine cannot be said to burn it at all. An engine
 * that works never gets near it: on the cards, with the pedal released, it stays above 0.35.
 */
export const HARDLY_FIRES = 0.1;
/** And how far down the pedal is when what is left of it changes next to nothing: it cannot be what is in the way. */
const FLOORED = 0.9;

/**
 * What the engine is doing at the point simulated, in one to three sentences: how it gets its air and
 * fuel, then the one thing that stands out most. Only what the result shows.
 */
export function explain(e: EngineConfig, r: CycleResult): Sentence[] {
  const geometry = diagnoseGeometry(e), wrong = [...geometry, ...diagnoseResult(e, r)];
  const found = (id: string) => wrong.some((d) => d.id === id);
  // Too little pedal to pull is not a fault, and with it the charge is mostly burned gas.
  const pulls = r.torque >= 0;
  const inside = r.meanIntakePressure / e.ambient.pressure;
  const pedal = r.throttle;
  const choked = inside < CHOKED && pedal < FLOORED;
  // Whether the pedal is what leaves it short: of air, or of fuel in a diesel, which has no throttle.
  const little = pedal < HALFWAY && (choked || !!r.diesel);
  // With it nearly shut the little that gets in burns so slowly that the exhaust valve cuts it short.
  const slowFire = little && !r.diesel && r.burnedAtExhaustOpen > HARDLY_FIRES;
  // Not pulling is no fault with more pedal to press; the stalls that come with too little of it, only with too little of it.
  const braking = (id: string) => !pulls && pedal < FLOORED && (id === 'negativeTorque' || id === 'negativeTorqueDiesel' || (little && (id === 'tooDiluted' || (id === 'misfire' && slowFire))));
  const stalls = (list: Diagnostic[]) => list.filter((d) => d.severity === 'stall' && !braking(d.id));
  if (stalls(geometry).length || wrong.some((d) => d.severity === 'impossible')) return [{ id: 'broken' }];
  // Stopped before it settled (a turbo still speeding up, say): what it is like on the way says nothing.
  if (!r.converged) return [{ id: 'unsettled' }];
  if (stalls(wrong).some((d) => !(d.id === 'tooDiluted' || (d.id === 'misfire' && slowFire)))) return [{ id: 'broken' }];

  const out: Sentence[] = [];
  // Still pulling, but only just: from here down to where it brakes it goes by jerks.
  if (stalls(wrong).length) return [{ id: little ? 'rough' : 'diluted', values: { burned: 100 * r.residualFraction } }];
  const boost = r.turbo?.boost ?? 0, asked = r.turbo?.target ?? 0;

  if (!pulls) out.push({ id: !little ? 'holdingBack' : r.diesel ? 'brakingDiesel' : 'braking' });
  else if (r.diesel) {
    const lambda = Math.min(r.emissions.lambda, r.diesel.trappedLambda ?? Infinity);
    if (found('smoke')) out.push({ id: 'dieselSmoke' });
    else {
      // Without the ECU nobody watches the smoke: the fuel is what was set.
      const held = !!e.ecu?.enabled && !!r.ecu && lambda * r.ecu.phi < AT_SMOKE_LIMIT && lambda < NEAR_SMOKE * LOAD_WARN.smokeLambda;
      out.push(pedal >= ALL_THE_FUEL && held ? { id: 'dieselLimit' } : { id: 'dieselLean', values: { air: lambda } });
    }
  } else if (r.brakeEfficiency < BARELY) out.push({ id: 'barely' });
  else if (asked <= SOME_BOOST) {
    if (choked) out.push({ id: 'choked', values: { inside: 100 * inside } });
    else if (inside < NEARLY_ALL && pedal < FLOORED) out.push({ id: 'partly', values: { inside: 100 * inside } });
    else if (r.turbo && pedal < FLOORED) out.push({ id: 'turboWaiting' });
    else out.push({ id: pedal < FLAT_OUT ? 'nearlyAll' : 'wideOpen' });
  }
  if (pulls && asked > SOME_BOOST) {
    const values = { boost: boost / 1e5 };
    // Short of what is asked, as the diagnosis judges it, and why: only without another reason is it the exhaust gas.
    if (!found('boostShort')) out.push({ id: r.diesel ? 'turboDiesel' : 'turbo', values });
    else if (found('restrictorLimit')) out.push({ id: 'turboRestricted', values });
    else if (found('compressorChoke')) out.push({ id: 'turboChoked', values });
    else out.push(boost < NO_BOOST ? { id: 'turboNone' } : { id: 'turboShort', values });
  }

  const held = r.ecu?.knockRetard ?? 0;
  const limit = e.ecu?.enabled ? e.ecu.revLimit : Infinity;
  const own = (r.energy.friction + Math.max(r.energy.pumping, 0)) / r.energy.fuel;
  if (pulls && r.knock.occurs) out.push({ id: knockAtEdge(e, r) ? 'knockEdge' : 'knock' });
  else if (r.rpm >= 0.95 * limit) out.push({ id: 'limiter', values: { limit } });
  else if (pulls && held >= HELD_BACK && !wrong.some((d) => d.severity === 'damage')) out.push({ id: 'knockHeld', values: { degrees: held } });
  else if (pulls && r.brakeEfficiency >= BARELY && own >= 0.1) out.push({ id: 'friction', values: { litres: 10 * own } });
  else out.push({ id: 'pace', values: { times: (r.rpm / 120) * e.cylinders.count } });
  return out;
}
