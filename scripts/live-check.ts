/**
 * What real-time driving loses against the full model: the same manoeuvres (same start, pedal,
 * vehicle and gear changes) through drive.ts, cycle by cycle, and through liveDrive.ts on the map
 * shipped with each preset.
 *
 *   npx tsx scripts/live-check.ts [preset,…] [out.json]      (JOBS=n processes at once)
 *
 * With an output file (src/ui/live/precision.json) it writes the figures the app shows and prints the
 * README's table; the presets not run stay in it as they were. MOVES=floor,gears runs only those
 * manoeuvres, for a look, and TRACE=n prints one cycle in n: such figures are not written. The
 * manoeuvres are in live-moves.ts. The Formula 1 engines run 18-25 times slower than real time, so
 * they do shorter ones. Each manoeuvre is a process of its own (JOB=preset:manoeuvre, used by the
 * parent).
 *
 *   ECU=off npx tsx scripts/live-check.ts vw_14tsi,psa_dw10cted4
 *
 * compares them without the ECU instead: it learns the map of the engine like that (some minutes)
 * and drives both models flat out from first for 12 s. Those are the figures the README gives.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { cloneConfig, type EngineConfig } from '../src/core/config';
import { drive } from '../src/core/drive';
import { assembleMap, type EngineMap, jobWeight, mapJobs, runMapJob } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { LIVE } from '../src/core/liveDrive';
import { initWasmSync } from '../src/core/wasmSim';
import { MOVES, type Measured } from '../src/ui/live/precision';
import { both, evidence, fullSample, type Move, moves, pace, shippedMap, TABLE_HEAD, tableCells } from './live-moves';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));

interface Compared {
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
  /** When each gear change ends, s, and the most engine speed. */
  changes: [number[], number[]];
  most: [number, number];
  trace?: number[][];
}

function compare(e: EngineConfig, map: EngineMap, id: string, name: string, mv: Move): Compared {
  const { spec, first, step } = both(id, e, map, mv);
  const full = drive(e, spec).samples;

  let s = first;
  const live: { t: number; torque: number; speed: number; rpm: number }[] = [];
  const changes: Compared['changes'] = [full.filter((c, i) => i > 0 && c.gear !== full[i - 1].gear).map((c) => c.t), []];
  let sum = 0;
  const trace: number[][] = [];
  for (const c of full) {
    // The live model over the same cycle: its mean torque against the cycle's.
    let torque = 0, k = 0;
    // The full model gives the speeds a cycle starts at: these have to be from the same moment.
    const { rpm, speed } = s;
    while (s.t < c.t + c.dt - LIVE.dt / 2) {
      const n = step(s);
      if (n.gear !== s.gear) changes[1].push(n.t);
      s = n;
      torque += s.torque;
      k++;
    }
    torque = k ? torque / k : s.torque;
    live.push({ t: c.t, torque, speed, rpm });
    sum += (torque - c.torque) ** 2 * c.dt;
    trace.push([c.t, c.pedal, c.rpm, rpm, c.torque, torque, c.boost / 1e5, s.boost / 1e5, c.speed * 3.6, speed * 3.6, c.fuelPerCycle * (c.rpm / 120) * 1e3, s.fuelRate * 1e3, c.gear, s.gear + 1, c.fuelCut ? 1 : 0, s.cut ? 1 : 0]);
  }
  const end = full[full.length - 1], endLive = live[live.length - 1];
  const peak = Math.max(...map.points.map((row) => row[row.length - 1].torque));
  const most: [number, number] = [Math.max(...full.map((c) => c.rpm)), Math.max(...live.map((c) => c.rpm))];
  const car = mv.gear !== undefined;
  const out: Compared = {
    torque: (100 * Math.sqrt(sum / (end.t + end.dt))) / peak,
    end: car ? [end.speed * 3.6, endLive.speed * 3.6] : most,
    fuel: [1e3 * full.reduce((a, c) => a + c.fuelPerCycle, 0), 1e3 * s.fuel],
    changes, most,
  };
  if (name === 'floor' || name === 'gears') {
    const goal = full[0].speed + 0.8 * (Math.max(...full.map((c) => c.speed)) - full[0].speed);
    const when = (xs: { t: number; speed: number }[]) => { const i = xs.findIndex((c) => c.speed >= goal); if (i <= 0) return NaN; const a = xs[i - 1], b = xs[i]; return a.t + ((b.t - a.t) * (goal - a.speed)) / (b.speed - a.speed); };
    out.time = [when(full), when(live)];
  }
  if (name === 'floor') {
    const press = 0.35;
    // The most torque in the first two seconds, so that the end of the range does not count.
    const when = (xs: { t: number; torque: number }[]) => { const y = xs.filter((c) => c.t > press && c.t < press + 2); const top = Math.max(...y.map((c) => c.torque)); return y.find((c) => c.torque >= 0.9 * top)!.t - press; };
    out.response = [when(full), when(live)];
  }
  if (process.env.TRACE) out.trace = trace;
  return out;
}

