import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import { Valve } from '../src/core/valves';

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
