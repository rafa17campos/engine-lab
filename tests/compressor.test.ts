import { describe, expect, it } from 'vitest';
import { cloneConfig, COMPRESSOR_DATA, compressorFamily, compressorOf } from '../src/core/config';
import { diagnoseResult, surgeMargin } from '../src/core/diagnostics';
import { simulate } from '../src/core/simulator';
import { PRESETS } from '../src/core/engines/presets';
import type { TurboResult } from '../src/core/simulator';
import { STAGE1_LIMITS, STOCK_LIMITS, withinLimits } from '../src/core/calibrate';

const turbo = (over: Partial<NonNullable<ReturnType<typeof cloneConfig>['turbo']>> = {}) => ({ ...cloneConfig(PRESETS.psa_dw10cted4).turbo!, compressorCustom: undefined, ...over });

describe('compressor kinds', () => {
  it('scales the flows with the trim and keeps the rest of the kind', () => {
    const base = compressorOf(turbo({ compressor: 'wide', compressorTrim: 55 }));
    const wide = compressorOf(turbo({ compressor: 'wide', compressorTrim: 66 }));
    expect(wide.chokeFlow / base.chokeFlow).toBeCloseTo(1.2, 10);
    expect(wide.surge.flow[3] / base.surge.flow[3]).toBeCloseTo(1.2, 10);
    expect(wide.slip).toBe(base.slip);
  });

  it('defaults to the wide road map, reads the old names, and gives the racing wheel its maximum speed and ball bearings', () => {
    expect(compressorOf(turbo({ compressor: undefined })).maxTip).toBe(COMPRESSOR_DATA.wide.maxTip);
    // Whatever the turbine: a wastegate petrol engine gets the wide map too.
    expect(compressorFamily(turbo({ compressor: undefined, variableGeometry: false }))).toBe('wide');
    // Engines saved before the kinds were renamed.
    expect(compressorFamily(turbo({ compressor: 'vgt' as never }))).toBe('wide');
    expect(compressorFamily(turbo({ compressor: 'petrol' as never }))).toBe('highFlow');
    const racing = compressorOf(turbo({ compressor: 'racing' }));
    expect(racing.maxTip).toBeGreaterThan(570);
    expect(racing.bearing).toBeLessThan(1);
  });
});

describe('custom compressor', () => {
  const turbo = PRESETS.psa_dw10cted4.turbo!;
  it('is the kind until a figure is given, and each figure replaces the kind\'s', () => {
    expect(compressorOf({ ...turbo, compressorCustom: {} })).toEqual(compressorOf({ ...turbo, compressorCustom: undefined }));
    const wide = compressorOf({ ...turbo, compressorCustom: undefined });
    const own = compressorOf({ ...turbo, compressorCustom: { slip: 0.9, maxTip: 560, surgeFlow: 0.8 } });
    expect(own.slip).toBe(0.9);
    expect(own.maxTip).toBe(560);
    expect(own.backsweep).toBe(wide.backsweep);
    expect(own.surge.flow[3]).toBeCloseTo(0.8 * wide.surge.flow[3], 12);
  });
  it('scales its flows with the trim like the kind\'s, and keeps the end of the map past the best flow', () => {
    const own = compressorOf({ ...turbo, compressorTrim: 66, compressorCustom: { bestFlow: 0.1, chokeFlow: 0.1 } });
    expect(own.bestFlow).toBeCloseTo(0.1 * 66 / 55, 12);
    expect(own.chokeFlow).toBeCloseTo(1.1 * own.bestFlow, 12);
  });
});

describe('surge line', () => {
  const e = cloneConfig(PRESETS.psa_dw10cted4);
  const comp = compressorOf(e.turbo!);
  // A result with the flow coefficient that puts the compressor at `flow` (m / rho1 a1 D^2).
  const at = (pr: number, flow: number, tip = 450): TurboResult => {
    const a1 = Math.sqrt(1.4 * 287 * e.ambient.temperature);
    return {
      speed: 0, tipSpeed: tip, boost: (pr - 1) * e.ambient.pressure, target: 0, wastegate: 0, compressorEfficiency: 0.7,
      chokeShare: (flow * a1) / tip / comp.chokeFlow, inletPressure: e.ambient.pressure,
      compressorOutletT: 400, chargeT: 320, turbinePower: 0, compressorPower: 0, exhaustBackpressure: 0,
    };
  };

  it('is on the measured line at its points, and gives the share of flow to spare', () => {
    const k = 3;
    expect(surgeMargin(e, at(comp.surge.ratio[k], comp.surge.flow[k]))).toBeCloseTo(0, 10);
    expect(surgeMargin(e, at(comp.surge.ratio[k], 1.2 * comp.surge.flow[k]))).toBeCloseTo(0.2, 10);
  });

  it('extends past the last measured point along its slope', () => {
    const { ratio, flow } = comp.surge;
    const n = ratio.length;
    const pr = ratio[n - 1] + 0.5;
    const least = flow[n - 1] + ((flow[n - 1] - flow[n - 2]) * 0.5) / (ratio[n - 1] - ratio[n - 2]);
    expect(surgeMargin(e, at(pr, least))).toBeCloseTo(0, 10);
  });
});

