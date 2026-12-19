/** Print run()'s convergence metrics cycle by cycle (why a point takes many cycles). */
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { EngineSimulator } from '../src/core/simulator';

const [id = 'vw_15etsi', rpmS = '900', thrS = '0.005', maxS = '320'] = process.argv.slice(2);
const e = cloneConfig(PRESETS[id]);
e.operating.rpm = Number(rpmS);
e.operating.throttle = Number(thrS);
const s: any = new EngineSimulator(e, { trace: false });
let prev: any;
for (let n = 1; n <= Number(maxS); n++) {
  const ts = s.turboState;
  const ob = ts?.omega ?? 0, ab = ts?.actuator ?? 0;
  s.applyEcu();
  const last = s.runCycle(false);
  const sum = s.summarize(last.snapshot);
  s.observeEcu(sum.air, false);
  const fe = s.meterDirectFuel(sum.air, sum.fuelIn, last.snapshot[s.injAcc]);
  const te = ts ? Math.max(Math.abs(ts.omega - ob) / ts.omega / 0.3, Math.abs(ts.actuator - ab) * 0.1) : 0;
  const kc = s.ecu?.knock;
  const dI = prev ? Math.abs(sum.imepNet - prev.imep) / Math.max(Math.abs(sum.imepNet), 1e4) : NaN;
  const dA = prev ? Math.abs(sum.air - prev.air) / Math.max(sum.air, 1e-9) : NaN;
  const dM = Math.abs((sum.massIn - sum.massOut) / Math.max(sum.massIn, 1e-12));
  const f = (v: number) => (Number.isFinite(v) ? v.toExponential(1) : '   -   ');
  console.log(`${String(n).padStart(3)} imep ${(sum.imepNet / 1e5).toFixed(3)} air ${(sum.air * 1e6).toFixed(1)}mg dI ${f(dI)} dA ${f(dA)} dM ${f(dM)} fuel ${f(fe)} turbo ${f(te)} retard ${kc?.retard?.toFixed(1)} settled ${kc?.settled} knock ${s.knockedLastCycle()} ` + (ts ? `rpmT ${(ts.omega * 30 / Math.PI / 1000).toFixed(1)}k act ${ts.actuator.toFixed(3)}` : ''));
  prev = { imep: sum.imepNet, air: sum.air };
}
