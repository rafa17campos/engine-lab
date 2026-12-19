/**
 * Adaptive step against the fixed 0.5° RK4 reference (Rust core): both run the same cycles
 * from the same settled state; prints the differences and the cost.
 * npx tsx scripts/adaptive-check.ts [presets] [rtol] [maxStep]
 */
import { readFileSync } from 'node:fs';
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { initWasmSync, WasmEngineSimulator } from '../src/core/wasmSim';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
const ids = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : Object.keys(PRESETS);
const rtol = Number(process.argv[3] ?? 1e-4);
const maxStep = Number(process.argv[4] ?? 3);
const fracs = (process.env.FRACS ?? '0.3,0.85').split(',').map(Number);
const thr = Number(process.env.THROTTLE ?? 1);
const N = 4;
const pct = (a: number, b: number) => (100 * (b - a) / Math.max(Math.abs(a), 1e-30)).toFixed(2).padStart(6);
for (const id of ids) {
  for (const frac of fracs) {
    const e = cloneConfig(PRESETS[id]);
    e.operating.rpm = Math.round((e.ecu!.revLimit * frac) / 100) * 100;
    e.operating.throttle = thr;
    const ref0 = new WasmEngineSimulator(cloneConfig(e), { trace: false, maxCycles: 60 });
    ref0.run();
    const warm = ref0.stateSnapshot();
    ref0.free();
    const go = (opts: object) => {
      const s = new WasmEngineSimulator(cloneConfig(e), { trace: false, warmStart: warm, transient: true, ...opts });
      let r: any;
      const t0 = performance.now();
      for (let i = 0; i < N; i++) r = s.step();
      const ms = (performance.now() - t0) / N;
      const steps = s.cycleSteps;
      s.free();
      return { r, ms, steps };
    };
    const f = go({});
    const a = go({ adaptive: rtol, maxStep });
    const st = Math.floor(a.steps), rej = Math.round((a.steps - st) * 1e4);
    console.log(`${id.padEnd(18)} ${String(e.operating.rpm).padStart(5)} rpm  steps ${st} (+${rej} rej)  ${f.ms.toFixed(0)} → ${a.ms.toFixed(0)} ms (${(f.ms / a.ms).toFixed(2)}x)  torque${pct(f.r.torque, a.r.torque)}%  air${pct(f.r.airPerCycle, a.r.airPerCycle)}%  pmax${pct(f.r.pMax, a.r.pMax)}%  NOx${pct(f.r.emissions.engineOut.nox, a.r.emissions.engineOut.nox)}%  knock ${f.r.knock.occurs ? 'Y' : 'n'}${a.r.knock.occurs ? 'Y' : 'n'}  Texh ${(a.r.meanExhaustTemperature - f.r.meanExhaustTemperature).toFixed(1)}K`);
  }
}
