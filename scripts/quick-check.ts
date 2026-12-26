/**
 * The quick mode against the full model: how far off and how much faster, for the presets as they
 * come (from cold) and after a small change (starting from the engine before it, as the app does).
 * Then a dyno sweep, a second one after a change, and whether a full sweep gives each speed what it
 * gives on its own. The errors leave out points of 5 N·m or less, where a percentage says nothing.
 * `npx tsx scripts/quick-check.ts [out.jsonl] [presets|all] [jobs]`; about half an hour on eight cores.
 */
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { dirname } from 'node:path';
import { dynoSweep, handOn, runPoint, startFrom } from '../src/core/analysis';
import { withQuick } from '../src/core/backend';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import type { CycleResult, WarmStart } from '../src/core/simulator';
import { initWasmSync } from '../src/core/wasmSim';

type Row = { kind: 'cold' | 'change' | 'dyno' | 'dyno2' | 'chain'; id: string; at: string; full: number; quick: number; fullBsfc: number; quickBsfc: number; fullMs: number; quickMs: number; settled: boolean; fullSettled: boolean };
type Job = { id: string; rpm?: number; pedal?: number };

// A background batch: below normal priority, so it yields to the rest of the machine (children inherit it).
try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // not allowed here: stay at the default priority
}

const scale = (m: { z: number[] | number[][] } | undefined, f: number) => {
  if (m) m.z = m.z.map((v) => (Array.isArray(v) ? v.map((x) => x * f) : v * f)) as typeof m.z;
};
const CHANGES: Record<string, (c: EngineConfig) => void> = {
  rpm: (c) => { c.operating.rpm += c.operating.rpm > 8000 ? 500 : 250; },
  rpmFar: (c) => { c.operating.rpm = Math.min(c.ecu!.revLimit, 1.5 * c.operating.rpm); },
  pedal: (c) => { c.operating.throttle = c.operating.throttle === 1 ? 0.7 : 0.5; },
  boost: (c) => {
    if (c.turbo?.enabled) { scale(c.ecu?.boost, 1.2); c.turbo.boost *= 1.2; } else c.intake.throttleDiameter *= 1.1;
  },
  compression: (c) => { c.cylinders.compressionRatio += 1; },
  bore: (c) => { c.cylinders.bore *= 1.03; },
  runner: (c) => { c.intake.runnerLength! *= 1.2; },
  mixture: (c) => {
    if (c.ecu?.smoke) scale(c.ecu.smoke, 1.1);
    else if (c.ecu?.lambda) { scale(c.ecu.lambda, 0.92); scale(c.ecu.enrich, 0.92); } else c.fuel.equivalenceRatio *= 1.08;
  },
  // Floored from light load, where a turbo is asked for no boost: it has to spool, changed or not.
  floored: (c) => { c.operating.throttle = 1; },
  flooredLonger: (c) => { c.operating.throttle = 1; CHANGES.runner(c); },
  flooredRicher: (c) => { c.operating.throttle = 1; CHANGES.mixture(c); },
  noEgr: (c) => { c.egr = { ...c.egr!, opening: 0 }; },
  // Far from small: a starting state this wrong must still end in the right place.
  another: (c) => { c.cylinders.bore *= 1.25; c.cylinders.stroke *= 0.8; c.intake.runnerLength! *= 0.6; c.intake.plenumVolume *= 0.5; },
};

const timed = <T>(f: () => T): [T, number] => { const t0 = performance.now(); return [f(), performance.now() - t0]; };

function work({ id, rpm, pedal }: Job): Row[] {
  const rows: Row[] = [];
  const add = (kind: Row['kind'], at: string, f: CycleResult, q: CycleResult, fullMs: number, quickMs: number) =>
    rows.push({ kind, id, at, full: f.torque, quick: q.torque, fullBsfc: f.bsfc, quickBsfc: q.bsfc, fullMs, quickMs, settled: q.converged, fullSettled: f.converged });
  const point = (c: EngineConfig, quick: boolean, warmStart?: WarmStart) => timed(() => withQuick(quick, () => runPoint(c, { trace: false, warmStart })));
  const e = cloneConfig(PRESETS[id]);
  if (rpm) {
    e.operating = { rpm, throttle: pedal! };
    const [f, fMs] = point(e, false), [q, qMs] = point(e, true);
    add('cold', `${rpm}/${pedal}`, f.result, q.result, fMs, qMs);
    const from = handOn(q.result, q.state);
    for (const [name, change] of Object.entries(CHANGES)) {
      if ((name.startsWith('floored') && pedal === 1) || (name === 'noEgr' && !e.egr?.opening)) continue;
      const c = cloneConfig(e);
      change(c);
      const [cf, cfMs] = point(c, false), [cq, cqMs] = point(c, true, startFrom(c, e, from));
      add('change', `${rpm}/${pedal} ${name}`, cf.result, cq.result, cfMs, cqMs);
    }
    return rows;
  }
  e.operating.throttle = 1;
  const limit = e.ecu!.revLimit, step = limit > 9000 ? 500 : 250;
  const rpms = Array.from({ length: Math.floor((limit - 1000) / step) + 1 }, (_, i) => 1000 + i * step);
  const sweep = (c: EngineConfig, quick: boolean, from?: (WarmStart | undefined)[]) => {
    const states: (WarmStart | undefined)[] = [];
    let last = performance.now();
    const ms: number[] = [];
    const results = withQuick(quick, () => dynoSweep(c, rpms, (_, i, s) => { states[i] = s; ms[i] = performance.now() - last; last = performance.now(); }, true, from));
    return { results, states, ms };
  };
  const changed = cloneConfig(e);
  changed.intake.runnerLength! *= 1.2;
  const f = sweep(e, false), q = sweep(e, true), f2 = sweep(changed, false), q2 = sweep(changed, true, q.states);
  rpms.forEach((v, i) => {
    add('dyno', String(v), f.results[i], q.results[i], f.ms[i], q.ms[i]);
    add('dyno2', String(v), f2.results[i], q2.results[i], f2.ms[i], q2.ms[i]);
    if (v > 4000 || !e.turbo?.enabled) return;
    const c = cloneConfig(e);
    c.operating.rpm = v;
    const [own, ms] = point(c, false);
    add('chain', String(v), own.result, f.results[i], ms, f.ms[i]);
  });
  return rows;
}

