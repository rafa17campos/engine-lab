/**
 * The diesel model against a measured engine: BMW N57 3.0 L six (X5 xDrive35d, 2015), tested
 * by FEV for the US EPA (scripts/data/n57-epa-fullload.json, the full-load line of the
 * published test data package).
 *   npx tsx scripts/compare-n57.ts [rpm,…]
 * Each speed runs at full pedal with the measured boost, lambda and rail pressure imposed and
 * the injection timed for the measured CA50, so what is compared is the engine model (breathing, combustion, heat,
 * friction, back pressure), not a calibration: one line measured, one modelled.
 * The engine is the DW10 preset's cylinder made a six with the N57's bore, stroke and
 * compression ratio (84 x 90 mm, 16.5); valves, ports and manifolds are the DW10's scaled,
 * and the turbo is sized for the flow (its speed was not measured).
 */
import { readFileSync } from 'node:fs';
import { cloneConfig, DIESEL_DATA, EngineConfig, setCylinderCount } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';

interface Point { rpm: number; torque: number; bsfc: number; airKgH: number; lambda: number; intakeBarA: number; exhaustBarA: number; exhaustC: number; inletBarA: number; pmep: number; pMaxBar: number; ca50: number; ca90: number; soiBtdc: number; railBar: number }
const data = JSON.parse(readFileSync(new URL('./data/n57-epa-fullload.json', import.meta.url), 'utf8')) as { fuel: { cetane: number }; points: Point[] };
const mm = (x: number) => x / 1000;

export function n57(): EngineConfig {
  const e = cloneConfig(PRESETS.psa_dw10cted4);
  setCylinderCount(e, 6);
  e.cylinders = { ...e.cylinders, bore: mm(84), stroke: mm(90), compressionRatio: 16.5, firingOrder: [1, 5, 3, 6, 2, 4] };
  const k = 1.5, r = Math.sqrt(k);
  e.intake = { ...e.intake, plenumVolume: e.intake.plenumVolume * k, throttleDiameter: e.intake.throttleDiameter * r };
  e.exhaust = { ...e.exhaust, plenumVolume: e.exhaust.plenumVolume * k, tailpipeDiameter: e.exhaust.tailpipeDiameter * r };
  e.turbo = { ...e.turbo!, turbineDiameter: e.turbo!.turbineDiameter * r, compressorDiameter: mm(60) };
  e.fuel = { ...e.fuel, cetane: data.fuel.cetane };
  return e;
}

const pick = process.argv[2] ? new Set(process.argv[2].split(',').map(Number)) : undefined;
const tweak = process.env.TWEAK ? (JSON.parse(process.env.TWEAK) as Record<string, number>) : {};
const f = (x: number, d = 0, w = 6) => x.toFixed(d).padStart(w);
console.log('  rpm         N·m  g/kWh air kg/h  p3 bar  T3 °C  pMax  CA50  CA90  PMEP');
for (const p of data.points) {
  if (pick ? !pick.has(p.rpm) : p.rpm < 1500) continue;
  const e = n57();
  if (tweak.turbine) e.turbo!.turbineDiameter *= tweak.turbine;
  if (tweak.exhaustValve) e.exhaustValve.diameter *= tweak.exhaustValve;
  if (tweak.intakeValve) e.intakeValve.diameter *= tweak.intakeValve;
  if (tweak.tailpipe) e.exhaust.tailpipeDiameter *= tweak.tailpipe;
  if (tweak.heat) e.heatTransfer.multiplier *= tweak.heat;
  if (tweak.mixing) (DIESEL_DATA as { mixing: number }).mixing = tweak.mixing;
  if (tweak.nozzle) (DIESEL_DATA as { nozzleAreaPerVolume: number }).nozzleAreaPerVolume = 1.9e-4 * tweak.nozzle;
  e.ecu = { ...e.ecu!, boost: { x: [p.rpm], z: [(p.intakeBarA - p.inletBarA) * 1e5] }, smoke: { x: [p.rpm], z: [p.lambda] }, injection: undefined };
  e.operating = { rpm: p.rpm, throttle: 1 };
  // The logged start of injection is the pilot's at some speeds: the main injection is timed
  // here so the burn is phased as measured (same CA50), the usual way to compare burn models.
  let soi = p.soiBtdc + (tweak.soi ?? 0);
  let r = simulate({ ...e, diesel: { injectionStart: soi, railPressure: p.railBar * 1e5 } }, { trace: false });
  for (let i = 0; i < 4 && !tweak.keepSoi && Math.abs(r.ca50 - p.ca50) > 0.75; i++) {
    soi += r.ca50 - p.ca50;
    r = simulate({ ...e, diesel: { injectionStart: soi, railPressure: p.railBar * 1e5 } }, { trace: false });
  }
  const tb = r.turbo!;
  console.log(`${f(p.rpm, 0, 5)} meas ${f(p.torque)} ${f(p.bsfc)} ${f(p.airKgH, 0, 8)} ${f(p.exhaustBarA, 2, 7)} ${f(p.exhaustC)} ${f(p.pMaxBar, 0, 5)} ${f(p.ca50, 0, 5)} ${f(p.ca90, 0, 5)} ${f(p.pmep, 2, 5)}`);
  console.log(`      model${f(r.torque)} ${f(r.bsfc)} ${f(r.airPerCycle * p.rpm * 30, 0, 8)} ${f((e.ambient.pressure + tb.exhaustBackpressure) / 1e5, 2, 7)} ${f(r.meanExhaustTemperature - 273.15)} ${f(r.pMax / 1e5, 0, 5)} ${f(r.ca50, 0, 5)} ${f(r.ca90, 0, 5)} ${f(r.pmep / 1e5, 2, 5)}  boost ${(tb.boost / 1e5).toFixed(2)}/${(p.intakeBarA - p.inletBarA).toFixed(2)} λ ${r.emissions.lambda.toFixed(2)} SOI ${soi.toFixed(1)}/${p.soiBtdc.toFixed(1)} vanes ${tb.vanes.toFixed(2)}`);
}
