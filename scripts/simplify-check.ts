/** How much cheaper and how different the model gets with coarser settings (steady full load). */
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { EngineSimulator } from '../src/core/simulator';

const id = process.argv[2] ?? 'vw_15etsi';
const step = process.argv[3] ? Number(process.argv[3]) : undefined;
for (const rpm of [2500, 5500]) {
  const e = cloneConfig(PRESETS[id]);
  e.operating.rpm = rpm; e.operating.throttle = 1;
  if (e.ecu) e.ecu = { ...e.ecu, knockControl: false };
  const sim = new EngineSimulator(e, { trace: false, step });
  const t0 = performance.now();
  const r = sim.run();
  const ms = (performance.now() - t0) / r.cycles;
  console.log(`${rpm} rpm: ${r.torque.toFixed(1)} N·m, VE ${(r.volumetricEfficiency * 100).toFixed(1)} %, boost ${((r.turbo?.boost ?? 0) / 1e5).toFixed(2)}, ${ms.toFixed(0)} ms/cycle, ${r.cycles} cycles, conv ${r.converged}`);
}