if (process.env.JOB) {
  initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
  process.stdout.write(JSON.stringify(work(JSON.parse(process.env.JOB))));
} else {
  const file = process.argv[2] ?? '.cache/quick-check.jsonl';
  const ids = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3].split(',') : Object.keys(PRESETS);
  const workers = Number(process.argv[4] ?? 4);
  const unknown = ids.filter((id) => !PRESETS[id]);
  if (unknown.length || !(workers >= 1)) {
    console.error(unknown.length ? `No such preset: ${unknown.join(', ')}` : 'jobs must be 1 or more');
    process.exit(1);
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  const jobs: Job[] = ids.flatMap((id) => [
    ...[0.25, 0.5, 0.9].flatMap((x) => [1, 0.35].map((pedal) => ({ id, rpm: Math.round((PRESETS[id].ecu!.revLimit * x) / 250) * 250, pedal }))),
    { id },
  ]);
  const rows: Row[] = [];
  let next = 0;
  const failed: string[] = [];
  const run = (job: Job) => new Promise<void>((resolve) => {
    execFile(process.execPath, ['--import', 'tsx', process.argv[1]], { env: { ...process.env, JOB: JSON.stringify(job) }, maxBuffer: 1 << 26 }, (err, stdout) => {
      if (err) {
        failed.push(`${JSON.stringify(job)}: ${err.message.split('\n').slice(0, 3).join(' ')}`);
        return resolve();
      }
      const out: Row[] = JSON.parse(stdout);
      rows.push(...out);
      appendFileSync(file, out.map((r) => JSON.stringify(r) + '\n').join(''));
      resolve();
    });
  });
  const turn = async (): Promise<void> => { while (next < jobs.length) await run(jobs[next++]); };
  await Promise.all(Array.from({ length: workers }, turn));
  const at = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];
  for (const kind of ['cold', 'change', 'dyno', 'dyno2', 'chain'] as const) {
    const mine = rows.filter((r) => r.kind === kind);
    if (!mine.length) continue;
    const off = (r: Row) => 100 * Math.abs(r.quick / r.full - 1);
    const loaded = mine.filter((r) => Math.abs(r.full) > 5);
    const e = loaded.map(off);
    const worst = [...loaded].sort((a, b) => off(b) - off(a)).slice(0, 6);
    const faster = (of: Row[]) => of.reduce((t, r) => t + r.fullMs, 0) / of.reduce((t, r) => t + r.quickMs, 0);
    const each = ids.map((id) => mine.filter((r) => r.id === id)).filter((of) => of.length).map(faster);
    console.log(`${kind.padEnd(7)} ${mine.length} points (${loaded.length} over 5 N·m)  x${faster(mine).toFixed(2)}, by engine x${Math.min(...each).toFixed(1)} to x${Math.max(...each).toFixed(1)}  torque off: median ${at(e, 0.5).toFixed(2)} %, 9 in 10 under ${at(e, 0.9).toFixed(2)} %, worst ${Math.max(...e).toFixed(1)} %; unsettled ${mine.filter((r) => !r.settled).length}, in full ${mine.filter((r) => !r.fullSettled).length}`);
    for (const r of worst) console.log(`    ${r.id} ${r.at}: ${r.full.toFixed(1)} -> ${r.quick.toFixed(1)} N·m (${(100 * (r.quick / r.full - 1)).toFixed(1)} %), bsfc ${r.fullBsfc.toFixed(0)} -> ${r.quickBsfc.toFixed(0)}`);
  }
  if (failed.length) {
    console.error(`${failed.length} jobs failed:\n  ${failed.join('\n  ')}`);
    process.exitCode = 1;
  }
}
