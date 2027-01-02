import { cloneConfig, DEFAULT_FIRING_ORDERS, displacedVolume, EngineConfig, setCylinderCount } from './config';
import { assess, Points } from './repair';
import { defaultEcu, FULL_LOAD_CHARGE } from './ecu';
import { PRESETS } from './engines/presets';
import { setLayout } from './layout';

/**
 * Designing an engine from what it is for: the rules of thumb an engine designer starts from
 * (specific power, cylinder size, bore/stroke, piston speed, tuned runner lengths, valve and
 * turbo sizing), each written down with why. The result is a first draft: the diagnosis and
 * the repair assistant then check it on the simulator and correct what does not hold up.
 */

export type DesignUse = 'city' | 'sport' | 'turboPetrol' | 'diesel' | 'motorcycle' | 'race';
export const DESIGN_USES: DesignUse[] = ['city', 'sport', 'turboPetrol', 'diesel', 'motorcycle', 'race'];

export interface DesignBrief {
  use: DesignUse;
  /** Power wanted, kW. */
  power: number;
  /** Cylinders; absent: chosen from the cylinder size that suits the use. */
  cylinders?: number;
}

/** One decision, with the values its explanation quotes. */
export interface DesignDecision {
  id: string;
  values: Record<string, number>;
}

interface UseRules {
  /** Preset the rest of the engine (heat transfer, friction, knock model...) comes from. */
  template: string;
  /** Power per litre this kind of engine makes, kW/L. */
  specific: number;
  /** Displacement per cylinder that suits it, L. */
  cylinder: number;
  boreStroke: number;
  /** Mean piston speed at the rev limit, m/s: what the parts of this kind of engine take. */
  pistonSpeed: number;
  compression: number;
  /** Cam card: intake opens BTDC / closes ABDC, exhaust opens BBDC / closes ATDC. */
  cams: [number, number, number, number];
  /** Rod length over crank radius. */
  rodRatio: number;
  /** Intake valve diameter over the bore (two per cylinder). */
  intakeValve: number;
  /** Full-pedal lambda at high speed. */
  lambda: number;
  /** Boost, bar gauge (turbo engines). */
  boost?: number;
  octane: number;
}

const RULES: Record<DesignUse, UseRules> = {
  city: { template: 'toyota_1kr', specific: 60, cylinder: 0.4, boreStroke: 0.88, pistonSpeed: 18.5, compression: 11, cams: [10, 45, 45, 10], rodRatio: 3.3, intakeValve: 0.36, lambda: 0.9, octane: 95 },
  sport: { template: 'mazda_skyactiv_20', specific: 78, cylinder: 0.5, boreStroke: 1, pistonSpeed: 20, compression: 12, cams: [20, 60, 55, 20], rodRatio: 3.3, intakeValve: 0.4, lambda: 0.88, octane: 98 },
  turboPetrol: { template: 'vw_14tsi', specific: 85, cylinder: 0.4, boreStroke: 0.9, pistonSpeed: 17.5, compression: 10, cams: [5, 40, 40, 5], rodRatio: 3.4, intakeValve: 0.38, lambda: 0.88, boost: 1, octane: 95 },
  diesel: { template: 'psa_dw10cted4', specific: 55, cylinder: 0.5, boreStroke: 0.95, pistonSpeed: 12.5, compression: 16, cams: [2, 32, 45, 4], rodRatio: 3.3, intakeValve: 0.3, lambda: 1.3, boost: 1.5, octane: 95 },
  motorcycle: { template: 'honda_cbr600rr', specific: 160, cylinder: 0.15, boreStroke: 1.55, pistonSpeed: 20, compression: 12.2, cams: [35, 65, 60, 30], rodRatio: 4.4, intakeValve: 0.4, lambda: 0.9, octane: 95 },
  race: { template: 'cosworth_ca2006', specific: 220, cylinder: 0.3, boreStroke: 2.3, pistonSpeed: 24.5, compression: 13.5, cams: [48, 81, 80, 50], rodRatio: 5, intakeValve: 0.42, lambda: 0.88, octane: 100 },
};

const COUNTS = [1, 2, 3, 4, 5, 6, 8, 10, 12];
const round = (v: number, step: number) => Math.round(v / step) * step;

export function designTemplate(use: DesignUse): string {
  return RULES[use].template;
}

