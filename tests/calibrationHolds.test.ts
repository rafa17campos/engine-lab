import { describe, expect, it } from 'vitest';
import { CALIBRATION, calibrateCell, holds } from '../src/core/calibrate';
import { PRESETS } from '../src/core/engines/presets';

describe('keeping the value the map has', () => {
  it('stays unless another pays for the change', () => {
    const { worthIt } = CALIBRATION;
    expect(holds(100, 100 * (1 + worthIt * 0.9))).toBe(true);
    expect(holds(100, 100 * (1 + worthIt * 1.1))).toBe(false);
    // Economy scores with minus the fuel per kWh.
    expect(holds(-250, -250 * (1 - worthIt * 0.9))).toBe(true);
    expect(holds(-250, -250 * (1 - worthIt * 1.1))).toBe(false);
  });

  it('does not keep a value that gives no work, whose fuel per kWh is infinite', () => {
    expect(holds(-Infinity, -900)).toBe(false);
    expect(holds(-Infinity, -Infinity)).toBe(false);
  });

  it('leaves the cams that only brake the engine for others that make it work', () => {
    const c = calibrateCell(PRESETS.toyota_1kr, 3500, 0.06, 'economy');
    expect(c.before.torque).toBeLessThan(0);
    expect(c.after.torque).toBeGreaterThan(0);
    expect(c.camIntake).toBeGreaterThan(0);
  }, 300000);
});
