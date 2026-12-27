/**
 * What real-time driving loses against the full model: the same manoeuvres (same start, pedal,
 * vehicle and gear changes) through drive.ts, cycle by cycle, and through liveDrive.ts on the map
 * shipped with each preset.
 *
 *   npx tsx scripts/live-check.ts [preset,…] [out.json]      (JOBS=n processes at once)
 *
 * With an output file (src/ui/live/precision.json) it writes the figures the app shows and prints the
 * README's table; the presets not run stay in it as they were. MOVES=floor,gears runs only those
 * manoeuvres, for a look: such figures are not written. Both models run as the road test is: no
 * limit to what the tyres pass, no inertia of the wheels, one idle speed for every engine. The
 * Formula 1 engines run 18-25 times slower than real time, so they do shorter
 * manoeuvres. Each manoeuvre is a process of its own (JOB=preset:manoeuvre, used by the parent).
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { cloneConfig } from '../src/core/config';
import { defaultVehicle, drive, DRIVE, pedalAt, PedalPoint, Vehicle } from '../src/core/drive';
import { EngineMap, mapKey } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { LIVE, liveModel, startLive, stepLive } from '../src/core/liveDrive';
import { initWasmSync } from '../src/core/wasmSim';
import { mapHash } from '../src/ui/mapCache';
import { liveProbe } from './live-probe';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));

type Move = { gear?: number; /** Share of the rev limit. */ from: number; seconds: number; pedal: PedalPoint[]; changes?: boolean };
/** Times for a road engine; `k` shortens them for the slow ones. */
const moves = (k: number): Record<string, Move> => ({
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
const MOVES = ['floor', 'tip', 'part', 'gears', 'neutral'] as const;
const pace = (id: string) => { const lim = PRESETS[id].ecu!.revLimit; return lim > 14000 && PRESETS[id].cylinders.count > 4 ? 0.3 : lim > 10000 ? 0.6 : 1; };

export interface Compared {
  /** Root mean square of the torque difference cycle by cycle, % of the peak torque. */
  torque: number;
  /** Speed at the end, km/h (rpm in neutral). */
  end: [number, number];
  /** Time to the speed at which the full model has done 80 % of its gain, s (absent if it does not gain). */
  time?: [number, number];
  /** From the pedal to 90 % of the most torque it reaches, s. */
  response?: [number, number];
  /** Fuel used, g. */
  fuel: [number, number];
}

function shippedMap(id: string): EngineMap {
  const key = mapKey(cloneConfig(PRESETS[id]));
  const map = JSON.parse(readFileSync(`public/maps/${mapHash(key)}.json`, 'utf8')) as EngineMap;
  if (map.key !== key) throw new Error(`${id}: the shipped map is of another engine`);
  return map;
}

function compare(id: string, name: string): Compared & { trace?: unknown } {
  const e = cloneConfig(PRESETS[id]);
  const map = shippedMap(id);
  const mv = moves(pace(id))[name];
  const lim = e.ecu!.revLimit;
  const v: Vehicle = { ...defaultVehicle(id), mode: mv.gear === undefined ? 'neutral' : 'car', gear: mv.gear ?? 1 };
  const startRpm = Math.max(Math.round(mv.from * lim), 1600);
  const fullLoad = map.rpms.map((rpm, i) => ({ rpm, torque: map.points[i][map.pedals.length - 1].torque }));
  // The road test has no rotating wheels, no limit to what the tyres pass and one idle speed for all.
  const m = liveModel(e, map, { ...v, traction: Infinity }, { rotatingMass: 0, idle: DRIVE.idleRpm });
  const full = drive(e, {
    vehicle: v, startRpm, duration: mv.seconds, pedal: mv.pedal,
    shift: mv.changes ? { box: m.box, mode: 'optimal', rpm: lim, time: m.shiftTime, fullLoad } : undefined,
  }).samples;

  let s = { ...startLive(m, mv.gear === undefined ? { neutral: true, rpm: startRpm, pedal: mv.pedal[0].pedal } : { gear: mv.gear, rpm: startRpm, pedal: mv.pedal[0].pedal }), automatic: !!mv.changes };
  const live: { t: number; torque: number; speed: number; rpm: number; boost: number; fuel: number; gear: number }[] = [];
  let sum = 0;
  const trace: number[][] = [];
  for (const c of full) {
    // The live model over the same cycle: its mean torque against the cycle's.
    let torque = 0, k = 0;
    // The full model gives the speeds a cycle starts at: these have to be from the same moment.
    const { rpm, speed } = s;
    while (s.t < c.t + c.dt - LIVE.dt / 2) { s = stepLive(m, s, { pedal: pedalAt(mv.pedal, s.t), brake: 0 }); torque += s.torque; k++; }
    torque = k ? torque / k : s.torque;
    live.push({ t: c.t, torque, speed, rpm, boost: s.boost, fuel: s.fuel, gear: s.gear + 1 });
    sum += (torque - c.torque) ** 2 * c.dt;
    trace.push([c.t, c.pedal, c.rpm, rpm, c.torque, torque, c.boost / 1e5, s.boost / 1e5, c.speed * 3.6, speed * 3.6, c.fuelPerCycle * (c.rpm / 120) * 1e3, s.fuelRate * 1e3, c.gear, s.gear + 1, c.fuelCut ? 1 : 0, s.cut ? 1 : 0]);
  }
  const end = full[full.length - 1], endLive = live[live.length - 1];
  const peak = Math.max(...fullLoad.map((p) => p.torque));
  const car = mv.gear !== undefined;
  const out: Compared & { trace?: unknown } = {
    torque: (100 * Math.sqrt(sum / (end.t + end.dt))) / peak,
    end: car ? [end.speed * 3.6, endLive.speed * 3.6] : [Math.max(...full.map((c) => c.rpm)), Math.max(...live.map((c) => c.rpm))],
    fuel: [1e3 * full.reduce((a, c) => a + c.fuelPerCycle, 0), 1e3 * s.fuel],
  };
  if (car && (name === 'floor' || name === 'gears')) {
    const goal = full[0].speed + 0.8 * (Math.max(...full.map((c) => c.speed)) - full[0].speed);
    const when = (xs: { t: number; speed: number }[]) => { const i = xs.findIndex((c) => c.speed >= goal); if (i <= 0) return NaN; const a = xs[i - 1], b = xs[i]; return a.t + ((b.t - a.t) * (goal - a.speed)) / (b.speed - a.speed); };
    out.time = [when(full), when(live)];
  }
  if (name === 'floor') {
    const step = 0.35;
    // The most torque in the first two seconds, so that the end of the range does not count.
    const when = (xs: { t: number; torque: number }[]) => { const y = xs.filter((c) => c.t > step && c.t < step + 2); const top = Math.max(...y.map((c) => c.torque)); return y.find((c) => c.torque >= 0.9 * top)!.t - step; };
    out.response = [when(full), when(live)];
  }
  if (process.env.TRACE) out.trace = trace;
  return out;
}

if (process.env.JOB) {
  const [id, name] = process.env.JOB.split(':');
  process.stdout.write(JSON.stringify(compare(id, name)));
} else {
  const [which, out] = process.argv.slice(2);
  if (out && process.env.MOVES) { console.error('MOVES runs only some manoeuvres: its figures are not written to a file.'); process.exit(1); }
  const ids = which && which !== 'all' ? which.split(',') : Object.keys(PRESETS);
  const only = process.env.MOVES?.split(',') ?? [...MOVES];
  const jobs = ids.flatMap((id) => only.map((name) => ({ id, name })))
    // Longest first, so that the last ones do not leave cores idle.
    .sort((a, b) => PRESETS[b.id].cylinders.count * PRESETS[b.id].ecu!.revLimit * (b.name === 'gears' ? 2 : 1) - PRESETS[a.id].cylinders.count * PRESETS[a.id].ecu!.revLimit * (a.name === 'gears' ? 2 : 1));
  const results: Record<string, Record<string, Compared & { trace?: number[][] }>> = Object.fromEntries(ids.map((id) => [id, {}]));
  const t0 = performance.now();
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const { id, name } = jobs[next++];
      await new Promise<void>((resolve, reject) => {
        execFile(process.execPath, [...process.execArgv, process.argv[1]], { env: { ...process.env, JOB: `${id}:${name}` }, maxBuffer: 1 << 26 }, (err, stdout, stderr) => {
          if (err) { reject(new Error(`${id} ${name}: ${stderr}`)); return; }
          results[id][name] = JSON.parse(stdout);
          resolve();
        });
      });
    }
  };
  await Promise.all(Array.from({ length: Number(process.env.JOBS ?? Math.max(1, availableParallelism() - 1)) }, worker));
  const f = (x: number | undefined, d = 1) => (x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(d));
  console.log(`${jobs.length} manoeuvres in ${((performance.now() - t0) / 1000).toFixed(0)} s; full / live`);
  for (const id of ids) for (const name of only) {
    const r = results[id][name];
    console.log(`${id.padEnd(18)} ${name.padEnd(8)} torque ${f(r.torque)} %  end ${f(r.end[0])} / ${f(r.end[1])}  time ${f(r.time?.[0], 2)} / ${f(r.time?.[1], 2)}  response ${f(r.response?.[0], 2)} / ${f(r.response?.[1], 2)}  fuel ${f(r.fuel[0], 2)} / ${f(r.fuel[1], 2)} g`);
    if (r.trace) for (const row of r.trace.filter((_, i) => i % Number(process.env.TRACE) === 0)) console.log('   ' + row.map((x, i) => x.toFixed(i === 0 || i === 1 || i === 6 || i === 7 || i === 10 || i === 11 ? 2 : i >= 12 ? 0 : 1)).join('\t'));
  }
  if (out) {
    const presets = Object.fromEntries(ids.map((id) => {
      const e = cloneConfig(PRESETS[id]);
      const r = results[id];
      const round = (x: number, d = 2) => Number(x.toFixed(d));
      const rel = (p: [number, number]) => round(100 * (p[1] / p[0] - 1), 1);
      const fuel = Object.values(r).reduce((a, c) => [a[0] + c.fuel[0], a[1] + c.fuel[1]] as [number, number], [0, 0] as [number, number]);
      return [id, {
        /** What they were measured on: the map's content, and a drive on it with the live model of the time. */
        map: mapHash(JSON.stringify(shippedMap(id))), probe: liveProbe(id, e, shippedMap(id)),
        /** Torque difference, rms over the manoeuvres in gear, % of the peak. */
        torque: round(Math.sqrt((['floor', 'tip', 'part', 'gears'] as const).reduce((a, n) => a + r[n].torque ** 2, 0) / 4), 1),
        torqueFree: round(r.neutral.torque, 1),
        /** Full pedal through the gears: speed at the end (km/h) and time to 80 % of the gain (s), full model and live. */
        speed: r.gears.end.map((x) => round(x, 1)), time: r.gears.time!.map((x) => round(x)),
        response: r.floor.response!.map((x) => round(x)),
        fuel: rel(fuel),
        manoeuvres: Object.fromEntries(MOVES.map((n) => [n, r[n]] as const).map(([n, c]) => [n, { torque: round(c.torque, 1), end: c.end.map((x) => round(x, 1)), time: c.time?.map((x) => round(x)), fuel: rel(c.fuel) }])),
      }];
    }));
    // Those not run this time keep their figures, in the presets' order.
    const before: Record<string, unknown> = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')).presets : {};
    const all = { ...before, ...presets };
    const kept = Object.fromEntries(Object.keys(PRESETS).filter((id) => id in all).map((id) => [id, all[id as keyof typeof all]]));
    writeFileSync(out, JSON.stringify({ madeWith: 'scripts/live-check.ts', about: 'Real-time driving on the learned map against the full model, preset by preset. Pairs are [full model, real time].', presets: kept }, null, 1) + '\n');
    const pair = (p: number[], d: number) => p.map((x) => x.toFixed(d)).join(' / ');
    console.log('\n| Engine | Steady pedal | In gear | Neutral | Speed, km/h | Time, s | Response, s | Fuel |\n|---|---|---|---|---|---|---|---|');
    for (const [id, p] of Object.entries(presets)) console.log(`| ${id} | ${p.manoeuvres.part.torque.toFixed(1)} % | ${p.torque.toFixed(1)} % | ${p.torqueFree.toFixed(1)} % | ${pair(p.speed, 0)} | ${pair(p.time, 2)} | ${pair(p.response, 2)} | ${p.fuel > 0 ? '+' : ''}${p.fuel.toFixed(1)} % |`);
    console.log('\nNeutral, most rpm: ' + Object.entries(presets).map(([id, p]) => `${id} ${pair(p.manoeuvres.neutral.end, 0)}`).join(', '));
  }
}
