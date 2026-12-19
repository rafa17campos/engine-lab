/** Cost of one transient cycle per preset, against the cycle's real duration. */
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { EngineSimulator } from '../src/core/simulator';

const ids = process.argv[2] ? [process.argv[2]] : Object.keys(PRESETS);
for (const id of ids) {
  const base = PRESETS[id];
  const lim = base.ecu!.revLimit;
  const row: string[] = [];
  for (const frac of [0.4, 0.85]) {
    const rpm = Math.round((lim * frac) / 100) * 100;
    const e = cloneConfig(base);
    e.operating.rpm = rpm;
    e.operating.throttle = 1;
    const sim = new EngineSimulator(e, { trace: false, transient: true });
    for (let i = 0; i < 3; i++) sim.step();
    const n = 8;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) sim.step();
    const ms = (performance.now() - t0) / n;
    const cycle = 120000 / rpm;
    const h = (sim as any).h as number;
    const states = (sim as any).y.length as number;
    const steps = 720 / h;
    row.push(`${String(rpm).padStart(5)} rpm: ${ms.toFixed(0).padStart(4)} ms/cycle vs ${cycle.toFixed(1).padStart(5)} ms real → ${(ms / cycle).toFixed(1).padStart(5)}×  (${steps} steps, ${(ms * 1000 / steps / 4).toFixed(1)} µs/eval, ${states} states)`);
  }
  console.log(`${id.padEnd(18)} ${row.join('   |   ')}`);
}
