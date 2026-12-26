/**
 * Calibrate the presets' ECUs for each goal ahead of time, in parallel processes, and write
 * them where the site looks for them (public/calibrations/), so the ECU tab shows the result
 * of a stock engine at once:  npx tsx scripts/calibrate-presets.ts [preset,…] [goal,…]
 * Same jobs and order as the app (boost by rpm, cells, then the cells again with the maps), each
 * for all the goals at once: most of what one tries the others try too, and it runs only once.
 * With --quick last, the search runs on the quick mode's options, as in the app's Quick; the result
 * goes to .cache/quick-calibrations/ and is compared with the one shipped, cell by cell.
 * (With JOB set it runs one job and prints it; the parent runs them in parallel.)
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { availableParallelism, constants, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRESETS } from '../src/core/engines/presets';
import { sharingRuns } from '../src/core/analysis';
import { withQuick } from '../src/core/backend';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { assembleEcu, BoostResult, calibrateBoost, calibrationGoals, calibrateCell, calibrationPedals, calibrationRpms, CalibrationGoal, CellResult, checkCell, hasBoostPhase } from '../src/core/calibrate';
import { initWasmSync } from '../src/core/wasmSim';
import { calibrationHash, ShippedCalibration } from '../src/ui/calibrationCache';
import { mapKey } from '../src/core/engineMap';

// A calibration is a background batch: run below normal priority so it yields to the rest of the
// machine. The job processes inherit it.
try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // not allowed here: stay at the default priority
}

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
const SHIPPED = 'public/calibrations/';
const unknown = process.argv.slice(2).filter((a) => a.startsWith('-') && a !== '--quick');
if (unknown.length) {
  console.error(`No such option: ${unknown.join(' ')}`);
  process.exit(1);
}
const quick = process.argv.includes('--quick') || process.env.QUICK === '1';
const OUT = quick ? '.cache/quick-calibrations/' : SHIPPED;

/** A quick calibration against the one shipped, both by what their maps give in full. */
function compare(q: ShippedCalibration) {
  const file = `${SHIPPED}${calibrationHash(q.key, q.goal)}.json`;
  if (!existsSync(file)) return console.log('    none shipped to compare with');
  const f: ShippedCalibration = JSON.parse(readFileSync(file, 'utf8'));
  // What the goal looks for in the cell, as a loss, %: torque, or fuel per kWh at part pedal for economy.
  const cells = q.cells.map((c, i) => {
    const s = f.cells[i], fuel = q.goal === 'economy' && c.pedal < 0.999;
    return { c, s, loss: 100 * (fuel ? c.after.bsfc / s.after.bsfc - 1 : 1 - c.after.torque / s.after.torque) };
  }).filter(({ s }) => s.after.torque > 5).sort((a, b) => a.loss - b.loss);
  const at = (p: number) => cells[Math.min(cells.length - 1, Math.floor(p * cells.length))].loss.toFixed(2);
  const peak = (k: ShippedCalibration) => Math.max(...k.cells.map((c) => c.after.torque));
  const power = (k: ShippedCalibration) => Math.max(...k.cells.map((c) => (c.after.torque * c.rpm * Math.PI) / 30000));
  const out = (k: ShippedCalibration) => k.cells.filter((c) => !c.after.ok).length;
  const mean = cells.reduce((t, x) => t + x.loss, 0) / cells.length;
  console.log(`    loss: mean ${mean.toFixed(2)} %, median ${at(0.5)} %, 9 in 10 under ${at(0.9)} %, worst ${at(1)} %; peak torque ${peak(f).toFixed(1)} -> ${peak(q).toFixed(1)} N·m, power ${power(f).toFixed(1)} -> ${power(q).toFixed(1)} kW; past the limits ${out(f)} -> ${out(q)} cells`);
  if (q.goal === 'economy') {
    // The goal there is fuel per kWh; the torque the same pedal gives can go either way.
    const torque = cells.filter(({ c }) => c.pedal < 0.999).map(({ c, s }) => 100 * (c.after.torque / s.after.torque - 1));
    console.log(`    torque at the same part pedal: ${Math.min(...torque).toFixed(1)} to +${Math.max(...torque).toFixed(1)} %`);
  }
  for (const { c, s, loss } of cells.slice(-4).reverse()) console.log(`      ${c.rpm}/${c.pedal}: ${loss.toFixed(1)} %, ${s.after.torque.toFixed(1)} -> ${c.after.torque.toFixed(1)} N·m, bsfc ${s.after.bsfc.toFixed(0)} -> ${c.after.bsfc.toFixed(0)}`);
}

/** One rpm (and pedal) of a step, for each goal with the engine it has got to. */
type Job = { kind: 'boost' | 'cell' | 'check'; rpm: number; pedal: number; goals: { goal: CalibrationGoal; configFile: string }[] };

