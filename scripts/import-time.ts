/** Time the point simulation of an exported engine (`npx tsx scripts/import-time.ts file.json [rpm]`). */
import { readFileSync } from 'node:fs';
import { simulate, useWasm } from '../src/core/backend';
import { initWasmSync } from '../src/core/wasmSim';
import { effectiveConfig } from '../src/ui/params';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
useWasm(true);
const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const e = effectiveConfig({ presetId: doc.presetId, config: doc.config, extras: doc.extras });
if (process.argv[3]) e.operating.rpm = Number(process.argv[3]);
const t0 = performance.now();
const r = simulate(e, { trace: true });
console.log(`rpm ${e.operating.rpm}: ${((performance.now() - t0) / 1000).toFixed(1)} s, cycles ${r.cycles}, converged ${r.converged}, torque ${r.torque.toFixed(0)} N·m`);
