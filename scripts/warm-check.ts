/** Cold vs warm start of a point after an rpm change (`npx tsx scripts/warm-check.ts file.json from to`). */
import { readFileSync } from 'node:fs';
import { useWasm } from '../src/core/backend';
import { runPoint } from '../src/core/analysis';
import { initWasmSync } from '../src/core/wasmSim';
import { cloneConfig } from '../src/core/config';
import { effectiveConfig } from '../src/ui/params';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
useWasm(true);
const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const base = effectiveConfig({ presetId: doc.presetId, config: doc.config, extras: doc.extras });
const at = (rpm: number) => { const c = cloneConfig(base); c.operating.rpm = rpm; return c; };
const from = runPoint(at(Number(process.argv[3])));
for (const [name, ws] of [['cold', undefined], ['warm', from.state]] as const) {
  const t0 = performance.now();
  const { result: r } = runPoint(at(Number(process.argv[4])), { trace: true, warmStart: ws });
  console.log(`${name}: ${((performance.now() - t0) / 1000).toFixed(1)} s, ${r.cycles} cycles, torque ${r.torque.toFixed(2)}, power ${(r.power / 1000).toFixed(2)} kW`);
}
