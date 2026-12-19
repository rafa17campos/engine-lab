/**
 * Calibrate the presets' ECUs for each goal ahead of time, in parallel processes, and write
 * them where the site looks for them (public/calibrations/), so the ECU tab shows the result
 * of a stock engine at once:  npx tsx scripts/calibrate-presets.ts [preset,…] [goal,…]
 * Same jobs and order as the app (boost by rpm, cells, then the cells again with the maps).
 * (With JOB set it runs one job and prints it; the parent runs them in parallel.)
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { availableParallelism, constants, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRESETS } from '../src/core/engines/presets';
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

type Job = { kind: 'boost' | 'cell' | 'check'; configFile: string; rpm: number; pedal: number; goal: CalibrationGoal };

if (process.env.JOB) {
  const job: Job = JSON.parse(process.env.JOB);
  const e: EngineConfig = JSON.parse(readFileSync(job.configFile, 'utf8'));
  const out = job.kind === 'boost' ? calibrateBoost(e, job.rpm, job.goal) : job.kind === 'cell' ? calibrateCell(e, job.rpm, job.pedal, job.goal) : checkCell(e, job.rpm, job.pedal, job.goal);
  process.stdout.write(JSON.stringify(out));
} else {
  const ids = process.argv[2] ? process.argv[2].split(',') : Object.keys(PRESETS);
  const asked = process.argv[3] ? (process.argv[3].split(',') as CalibrationGoal[]) : undefined;
  const parallel = Number(process.env.JOBS ?? availableParallelism() - 1);
  mkdirSync(OUT, { recursive: true });
  const runAll = <T>(jobs: Job[]): Promise<T[]> =>
    new Promise((resolve, reject) => {
      const results: T[] = new Array(jobs.length);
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
  const write = (e: EngineConfig, file: string) => { writeFileSync(file, JSON.stringify(e)); return file; };
  for (const id of ids) {
    // The goals the engine offers (a diesel has no economy map), or those asked for among them.
    const offered = calibrationGoals(PRESETS[id]);
    for (const goal of asked ? asked.filter((g) => offered.includes(g)) : offered) {
      const t0 = performance.now();
      const e = cloneConfig(PRESETS[id]);
      const tmp = (n: string) => join(tmpdir(), `calibrate-${id}-${goal}-${n}.json`);
      const rpms = calibrationRpms(e), pedals = calibrationPedals(e);
      let boosts: BoostResult[] = [];
      let cfg = e;
      if (e.turbo?.enabled && e.ecu?.boost) {
        const f = write(e, tmp('base'));
        boosts = await runAll<BoostResult>(rpms.map((rpm) => ({ kind: 'boost', configFile: f, rpm, pedal: 1, goal })));
        cfg = { ...e, ecu: assembleEcu(e, boosts, []) };
      }
      const fc = write(cfg, tmp('cells'));
      const cellJobs = rpms.flatMap((rpm) => pedals.map((pedal): Job => ({ kind: 'cell', configFile: fc, rpm, pedal, goal })));
      let cells = await runAll<CellResult>(cellJobs);
      const ecu = assembleEcu(cfg, boosts, cells);
      const fk = write({ ...cfg, ecu }, tmp('check'));
      const after = await runAll<CellResult['after']>(cells.map((c) => ({ kind: 'check', configFile: fk, rpm: c.rpm, pedal: c.pedal, goal })));
      cells = cells.map((c, i) => ({ ...c, after: after[i] }));
      // With a turbo the cells ran on the new boost: their "before" again on the engine as it was.
      if (boosts.length) {
        const f0 = write(e, tmp('before'));
        const before = await runAll<CellResult['before']>(cells.map((c) => ({ kind: 'check', configFile: f0, rpm: c.rpm, pedal: c.pedal, goal })));
        cells = cells.map((c, i) => ({ ...c, before: before[i] }));
      }
      const key = mapKey(e);
      const shipped: ShippedCalibration = { key, goal, presetId: id, boosts, cells, ecu, seconds: (performance.now() - t0) / 1000 };
      writeFileSync(`${OUT}${calibrationHash(key, goal)}.json`, JSON.stringify(shipped));
      const names = readdirSync(OUT).filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.slice(0, -5)).sort();
      writeFileSync(`${OUT}index.json`, JSON.stringify(names));
      console.log(`${id} ${goal}: ${shipped.seconds.toFixed(0)} s, ${cells.length} cells`);
    }
  }
}
