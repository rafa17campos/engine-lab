import { compressorOf, EngineConfig } from './config';
import { usefulLift } from './valves';
import type { TurboResult } from './simulator';
import { FUELS } from './thermo/fuels';
import { CycleResult } from './simulator';
import { askedLambdas, EGR_CRACK, KNOCK } from './ecu';
import { settleNotes } from './settling';

/**
 * Plausibility checks. The simulator always produces numbers; these say whether
 * the engine could exist, would run by itself, or would break.
 */
/** `info`: worth knowing, nothing wrong (the stock ECU's knock control at work). */
export type Severity = 'impossible' | 'stall' | 'damage' | 'warning' | 'info';

export interface Diagnostic {
  id: string;
  severity: Severity;
  /** Values for the message text. */
  values?: Record<string, number>;
  /** It is about some cells of the ECU's maps, not about every point. */
  inMap?: true;
}

/** Warning thresholds the calibration keeps a margin from: mean effective and peak pressure, bar. */
/**
 * How far the compressor is from surge: its flow over the least flow the surge line allows at
 * this pressure ratio, minus 1 (below 0: in surge). Undefined while it hardly compresses.
 */
export function surgeMargin(e: EngineConfig, tb: TurboResult): number | undefined {
  if (!e.turbo) return undefined;
  const p1 = tb.inletPressure ?? e.ambient.pressure;
  const pr = (e.ambient.pressure + tb.boost) / p1;
  if (pr < 1.1 || tb.tipSpeed < 1) return undefined;
  const comp = compressorOf(e.turbo);
  // m / (rho1 a1 D^2) from the flow coefficient m / (rho1 U D^2) the result carries.
  const flow = (tb.chokeShare * comp.chokeFlow * tb.tipSpeed) / Math.sqrt(1.4 * 287 * e.ambient.temperature);
  const { ratio, flow: line } = comp.surge;
  const n = ratio.length;
  // Linear along the line, extended along the end segments.
  const i = pr <= ratio[1] ? 0 : pr >= ratio[n - 2] ? n - 2 : ratio.findIndex((r, k) => pr >= r && pr < ratio[k + 1]);
  const least = line[i] + ((line[i + 1] - line[i]) * (pr - ratio[i])) / (ratio[i + 1] - ratio[i]);
  return flow / Math.max(least, 1e-6) - 1;
}

/** Compressor flow over the flow at the end of its measured speed lines the choke warning starts at. */
export const CHOKE_WARN = 1;

export const LOAD_WARN = { bmep: { petrol: 25, diesel: 28 }, pMax: { petrol: 115, diesel: 185 }, smokeLambda: 1.2 };

/** Mixture limits, lambda: the richest and leanest without a note, the leanest that lights, and what the three-way catalyst takes. */
export const MIXTURE = { veryRich: 0.78, lean: 1.2, veryLean: 1.4, catalyst: [0.985, 1.015] };

/**
 * The part-load mixtures the three-way catalyst takes, lambda; undefined without one. Richer is something to put
 * right (`warning`) only from the setting: maps that go rich at part load are made so for power (the
 * calibrations for it are), worth knowing (`info`) and nothing more.
 */
export function catalystLimits(e: EngineConfig): { rich: number; lean: number; richer: 'warning' | 'info' } | undefined {
  const [rich, lean] = MIXTURE.catalyst;
  return e.aftertreatment?.catalyst ? { rich, lean, richer: askedLambdas(e).partMapped ? 'info' : 'warning' } : undefined;
}

export const SEVERITY_ORDER: Severity[] = ['impossible', 'stall', 'damage', 'warning', 'info'];
/** A note rather than a problem: the engine runs and holds up. */
export const isNote = (s: Severity) => s === 'warning' || s === 'info';

