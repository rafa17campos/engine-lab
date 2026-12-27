/**
 * The diesel model against a measured engine: BMW N57 3.0 L six (X5 xDrive35d, 2015), tested
 * by FEV for the US EPA (scripts/data/n57-epa-fullload.json, the full-load line of the
 * published test data package).
 *   npx tsx scripts/compare-n57.ts [rpm,…]
 * Each speed runs at full pedal with the measured boost, lambda and rail pressure imposed and
 * the injection timed for the measured CA50, so what is compared is the engine model (breathing, combustion, heat,
 * friction, back pressure), not a calibration: one line measured, one modelled.
 * The engine is the DW10 preset made a six with the N57's bore, stroke, compression ratio
 * (84 x 90 mm, 16.5), valves and timing; the turbine, the exhaust line, the friction and the
 * injector flow come from the bench data itself (see n57 below), manifolds are the DW10's scaled.
 * ENERGY=1 adds the energy balance, TRACE=1 where the pumping work goes; TWEAK='{"heat":0.8}'
 * and the like try a variant (see the list below); TWEAK='{"pilot":1.5,"dwell":1000}' puts a pilot
 * injection of that many mg, ending that many us before the main one (the bench data say nothing of the
 * car's own). STEP=0.1 runs at that step, deg. At the end of each modelled line: steepest pressure rise
 * and what the bench package does not give to compare with it, engine-out NOx and particles.
 * What the bench's indicated channels are worth: its IMEP is below its BMEP, so peak pressure
 * and PMEP are doubtful; CA50 and CA90 come from the shape of the heat release and hold.
 */
import { readFileSync } from 'node:fs';
import { cloneConfig, DIESEL_DATA, EngineConfig, setCylinderCount, TURBO_DATA } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { EngineSimulator } from '../src/core/simulator';

interface Point { afterTurbineBarA: number; intakeC: number; rpm: number; torque: number; bsfc: number; airKgH: number; lambda: number; intakeBarA: number; exhaustBarA: number; exhaustC: number; inletBarA: number; pmep: number; pMaxBar: number; ca50: number; ca90: number; soiBtdc: number; railBar: number }
const data = JSON.parse(readFileSync(new URL('./data/n57-epa-fullload.json', import.meta.url), 'utf8')) as { fuel: { cetane: number }; points: Point[] };
const mm = (x: number) => x / 1000;

export function n57(): EngineConfig {
  const e = cloneConfig(PRESETS.psa_dw10cted4);
  setCylinderCount(e, 6);
  e.cylinders = { ...e.cylinders, bore: mm(84), stroke: mm(90), compressionRatio: 16.5, firingOrder: [1, 5, 3, 6, 2, 4] };
  // Valves and timing: BMW technical training, N57TU engine (ST1306), timing table.
  e.intakeValve = { ...e.intakeValve, diameter: mm(27.2), maxLift: mm(8.5), open: 7.6, close: 27.1 };
  e.exhaustValve = { ...e.exhaustValve, diameter: mm(24.6), maxLift: mm(8.5), open: 39.3, close: 3.9 };
  const k = 1.5, r = Math.sqrt(k);
  e.intake = { ...e.intake, plenumVolume: e.intake.plenumVolume * k, throttleDiameter: e.intake.throttleDiameter * r };
  e.exhaust = { ...e.exhaust, plenumVolume: e.exhaust.plenumVolume * k, tailpipeDiameter: e.exhaust.tailpipeDiameter * r };
  // Turbine nozzle: the effective area the bench's flow, pressures and temperature give with
  // the vanes fully open (3250-4400 rpm), about 505 mm2. Compressor wheel: 44.5/60 mm, 55 trim, as
  // sellers of replacement wheels list the Garrett GTB2260VK/VZK's (no maker's figure is public;
  // its speed was not measured).
  e.turbo = { ...e.turbo!, turbineDiameter: mm(25.4), compressorDiameter: mm(60) };
  e.fuel = { ...e.fuel, cetane: data.fuel.cetane };
  // Friction: the bench's own part-load points (fuel against BMEP at each speed, Willans
  // lines, less the measured pumping) give 0.8 bar at 2000 rpm, 0.95 at 3000 and 1.25 at 3750:
  // 0.65 of the presets' Chen-Flynn constants.
  e.friction = { a: 0.45 * FRICTION, b: 0.005 * FRICTION, c: 0.08 * FRICTION, d: 0.0009 * FRICTION };
  // Wall heat: plain Woschni (the presets' x1.4 stands in for losses of spark engines).
  e.heatTransfer = { ...e.heatTransfer, multiplier: 1 };
  return e;
}

