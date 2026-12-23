import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { diagnose } from '../src/core/diagnostics';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import { Valve } from '../src/core/valves';
import { PARAMS, SelectDef } from '../src/ui/params';
import { mergeConfig } from '../src/ui/savedEngine';

describe('racing valves', () => {
  const spec = { count: 2, diameter: 0.04, maxLift: 0.016, open: 48, close: 81, cd: 0.65 };
  const plain = new Valve(spec, 'intake');
  const cam = new Valve({ ...spec, cam: 'racing' }, 'intake');
  const port = new Valve({ ...spec, cam: 'racing', port: 'racing' }, 'intake');
  const degrees = Array.from({ length: 310 }, (_, i) => cam.openAngle + i);

  it('the measured cam starts and ends shut and reaches the configured lift', () => {
    expect(cam.lift(cam.openAngle)).toBe(0);
    expect(cam.lift(cam.openAngle + 309)).toBe(0);
    const lifts = degrees.map((d) => cam.lift(d));
    expect(Math.max(...lifts)).toBeLessThanOrEqual(0.016 + 1e-12);
    expect(Math.max(...lifts)).toBeGreaterThan(0.0159);
  });

  // Honda R&D Technical Review, F1 Special (2009): 19 degrees BTDC to 64 ABDC; at which lift is not said, 0.85 mm fits.
  it('has the published timing at 0.85 mm', () => {
    const honda = new Valve({ ...spec, maxLift: 0.0133, cam: 'racing' }, 'intake');
    const open = degrees.filter((d) => honda.lift(d) > 0.00085);
    expect(Math.abs(open[0] - (cam.openAngle + 48 - 19))).toBeLessThan(2);
    expect(Math.abs(open[open.length - 1] - (cam.openAngle + 48 + 180 + 64))).toBeLessThan(2);
  });

  it('a racing port flows more than the plain valve at full lift', () => {
    const mid = cam.openAngle + 165;
    // 0.41 of the curtain at lift/diameter 0.4 (Algieri 2013, fig. 3).
    expect(port.effectiveArea(mid) / (2 * Math.PI * 0.04 * cam.lift(mid))).toBeCloseTo(0.41, 2);
    expect(port.effectiveArea(mid)).toBeGreaterThan(1.1 * plain.effectiveArea(mid));
  });
});

describe('charge cooling and filter of a racing engine', () => {
  const run = (change: (e: EngineConfig) => void) => {
    const e = cloneConfig(PRESETS.cosworth_ca2006);
    e.operating = { rpm: 17500, throttle: 1 };
    change(e);
    return simulate(e, { trace: false });
  };
  const preset = run(() => {});

  it('fuel that evaporates in the air alone cools it and fills more', () => {
    const wall = run((e) => delete e.fuel.airShare);
    expect(preset.meanIntakeTemperature).toBeLessThan(wall.meanIntakeTemperature - 10);
    expect(preset.volumetricEfficiency).toBeGreaterThan(wall.volumetricEfficiency + 0.02);
    expect(Math.abs(preset.energy.closureError)).toBeLessThan(0.01);
  });

  it('a road filter costs filling', () => {
    expect(run((e) => delete e.intake.filterDrop).volumetricEfficiency).toBeLessThan(preset.volumetricEfficiency - 0.02);
  });
});

describe('racing breathing in the settings', () => {
  const PAIRS = [['intakeCam', 'roadCam', 'racingCam'], ['intakePort', 'roadPort', 'racingPort'], ['injection', 'port', 'airbox'], ['airFilter', 'roadFilter', 'racingFilter']] as const;
  const select = (key: string) => PARAMS.find((p) => p.key === key) as SelectDef;
  const state = (id: string) => ({ presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } });

  it('reads road on a road engine and racing on the Formula 1 ones', () => {
    for (const [key, road, racing] of PAIRS) {
      expect(select(key).get(state('honda_cbr600rr'))).toBe(road);
      for (const id of ['cosworth_ca2006', 'cosworth_tj2005', 'honda_ra121e']) expect(select(key).get(state(id))).toBe(racing);
    }
  });

  // Learned maps and calibrations are found by the config's JSON.
  it('going there and back, in any order, leaves the same config', () => {
    for (const id of ['honda_cbr600rr', 'cosworth_ca2006']) {
      const s = state(id);
      const before = PAIRS.map(([key]) => select(key).get(s));
      for (const [key, road, racing] of PAIRS) select(key).set(s, select(key).get(s) === road ? racing : road);
      expect(JSON.stringify(s.config)).not.toBe(JSON.stringify(PRESETS[id]));
      PAIRS.forEach(([key], i) => select(key).set(s, before[i]));
      expect(JSON.stringify(s.config)).toBe(JSON.stringify(PRESETS[id]));
    }
  });

  it('survives saving and loading: road parts on a Formula 1 engine stay road', () => {
    const s = state('cosworth_ca2006');
    expect(JSON.stringify(mergeConfig(PRESETS.cosworth_ca2006, structuredClone(s.config)))).toBe(JSON.stringify(s.config));
    for (const [key, road] of PAIRS) {
      select(key).set(s, road);
      const loaded = mergeConfig(PRESETS.cosworth_ca2006, JSON.parse(JSON.stringify(s.config)));
      expect(JSON.stringify(loaded)).toBe(JSON.stringify(s.config));
    }
  });
});

describe('lift past what was measured', () => {
  const engine = (lift: number, port: boolean) => {
    const e = cloneConfig(PRESETS.cosworth_ca2006);
    e.intakeValve.maxLift = lift * e.intakeValve.diameter;
    if (!port) delete e.intakeValve.port;
    return e;
  };
  const warned = (e: EngineConfig) => diagnose(e).some((d) => d.id === 'intakeLiftHigh');

  it('a racing port flows no more past 0.4 diameters, and only then is the lift warned about', () => {
    const area = (lift: number) => Math.max(...Array.from({ length: 309 }, (_, i) => { const v = new Valve(engine(lift, true).intakeValve, 'intake'); return v.effectiveArea(v.openAngle + i); }));
    expect(area(0.4)).toBeGreaterThan(area(0.35));
    expect(area(0.5)).toBeCloseTo(area(0.4), 5);
    expect(warned(engine(0.39, true))).toBe(false);
    expect(warned(engine(0.45, true))).toBe(true);
    expect(warned(engine(0.39, false))).toBe(true);
  });
});