if (process.env.JOB) {
  const job: Job = JSON.parse(process.env.JOB);
  const out = withQuick(quick, () => sharingRuns(() => job.goals.map(({ goal, configFile }) => {
    const e: EngineConfig = JSON.parse(readFileSync(configFile, 'utf8'));
    return job.kind === 'boost' ? calibrateBoost(e, job.rpm, goal) : job.kind === 'cell' ? calibrateCell(e, job.rpm, job.pedal, goal) : checkCell(e, job.rpm, job.pedal, goal);
  })));
  process.stdout.write(JSON.stringify(out));
} else {
  const [presets, wanted] = process.argv.slice(2).filter((a) => a !== '--quick');
  const ids = presets ? presets.split(',') : Object.keys(PRESETS);
  const asked = wanted ? (wanted.split(',') as CalibrationGoal[]) : undefined;
  const parallel = Number(process.env.JOBS ?? availableParallelism() - 1);
  mkdirSync(OUT, { recursive: true });
  // The engines the jobs read: a folder of its own, so two batches at once do not mix them.
  const engineFiles = mkdtempSync(join(tmpdir(), 'calibrate-'));
  process.on('exit', () => rmSync(engineFiles, { recursive: true, force: true }));
  /** The results by job, each with one per goal. */
  const runAll = <T>(jobs: Job[]): Promise<T[][]> =>
    new Promise((resolve, reject) => {
      const results: T[][] = new Array(jobs.length);
      let next = 0, running = 0;
      const launch = () => {
        if (next >= jobs.length) { if (running === 0) resolve(results); return; }
        const i = next++;
        running++;
        execFile(process.execPath, ['--import', 'tsx', 'scripts/calibrate-presets.ts'], { env: { ...process.env, QUICK: quick ? '1' : '', JOB: JSON.stringify(jobs[i]) }, maxBuffer: 1 << 26 }, (err, stdout) => {
          if (err) { reject(err); return; }
          results[i] = JSON.parse(stdout);
          running--;
          launch();
        });
      };
      for (let k = 0; k < Math.min(parallel, jobs.length); k++) launch();
    });
  for (const id of ids) {
    // The goals the engine offers (a diesel has no economy map), or those asked for among them.
    const offered = calibrationGoals(PRESETS[id]);
    const goals = asked ? asked.filter((g) => offered.includes(g)) : offered;
    if (!goals.length) continue;
    const t0 = performance.now();
    const e = cloneConfig(PRESETS[id]);
    const rpms = calibrationRpms(e), pedals = calibrationPedals(e);
    const points = rpms.flatMap((rpm) => pedals.map((pedal) => ({ rpm, pedal })));
    /** Run a step at these points, each goal with its engine; the results by goal. */
    const step = async <T>(kind: Job['kind'], at: { rpm: number; pedal: number }[], engines: EngineConfig[]): Promise<T[][]> => {
      const files = goals.map((goal, g) => {
        const configFile = join(engineFiles, `${id}-${goal}-${kind}.json`);
        writeFileSync(configFile, JSON.stringify(engines[g]));
        return { goal, configFile };
      });
      const byPoint = await runAll<T>(at.map((p) => ({ kind, ...p, goals: files })));
      return goals.map((_, g) => byPoint.map((r) => r[g]));
    };
    const stock = goals.map(() => e);
    const turbo = hasBoostPhase(e);
    const boosts = turbo ? await step<BoostResult>('boost', rpms.map((rpm) => ({ rpm, pedal: 1 })), stock) : goals.map((): BoostResult[] => []);
    const boosted = goals.map((_, g) => (turbo ? { ...e, ecu: assembleEcu(e, boosts[g], []) } : e));
    const cells = await step<CellResult>('cell', points, boosted);
    const ecus = goals.map((_, g) => assembleEcu(boosted[g], boosts[g], cells[g]));
    const after = await step<CellResult['after']>('check', points, goals.map((_, g) => ({ ...boosted[g], ecu: ecus[g] })));
    // With a turbo the cells ran on the new boost: their "before" again on the engine as it was.
    const before = turbo ? await step<CellResult['before']>('check', points, stock) : undefined;
    const seconds = (performance.now() - t0) / 1000 / goals.length;
    goals.forEach((goal, g) => {
      const key = mapKey(e);
      const done = cells[g].map((c, i) => ({ ...c, before: before ? before[g][i] : c.before, after: after[g][i] }));
      const shipped: ShippedCalibration = { key, goal, presetId: id, boosts: boosts[g], cells: done, ecu: ecus[g], seconds, ...(quick ? { quick: true as const } : {}) };
      writeFileSync(`${OUT}${calibrationHash(key, goal)}.json`, JSON.stringify(shipped));
      console.log(`${id} ${goal}: ${seconds.toFixed(0)} s, ${done.length} cells`);
      if (quick) compare(shipped);
    });
    const names = readdirSync(OUT).filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.slice(0, -5)).sort();
    writeFileSync(`${OUT}index.json`, JSON.stringify(names));
  }
}
