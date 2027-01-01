import { describe, expect, it } from 'vitest';
import { circuit, climb, cruise, lapLength, nedc, routeLength, wltp } from '../src/core/routes';
import { EngineMap, idleRpm, mapFits, MapPoint, mapRpms, pedalFor, torqueAt } from '../src/core/engineMap';
import { atmosphere, simulateRoad } from '../src/core/roadSim';
import { performanceSheet } from '../src/core/performance';
import { cloneConfig, rangeEnd, topRpm } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { defaultVehicle, ecoLine, fullLoadRpms } from '../src/core/drive';

describe('routes', () => {
  it('WLTP class 3b is 1800 s and 23.27 km', () => {
    const r = wltp();
    expect(r.speeds.length).toBe(1801);
    expect(routeLength(r) / 1000).toBeCloseTo(23.27, 1);
    expect(Math.max(...r.speeds) * 3.6).toBeCloseTo(131.3, 5);
  });

  it('NEDC is 1180 s and 11.0 km', () => {
    const r = nedc();
    expect(r.speeds.length).toBe(1181);
    expect(routeLength(r) / 1000).toBeCloseTo(11.0, 1);
  });

  it('a climb with no gradient is flat', () => {
    const r = climb({ length: 2, gradient: 0, startAltitude: 1000, speed: 70, hairpins: 0, hairpinSpeed: 30, descend: false });
    expect(new Set(r.altitude)).toEqual(new Set([1000]));
  });

  it('a climb rises by its length times its mean gradient, and comes back down', () => {
    const r = climb({ length: 10, gradient: 7, startAltitude: 1000, speed: 70, hairpins: 5, hairpinSpeed: 30, descend: true });
    expect(Math.max(...r.altitude)).toBeCloseTo(1700, 0);
    expect(r.altitude[r.altitude.length - 1]).toBeCloseTo(1000, 6);
    expect(routeLength(r)).toBeCloseTo(20000, 0);
  });
});

/** A made-up engine: torque linear in pedal, fuel from a fixed efficiency. */
function toyMap(): EngineMap {
  const rpms = [900, 2000, 3000, 4000, 5000, 6500];
  const pedals = [0.005, 0.25, 0.5, 0.75, 1];
  const eff = 0.3, lhv = 43e6;
  const points: MapPoint[][] = rpms.map((n) => pedals.map((p) => {
    const torque = -15 + 230 * p;
    const power = Math.max(torque, 0) * n * Math.PI / 30 + 15 * n * Math.PI / 30;
    return { torque, fuel: power / eff / lhv, air: 0, exhaustT: 900, boost: 0, lambda: 1, co: 0, hc: 0, nox: 0, pm: 0, converged: true };
  }));
  return { key: 'toy', rpms, pedals, points, motoring: rpms.map(() => -25), turbo: [], computeSeconds: 0 };
}

