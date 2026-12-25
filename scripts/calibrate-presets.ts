/**
 * Calibrate the presets' ECUs for each goal ahead of time, in parallel processes, and write
 * them where the site looks for them (public/calibrations/), so the ECU tab shows the result
 * of a stock engine at once:  npx tsx scripts/calibrate-presets.ts [preset,…] [goal,…]
 * Same jobs and order as the app (boost by rpm, cells, then the cells again with the maps), each
 * for all the goals at once: most of what one tries the others try too, and it runs only once.
 * (With JOB set it runs one job and prints it; the parent runs them in parallel.)
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { availableParallelism, constants, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRESETS } from '../src/core/engines/presets';
import { sharingRuns } from '../src/core/analysis';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { assembleEcu, BoostResult, calibrateBoost, calibrationGoals, calibrateCell, calibrationPedals, calibrationRpms, CalibrationGoal, CellResult, checkCell } from '../src/core/calibrate';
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
const OUT = 'public/calibrations/';

/** One rpm (and pedal) of a step, for each goal with the engine it has got to. */
type Job = { kind: 'boost' | 'cell' | 'check'; rpm: number; pedal: number; goals: { goal: CalibrationGoal; configFile: string }[] };

if (process.env.JOB) {
  const job: Job = JSON.parse(process.env.JOB);
  const out = sharingRuns(() => job.goals.map(({ goal, configFile }) => {
    const e: EngineConfig = JSON.parse(readFileSync(configFile, 'utf8'));
    return job.kind === 'boost' ? calibrateBoost(e, job.rpm, goal) : job.kind === 'cell' ? calibrateCell(e, job.rpm, job.pedal, goal) : checkCell(e, job.rpm, job.pedal, goal);
  }));
  process.stdout.write(JSON.stringify(out));
} else {
  const ids = process.argv[2] ? process.argv[2].split(',') : Object.keys(PRESETS);
  const asked = process.argv[3] ? (process.argv[3].split(',') as CalibrationGoal[]) : undefined;
  const parallel = Number(process.env.JOBS ?? availableParallelism() - 1);
  mkdirSync(OUT, { recursive: true });
  /** The results by job, each with one per goal. */
  const runAll = <T>(jobs: Job[]): Promise<T[][]> =>
    new Promise((resolve, reject) => {
      const results: T[][] = new Array(jobs.length);
      let next = 0, running = 0;
      const launch = () => {
        if (next >= jobs.length) { if (running === 0) resolve(results); return; }
        const i = next++;
        running++;
        execFile(process.execPath, ['--import', 'tsx', 'scripts/calibrate-presets.ts'], { env: { ...process.env, JOB: JSON.stringify(jobs[i]) }, maxBuffer: 1 << 26 }, (err, stdout) => {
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
        const configFile = join(tmpdir(), `calibrate-${id}-${goal}-${kind}.json`);
        writeFileSync(configFile, JSON.stringify(engines[g]));
        return { goal, configFile };
      });
      const byPoint = await runAll<T>(at.map((p) => ({ kind, ...p, goals: files })));
      return goals.map((_, g) => byPoint.map((r) => r[g]));
    };
    const stock = goals.map(() => e);
    const turbo = !!(e.turbo?.enabled && e.ecu?.boost);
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
      const shipped: ShippedCalibration = { key, goal, presetId: id, boosts: boosts[g], cells: done, ecu: ecus[g], seconds };
      writeFileSync(`${OUT}${calibrationHash(key, goal)}.json`, JSON.stringify(shipped));
      console.log(`${id} ${goal}: ${seconds.toFixed(0)} s, ${done.length} cells`);
    });
    const names = readdirSync(OUT).filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.slice(0, -5)).sort();
    writeFileSync(`${OUT}index.json`, JSON.stringify(names));
  }
}
