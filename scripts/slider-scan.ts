/** Time the point simulation with every slider at its ends, to find settings that take very long. */
import { readFileSync } from 'node:fs';
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { simulate, useWasm } from '../src/core/backend';
import { initWasmSync } from '../src/core/wasmSim';
import { effectiveConfig, PARAMS, SliderDef, UiState } from '../src/ui/params';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
useWasm(true);
const id = process.argv[2];
for (const p of PARAMS.filter((d): d is SliderDef => d.kind === 'slider')) {
  for (const v of [p.min, p.max]) {
    const s: UiState = { presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } };
    if (p.visible && !p.visible(s)) continue;
    p.set(s, v);
    const t0 = performance.now();
    let note = '';
    try { simulate(effectiveConfig(s), { trace: true }); } catch (e) { note = ' ERR ' + String(e).slice(0, 80); }
    const ms = performance.now() - t0;
    console.log(`${id}\t${p.key}\t${v}\t${(ms / 1000).toFixed(1)}${note}`);
  }
}