/** Checks that need only the geometry (instant, no simulation). */
/** More of the bore than this, and the valves do not fit in the head. */
export const VALVES_FIT = 0.95;
/** Fraction of the bore used by the tightest row of valves. */
export function valveFit({ cylinders: { bore: B }, intakeValve: iv, exhaustValve: ev }: Pick<EngineConfig, 'cylinders' | 'intakeValve' | 'exhaustValve'>): number {
  if (iv.count === 1 && ev.count === 1) return (iv.diameter + ev.diameter) / B;
  if (iv.count === 2 && ev.count === 2) return Math.max(2 * iv.diameter, 2 * ev.diameter, iv.diameter + ev.diameter) / B;
  return Math.sqrt((iv.count * iv.diameter ** 2 + ev.count * ev.diameter ** 2) / (0.6 * B * B)) * 0.92;
}

export function diagnoseGeometry(e: EngineConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  const c = e.cylinders;
  const crank = c.stroke / 2;
  const rodRatio = c.rodLength / crank;
  if (rodRatio <= 1.05) out.push({ id: 'rodTooShort', severity: 'impossible', values: { ratio: rodRatio } });
  else if (rodRatio < 2.8) out.push({ id: 'rodShort', severity: 'warning', values: { ratio: rodRatio } });

  const fit = valveFit(e);
  if (fit > VALVES_FIT) out.push({ id: 'valvesDontFit', severity: 'impossible', values: { fit: fit * 100 } });
  else if (fit > 0.9) out.push({ id: 'valvesTight', severity: 'warning', values: { fit: fit * 100 } });

  for (const [id, v] of [['intakeLiftHigh', e.intakeValve], ['exhaustLiftHigh', e.exhaustValve]] as const) {
    const { warn, keep } = usefulLift(v);
    if (v.maxLift > warn * v.diameter) out.push({ id, severity: 'warning', values: { ratio: v.maxLift / v.diameter, limit: keep } });
  }
  if (FUELS[e.fuel.id]?.compressionIgnition) {
    // Diesel: lambda is the smoke limit, the engine always runs lean overall.
    if (e.aftertreatment?.filter && e.aftertreatment.sootLoad > 4) out.push({ id: 'filterLoaded', severity: 'warning', values: { soot: e.aftertreatment.sootLoad } });
    if (c.compressionRatio < 14) out.push({ id: 'dieselLowCr', severity: 'warning', values: { cr: c.compressionRatio } });
    return out;
  }
  // From the setting, the mixture is the same everywhere. From the ECU's maps, a cell of them is only a note:
  // whether it stops the engine depends on the point, and `diagnoseResult` says.
  const { part, all, mapped: anyMap, partMapped } = askedLambdas(e);
  const note = (id: string, lambda: number, severity: Severity = 'warning', mapped = anyMap) => out.push({ id, severity: mapped && severity === 'stall' ? 'warning' : severity, values: { lambda }, ...(mapped ? { inMap: true as const } : {}) });
  const rich = Math.min(...all), lean = Math.max(...all);
  if (rich < MIXTURE.veryRich) note('veryRich', rich);
  // The Wiebe model always burns the charge; real spark ignition fails on very lean mixtures,
  // and well before that the burn varies from cycle to cycle (rough running).
  if (lean > MIXTURE.veryLean) note('veryLean', lean, 'stall');
  else if (lean > MIXTURE.lean) note('lean', lean);
  // The three-way catalyst only cleans all three pollutants in a narrow window around λ 1. What counts is
  // part load, where cars are driven: at full pedal they all go rich for power.
  const at = e.aftertreatment;
  const partRich = Math.min(...part), partLean = Math.max(...part), cat = catalystLimits(e);
  if (cat && partRich < cat.rich) note('catalystRich', partRich, cat.richer, partMapped);
  if (cat && partLean > cat.lean) note('catalystLean', partLean, 'warning', partMapped);
  if (at?.filter && at.sootLoad > 4) out.push({ id: 'filterLoaded', severity: 'warning', values: { soot: at.sootLoad } });
  return out;
}

/**
 * Knock at the edge of what knock control allows: a point only settles with the control on once its
 * last cycle did not knock (or no retard is left), and the result is the cycle after that one. If
 * that one knocks, the spark sits right at the limit, and the control answers with a degree more;
 * it is not an engine that knocks on. A point that did not settle may still be one, and so is one
 * whose ECU has no spark map: the control then has no spark to move (`ecuCommand`), runs out of
 * retard and settles with the engine still knocking and no retard in the result.
 */
