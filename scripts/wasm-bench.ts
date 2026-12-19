/** Time the steady-state setup and the road test with each backend (TypeScript vs Rust/Wasm). */
import { readFileSync } from 'node:fs';
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { runPoint } from '../src/core/analysis';
import { useWasm } from '../src/core/backend';
import { initWasmSync } from '../src/core/wasmSim';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
const ids = process.argv[2] ? process.argv[2].split(',') : Object.keys(PRESETS);
const rpm = Number(process.argv[3] ?? 900);
const throttle = Number(process.argv[4] ?? 0.005);
for (const id of ids) {
  const e = cloneConfig(PRESETS[id]);
  e.operating.rpm = rpm;
  e.operating.throttle = throttle;
  const row: string[] = [];
  for (const wasm of [false, true]) {
    useWasm(wasm);
    const t0 = performance.now();
    const { result } = runPoint(cloneConfig(e), { trace: false });
    row.push(`${wasm ? 'rust' : 'ts'} ${((performance.now() - t0) / 1000).toFixed(1)} s (${result.cycles} cycles)`);
  }
  console.log(id.padEnd(18), row.join('  '));
}
