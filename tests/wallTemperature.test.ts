import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig, setCylinderCount, WALL_DATA } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { CylinderGeometry } from '../src/core/geometry';
import { EngineSimulator, simulate } from '../src/core/simulator';
import { initWasmSync, WasmEngineSimulator } from '../src/core/wasmSim';
import { mergeConfig } from '../src/ui/savedEngine';

beforeAll(() => initWasmSync(readFileSync(new URL('../src/core/wasm/engine_core.wasm', import.meta.url))));

const at = (id: string, rpm: number, throttle = 1): EngineConfig => {
  const e = cloneConfig(PRESETS[id]);
  e.operating = { rpm, throttle };
  return e;
};
const run = (e: EngineConfig) => new WasmEngineSimulator(e, { trace: false }).run();

describe('wall temperature', () => {
  it('settles where the coolant takes away what the gas gives', () => {
    const e = at('toyota_1kr', 4000);
    const r = simulate(e, { trace: false });
    const c = e.cylinders;
    const area = new CylinderGeometry(c.bore, c.stroke, c.rodLength, c.compressionRatio).meanWallArea();
    const flux = (r.energy.wallHeat / c.count) * (4000 / 120) / area;
    expect(r.converged).toBe(true);
    expect(Math.abs(r.wallTemperature - (WALL_DATA.coolant + flux / WALL_DATA.conductance))).toBeLessThan(2);
  });

  it('runs from about 130 degC at 1400 rpm to about 250 at 5000 in a 2.2 four at full load (SAE 930217)', () => {
    const e = at('mazda_skyactiv_20', 1400);
    e.heatTransfer.conductance = WALL_DATA.conductance;
    e.fuel.injection = 'port';
    Object.assign(e.cylinders, { bore: 0.089, stroke: 0.088, compressionRatio: 9 });
    const low = run(e).wallTemperature - 273.15;
    e.operating.rpm = 5000;
    const high = run(e).wallTemperature - 273.15;
    expect(Math.abs(low - 130)).toBeLessThan(30);
    expect(Math.abs(high - 248)).toBeLessThan(30);
  });

  it('puts a turbo three\'s mean wall below its measured piston, and rises with the load as it does', () => {
    // Yang et al. 2024, no oil jets, 1500 rpm: piston at 171 degC with 20 N·m, 235 with 100.
    const e = at('vw_15etsi', 1500);
    setCylinderCount(e, 3);
    Object.assign(e.cylinders, { bore: 0.0719, stroke: 0.082, rodLength: 0.137, compressionRatio: 10 });
    e.heatTransfer.conductance = WALL_DATA.conductance;
    // Loosely settled is enough for a temperature within tens of degrees.
    const quick = () => new WasmEngineSimulator(e, { trace: false, tolerance: 5e-3, refine: false }).run();
    const load = (torque: number) => {
      let lo = 0.02, hi = 1, r = quick();
      for (let k = 0; k < 8 && Math.abs(r.torque - torque) > 2; k++) {
        e.operating.throttle = (lo + hi) / 2;
        r = quick();
        if (r.torque > torque) hi = e.operating.throttle; else lo = e.operating.throttle;
      }
      return r.wallTemperature - 273.15;
    };
    const light = load(20), full = load(100);
    expect(light).toBeLessThan(171);
    expect(full).toBeLessThan(235);
    // The piston rose 64 K; the mean of the walls, with the head and the liner in it, rises less.
    expect(full - light).toBeGreaterThan(15);
    expect(full - light).toBeLessThan(64);
  });

  it('stays where it is set without a conductance', () => {
    expect(run(at('yamaha_sr500', 3000)).wallTemperature).toBe(480);
  });

  it('keeps a fixed wall when an engine is saved, and gives an older one its preset\'s balance', () => {
    const preset = PRESETS.vw_15etsi;
    const fixed = cloneConfig(preset);
    fixed.heatTransfer.conductance = 0;
    expect(mergeConfig(preset, JSON.parse(JSON.stringify(fixed))).heatTransfer.conductance).toBe(0);
    expect(run({ ...at('toyota_1kr', 3000), heatTransfer: { ...preset.heatTransfer, conductance: 0 } }).wallTemperature).toBe(450);
    delete fixed.heatTransfer.conductance;
    expect(mergeConfig(preset, fixed).heatTransfer.conductance).toBe(WALL_DATA.conductanceJets);
  });

  it('warms up over seconds, not cycles, in a transient, the same in both cores', () => {
    const e = at('toyota_1kr', 3000, 0.2);
    const ts = new EngineSimulator(e, { trace: false }), rs = new WasmEngineSimulator(e, { trace: false });
    const start = ts.run().wallTemperature;
    expect(rs.run().wallTemperature).toBe(start);
    for (const s of [ts, rs]) { s.beginTransient(); s.setOperating(3000, 1); }
    // 25 cycles are a second.
    const second = Array.from({ length: 25 }, () => ts.step().wallTemperature);
    expect(Array.from({ length: 25 }, () => rs.step().wallTemperature)).toEqual(second);
    const settled = run(at('toyota_1kr', 3000)).wallTemperature;
    expect(settled - start).toBeGreaterThan(15);
    const share = (second[24] - start) / (settled - start);
    expect(share).toBeGreaterThan(0.05);
    expect(share).toBeLessThan(0.3);
  });
});
