import { EngineConfig, FUEL_TEMPERATURE } from './config';
import { CylinderGeometry } from './geometry';
import { wiebeRate } from './models/combustion';
import { adiabatic, HeatTransferModel } from './models/heatTransfer';
import { FUELS } from './thermo/fuels';
import { GasModel } from './thermo/mixture';
import { I_FUEL, I_O2, NS, R_UNIVERSAL } from './thermo/species';
import { CycleResult, heatTransferModel } from './simulator';

/*
 * "From the textbook to reality": the same trapped charge is run through cycles
 * of increasing realism, so each loss can be seen and measured on its own.
 */

export interface PvCurve {
  volume: number[];
  pressure: number[];
}

export interface LadderStep {
  id: 'otto' | 'diesel' | 'fuelAir' | 'incomplete' | 'finiteBurn' | 'heatLoss' | 'gasExchange' | 'brake';
  /** Work per cycle and cylinder divided by fuel energy. */
  efficiency: number;
  pv?: PvCurve;
}

export interface ClosedCycleOptions {
  combustion: 'instant' | 'wiebe' | 'none';
  efficiency: number;
  sparkAngle: number;
  burnDuration: number;
  heat: HeatTransferModel;
  /** Wiebe shape (defaults to the config's). */
  wiebeA?: number;
  wiebeM?: number;
  from: number;
  to: number;
  step?: number;
}

/** Integrate a sealed cylinder (no valves). Returns work done on the piston and the p-V trace. */
export function runClosedCycle(e: EngineConfig, masses: ArrayLike<number>, U0: number, T0: number, o: ClosedCycleOptions) {
  const gas = new GasModel(FUELS[e.fuel.id]);
  const geom = new CylinderGeometry(e.cylinders.bore, e.cylinders.stroke, e.cylinders.rodLength, e.cylinders.compressionRatio);
  const rpmDeg = e.operating.rpm * 6;
  const sp = (2 * e.cylinders.stroke * e.operating.rpm) / 60;
  const h = Math.sign(o.to - o.from) * (o.step ?? 0.2);
  const steps = Math.round((o.to - o.from) / h);
  const y = new Float64Array(NS + 2); // masses, U, work
  for (let k = 0; k < NS; k++) y[k] = masses[k];
  y[NS] = U0;
  let T = T0;
  const nFuel = masses[I_FUEL] / gas.molarMass[I_FUEL];
  const burnable = nFuel * o.efficiency;
  const nO2 = masses[I_O2] / gas.molarMass[I_O2];
  const nu = gas.reactionPerMoleFuel(burnable > 0 ? nO2 / burnable : Infinity);
  let ivcRef: { p: number; T: number; V: number } | undefined;
  let burned = false;
  const pv: PvCurve = { volume: [], pressure: [] };
  const a = o.wiebeA ?? e.combustion.wiebeA, m = o.wiebeM ?? e.combustion.wiebeM;

  const borePower = Math.pow(geom.bore, -0.2);
  const deriv = (th: number, s: Float64Array, d: Float64Array) => {
    d.fill(0);
    const V = geom.volume(th);
    T = gas.temperature(s, s[NS], T);
    const p = (gas.moles(s) * R_UNIVERSAL * T) / V;
    if (!ivcRef) ivcRef = { p, T, V };
    const dV = geom.dVdTheta(th);
    const combusting = th >= o.sparkAngle;
    const q = o.heat.heatLoss({
      borePower, meanPistonSpeed: sp, p, T, wallArea: geom.wallArea(V), wallTemperature: e.heatTransfer.wallTemperature,
      phase: combusting ? 'combustion' : 'compression', displaced: geom.displaced, ivc: ivcRef,
      motoredPressure: ivcRef.p * Math.pow(ivcRef.V / V, 1.33),
    });
    d[NS] = -p * dV - q / rpmDeg;
    d[NS + 1] = p * dV;
    if (o.combustion === 'wiebe') {
      const r = burnable * wiebeRate(th, o.sparkAngle, o.burnDuration, a, m);
      for (let k = 0; k < NS; k++) d[k] += nu[k] * gas.molarMass[k] * r;
    }
  };

  const k1 = new Float64Array(y.length), k2 = new Float64Array(y.length), k3 = new Float64Array(y.length), k4 = new Float64Array(y.length), yt = new Float64Array(y.length);
  const record = (th: number) => {
    const V = geom.volume(th);
    T = gas.temperature(y, y[NS], T);
    pv.volume.push(V);
    pv.pressure.push((gas.moles(y) * R_UNIVERSAL * T) / V);
  };
  for (let i = 0; i < steps; i++) {
    const th = o.from + i * h;
    if (o.combustion === 'instant' && !burned && th >= 0 - 1e-9) {
      for (let k = 0; k < NS; k++) y[k] = Math.max(y[k] + nu[k] * gas.molarMass[k] * burnable, 0);
      burned = true;
    }
    if (i % 5 === 0) record(th);
    deriv(th, y, k1);
    for (let j = 0; j < y.length; j++) yt[j] = y[j] + 0.5 * h * k1[j];
    deriv(th + h / 2, yt, k2);
    for (let j = 0; j < y.length; j++) yt[j] = y[j] + 0.5 * h * k2[j];
    deriv(th + h / 2, yt, k3);
    for (let j = 0; j < y.length; j++) yt[j] = y[j] + h * k3[j];
    deriv(th + h, yt, k4);
    for (let j = 0; j < y.length; j++) y[j] += (h / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]);
    for (let k = 0; k < NS; k++) if (y[k] < 0) y[k] = 0;
  }
  record(o.to);
  T = gas.temperature(y, y[NS], T);
  const liquid = (e.fuel.injection ?? 'vapour') !== 'vapour' || !!gas.fuel.compressionIgnition;
  return { work: y[NS + 1], masses: y.slice(0, NS), U: y[NS], T, pv, fuelEnergy: nFuel * gas.molarMass[I_FUEL] * gas.heatingValue(liquid) };
}

