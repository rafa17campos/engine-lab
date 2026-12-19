/** Torque at steady full load with angle steps 0.5, 1 and 2 deg (each only where it is ≤ 60 µs). */
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { EngineSimulator } from '../src/core/simulator';

const id = process.argv[2];
const lim = PRESETS[id].ecu!.revLimit;
const out: string[] = [];
for (const frac of [0.25, 0.5, 0.85]) {
  const rpm = Math.round((lim * frac) / 100) * 100;
  const cells: string[] = [];
  let ref = 0;
  for (const h of [0.5, 1, 2]) {
    if (h / (rpm * 6) > 60e-6) { cells.push(`${h}°: —`); continue; }
    const e = cloneConfig(PRESETS[id]);
    e.operating.rpm = rpm; e.operating.throttle = 1;
    const sim = new EngineSimulator(e, { trace: false, step: h });
    const t0 = performance.now();
    const r = sim.run();
    const ms = (performance.now() - t0) / r.cycles;
    if (h === 0.5) ref = r.torque;
    cells.push(`${h}°: ${r.torque.toFixed(1)} (${h === 0.5 ? '' : (((r.torque - ref) / Math.abs(ref)) * 100).toFixed(2) + ' %, '}${ms.toFixed(0)} ms)`);
  }
  out.push(`  ${rpm} rpm  ${cells.join('  ')}`);
}
console.log(`${id}\n${out.join('\n')}`);