export function knockAtEdge(e: EngineConfig, r: CycleResult): boolean {
  return r.knock.occurs && r.converged && r.ecu?.spark !== undefined && !!e.ecu?.knockControl && r.ecu.knockRetard < KNOCK.maxRetard - 0.5;
}

/** Checks on a simulated operating point. */
export function diagnoseResult(e: EngineConfig, r: CycleResult): Diagnostic[] {
  const out: Diagnostic[] = [];
  const finite = [r.torque, r.imepNet, r.pMax, r.volumetricEfficiency, r.meanExhaustTemperature].every(Number.isFinite);
  if (!finite) return [{ id: 'noSolution', severity: 'impossible' }];

  const dz = r.diesel;
  if (dz && dz.ignitionAngle === undefined) return [...out, { id: 'noIgnition', severity: 'stall' }];
  if (r.burnedAtExhaustOpen < 0.5) out.push({ id: 'misfire', severity: 'stall', values: { burned: r.burnedAtExhaustOpen * 100 } });
  else if (r.burnedAtExhaustOpen < 0.9) out.push({ id: 'slowBurn', severity: 'warning', values: { burned: r.burnedAtExhaustOpen * 100 } });

  if (r.torque < 0) out.push({ id: dz ? 'negativeTorqueDiesel' : 'negativeTorque', severity: 'stall', values: { torque: r.torque } });

  // The mixture the ECU's maps ask for here. That of the setting, the same everywhere, is in `diagnoseGeometry`.
  const asked = !dz && r.ecu && askedLambdas(e).mapped ? 1 / r.ecu.phi : 1;
  if (asked > MIXTURE.veryLean) out.push({ id: 'veryLean', severity: 'stall', values: { lambda: asked } });

  // With the ECU on, knock control retards the spark until it stops; knocking with all the
  // retard it has means nothing the ECU can do saves the engine. Heavy retard alone costs
  // torque and sends the heat out of the exhaust.
  const retard = r.ecu?.knockRetard ?? 0;
  if (r.knock.occurs && r.ecu && retard >= KNOCK.maxRetard - 0.5) out.push({ id: 'knockLimit', severity: 'damage', values: { deg: retard } });
  else if (r.knock.occurs && !knockAtEdge(e, r)) out.push({ id: 'knock', severity: 'damage', values: { angle: r.knock.onsetAngle ?? 0 } });
  else {
    if (r.knock.occurs) out.push({ id: 'knockEdge', severity: 'info', values: { deg: retard } });
    if (retard > 10) out.push({ id: 'knockRetard', severity: 'info', values: { deg: retard } });
  }

  // Mean effective pressure: the load on the whole engine (rods, bearings, head gasket).
  // Road petrol engines reach about 20-25 bar, diesels about 25-28; past that, race parts.
  const bmep = r.bmep / 1e5;
  const [bDamage, bWarn] = dz ? [32, LOAD_WARN.bmep.diesel] : [30, LOAD_WARN.bmep.petrol];
  if (bmep > bDamage) out.push({ id: 'bmepExtreme', severity: 'damage', values: { bar: bmep } });
  else if (bmep > bWarn) out.push({ id: 'bmepHigh', severity: 'warning', values: { bar: bmep } });

  const sp = r.meanPistonSpeed;
  if (sp > 25) out.push({ id: 'pistonSpeed', severity: 'damage', values: { speed: sp } });
  else if (sp > 20) out.push({ id: 'pistonSpeedHigh', severity: 'warning', values: { speed: sp } });

  // Diesel blocks, heads and pistons are built for about 180-200 bar; petrol ones for much less.
  const pBar = r.pMax / 1e5;
  const [pDamage, pWarn] = dz ? [205, LOAD_WARN.pMax.diesel] : [140, LOAD_WARN.pMax.petrol];
  if (pBar > pDamage) out.push({ id: 'pressure', severity: 'damage', values: { bar: pBar } });
  else if (pBar > pWarn) out.push({ id: 'pressureHigh', severity: 'warning', values: { bar: pBar } });
  if (dz) {
    // Visible smoke below about lambda 1.2, in the cylinder (boost air blowing through to the
    // exhaust leaves the overall figure leaner); loud diesel knock (the clatter) above ~15 bar/deg.
    const lambda = Math.min(r.emissions.lambda, dz.trappedLambda ?? Infinity);
    if (lambda < LOAD_WARN.smokeLambda) out.push({ id: 'smoke', severity: 'warning', values: { lambda } });
    const rise = dz.maxPressureRise / 1e5;
    if (rise > 15) out.push({ id: 'harshCombustion', severity: 'warning', values: { rise } });
  }

  const egt = r.meanExhaustTemperature - 273.15;
  if (egt > 1050) out.push({ id: 'exhaustHot', severity: 'damage', values: { celsius: egt } });
  else if (egt > 980) out.push({ id: 'exhaustWarm', severity: 'warning', values: { celsius: egt } });

  // Exhaust gas left in or brought back to the cylinder slows the flame; past ~25-30 % of
  // the charge a spark engine starts to misfire (the Wiebe model would still burn it).
  const dilution = dz ? 0 : r.residualFraction;
  if (dilution > 0.35) out.push({ id: 'tooDiluted', severity: 'stall', values: { share: dilution * 100 } });
  else if (dilution > 0.27) out.push({ id: 'diluted', severity: 'warning', values: { share: dilution * 100 } });

  const cat = r.emissions.catalyst;
  if (cat && cat.lightOff < 0.5) out.push({ id: 'catalystCold', severity: 'warning', values: { celsius: egt } });
  const tb = r.turbo;
  if (tb) {
    // Past the maximum speed the maker allows (about 530 m/s at the tip for cast aluminium
    // wheels, 580 for forged and machined ones, see COMPRESSOR_DATA) the wheel fatigues and
    // fails early.
    if (tb.tipSpeed > compressorOf(e.turbo!).maxTip) out.push({ id: 'turboOverspeed', severity: 'damage', values: { krpm: tb.speed / 1000, tip: tb.tipSpeed } });
    // Choke: more flow than the wheel can pass at its speed, past the end of its measured speed
    // lines (where the efficiency is down to COMPRESSOR_LINE_END and falls steeply). Only while
    // it compresses: with the pedal shut the wheel idles and the air just goes through it (the
    // flow coefficient on a slow tip speed reads high, but nothing chokes).
    if (tb.chokeShare > CHOKE_WARN && tb.boost > 0.2e5) out.push({ id: 'compressorChoke', severity: 'warning', values: { efficiency: tb.compressorEfficiency * 100 } });
    // Surge: too little flow for the pressure ratio; the flow breaks down and reverses in bursts
    // (the "chu-chu"), the boost cannot be held and the thrust bearing takes the blows.
    const surge = surgeMargin(e, tb);
    if (surge !== undefined && surge < 0 && tb.boost > 0.2e5) out.push({ id: 'compressorSurge', severity: 'damage', values: { ratio: (e.ambient.pressure + tb.boost) / e.ambient.pressure, short: -surge * 100 } });
    // An air restrictor at its limit: the air through its throat is sonic, no more gets in.
    if (e.turbo?.restrictor && tb.inletPressure !== undefined && tb.inletPressure < 0.935 * e.ambient.pressure) out.push({ id: 'restrictorLimit', severity: 'info', values: { mm: e.turbo.restrictor * 1000 } });
    if (tb.compressorOutletT - 273.15 > 200) out.push({ id: 'compressorHot', severity: 'warning', values: { celsius: tb.compressorOutletT - 273.15 } });
    if (tb.target > 0.1e5 && tb.boost < 0.9 * tb.target) out.push({ id: 'boostShort', severity: 'warning', values: { boost: tb.boost / 1e5, target: tb.target / 1e5 } });
  }

  // EGR asked for and not reached with the valve at an end of its travel: wide open, or shut
  // by the loop because the boost sits above the exhaust pressure and would blow back through it,
  // or as good as shut (EGR_CRACK) because there is no air to spare.
  const egrTarget = r.ecu?.egr ?? 0, egrValve = r.ecu?.egrValve;
  if (egrTarget > 0 && egrValve !== undefined && (egrValve <= EGR_CRACK || egrValve >= 0.999) && r.egrRate < 0.8 * egrTarget) {
    out.push({ id: 'egrShort', severity: 'info', values: { rate: r.egrRate * 100, target: egrTarget * 100 } });
  }

  if (!r.converged) {
    out.push({ id: 'notConverged', severity: 'warning', values: { cycles: r.settling?.imep.length ?? r.cycles } });
    // Why it did not settle: what was still moving when the simulation gave up.
    for (const x of r.settling ? settleNotes(r.settling, e) : []) out.push({ id: `settle.${x.id}`, severity: x.damage ? 'damage' : 'warning', values: x.values });
  }
  return out;
}