/** The engine with its ECU switched off, and the longer pull it is compared on. */
const ecuOff = (id: string): EngineConfig => { const e = cloneConfig(PRESETS[id]); e.ecu!.enabled = false; return e; };
const FLAT_OUT: Move = { gear: 0, from: 0.4, seconds: 12, pedal: [{ t: 0, pedal: 1 }], changes: true };

/** Work done by processes of their own, as many at once as there are processors; `input` reaches them as their standard input. */
async function children<T>(jobs: string[], input = ''): Promise<T[]> {
  const results: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await new Promise<T>((resolve, reject) => {
        const child = execFile(process.execPath, [...process.execArgv, process.argv[1]], { env: { ...process.env, JOB: jobs[i] }, maxBuffer: 1 << 26 },
          (err, stdout, stderr) => (err ? reject(new Error(`${jobs[i]}: ${stderr}`)) : resolve(JSON.parse(stdout))));
        child.stdin!.end(input);
      });
    }
  };
  await Promise.all(Array.from({ length: Number(process.env.JOBS ?? Math.max(1, availableParallelism() - 1)) }, worker));
  return results;
}
const f = (x: number | undefined, d = 1) => (x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(d));

function job(which: string): unknown {
  const [id, name, i] = which.split(':');
  if (name === 'point') return runMapJob(ecuOff(id), mapJobs(ecuOff(id))[Number(i)]);
  if (name === 'flat') return compare(ecuOff(id), JSON.parse(readFileSync(0, 'utf8')) as EngineMap, id, name, FLAT_OUT);
  return compare(cloneConfig(PRESETS[id]), shippedMap(id), id, name, moves(pace(id))[name as (typeof MOVES)[number]]);
}

async function withoutEcu(ids: string[]) {
  for (const id of ids) {
    const e = ecuOff(id);
    const t0 = performance.now();
    // Longest first, so that the last ones do not leave cores idle.
    const points = mapJobs(e).map((j, i) => ({ i, weight: jobWeight(j) })).sort((a, b) => b.weight - a.weight);
    const map = assembleMap(e, await children(points.map(({ i }) => `${id}:point:${i}`)), (performance.now() - t0) / 1000);
    const [r] = await children<Compared>([`${id}:flat`], JSON.stringify(map));
    const times = (xs: number[]) => xs.map((x) => f(x, 2)).join(', ');
    console.log(`${id} without the ECU, map to ${f(map.rpms[map.rpms.length - 1], 0)} rpm learned in ${f(map.computeSeconds, 0)} s; full / live`);
    console.log(`  changes up at ${times(r.changes[0])} / ${times(r.changes[1])} s; at most ${f(r.most[0], 0)} / ${f(r.most[1], 0)} rpm; ${f(r.end[0])} / ${f(r.end[1])} km/h after ${FLAT_OUT.seconds} s`);
  }
}