describe('road simulation', () => {
  const e = cloneConfig(PRESETS.mazda_skyactiv_20);
  e.turbo = undefined;
  const v = defaultVehicle('mazda_skyactiv_20');
  const m = toyMap();

  it('inverts the map', () => {
    const p = pedalFor(m, 3000, 100);
    expect(torqueAt(m, 3000, p)).toBeCloseTo(100, 6);
  });

  it('follows the WLTP and the work at the wheels matches the road load', () => {
    const r = simulateRoad(e, m, v, wltp());
    expect(r.completed).toBe(true);
    expect(r.distance / 1000).toBeCloseTo(23.27, 0);
    // Gentle decelerations used to fall behind on the overrun cut (the DW10 44 s on the WLTP).
    expect(r.timeShort).toBeLessThan(2);
    expect(r.litresPer100km).toBeGreaterThan(3);
    expect(r.litresPer100km).toBeLessThan(12);
  });

  it('cruising on the flat: engine power = road load / driveline efficiency', () => {
    const r = simulateRoad(e, m, v, cruise({ speed: 90, gradient: 0, length: 5, altitude: 0 }));
    const s = r.samples[Math.floor(r.samples.length / 2)];
    const u = 90 / 3.6;
    const load = (v.mass * 9.81 * v.rollingResistance + 0.5 * atmosphere(0).rho * v.dragArea * u * u) * u;
    expect(s.v * 3.6).toBeCloseTo(90, 0);
    expect(s.power).toBeCloseTo(load / v.drivelineEfficiency, -2);
  });

  it('climbing takes more fuel than the flat, and the descent is mostly on the overrun', () => {
    const up = simulateRoad(e, m, v, climb({ length: 5, gradient: 7, startAltitude: 500, speed: 60, hairpins: 0, hairpinSpeed: 30, descend: true }));
    const flat = simulateRoad(e, m, v, cruise({ speed: 60, gradient: 0, length: 10, altitude: 500 }));
    expect(up.completed).toBe(true);
    expect(up.phases[0].litresPer100km).toBeGreaterThan(1.5 * flat.litresPer100km);
    expect(up.phases[1].litresPer100km).toBeLessThan(0.5 * flat.litresPer100km);
    expect(up.brakeEnergy).toBeGreaterThan(0);
  });

  it('gear-change strategies: eco no worse than the normal driver, sport revs higher and burns more', () => {
    const route = wltp();
    const [driver, eco, sport] = (['driver', 'eco', 'sport'] as const).map((k) => simulateRoad(e, m, v, route, k));
    expect(eco.litresPer100km).toBeLessThanOrEqual(driver.litresPer100km * 1.005);
    expect(sport.meanRpm).toBeGreaterThan(driver.meanRpm + 500);
    expect(sport.litresPer100km).toBeGreaterThan(driver.litresPer100km * 1.05);
    for (const r of [driver, eco, sport]) { expect(r.completed).toBe(true); expect(r.shifts).toBeGreaterThan(50); }
  });

  it('on a road the sport driver is quicker and takes the engine further up', () => {
    const route = climb({ length: 5, gradient: 5, startAltitude: 500, speed: 80, hairpins: 3, hairpinSpeed: 30, descend: true });
    const [driver, sport] = (['driver', 'sport'] as const).map((k) => simulateRoad(e, m, v, route, k));
    expect(sport.completed).toBe(true);
    expect(sport.time).toBeLessThan(driver.time);
    expect(sport.maxRpm).toBeGreaterThan(driver.maxRpm);
    expect(sport.maxRpm).toBeLessThanOrEqual(e.ecu!.revLimit + 1);
    expect(sport.litresPer100km).toBeGreaterThan(driver.litresPer100km);
    // Flat out is not "falling short": that is measured against the normal plan.
    expect(sport.timeShort).toBeLessThanOrEqual(driver.timeShort + 1);
  });

  it('on a circuit the corners set the speed from the grip, and the sport driver laps quicker', () => {
    const spec = { laps: 2, segments: [{ straight: 600, radius: 25, angle: 180 }, { straight: 400, radius: 80, angle: 90 }] };
    const route = circuit(spec);
    expect(routeLength(route)).toBeCloseTo(2 * lapLength(spec), -1);
    const [driver, sport] = (['driver', 'sport'] as const).map((k) => simulateRoad(e, m, v, route, k));
    for (const r of [driver, sport]) {
      expect(r.completed).toBe(true);
      expect(r.phases.map((p) => p.name)).toEqual(['lap:1', 'lap:2']);
      expect(r.timeShort).toBe(0);
      // The flying lap is quicker than the standing start.
      expect(r.phases[1].time).toBeLessThan(r.phases[0].time);
    }
    expect(sport.phases[1].time).toBeLessThan(0.9 * driver.phases[1].time);
    expect(sport.maxRpm).toBeGreaterThan(driver.maxRpm);
    // In the middle of the hairpin of the second lap: no faster than the grip allows (μ = 1, no downforce).
    const L = lapLength(spec);
    const mid = L + 600 + (25 * Math.PI) / 2;
    const at = sport.samples.reduce((a, b) => (Math.abs(b.x - mid) < Math.abs(a.x - mid) ? b : a));
    expect(at.v).toBeLessThan(Math.sqrt(0.95 * 9.81 * 25) * 1.08);
  });

  it('an engine with a low rev limit tops out on the limiter in top gear, never over-revving in first', () => {
    // A big slow diesel (a 12-cylinder DW10): far more pull than the gearing can use,
    // so on a long straight every gear runs out of revs. It used to fall back to first gear and,
    // with the map held at its last speed, keep accelerating at 28 000 rpm.
    const big = cloneConfig(e);
    big.ecu = { ...(big.ecu ?? {}), enabled: true, revLimit: 2750 } as typeof big.ecu;
    const strong: EngineMap = { ...m, points: m.points.map((row) => row.map((pt) => ({ ...pt, torque: pt.torque * 8, fuel: pt.fuel * 8 }))) };
    const route = circuit({ laps: 1, segments: [{ straight: 3000, radius: 25, angle: 180 }] });
    const top = (2750 * Math.PI / 30) * v.wheelRadius / v.gears[v.gears.length - 1];
    for (const k of ['driver', 'eco', 'sport'] as const) {
      const r = simulateRoad(big, strong, v, route, k);
      expect(r.completed).toBe(true);
      expect(r.maxRpm).toBeLessThan(2750 * 1.02);
      expect(Math.max(...r.samples.map((s) => s.v))).toBeLessThan(top * 1.02);
      for (const s of r.samples) if (s.v > 0.9 * top) expect(s.gear).toBe(v.gears.length);
    }
  });

  it('line of least fuel: with friction growing with speed, the lowest speed that makes the power', () => {
    // Toy engine: fuel ∝ power + friction power, so the least fuel is at the lowest speed that can.
    const line = ecoLine(m, 1500, 6000);
    for (let i = 1; i < line.length; i++) expect(line[i].power).toBeGreaterThan(line[i - 1].power);
    for (const p of line) {
      const need = Math.max(1500, (p.power / torqueAt(m, 6000, 1)) * 30 / Math.PI);
      expect(p.rpm).toBeGreaterThanOrEqual(need - 1e-6);
      expect(p.rpm).toBeLessThan(need + 50 + 1e-6);
    }
  });

  it('performance figures: grip-limited start and climb, top speed where the pull meets the road load', () => {
    const p = performanceSheet(e, m, v);
    expect(p.zeroTo100).toBeGreaterThan(4);
    expect(p.zeroTo100).toBeLessThan(15);
    expect(p.quarter!.time).toBeGreaterThan(p.zeroTo100!);
    // The steepest climb in first is the grip's: tan θ with sin θ + C_rr cos θ = k cos θ.
    const k = v.traction ?? 0.6;
    expect(p.gradeability[0].percent).toBeLessThanOrEqual(100 * (k - v.rollingResistance) + 0.5);
    for (let i = 1; i < p.gradeability.length; i++) expect(p.gradeability[i].percent).toBeLessThan(p.gradeability[i - 1].percent);
    const times = p.elasticity.filter((x) => x.time !== undefined).map((x) => x.time!);
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1]);
    // At top speed (power-limited) the pull equals the road load.
    const t = p.topSpeed;
    const rho = e.ambient.pressure / (287 * e.ambient.temperature);
    const pull = (torqueAt(m, t.rpm, 1) * v.gears[t.gear - 1] * v.drivelineEfficiency) / v.wheelRadius;
    const load = v.mass * 9.81 * v.rollingResistance + 0.5 * rho * v.dragArea * t.speed ** 2;
    if (t.by === 'power') expect(Math.abs(pull - load) / load).toBeLessThan(0.02);
  });
});