/** A first draft of an engine for the brief, with the decisions taken and why. */
export function designEngine(
  brief: DesignBrief,
  /** A second pass: the size from what the first one gave on the simulator, keeping its cylinder count. */
  resize?: { litres: number; got: number; count: number },
): { config: EngineConfig; decisions: DesignDecision[] } {
  const R = RULES[brief.use];
  const e = cloneConfig(PRESETS[R.template]);
  const decisions: DesignDecision[] = [];
  const say = (id: string, values: Record<string, number> = {}) => decisions.push({ id, values });
  const turbo = R.boost !== undefined;

  // Size: the power wanted at the power per litre this kind of engine makes.
  // A second pass sizes it from what the first one really gave on the simulator.
  const litres = resize?.litres ?? brief.power / R.specific;
  if (resize) say('resized', { got: resize.got, power: brief.power, litres });
  else say(`displacement.${brief.use}`, { power: brief.power, specific: R.specific, litres });
  const count = resize?.count ?? brief.cylinders ?? COUNTS.reduce((b, n) => (Math.abs(litres / n - R.cylinder) < Math.abs(litres / b - R.cylinder) ? n : b), 1);
  const perCyl = litres / count;
  // What this many cylinders means, for the count chosen (or asked for).
  const countClass = count === 1 ? 'one' : count === 2 ? 'two' : count === 3 ? 'three' : count === 4 ? 'four' : count <= 6 ? 'six' : 'many';
  if (brief.cylinders && !resize) say('cylindersGiven', { count, ideal: R.cylinder * 1000 });
  say(`cylinders.${countClass}`, { count, cylinder: perCyl * 1000, ideal: R.cylinder * 1000 });

  // Bore and stroke from the cylinder volume and the bore/stroke ratio that suits the use.
  const vol = perCyl / 1000;
  const bore = Math.cbrt((4 * vol * R.boreStroke) / Math.PI);
  const stroke = bore / R.boreStroke;
  const shape = R.boreStroke < 0.95 ? 'long' : R.boreStroke <= 1.1 ? 'square' : R.boreStroke <= 1.8 ? 'short' : 'veryShort';
  say(`boreStroke.${shape}`, { ratio: R.boreStroke, bore: bore * 1000, stroke: stroke * 1000 });

  // Speed: the rev limit where the pistons average the speed the use allows; peak power a little below.
  const revLimit = Math.floor((R.pistonSpeed * 60) / (2 * stroke) / 250) * 250;
  const peakRpm = round(revLimit / 1.08, 250);
  say(`speed.${brief.use}`, { speed: R.pistonSpeed, rpm: peakRpm, limit: revLimit });

  setCylinderCount(e, count);
  e.cylinders.firingOrder = DEFAULT_FIRING_ORDERS[count] ?? e.cylinders.firingOrder;
  e.cylinders.bore = bore;
  e.cylinders.stroke = stroke;
  e.cylinders.rodLength = (R.rodRatio * stroke) / 2;
  e.cylinders.compressionRatio = R.compression;
  // Eight or more in a V (a shorter, stiffer crank); fewer in line.
  if (count >= 8) {
    setLayout(e, { kind: 'v', bankAngle: count === 12 ? 60 : 90, crank: count === 10 ? 'even' : 'shared' });
    say('vee', { count, angle: count === 12 ? 60 : 90 });
  } else setLayout(e, undefined);
  say(R.rodRatio < 3.8 ? 'rod.road' : 'rod.long', { ratio: R.rodRatio, length: e.cylinders.rodLength * 1000 });
  say(`compression.${brief.use}`, { cr: R.compression, octane: R.octane });

  // Valves: two of each, as big as the bore allows; lift about a quarter of the diameter.
  const iv = R.intakeValve * bore, ev = 0.83 * iv;
  e.intakeValve = { ...e.intakeValve, count: 2, diameter: iv, maxLift: 0.28 * iv, open: R.cams[0], close: R.cams[1] };
  e.exhaustValve = { ...e.exhaustValve, count: 2, diameter: ev, maxLift: 0.28 * ev, open: R.cams[2], close: R.cams[3] };
  say(R.intakeValve < 0.33 ? 'valves.small' : R.intakeValve < 0.39 ? 'valves.mid' : 'valves.big', { intake: iv * 1000, exhaust: ev * 1000, share: R.intakeValve * 100 });
  say(`cams.${brief.use}`, { io: R.cams[0], ic: R.cams[1], eo: R.cams[2], ec: R.cams[3], overlap: R.cams[0] + R.cams[3] });

  // Breathing: runners tuned so the pressure wave comes back as the valve closes at peak power.
  const airflow = litres * peakRpm; // ∝ the air the engine moves
  const intakeLength = Math.min(0.45, 1900 / peakRpm);
  e.intake = {
    plenumVolume: Math.max(1.5, 2 * litres) / 1000,
    throttleDiameter: 0.06 * Math.sqrt(airflow / (2 * 7000)),
    runnerLength: intakeLength,
    runnerDiameter: 1.1 * iv,
  };
  const exhaustLength = turbo ? 0.15 : Math.min(0.9, 6000 / peakRpm);
  e.exhaust = {
    plenumVolume: (turbo ? 0.75 : 1.5) * litres / 1000,
    tailpipeDiameter: 0.055 * Math.sqrt(airflow / (2 * 7000)),
    runnerLength: exhaustLength,
    runnerDiameter: 1.25 * ev,
  };
  say(intakeLength >= 0.3 ? 'intake.long' : 'intake.short', { length: intakeLength * 1000, rpm: peakRpm, throttle: e.intake.throttleDiameter * 1000 });
  say(turbo ? 'exhaust.turbo' : exhaustLength >= 0.6 ? 'exhaust.long' : 'exhaust.short', { length: exhaustLength * 1000 });

  // Turbo: a compressor wheel for the air of that power, a turbine nozzle to match.
  if (turbo && e.turbo) {
    const comp = (brief.use === 'diesel' ? 0.049 : 0.04) * Math.sqrt(brief.power / 110);
    // A racing engine gets a racing compressor (machined wheel, ball bearings); the rest, the one for their fuel.
    e.turbo = { ...e.turbo, enabled: true, boost: R.boost! * 1e5, compressorDiameter: comp, turbineDiameter: 0.45 * comp, intercooler: true, ...(brief.use === 'race' ? { compressor: 'racing' as const, compressorTrim: 65 } : {}) };
    say(brief.use === 'diesel' ? 'turbo.diesel' : 'turbo.petrol', { boost: R.boost!, compressor: comp * 1000, turbine: 0.45 * comp * 1000, vgt: e.turbo.variableGeometry ? 1 : 0 });
  }

  // Fuel and mixture.
  e.fuel = { ...e.fuel, octane: R.octane };
  if (brief.use === 'diesel') say('mixtureDiesel', { lambda: R.lambda });
  else if (brief.use === 'race') {
    e.fuel.equivalenceRatio = 1 / R.lambda;
    say('mixtureRich', { lambda: R.lambda });
  } else {
    e.fuel.equivalenceRatio = 1;
    say('mixtureRoad', { lambda: R.lambda });
  }
  e.name = 'custom';
  e.operating = { rpm: Math.round(peakRpm / 2 / 100) * 100, throttle: 1 };

  // The ECU: spark at best torque with knock control, the mixture, the boost; richer at
  // full pedal high up on road petrol engines, as theirs are.
  const ecu = defaultEcu(e, { revLimit });
  if (ecu.lambda && brief.use !== 'race') {
    const L = ecu.lambda;
    L.z = L.y.map((c) => L.x.map((r) => (r >= 0.65 * revLimit && c >= FULL_LOAD_CHARGE ? R.lambda : 1)));
  }
  e.ecu = ecu;
  say(turbo ? 'ecuTurbo' : brief.use === 'diesel' ? 'ecuDiesel' : 'ecu', { limit: revLimit });
  return { config: e, decisions };
}