describe('speed lines', () => {
  // Backswept wheel: the work coefficient falls with the flow, so at high flow the wheel turns
  // faster for less pressure (GT1749V, Shaaban Fig. A-91: 2.2 at 0.065 kg/s and 1.78 at
  // 0.123 kg/s on the 160 000 rpm line).
  it('the measured line gives the work coefficient at both ends', () => {
    const c = COMPRESSOR_DATA.wide;
    // 160 000 rpm on the 49 mm wheel: 410.5 m/s; reference air at 1 bar and 293 K.
    const U = (160000 * Math.PI * 0.049) / 60, rho = 1e5 / (287 * 293);
    const ratio = (flow: number, eta: number) => {
      const phi = flow / (rho * U * 0.049 ** 2);
      return Math.pow(1 + (eta * (c.slip - c.backsweep * phi) * U * U) / (1005 * 293), 3.5);
    };
    expect(Math.abs(ratio(0.065, 0.67) - 2.21)).toBeLessThan(0.05);
    expect(Math.abs(ratio(0.123, 0.66) - 1.78)).toBeLessThan(0.05);
  });

  it('the DW10 turbo spins faster at 4500 rpm than at 2000, for less boost', () => {
    const at = (rpm: number) => {
      const e = cloneConfig(PRESETS.psa_dw10cted4);
      e.operating = { rpm, throttle: 1 };
      return simulate(e, { trace: false }).turbo!;
    };
    const low = at(2000), high = at(4500);
    expect(high.boost).toBeLessThan(low.boost - 0.1e5);
    expect(high.tipSpeed).toBeGreaterThan(low.tipSpeed + 30);
    // Still on its map and under its maximum speed, as shipped.
    expect(high.chokeShare).toBeLessThan(1);
    expect(high.tipSpeed).toBeLessThan(compressorOf(PRESETS.psa_dw10cted4.turbo!).maxTip);
  }, 300000);
});

describe('air restrictor', () => {
  const p0 = 101325, T0 = 298, d = 0.036;
  const g = 1.4;
  const sonic = 0.98 * (Math.PI / 4) * d * d * p0 * Math.sqrt(g / (287 * T0)) * Math.pow(2 / (g + 1), (g + 1) / (2 * (g - 1)));

  it('passes about 0.23 kg/s through a 36 mm throat at sea level, as rally engines', () => {
    expect(sonic).toBeGreaterThan(0.22);
    expect(sonic).toBeLessThan(0.24);
  });
});

describe('air restrictor on the engine', () => {
  // A 1.4 TSI with a racing compressor asked for 2 bar at 6000 rpm wants more air than a
  // 30 mm restrictor passes (about 0.16 kg/s): with it, the air is capped at the sonic flow.
  const rally = (restrictor?: number) => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    e.operating = { rpm: 6000, throttle: 1 };
    e.turbo = { ...e.turbo!, compressor: 'racing', compressorTrim: 65, compressorDiameter: 0.05, restrictor };
    e.ecu = { ...e.ecu!, boost: { x: [0, 10000], z: [2e5, 2e5] } };
    return e;
  };
  it('caps the air at the sonic flow and costs power; the diagnosis says why', () => {
    const free = simulate(rally(), { trace: false });
    const e = rally(0.03);
    const capped = simulate(e, { trace: false });
    const sonic = 0.98 * (Math.PI / 4) * 0.03 ** 2 * e.ambient.pressure * Math.sqrt(1.4 / (287 * e.ambient.temperature)) * Math.pow(2 / 2.4, 3);
    const air = (r: typeof free) => (r.airPerCycle * r.rpm) / 120;
    expect(air(free)).toBeGreaterThan(1.1 * sonic);
    expect(air(capped)).toBeLessThan(1.03 * sonic);
    expect(capped.power).toBeLessThan(0.95 * free.power);
    expect(capped.turbo!.inletPressure).toBeLessThan(0.94 * e.ambient.pressure);
    expect(diagnoseResult(e, capped).map((d) => d.id)).toContain('restrictorLimit');
  }, 300000);
});

describe('compressor maximum speed', () => {
  it('is the maximum shaft speed the maker allows each measured wheel (Garrett catalogue), at its tip', () => {
    const tip = (mm: number, rpm: number) => (Math.PI * (mm / 1000) * rpm) / 60;
    expect(Math.abs(COMPRESSOR_DATA.wide.maxTip - tip(49, 206500))).toBeLessThan(1);
    expect(Math.abs(COMPRESSOR_DATA.highFlow.maxTip - tip(52, 194700))).toBeLessThan(1);
    expect(Math.abs(COMPRESSOR_DATA.racing.maxTip - tip(60, 185000))).toBeLessThan(1);
  });

  it('stock calibrations keep 20 m/s under it, stage 1 goes up to it, the diagnosis counts damage past it', () => {
    const e = cloneConfig(PRESETS.psa_dw10cted4);
    e.operating = { rpm: 2000, throttle: 1 };
    const r = simulate(e, { trace: false });
    const max = compressorOf(e.turbo!).maxTip;
    const at = (tipSpeed: number) => ({ ...r, turbo: { ...r.turbo!, tipSpeed } });
    const overspeed = (tipSpeed: number) => diagnoseResult(e, at(tipSpeed)).some((d) => d.id === 'turboOverspeed');
    expect(withinLimits(e, at(max - 21), false, STOCK_LIMITS)).toBe(true);
    expect(withinLimits(e, at(max - 19), false, STOCK_LIMITS)).toBe(false);
    expect(withinLimits(e, at(max - 1), false, STAGE1_LIMITS)).toBe(true);
    expect(withinLimits(e, at(max + 1), false, STAGE1_LIMITS)).toBe(false);
    expect(overspeed(max - 1)).toBe(false);
    expect(overspeed(max + 1)).toBe(true);
    // A turbo's own figure replaces its kind's for all of them.
    const own = cloneConfig(e);
    own.turbo = { ...own.turbo!, compressorCustom: { maxTip: max + 40 } };
    expect(withinLimits(own, at(max + 19), false, STOCK_LIMITS)).toBe(true);
    expect(diagnoseResult(own, at(max + 39)).some((d) => d.id === 'turboOverspeed')).toBe(false);
  }, 120000);
});