/** Air-standard Otto cycle through the same BDC state, with the same fuel energy. */
export function ottoCycle(r: number, gamma: number, p1: number, T1: number, V1: number, Rgas: number, heat: number, points = 120): { efficiency: number; pv: PvCurve } {
  const V2 = V1 / r;
  const m = (p1 * V1) / (Rgas * T1);
  const cv = Rgas / (gamma - 1);
  const p2 = p1 * Math.pow(r, gamma);
  const T2 = T1 * Math.pow(r, gamma - 1);
  const T3 = T2 + heat / (m * cv);
  const p3 = (p2 * T3) / T2;
  const pv: PvCurve = { volume: [], pressure: [] };
  for (let i = 0; i <= points; i++) {
    const V = V1 + ((V2 - V1) * i) / points;
    pv.volume.push(V);
    pv.pressure.push(p1 * Math.pow(V1 / V, gamma));
  }
  for (let i = 0; i <= points; i++) {
    const V = V2 + ((V1 - V2) * i) / points;
    pv.volume.push(V);
    pv.pressure.push(p3 * Math.pow(V2 / V, gamma));
  }
  pv.volume.push(V1);
  pv.pressure.push(p1);
  return { efficiency: 1 - Math.pow(r, 1 - gamma), pv };
}

/**
 * Air-standard Diesel cycle through the same BDC state, with the same fuel energy added at
 * constant pressure from TDC (the cut-off ratio follows from the heat).
 */
export function dieselCycle(r: number, gamma: number, p1: number, T1: number, V1: number, Rgas: number, heat: number, points = 120): { efficiency: number; pv: PvCurve } {
  const V2 = V1 / r;
  const m = (p1 * V1) / (Rgas * T1);
  const cp = (gamma * Rgas) / (gamma - 1);
  const p2 = p1 * Math.pow(r, gamma);
  const T2 = T1 * Math.pow(r, gamma - 1);
  const T3 = T2 + heat / (m * cp);
  const rc = T3 / T2;
  const V3 = V2 * rc;
  const pv: PvCurve = { volume: [], pressure: [] };
  for (let i = 0; i <= points; i++) {
    const V = V1 + ((V2 - V1) * i) / points;
    pv.volume.push(V);
    pv.pressure.push(p1 * Math.pow(V1 / V, gamma));
  }
  pv.volume.push(V3);
  pv.pressure.push(p2);
  for (let i = 0; i <= points; i++) {
    const V = V3 + ((V1 - V3) * i) / points;
    pv.volume.push(V);
    pv.pressure.push(p2 * Math.pow(V3 / V, gamma));
  }
  pv.volume.push(V1);
  pv.pressure.push(p1);
  const efficiency = 1 - (Math.pow(r, 1 - gamma) * (Math.pow(rc, gamma) - 1)) / (gamma * (rc - 1));
  return { efficiency, pv };
}