async function main() {
  const [which, out] = process.argv.slice(2);
  if (out && process.env.MOVES) { console.error('MOVES runs only some manoeuvres: its figures are not written to a file.'); process.exit(1); }
  const ids = which && which !== 'all' ? which.split(',') : Object.keys(PRESETS);
  const only = process.env.MOVES?.split(',') ?? [...MOVES];
  if (process.env.ECU === 'off') { await withoutEcu(ids); return; }
  const jobs = ids.flatMap((id) => only.map((name) => ({ id, name })))
    // Longest first, so that the last ones do not leave cores idle.
    .sort((a, b) => PRESETS[b.id].cylinders.count * PRESETS[b.id].ecu!.revLimit * (b.name === 'gears' ? 2 : 1) - PRESETS[a.id].cylinders.count * PRESETS[a.id].ecu!.revLimit * (a.name === 'gears' ? 2 : 1));
  const results: Record<string, Record<string, Compared>> = Object.fromEntries(ids.map((id) => [id, {}]));
  const t0 = performance.now();
  (await children<Compared>(jobs.map(({ id, name }) => `${id}:${name}`))).forEach((r, i) => { results[jobs[i].id][jobs[i].name] = r; });
  console.log(`${jobs.length} manoeuvres in ${((performance.now() - t0) / 1000).toFixed(0)} s; full / live`);
  for (const id of ids) for (const name of only) {
    const r = results[id][name];
    console.log(`${id.padEnd(18)} ${name.padEnd(8)} torque ${f(r.torque)} %  end ${f(r.end[0])} / ${f(r.end[1])}  time ${f(r.time?.[0], 2)} / ${f(r.time?.[1], 2)}  response ${f(r.response?.[0], 2)} / ${f(r.response?.[1], 2)}  fuel ${f(r.fuel[0], 2)} / ${f(r.fuel[1], 2)} g`);
    if (r.trace) for (const row of r.trace.filter((_, i) => i % Number(process.env.TRACE) === 0)) console.log('   ' + row.map((x, i) => x.toFixed(i === 0 || i === 1 || i === 6 || i === 7 || i === 10 || i === 11 ? 2 : i >= 12 ? 0 : 1)).join('\t'));
  }
  if (out) {
    const round = (x: number, d = 2) => Number(x.toFixed(d));
    const rel = (p: number[]) => round(100 * (p[1] / p[0] - 1), 1);
    const full = fullSample();
    const presets = Object.fromEntries(ids.map((id): [string, Measured] => {
      const r = results[id];
      const all = Object.values(r);
      return [id, {
        ...evidence(id, cloneConfig(PRESETS[id]), shippedMap(id), full),
        torque: round(Math.sqrt((['floor', 'tip', 'part', 'gears'] as const).reduce((a, n) => a + r[n].torque ** 2, 0) / 4), 1),
        torqueFree: round(r.neutral.torque, 1),
        speed: r.gears.end.map((x) => round(x, 1)), time: r.gears.time!.map((x) => round(x)),
        response: r.floor.response!.map((x) => round(x)),
        fuel: rel([0, 1].map((k) => all.reduce((a, c) => a + c.fuel[k], 0))),
        manoeuvres: Object.fromEntries(MOVES.map((n) => [n, { torque: round(r[n].torque, 1), end: r[n].end.map((x) => round(x, 1)), time: r[n].time?.map((x) => round(x)), fuel: rel(r[n].fuel) }])) as Measured['manoeuvres'],
      }];
    }));
    // Those not run this time keep their figures, in the presets' order.
    const before: Record<string, Measured> = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')).presets : {};
    const all = { ...before, ...presets };
    const kept = Object.fromEntries(Object.keys(PRESETS).filter((id) => id in all).map((id) => [id, all[id]]));
    writeFileSync(out, JSON.stringify({ madeWith: 'scripts/live-check.ts', about: 'Real-time driving on the learned map against the full model, preset by preset. Pairs are [full model, real time].', presets: kept }, null, 1) + '\n');
    const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
    console.log(`\n${row(TABLE_HEAD)}\n${row(TABLE_HEAD.map(() => '---'))}`);
    for (const [id, p] of Object.entries(presets)) console.log(row([id, ...tableCells(p)]));
  }
}

if (process.env.JOB) process.stdout.write(JSON.stringify(job(process.env.JOB)));
else await main();
