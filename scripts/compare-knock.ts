/**
 * The knock limit against a measured engine: PSA EP6CDTx 1.6 turbo, direct injection (77 x 85.8 mm,
 * 10.5:1), full load at λ 1 on 96 RON petrol, manifold at 40 °C, tested by Southwest Research
 * Institute for the US EPA: Robertson et al., Predictive GT-Power Simulation for VNT Matching on a
 * 1.6 L Turbocharged GDI Engine, SAE 2018-01-0161, fig. 17 (read by eye, to about half a degree).
 *   npx tsx scripts/compare-knock.ts [rpm,…]
 * Each speed runs at full pedal with the boost that gives the measured BMEP; the model's knock
 * control finds the spark, and the angle at which half the fuel has burned (CA50) is compared.
 * The spark itself is not: the model's burn has no slow start, so it fires 5-7° later for the same CA50.
 * The rest is the 1.5 eTSI preset: the EP6's valves, cam timing and turbo are not published, so
 * the turbine is sized at each end of the range to reach the load.
 */
import { readFileSync } from 'node:fs';
import { simulate } from '../src/core/backend';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { scavengingCams } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { initWasmSync } from '../src/core/wasmSim';

initWasmSync(readFileSync(new URL('../src/core/wasm/engine_core.wasm', import.meta.url)));

/** rpm, BMEP (bar), CA50 (° after TDC). */
const MEASURED = [
  [1250, 12.5, 16], [1500, 17, 23.5], [1750, 20, 24.3], [2000, 20, 22.2], [3000, 20, 21.2],
  [3500, 20.1, 20.8], [4000, 20, 22.8], [4500, 19.4, 24.3], [5000, 18, 20.8],
];
const MANIFOLD = 313, OCTANE = 96;

function ep6(rpm: number): EngineConfig {
  const e = cloneConfig(PRESETS.vw_15etsi);
  Object.assign(e.cylinders, { bore: 0.077, stroke: 0.0858, rodLength: 0.1385, compressionRatio: 10.5 });
  e.fuel = { ...e.fuel, octane: OCTANE, equivalenceRatio: 1 };
  e.turbo!.turbineDiameter *= rpm < 2000 ? 0.8 : rpm > 3500 ? 1.15 : 1;
  const cams = scavengingCams(e, [rpm]);
  e.ecu!.camIntake = { x: [rpm], y: [1], z: [cams.intake] };
  e.ecu!.camExhaust = { x: [rpm], y: [1], z: [cams.exhaust] };
  delete e.ecu!.lambda;
  delete e.ecu!.enrich;
  e.operating = { rpm, throttle: 1 };
  return e;
}

const pick = process.argv[2] ? new Set(process.argv[2].split(',').map(Number)) : undefined;
const f = (x: number, d = 1, w = 6) => x.toFixed(d).padStart(w);
const errors: number[] = [];
console.log('  rpm  BMEP  manifold bar  residual %  spark   CA50  measured  difference');
for (const [rpm, bmep, ca50] of MEASURED) {
  if (pick && !pick.has(rpm)) continue;
  const e = ep6(rpm);
  // Boost for the measured load and cell air for the measured manifold temperature, by secant.
  let boost = (bmep / 11.5 - 0.95) * 1e5, last: [number, number] | undefined;
  let r = simulate(e, { trace: false });
  for (let k = 0; k < 8; k++) {
    e.turbo!.boost = boost;
    e.ecu!.boost = { x: [rpm], z: [boost] };
    r = simulate(e, { trace: false, maxCycles: 500 });
    const got = r.bmep / 1e5, dT = MANIFOLD - r.meanIntakeTemperature;
    if (Math.abs(got - bmep) < 0.15 && Math.abs(dT) < 1.5) break;
    const slope = last && Math.abs(boost - last[0]) > 500 ? Math.min(Math.max((got - last[1]) / (boost - last[0]), 5e-5), 2.5e-4) : 1.25e-4;
    last = [boost, got];
    boost = Math.max(boost + (bmep - got) / slope, 2e3);
    e.ambient = { ...e.ambient, temperature: e.ambient.temperature + dT };
  }
  errors.push(r.ca50 - ca50);
  console.log(f(rpm, 0, 5), f(r.bmep / 1e5, 1, 5), f(r.meanIntakePressure / 1e5, 2, 13), f(100 * r.residualFraction, 1, 11), f(r.ecu!.spark!, 1), f(r.ca50), f(ca50, 1, 9), f(r.ca50 - ca50, 1, 11));
}
const mean = errors.reduce((s, x) => s + x, 0) / errors.length;
console.log(`mean ${mean.toFixed(1)}°, rms ${Math.sqrt(errors.reduce((s, x) => s + x * x, 0) / errors.length).toFixed(1)}°`);