/**
 * Design, check on the simulator and correct: the draft is resized (up to twice) if its power is off
 * by more than 5 % (the rules of thumb do not know this engine's losses), then the repair
 * assistant fixes what does not hold up. `evaluate` simulates engines at their diagnosis speeds.
 */
export async function designAndCheck(
  brief: DesignBrief,
  evaluate: (configs: EngineConfig[]) => Promise<Points[]>,
  onDraft: (d: { config: EngineConfig; decisions: DesignDecision[]; power: number; torque: number }) => void,
) {
  let d = designEngine(brief);
  let points = (await evaluate([d.config]))[0];
  let a = assess(d.config, points);
  onDraft({ ...d, power: a.peakPower, torque: a.peakTorque });
  // Up to twice: a bigger engine also revs lower (the stroke grows), so one pass can fall short.
  for (let pass = 0; pass < 2 && a.peakPower > 0 && Math.abs(a.peakPower / 1000 - brief.power) / brief.power > 0.05; pass++) {
    const litres = displacedVolume(d.config) * d.config.cylinders.count * 1000 * (brief.power * 1000) / a.peakPower;
    const got = a.peakPower / 1000;
    d = designEngine(brief, { litres, got, count: d.config.cylinders.count });
    points = (await evaluate([d.config]))[0];
    a = assess(d.config, points);
    onDraft({ ...d, power: a.peakPower, torque: a.peakTorque });
  }
  return { ...d, points, assessment: a };
}