/** One problem across a range of operating points: where it shows and its worst values. */
export interface RangeFinding extends Diagnostic {
  /** Engine speeds where it shows, rpm. */
  rpms: number[];
  /** How bad it is at each of those speeds (a family's degrees differ from speed to speed). */
  severityAt: Record<number, Severity>;
  /** Speed of the worst case. */
  worstRpm: number;
  /** Another finding this one follows from: fixing that one fixes this. */
  causedBy?: string;
}

/** Degrees of one problem (a note and its damaging form): one finding across the range. */
const FAMILY: Record<string, string> = {
  knock: 'knockLimit', knockRetard: 'knockLimit',
  exhaustWarm: 'exhaustHot', pistonSpeedHigh: 'pistonSpeed', pressureHigh: 'pressure',
  bmepHigh: 'bmepExtreme', slowBurn: 'misfire', diluted: 'tooDiluted',
};

/** The value that says how bad a finding is (the larger, the worse); none: by severity only. */
const WORSE_LOW = new Set(['misfire', 'slowBurn', 'negativeTorque', 'negativeTorqueDiesel', 'smoke', 'catalystCold']);
function badness(d: Diagnostic): number {
  const v = Object.values(d.values ?? {})[0];
  if (v === undefined) return 0;
  return WORSE_LOW.has(d.id) ? -v : v;
}