/** Build the textbook-to-reality ladder for the converged operating point `real`. */
export function lossLadder(config: EngineConfig, real: CycleResult): LadderStep[] {
  // The walls as hot as they were in that cycle.
  const e = { ...config, heatTransfer: { ...config.heatTransfer, wallTemperature: real.wallTemperature } };
  const gas = new GasModel(FUELS[e.fuel.id]);
  const geom = new CylinderGeometry(e.cylinders.bore, e.cylinders.stroke, e.cylinders.rodLength, e.cylinders.compressionRatio);
  const t = real.trapped;
  // Take the trapped charge back to BDC adiabatically, so every ideal cycle uses the full stroke.
  const back = runClosedCycle(e, t.masses, t.U, t.T, {
    combustion: 'none', efficiency: 0, sparkAngle: 1e9, burnDuration: 1, heat: adiabatic, from: t.theta, to: -180,
  });
  const start = { masses: back.masses, U: back.U, T: back.T };
  const diesel = !!gas.fuel.compressionIgnition;
  if (diesel) {
    // The diesel charge traps no fuel: put this cycle's injected fuel in, as liquid at BDC.
    const mFuel = real.fuelPerCycle / e.cylinders.count;
    const unit = new Float64Array(NS);
    unit[I_FUEL] = 1;
    start.masses = Float64Array.from(start.masses);
    start.masses[I_FUEL] += mFuel;
    start.U += mFuel * (gas.enthalpy(unit, FUEL_TEMPERATURE) - gas.fuel.latentHeat);
  }
  // Diesel: a Wiebe from ignition that reaches 95 % at the measured burn duration (a = 3);
  // m = 0 starts at full rate and tails off, like a mixing-controlled burn (CA50 at ~23 %).
  // The spark the cycle really had: the ECU's map and knock retard, not the slider's value.
  // (An 'instant' combustion model reports 0 there: its slider value is the only one.)
  const spark = diesel || e.combustion.model !== 'instant' ? real.sparkAngle : -e.combustion.sparkAdvance;
  const shape = diesel && real.diesel?.ignitionAngle !== undefined ? { sparkAngle: real.diesel.ignitionAngle, wiebeA: 3, wiebeM: 0 } : { sparkAngle: spark };
  const common = { ...shape, burnDuration: real.burnDuration || e.combustion.burnDuration, from: -180, to: 180 };
  const run = (combustion: ClosedCycleOptions['combustion'], efficiency: number, heat: HeatTransferModel) =>
    runClosedCycle(e, start.masses, start.U, start.T, { ...common, combustion, efficiency, heat });

  const fuelAir = run('instant', 1, adiabatic);
  const fuelEnergy = fuelAir.fuelEnergy;
  const incomplete = run('instant', e.combustion.efficiency, adiabatic);
  const finite = run(e.combustion.model === 'instant' ? 'instant' : 'wiebe', e.combustion.efficiency, adiabatic);
  const withHeat = run(e.combustion.model === 'instant' ? 'instant' : 'wiebe', e.combustion.efficiency, heatTransferModel(e));

  const V1 = geom.volume(-180);
  const p1 = (gas.moles(start.masses) * R_UNIVERSAL * start.T) / V1;
  const Rgas = (gas.moles(start.masses) * R_UNIVERSAL) / gas.mass(start.masses);
  const ideal = (diesel ? dieselCycle : ottoCycle)(e.cylinders.compressionRatio, 1.4, p1, start.T, V1, Rgas, fuelEnergy);

  const eff = (w: number) => (fuelEnergy > 0 ? w / fuelEnergy : 0);
  return [
    { id: diesel ? 'diesel' : 'otto', efficiency: ideal.efficiency, pv: ideal.pv },
    { id: 'fuelAir', efficiency: eff(fuelAir.work), pv: fuelAir.pv },
    { id: 'incomplete', efficiency: eff(incomplete.work), pv: incomplete.pv },
    { id: 'finiteBurn', efficiency: eff(finite.work), pv: finite.pv },
    { id: 'heatLoss', efficiency: eff(withHeat.work), pv: withHeat.pv },
    { id: 'gasExchange', efficiency: real.indicatedEfficiency },
    { id: 'brake', efficiency: real.brakeEfficiency },
  ];
}