describe('with the ECU off there is no rev limiter', () => {
  const off = (id: string) => { const e = cloneConfig(PRESETS[id]); e.ecu!.enabled = false; return e; };
  /** The toy engine's torque, over the rows this engine's map has. */
  const toy = (e: ReturnType<typeof off>): EngineMap => {
    const { points: [row], pedals, ...m } = toyMap();
    const rpms = mapRpms(e);
    return { ...m, pedals, rpms, points: rpms.map(() => row), motoring: rpms.map(() => -25) };
  };

  it('the map goes on to where the change-up points of the road test end, never less than with it on', () => {
    for (const id of Object.keys(PRESETS)) {
      const on = PRESETS[id], e = off(id);
      expect(rangeEnd(on)).toBe(on.ecu!.revLimit);
      expect(mapRpms(on).at(-1)).toBe(on.ecu!.revLimit);
      expect(rangeEnd(e)).toBe(Math.max(topRpm(e), on.ecu!.revLimit));
      expect(Math.abs(mapRpms(e).at(-1)! - rangeEnd(e))).toBeLessThanOrEqual(25);
      expect(idleRpm(e)).toBe(idleRpm(on));
      // So does the full-pedal sweep of the road test and the diagnosis.
      expect(fullLoadRpms(on).at(-1)).toBeCloseTo(on.ecu!.revLimit, 6);
      expect(fullLoadRpms(e).at(-1)).toBeCloseTo(rangeEnd(e), 6);
    }
    // The rows it has with the ECU on, and more.
    const on = mapRpms(PRESETS.psa_dw10cted4), rows = mapRpms(off('psa_dw10cted4'));
    expect(rows.slice(0, on.length)).toEqual(on);
    expect(rows.slice(on.length)).toEqual([5200, 5600, 6000, 6400, 6800]);
    // Even with a limiter just short of the end, no speed twice.
    const near = off('yamaha_sr500');
    near.ecu!.revLimit = 7130;
    expect(new Set(mapRpms(near)).size).toBe(mapRpms(near).length);
  });

  it('a map learned when it ended at the switched-off limit is told by its rows; the presets keep theirs', () => {
    const e = off('psa_dw10cted4');
    expect(mapFits(e, toy(e))).toBe(true);
    expect(mapFits(e, { ...toy(e), rpms: mapRpms(PRESETS.psa_dw10cted4) })).toBe(false);
    // Racing engines had the same rows before.
    expect(mapFits(off('cosworth_ca2006'), { ...toy(e), rpms: mapRpms(PRESETS.cosworth_ca2006) })).toBe(true);
  });

  it('routes: the driver changes gear by the same red line, limiter or not', () => {
    const e = off('psa_dw10cted4'), v = defaultVehicle('psa_dw10cted4'), m = toy(e);
    for (const strategy of ['driver', 'sport'] as const) {
      const on = simulateRoad(PRESETS.psa_dw10cted4, m, v, nedc(), strategy), free = simulateRoad(e, m, v, nedc(), strategy);
      expect(free.meanRpm).toBeCloseTo(on.meanRpm, 6);
    }
  });

  it('performance: it pulls up to the change-up points, so 0-100 does not lose by switching it off', () => {
    for (const id of ['vw_14tsi', 'psa_dw10cted4', 'mazda_skyactiv_20', 'cosworth_ca2006']) {
      const e = off(id), v = defaultVehicle(id);
      // The same torque at every speed: more revs can only help.
      const on = performanceSheet(PRESETS[id], toy(PRESETS[id]), v), free = performanceSheet(e, toy(e), v);
      // With a limit past 20 m/s, as with it on; the others gain revs.
      if (topRpm(e) > e.ecu!.revLimit) expect(Math.max(...free.shiftRpm)).toBeGreaterThan(e.ecu!.revLimit);
      else expect(free.shiftRpm).toEqual(on.shiftRpm);
      expect(free.zeroTo100!).toBeLessThanOrEqual(on.zeroTo100! + 0.01);
      expect(free.quarter!.time).toBeLessThanOrEqual(on.quarter!.time + 0.01);
      expect(free.topSpeed.speed).toBeGreaterThanOrEqual(on.topSpeed.speed - 0.1);
    }
  });
});
