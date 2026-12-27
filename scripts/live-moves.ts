/**
 * The manoeuvres that measure real-time driving against the full model, with the live half of them.
 * Shared by scripts/live-check.ts, which drives both halves, and tests/livePrecision.test.ts, which
 * finds out cheaply whether the figures kept in src/ui/live/precision.json still are of what there
 * is (`evidence`).
 */
import { readFileSync } from 'node:fs';
import { createSimulator } from '../src/core/backend';
import { cloneConfig, type EngineConfig } from '../src/core/config';
import { defaultVehicle, drive, DRIVE, type DriveSpec, pedalAt, type PedalPoint } from '../src/core/drive';
import { type EngineMap, mapKey } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { LIVE, liveModel, type LiveModel, type LiveState, startLive, stepLive } from '../src/core/liveDrive';
import type { CycleResult } from '../src/core/simulator';
import { type Measured, MOVES, type MoveName, worstFuel } from '../src/ui/live/precision';
import { mapHash, mapSums, sameSums } from '../src/ui/mapCache';

/** No `gear`: in neutral. `from`: engine speed to start at, share of the rev limit. */
export type Move = { gear?: number; from: number; seconds: number; pedal: PedalPoint[]; changes?: boolean };

/** Times for a road engine; `k` shortens them for the slow ones. */
export const moves = (k: number): Record<MoveName, Move> => ({
  // Flooring it in one gear, from a light pedal.
  floor: { gear: 2, from: 0.3, seconds: 4 * k, pedal: [{ t: 0, pedal: 0.15 }, { t: 0.3, pedal: 0.15 }, { t: 0.35, pedal: 1 }] },
  // Half pedal in and out again: the overrun and the way back.
  tip: { gear: 1, from: 0.4, seconds: 4 * k, pedal: [{ t: 0, pedal: 0.1 }, { t: 0.3 * k, pedal: 0.1 }, { t: 0.3 * k + 0.05, pedal: 0.5 }, { t: 1.5 * k, pedal: 0.5 }, { t: 1.5 * k + 0.05, pedal: 0 }, { t: 2.7 * k, pedal: 0 }, { t: 2.7 * k + 0.05, pedal: 0.5 }] },
  // A steady foot at part pedal.
  part: { gear: 2, from: 0.35, seconds: 4 * k, pedal: [{ t: 0, pedal: 0.25 }] },
  // Full pedal through the gears, changing at the best points.
  gears: { gear: 0, from: 0.4, seconds: 8 * k, pedal: [{ t: 0, pedal: 1 }], changes: true },
  // Two blips in neutral.
  neutral: { from: 0.25, seconds: 2.4 * k, pedal: [{ t: 0, pedal: 0.05 }, { t: 0.2 * k, pedal: 0.05 }, { t: 0.2 * k + 0.05, pedal: 0.6 }, { t: 0.6 * k, pedal: 0.6 }, { t: 0.6 * k + 0.05, pedal: 0 }, { t: 1.4 * k, pedal: 0 }, { t: 1.4 * k + 0.05, pedal: 1 }, { t: 1.8 * k, pedal: 1 }, { t: 1.8 * k + 0.05, pedal: 0 }] },
});
/** The Formula 1 engines run 18-25 times slower than real time: shorter manoeuvres for them and for the CBR. */
export const pace = (id: string): number => { const lim = PRESETS[id].ecu!.revLimit; return lim > 14000 && PRESETS[id].cylinders.count > 4 ? 0.3 : lim > 10000 ? 0.6 : 1; };

export function shippedMap(id: string): EngineMap {
  const key = mapKey(cloneConfig(PRESETS[id]));
  const map = JSON.parse(new TextDecoder().decode(readFileSync(`public/maps/${mapHash(key)}.json`))) as EngineMap;
  if (map.key !== key) throw new Error(`${id}: the shipped map is of another engine`);
  return map;
}

/** The same drive for both models. */
export interface Both {
  /** What the full model is asked for. */
  spec: DriveSpec;
  /** The live model, where it starts and its next step. */
  model: LiveModel;
  first: LiveState;
  step: (s: LiveState) => LiveState;
}

