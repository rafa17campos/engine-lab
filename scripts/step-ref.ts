/** One steady full-load point at several angle steps: is the default step converged? */
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { EngineSimulator } from '../src/core/simulator';

const [id, rpmS, ...steps] = process.argv.slice(2);
for (const h of steps.map(Number)) {
  const e = cloneConfig(PRESETS[id]);
  e.operating.rpm = Number(rpmS); e.operating.throttle = 1;
  const r = new EngineSimulator(e, { trace: false, step: h }).run();
  console.log(`${id} ${rpmS} rpm ${h}°: ${r.torque.toFixed(1)} N·m, VE ${(r.volumetricEfficiency * 100).toFixed(1)} %, spark ${r.ecu?.spark?.toFixed(1)} retard ${r.ecu?.knockRetard.toFixed(1)}, knock ${r.knock.occurs}, cycles ${r.cycles} conv ${r.converged}`);
}
