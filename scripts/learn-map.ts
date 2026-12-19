/**
 * Learn a preset's engine map from the full model in parallel processes (Node), for checks
 * outside the browser: npx tsx scripts/learn-map.ts <preset> <out.json>
 * With an output directory instead (public/maps/), it is written as the site looks for it,
 * so the presets come with their map already learned.
 * (with ROW=i it computes one row and prints it; the parent runs the rows in parallel).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { assembleMap, mapJobs, mapKey, runMapJob } from '../src/core/engineMap';
import { mapHash } from '../src/ui/mapCache';
import { initWasmSync } from '../src/core/wasmSim';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
const [id, out] = process.argv.slice(2);
const e = cloneConfig(PRESETS[id]);
const all = mapJobs(e);
if (process.env.ROW) {
  process.stdout.write(JSON.stringify(runMapJob(e, all[Number(process.env.ROW)])));
} else {
  const t0 = performance.now();
  const jobs = all.length;
  const results: string[] = new Array(jobs);
  let next = 0;
  await new Promise<void>((resolve) => {
    let running = 0;
    const launch = () => {
      if (next >= jobs) { if (running === 0) resolve(); return; }
      const i = next++;
      running++;
      // The same node and loader as this process (npx is npx.cmd on Windows, which execFile cannot run).
      execFile(process.execPath, [...process.execArgv, process.argv[1], id, ''], { env: { ...process.env, ROW: String(i) }, maxBuffer: 1 << 26 }, (err, stdout) => {
        if (err) throw err;
        results[i] = stdout;
        running--;
        process.stderr.write(`job ${i} done (${((performance.now() - t0) / 1000).toFixed(0)} s)\n`);
        launch();
      });
    };
    for (let k = 0; k < Math.min(Number(process.env.JOBS ?? availableParallelism() - 1), jobs); k++) launch();
  });
  const map = assembleMap(e, results.map((s) => JSON.parse(s)), (performance.now() - t0) / 1000);
  let file = out;
  if (out.endsWith('/')) {
    mkdirSync(out, { recursive: true });
    file = `${out}${mapHash(map.key)}.json`;
  }
  writeFileSync(file, JSON.stringify(map));
  // The list of shipped maps, so the site asks only for maps it has.
  if (out.endsWith('/')) {
    const names = readdirSync(out).filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.slice(0, -5)).sort();
    writeFileSync(`${out}index.json`, JSON.stringify(names));
  }
  console.log(`${file}: map in ${map.computeSeconds.toFixed(0)} s; unconverged points: ${map.points.flat().filter((p) => !p.converged).length}; turbo`, map.turbo);
}
