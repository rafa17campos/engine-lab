import { describe, expect, it } from 'vitest';
import { cloneConfig, COMPRESSOR_DATA, compressorFamily, compressorOf } from '../src/core/config';
import { diagnoseResult, surgeMargin } from '../src/core/diagnostics';
import { simulate } from '../src/core/simulator';
import { PRESETS } from '../src/core/engines/presets';
import type { TurboResult } from '../src/core/simulator';

const turbo = (over: Partial<NonNullable<ReturnType<typeof cloneConfig>['turbo']>> = {}) => ({ ...cloneConfig(PRESETS.psa_dw10cted4).turbo!, ...over });

describe('compressor kinds', () => {
  it('scales the flows with the trim and keeps the rest of the kind', () => {
    const base = compressorOf(turbo({ compressor: 'vgt', compressorTrim: 55 }), true);
    const wide = compressorOf(turbo({ compressor: 'vgt', compressorTrim: 66 }), true);
    expect(wide.chokeFlow / base.chokeFlow).toBeCloseTo(1.2, 10);
    expect(wide.surge.flow[3] / base.surge.flow[3]).toBeCloseTo(1.2, 10);
    expect(wide.slip).toBe(base.slip);
  });

  it('defaults by turbine and fuel, and gives the racing wheel its burst speed and ball bearings', () => {
    expect(compressorOf(turbo({ compressor: undefined }), true).maxTip).toBe(COMPRESSOR_DATA.vgt.maxTip);
    expect(compressorFamily(turbo({ compressor: undefined, variableGeometry: false }), false)).toBe('petrol');
    // Variable geometry goes with the wide-map compressor, on petrol too (downsized engines).
    expect(compressorFamily(turbo({ compressor: undefined, variableGeometry: true }), false)).toBe('vgt');
    const racing = compressorOf(turbo({ compressor: 'racing' }), false);
    expect(racing.maxTip).toBeGreaterThan(570);
    expect(racing.bearing).toBeLessThan(1);
  });
});

describe('surge line', () => {
  const e = cloneConfig(PRESETS.psa_dw10cted4);
  const comp = compressorOf(e.turbo!, true);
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