/**
 * Both run as the road test does: no limit to what the tyres pass, no inertia of the wheels, one
 * idle speed for every engine.
 */
export function both(id: string, e: EngineConfig, map: EngineMap, mv: Move): Both {
  const car = mv.gear !== undefined;
  const vehicle = { ...defaultVehicle(id), mode: car ? 'car' as const : 'neutral' as const, gear: mv.gear ?? 1 };
  const limit = e.ecu!.revLimit;
  const startRpm = Math.max(Math.round(mv.from * limit), 1600);
  const model = liveModel(e, map, { ...vehicle, traction: Infinity }, { rotatingMass: 0, idle: DRIVE.idleRpm });
  const fullLoad = map.rpms.map((rpm, i) => ({ rpm, torque: map.points[i][map.pedals.length - 1].torque }));
  const at = { rpm: startRpm, pedal: mv.pedal[0].pedal };
  return {
    spec: {
      vehicle, startRpm, duration: mv.seconds, pedal: mv.pedal,
      shift: mv.changes ? { box: model.box, mode: 'optimal', rpm: limit, time: model.shiftTime, fullLoad } : undefined,
    },
    model,
    first: { ...startLive(model, car ? { gear: vehicle.gear, ...at } : { neutral: true, ...at }), automatic: !!mv.changes },
    step: (s) => stepLive(model, s, { pedal: pedalAt(mv.pedal, s.t), brake: 0 }),
  };
}

const short = (xs: number[]) => xs.map((x) => Number(x.toPrecision(9)));

/** What the full model is asked for in every manoeuvre. */
export const asked = (id: string, e: EngineConfig, map: EngineMap): DriveSpec[] => MOVES.map((name) => both(id, e, map, moves(pace(id))[name]).spec);

/** The same in short, less what the map gives and the tyres, which neither half has. */
export function movesHash(specs: DriveSpec[]): string {
  return mapHash(JSON.stringify(specs.map(({ vehicle, shift, ...rest }) => {
    const { traction: _t, grip: _g, downforceArea: _d, ...car } = vehicle;
    return { ...rest, vehicle: car, shift: shift && { ...shift, fullLoad: undefined } };
  })));
}

/** The live half of every manoeuvre: metres, grams, engine speed at the end and rms torque. */
export function liveHalf(id: string, e: EngineConfig, map: EngineMap): number[] {
  return short(MOVES.flatMap((name) => {
    const mv = moves(pace(id))[name];
    const { first, step } = both(id, e, map, mv);
    let s = first, square = 0;
    const n = Math.round(mv.seconds / LIVE.dt);
    for (let i = 0; i < n; i++) { s = step(s); square += s.torque ** 2; }
    return [s.distance, 1e3 * s.fuel, s.rpm, Math.sqrt(square / n)];
  }));
}

/** Computed once, however many presets ask for it. */
const once = new Map<string, number[]>();
const kept = (key: string, make: () => number[]): number[] => { let x = once.get(key); if (!x) once.set(key, (x = short(make()))); return x; };

/**
 * The other half would take minutes, so two samples stand for it. The first is of how drive.ts
 * drives: the engine cheapest to compute (one cylinder) through a gear change at full pedal and the
 * pedal lifted. Speed, grams, engine speed, rms torque and gear. Needs the wasm core started.
 */
export const driveSample = (): number[] => kept('drive', () => {
  const id = 'yamaha_sr500';
  const e = cloneConfig(PRESETS[id]);
  const { spec } = both(id, e, shippedMap(id), { gear: 0, from: 0.92, seconds: 1.5, pedal: [{ t: 0, pedal: 1 }, { t: 1.2, pedal: 1 }, { t: 1.25, pedal: 0 }], changes: true });
  const cycles = drive(e, spec).samples;
  const last = cycles[cycles.length - 1];
  const time = last.t + last.dt;
  return [last.speed, 1e3 * cycles.reduce((a, c) => a + c.fuelPerCycle, 0), last.rpm, Math.sqrt(cycles.reduce((a, c) => a + c.torque ** 2 * c.dt, 0) / time), last.gear];
});