const FRICTION = 0.65;
// Injector: 62-70 mg in the 0.9-1.0 ms the injector is energised at 2500-3750 rpm (plus about
// 0.25 ms of needle travel) is 1.5 times the flow of the model's nozzle for this cylinder size.
const NOZZLE = 1.5;
// The test cell's charge cooler holds the manifold at 33-39 degC with 150-175 degC out of the
// compressor: 0.91 of the way to the 25 degC cell air (a car's air-to-air cooler does about 0.75).
(TURBO_DATA as { intercoolerEffectiveness: number }).intercoolerEffectiveness = 0.91;
(DIESEL_DATA as { nozzleAreaPerVolume: number }).nozzleAreaPerVolume *= NOZZLE;

// The car's exhaust line (NOx trap, filter, SCR) holds 1.6-1.85 bar after the turbine at speed:
// the outlet is narrowed to this share of its area, where the model does too.
const TAIL_AREA = 0.36;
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
  if (tweak.soot) e.aftertreatment = { ...e.aftertreatment!, sootLoad: tweak.soot };
  if (tweak.heat) e.heatTransfer.multiplier *= tweak.heat;
  if (tweak.lift) { e.exhaustValve.maxLift *= tweak.lift; e.intakeValve.maxLift *= tweak.lift; }
  if (tweak.friction) e.friction = { a: e.friction.a * tweak.friction, b: e.friction.b * tweak.friction, c: e.friction.c * tweak.friction, d: e.friction.d * tweak.friction };
  if (tweak.wallT) e.heatTransfer.wallTemperature = tweak.wallT;
  if (tweak.cdEx) e.exhaustValve.cd = tweak.cdEx;
  if (tweak.cdIn) e.intakeValve.cd = tweak.cdIn;
  if (tweak.efficiency) e.combustion.efficiency = tweak.efficiency;
  if (tweak.swirl) (DIESEL_DATA as { swirlRatio: number }).swirlRatio = tweak.swirl;
  if (tweak.dissipation) (DIESEL_DATA as { dissipation: number }).dissipation = tweak.dissipation;
  if (tweak.mixing) (DIESEL_DATA as { mixing: number }).mixing = tweak.mixing;
  if (tweak.nozzle) (DIESEL_DATA as { nozzleAreaPerVolume: number }).nozzleAreaPerVolume *= tweak.nozzle;
  e.ecu = { ...e.ecu!, boost: { x: [p.rpm], z: [(p.intakeBarA - p.inletBarA) * 1e5] }, smoke: { x: [p.rpm], z: [p.lambda] }, injection: undefined };
  e.operating = { rpm: p.rpm, throttle: 1 };
  // The logged start of injection is the pilot's at some speeds: the main injection is timed
  // here so the burn is phased as measured (same CA50), the usual way to compare burn models.
  let soi = p.soiBtdc + (tweak.soi ?? 0);
  const run = () => {
    const sim = new EngineSimulator({ ...e, diesel: { injectionStart: soi, railPressure: p.railBar * 1e5, ...(tweak.pilot ? { pilot: { quantity: tweak.pilot, dwell: tweak.dwell ?? 1000 } } : {}) } }, { ...(process.env.STEP ? { step: Number(process.env.STEP) } : {}), trace: !!process.env.TRACE });
    const peek = sim as unknown as { connections: { name: string; b: number; area: () => number }[]; p: Float64Array };
    {
      const tail = peek.connections.find((c) => c.name === 'tailpipe')!, A = tail.area() * TAIL_AREA * (tweak.tailArea ?? 1);
      tail.area = () => A;
    }
    const res = sim.run();
    // Pressure after the turbine at the end of the last cycle (not a result of the simulator).
    p4 = peek.p[peek.connections.find((c) => c.name === 'turbine')!.b] / 1e5;
    return res;
  };
  let p4 = 0;
  let r = run();
  for (let i = 0; i < 4 && !tweak.keepSoi && Math.abs(r.ca50 - p.ca50) > 0.75; i++) {
    soi += r.ca50 - p.ca50;
    r = run();
  }
  const tb = r.turbo!;
  if (process.env.FILL) {
    // Filling: the charge trapped at intake closing against a cylinder of manifold gas.
    const t = r.trapped, mTrap = t.masses.reduce((a, b) => a + b, 0);
    const rhoMan = (p.intakeBarA * 1e5) / (287 * (p.intakeC + 273.15));
    console.log(`      filling: at intake closing p ${(t.p / 1e5).toFixed(2)} bar (manifold ${p.intakeBarA.toFixed(2)}) T ${(t.T - 273.15).toFixed(0)} degC (manifold ${p.intakeC.toFixed(0)}) V/Vd ${(t.V / (r.displacement / e.cylinders.count)).toFixed(3)} residual ${(100 * r.residualFraction).toFixed(1)} % trapped/(rho_man Vd) ${(mTrap / (rhoMan * r.displacement / e.cylinders.count)).toFixed(3)} air/cyl/(rho_man Vd) ${(r.airPerCycle / (rhoMan * r.displacement)).toFixed(3)} meas ${(p.airKgH / 3600 / (p.rpm / 120) / (rhoMan * r.displacement)).toFixed(3)} manifold model ${(r.meanIntakePressure / 1e5).toFixed(2)} bar ${(r.meanIntakeTemperature - 273.15).toFixed(0)} degC`);
  }
  if (process.env.ENERGY) {
    const en = r.energy, pc = (x: number) => ((100 * x) / en.fuel).toFixed(1);
    console.log(`      energy %fuel: brake ${pc(en.brake)} (meas ${((100 * 3.6e6) / (p.bsfc * 42.874e3)).toFixed(1)}) friction ${pc(en.friction)} pumping ${pc(en.pumping)} wall ${pc(en.wallHeat)} exhaust pipes ${pc(en.exhaustPipeHeat)} exhaust ${pc(en.exhaust)} | imepGross ${(r.imepGross / 1e5).toFixed(2)} indicated eff ${(100 * r.indicatedEfficiency).toFixed(1)} VE(manifold) ${(r.airPerCycle / (r.displacement * (p.intakeBarA * 1e5) / (287 * (p.intakeC + 273.15)))).toFixed(3)} meas ${(p.airKgH / 3600 / (p.rpm / 120) / (r.displacement * (p.intakeBarA * 1e5) / (287 * (p.intakeC + 273.15)))).toFixed(3)}`);
  }
  if (r.trace) {
    // Where the pumping work goes: mean pressures over the exhaust stroke and the intake stroke.
    const t = r.trace, n = t.theta.length;
    const acc = { ex: [0, 0, 0, 0], in: [0, 0, 0, 0] };
    for (let i = 1; i < n; i++) {
      const dV = t.volume[i] - t.volume[i - 1];
      const k = dV < 0 && t.liftExhaust[i] > 0 ? acc.ex : dV > 0 && t.liftIntake[i] > 0 ? acc.in : undefined;
      if (!k) continue;
      const w = Math.abs(dV);
      k[0] += w; k[1] += w * t.pressure[i]; k[2] += w * (k === acc.ex ? t.exhaustPortPressure[i] : t.intakePortPressure[i]); k[3] += w * (k === acc.ex ? t.exhaustPressure[i] : t.intakePressure[i]);
    }
    const b = (x: number[], j: number) => (x[j] / x[0] / 1e5).toFixed(2);
    console.log(`      exhaust stroke: cylinder ${b(acc.ex, 1)} port ${b(acc.ex, 2)} manifold ${b(acc.ex, 3)} | intake stroke: cylinder ${b(acc.in, 1)} port ${b(acc.in, 2)} manifold ${b(acc.in, 3)} bar`);
  }
  console.log(`${f(p.rpm, 0, 5)} meas ${f(p.torque)} ${f(p.bsfc)} ${f(p.airKgH, 0, 8)} ${f(p.exhaustBarA, 2, 7)} ${f(p.exhaustC)} ${f(p.pMaxBar, 0, 5)} ${f(p.ca50, 0, 5)} ${f(p.ca90, 0, 5)} ${f(p.pmep, 2, 5)}`);
  console.log(`      model${f(r.torque)} ${f(r.bsfc)} ${f(r.airPerCycle * p.rpm * 30, 0, 8)} ${f((e.ambient.pressure + tb.exhaustBackpressure) / 1e5, 2, 7)} ${f(r.meanExhaustTemperature - 273.15)} ${f(r.pMax / 1e5, 0, 5)} ${f(r.ca50, 0, 5)} ${f(r.ca90, 0, 5)} ${f(r.pmep / 1e5, 2, 5)}  boost ${(tb.boost / 1e5).toFixed(2)}/${(p.intakeBarA - p.inletBarA).toFixed(2)} λ ${r.emissions.lambda.toFixed(2)} SOI ${soi.toFixed(1)}/${p.soiBtdc.toFixed(1)} vanes ${tb.vanes!.toFixed(2)} wg ${tb.wastegate.toFixed(2)} p4 ${p4.toFixed(2)}/${p.afterTurbineBarA.toFixed(2)} tip ${tb.tipSpeed.toFixed(0)} etaC ${tb.compressorEfficiency.toFixed(2)} T2 ${(tb.compressorOutletT - 273.15).toFixed(0)} Tin ${(tb.chargeT - 273.15).toFixed(0)}/${p.intakeC.toFixed(0)} Pt ${(tb.turbinePower / 1000).toFixed(1)} fmep ${(r.fmep / 1e5).toFixed(2)} rise ${(r.diesel!.maxPressureRise / 1e5).toFixed(1)} bar/deg delay ${r.diesel!.ignitionDelayMs.toFixed(3)} ms${r.diesel!.pilot ? ` pilot ${(r.diesel!.pilot.fuel * 1e6).toFixed(2)} mg from ${r.diesel!.pilot.injectionStart.toFixed(1)}, lit at ${r.diesel!.pilot.ignitionAngle?.toFixed(1)}` : ''} NOx ${r.emissions.engineOut.nox.toFixed(2)} PM ${(r.emissions.engineOut.pm ?? 0).toFixed(3)} g/kWh`);
}
