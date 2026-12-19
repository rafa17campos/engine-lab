/**
 * How far a warm-started point lands from a cold-started one, and from the steady state
 * itself (the same point settled to a 100× tighter tolerance), after an rpm or pedal change.
 * `npx tsx scripts/warm-survey.ts preset[,preset…] [file.json…]`
 */
import { readFileSync } from 'node:fs';
import { useWasm } from '../src/core/backend';
import { runPoint } from '../src/core/analysis';
import { initWasmSync } from '../src/core/wasmSim';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { effectiveConfig } from '../src/ui/params';
import type { CycleResult } from '../src/core/simulator';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
useWasm(true);
const engines: [string, EngineConfig][] = process.argv.slice(2).flatMap((a) => {
  if (a.endsWith('.json')) {
    const d = JSON.parse(readFileSync(a, 'utf8'));
    return [[`file:${d.presetId}`, effectiveConfig({ presetId: d.presetId, config: d.config, extras: d.extras })] as [string, EngineConfig]];
  }
  return a.split(',').map((id) => [id, effectiveConfig({ presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } })] as [string, EngineConfig]);
});
const at = (e: EngineConfig, rpm: number, pedal: number) => { const c = cloneConfig(e); c.operating = { rpm: Math.round(rpm / 50) * 50, throttle: pedal }; return c; };
const pct = (a: number, b: number) => (100 * (a - b)) / Math.max(Math.abs(b), 1e-9);
const bsfc = (r: CycleResult) => r.bsfc;
for (const [name, e] of engines) {
  const L = e.ecu?.enabled ? e.ecu.revLimit : 7000;
  const moves: [string, number, number, number, number][] = [
    ['rpm +10%', 0.5 * L, 1, 0.6 * L, 1],
    ['rpm -10%', 0.8 * L, 1, 0.7 * L, 1],
    ['rpm ×2', 0.4 * L, 1, 0.8 * L, 1],
    ['rpm ½', 0.8 * L, 1, 0.4 * L, 1],
    ['pedal 1→0.5', 0.6 * L, 1, 0.6 * L, 0.5],
    ['pedal 0.5→1', 0.6 * L, 0.5, 0.6 * L, 1],
    ['pedal 1→0.2', 0.5 * L, 1, 0.5 * L, 0.2],
  ];
  for (const [label, r0, p0, r1, p1] of moves) {
    const from = runPoint(at(e, r0, p0));
    const target = at(e, r1, p1);
    const t0 = performance.now();
    const cold = runPoint(target).result;
    const t1 = performance.now();
    const warm = runPoint(target, { warmStart: from.result.converged ? from.state : undefined }).result;
    const t2 = performance.now();
    const truth = runPoint(target, { tolerance: 1e-5, maxCycles: 2000 }).result;
    const f = (r: CycleResult) => `${pct(r.torque, truth.torque).toFixed(2)}%/${pct(bsfc(r), bsfc(truth)).toFixed(2)}%`;
    console.log([name, label, `${target.operating.rpm}@${p1}`, `truth ${truth.torque.toFixed(1)}Nm conv=${truth.converged} n=${truth.cycles}`,
      `cold ${f(cold)} n=${cold.cycles} ${((t1 - t0) / 1000).toFixed(1)}s`, `warm ${f(warm)} n=${warm.cycles} ${((t2 - t1) / 1000).toFixed(1)}s`,
      `warm-cold ${pct(warm.torque, cold.torque).toFixed(2)}%`].join('\t'));
  }
}
