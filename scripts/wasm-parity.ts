/** Compare the Rust/Wasm simulator against the TypeScript one, preset by preset. */
import { readFileSync } from 'node:fs';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { EngineSimulator } from '../src/core/simulator';
import { initWasmSync, WasmEngineSimulator } from '../src/core/wasmSim';

const file = process.argv[3] ?? 'src/core/wasm/engine_core.wasm';
initWasmSync(readFileSync(file));
const ids = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : Object.keys(PRESETS);
const ALL = { ...PRESETS, ...REFERENCE_ENGINES };
const cycles = Number(process.env.CYCLES ?? 3);
const mode = process.env.MODE ?? 'step';
const throttle = Number(process.env.THROTTLE ?? 1);
const rpmFrac = process.env.RPM_FRAC ? Number(process.env.RPM_FRAC) : undefined;
const tweak = process.env.TWEAK ?? '';

function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length > 8) return;
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Object.is(a, b) && !(Number.isNaN(a) && Number.isNaN(b))) out.push(`${path}: ts=${a} rs=${b} rel=${Math.abs(a - b) / Math.max(Math.abs(a), 1e-300)}`);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff((a as any)[k], (b as any)[k], `${path}.${k}`, out);
    return;
  }
  if (a !== b) out.push(`${path}: ts=${JSON.stringify(a)?.slice(0, 60)} rs=${JSON.stringify(b)?.slice(0, 60)}`);
}

for (const id of ids) {
  const e = cloneConfig(ALL[id]);
  e.operating.throttle = throttle;
  if (rpmFrac && e.ecu) e.operating.rpm = Math.round((e.ecu.revLimit * rpmFrac) / 100) * 100;
  if (tweak.includes('noecu') && e.ecu) e.ecu.enabled = false;
  if (tweak.includes('instant')) e.combustion.model = 'instant';
  if (tweak.includes('adiabatic')) e.heatTransfer.model = 'adiabatic';
  if (tweak.includes('egr') && e.egr) e.egr.opening = 0.3;
  if (tweak.includes('racing') && e.turbo) e.turbo = { ...e.turbo, compressor: 'racing', compressorTrim: 65 };
  if (tweak.includes('restrictor') && e.turbo) e.turbo = { ...e.turbo, restrictor: 0.03 };
  if (tweak.includes('pilot') && e.diesel) e.diesel = { ...e.diesel, pilot: { quantity: 1.5, dwell: 800 } };
  if (tweak.includes('custom') && e.turbo) e.turbo = { ...e.turbo, compressorCustom: { slip: 0.9, backsweep: 3.4, efficiency: 0.76, bestFlow: 0.08, chokeFlow: 0.12, bearing: 0.7, maxTip: 560, surgeFlow: 0.9 } };
  const opts = mode === 'run' ? { trace: true } : { trace: true, transient: true };
  // A scripted sequence for 'drive': pedal and rpm changes plus fuel cut, on a warm start.
  const script = (sim: any, i: number) => {
    if (mode !== 'drive') return;
    const rpm = e.operating.rpm * (1 + 0.05 * i);
    sim.fuelCut = i % 4 === 3;
    sim.setOperating(rpm, i % 2 ? 0.2 : 1);
  };
  const exec = (sim: any) => {
    let r: any;
    if (mode === 'run') {
      r = sim.run();
      r.snapshot = sim.stateSnapshot();
      const w = new (sim.constructor)(cloneConfig(e), { trace: false, warmStart: r.snapshot, transient: true });
      script(w, 1);
      r.warm = w.step(false);
    } else for (let i = 0; i < cycles; i++) {
      script(sim, i);
      r = sim.step(true);
    }
    return r;
  };
  const t0 = performance.now();
  const rt = exec(new EngineSimulator(cloneConfig(e), opts));
  const tTs = performance.now() - t0;
  const t1 = performance.now();
  const rr = exec(new WasmEngineSimulator(cloneConfig(e), opts));
  const tRs = performance.now() - t1;
  const out: string[] = [];
  diff(rt, rr, 'r', out);
  console.log(`${id.padEnd(14)} ts ${(tTs / (mode === 'run' ? 1 : cycles)).toFixed(0)} ms, rust ${(tRs / (mode === 'run' ? 1 : cycles)).toFixed(0)} ms (${(tTs / tRs).toFixed(2)}x)  ${out.length ? 'DIFF' : 'identical'}`);
  for (const l of out) console.log('   ', l);
}