/** Cycles, engine speed from and to (share of the rev limit) and pedal; with no pedal the fuel is cut. */
const OWN_CYCLES: [number, number, number, number][] = [
  [2, 0.55, 0.55, 0.3], // a light pedal
  [5, 0.6, 0.9, 1], // floored
  [2, 0.89, 0.87, 0], // the change up, with the fuel cut
  [3, 0.5, 0.51, 1], // the next gear
  [2, 0.51, 0.5, 0], // the pedal lifted
  [2, 0.5, 0.5, 0.5], // and back
];

/**
 * The second is of the simulator between steady points, for the engines with a turbo, the diesel among
 * them: some cycles of each at the engine speeds and pedals of a gear change and of the pedal lifted.
 * They are given and not driven, and it starts before the engine has settled, which with a turbo is
 * what takes long: here it only has to come out the same. Grams, rms torque and mean boost.
 */
export const cycleSample = (id: string): number[] => (!PRESETS[id].turbo?.enabled ? [] : kept(id, () => {
  const e = cloneConfig(PRESETS[id]);
  const limit = e.ecu!.revLimit;
  e.operating = { ...e.operating, rpm: OWN_CYCLES[0][1] * limit, throttle: OWN_CYCLES[0][3] };
  const sim = createSimulator(e, { trace: false, refine: false, maxCycles: 3 });
  try {
    sim.run();
    sim.beginTransient();
    const cycles = OWN_CYCLES.flatMap(([n, from, to, pedal]) => Array.from({ length: n }, (_, i) => {
      sim.fuelCut = pedal === 0;
      sim.setOperating(limit * (from + ((to - from) * i) / (n - 1)), Math.max(pedal, 0.005)); // shut: what drive.ts leaves open
      return sim.step(false);
    }));
    const mean = (f: (c: CycleResult) => number) => cycles.reduce((a, c) => a + f(c), 0) / cycles.length;
    return [1e3 * cycles.length * mean((c) => c.fuelPerCycle), Math.sqrt(mean((c) => c.torque ** 2)), mean((c) => c.turbo!.boost)];
  } finally {
    sim.free?.();
  }
}));

/** What a preset's figures were measured on. If any of it changes, they have to be measured again. */
export type Evidence = Pick<Measured, 'map' | 'moves' | 'live' | 'full'>;
export const evidence = (id: string, e: EngineConfig, map: EngineMap): Evidence =>
  ({ map: mapSums(map), moves: movesHash(asked(id, e, map)), live: liveHalf(id, e, map), full: [...driveSample(), ...cycleSample(id)] });

/** Not every machine's last digits agree, and the full model carries them through every cycle. */
const alike = (a: number[], b: number[], share: number): boolean => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= share * Math.abs(x) + 1e-6);

/** What has changed since the figures were measured, in words; empty if nothing. */
export function changed(was: Evidence, now: Evidence): string[] {
  return [
    ...(!sameSums(was.map, now.map) ? ['another map'] : []),
    ...(was.moves !== now.moves ? ['other manoeuvres or vehicle'] : []),
    ...(!alike(was.live, now.live, 1e-5) ? ['the live model drives differently'] : []),
    ...(!alike(was.full, now.full, 1e-4) ? ['the full model drives differently'] : []),
  ];
}

/** The figures of a preset as the README's table has them, after its name. */
export function tableCells(p: Measured): string[] {
  const pair = (x: number[], d: number) => x.map((y) => y.toFixed(d)).join(' / ');
  const signed = (x: number) => `${x > 0 ? '+' : ''}${x.toFixed(1)} %`;
  const worst = worstFuel(p);
  return [`${p.manoeuvres.part.torque.toFixed(1)} %`, `${p.torque.toFixed(1)} %`, `${p.torqueFree.toFixed(1)} %`, pair(p.speed, 0), pair(p.time, 2), pair(p.response, 2), signed(p.fuel), `${signed(worst.fuel)}, ${worst.move}`];
}
export const TABLE_HEAD = ['Engine', 'Steady pedal', 'In gear', 'Neutral', 'Speed, km/h', 'Time, s', 'Response, s', 'Fuel, all', 'Fuel, worst run'];