/**
 * The checks of each point, put together: each problem once, with the speeds where it shows
 * and its worst values. Most severe first, then the most widespread.
 */
export function diagnoseRange(e: EngineConfig, points: { rpm: number; result: CycleResult }[]): RangeFinding[] {
  const found = new Map<string, RangeFinding>();
  for (const p of points) {
    for (const d of diagnoseResult(e, p.result)) {
      const family = FAMILY[d.id] ?? d.id;
      const f = found.get(family);
      if (!f) { found.set(family, { ...d, rpms: [p.rpm], severityAt: { [p.rpm]: d.severity }, worstRpm: p.rpm }); continue; }
      if (!f.rpms.includes(p.rpm)) f.rpms.push(p.rpm);
      const here = f.severityAt[p.rpm];
      if (here === undefined || SEVERITY_ORDER.indexOf(d.severity) < SEVERITY_ORDER.indexOf(here)) f.severityAt[p.rpm] = d.severity;
      const worse = SEVERITY_ORDER.indexOf(d.severity) < SEVERITY_ORDER.indexOf(f.severity)
        || (d.severity === f.severity && badness(d) > badness(f));
      if (worse) { f.id = d.id; f.severity = d.severity; f.values = d.values; f.worstRpm = p.rpm; }
    }
  }
  // Knock retard moves the burn late and heats the exhaust: with knock in the range, the hot
  // exhaust is its consequence (more advance, the usual cure, is what the ECU cannot give).
  const exhaust = found.get('exhaustHot'), knock = found.get('knockLimit');
  if (exhaust && knock && knock.id !== 'knock' && exhaust.rpms.every((r) => knock.rpms.includes(r))) exhaust.causedBy = 'knockRetard';
  return [...found.values()].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.rpms.length - a.rpms.length);
}

/** What the geometry and the settings say, without what is already found at the points simulated. */
export const unseen = (geometry: Diagnostic[], found: Diagnostic[]) => geometry.filter((d) => !found.some((f) => f.id === d.id));

export function diagnose(e: EngineConfig, r?: CycleResult): Diagnostic[] {
  const here = r ? diagnoseResult(e, r) : [];
  return [...unseen(diagnoseGeometry(e), here), ...here].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
}
