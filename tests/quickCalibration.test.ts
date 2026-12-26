import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SimulationOptions } from '../src/core/simulator';

/** Every simulator the calibration creates: whether on the quick options, and the pedal. */
const sims = vi.hoisted(() => ({ made: [] as { quick: boolean; pedal: number }[], cycles: undefined as number | undefined }));
vi.mock('../src/core/backend', async (original) => {
  const real = await original<typeof import('../src/core/backend')>();
  return {
    ...real,
    createSimulator: (e: Parameters<typeof real.createSimulator>[0], options?: SimulationOptions) => {
      sims.made.push({ quick: real.runsQuick(), pedal: e.operating.throttle });
      return real.createSimulator(e, sims.cycles ? { ...options, maxCycles: sims.cycles } : options);
    },
  };
});

import { withQuick } from '../src/core/backend';
import { calibrateBoost, calibrateCell, checkCell, CellResult } from '../src/core/calibrate';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { runPoint } from '../src/core/analysis';

const sr500 = PRESETS.yamaha_sr500;
const inQuick = <T>(f: () => T): T => withQuick(true, f);
const quickRuns = () => sims.made.filter((s) => s.quick).length;
const fullRuns = () => sims.made.length - quickRuns();

/** The engine at a petrol cell's point, with the values chosen for it. */
function withChosen(e: EngineConfig, c: CellResult): EngineConfig {
  const out = cloneConfig(e);
  out.operating = { rpm: c.rpm, throttle: c.pedal };
  out.ecu = { ...out.ecu!, spark: undefined, lambda: undefined, enrich: undefined, knockControl: false };
  out.combustion.sparkAdvance = c.spark!;
  out.fuel.equivalenceRatio = 1 / c.lambda!;
  return out;
}

describe('quick ECU calibration', () => {
  beforeEach(() => { sims.made = []; sims.cycles = undefined; });

  it('leaves the boost, the full pedal and the check of the maps to the full model', () => {
    // Which model runs, not what it gives: three cycles each are enough.
    sims.cycles = 3;
    inQuick(() => calibrateBoost(PRESETS.vw_15etsi, 4000, 'power'));
    inQuick(() => calibrateCell(sr500, 6000, 1, 'power'));
    inQuick(() => checkCell(sr500, 6000, 0.35, 'power'));
    expect(fullRuns()).toBeGreaterThan(20);
    expect(quickRuns()).toBe(0);
  });

  it('searches a cell below full pedal in quick, and gives what its values do in full', () => {
    const quick = inQuick(() => calibrateCell(sr500, 4000, 0.35, 'power'));
    expect(quickRuns()).toBeGreaterThan(10);
    // Before and after, and nothing else.
    expect(fullRuns()).toBe(2);
    const before = cloneConfig(sr500);
    before.operating = { rpm: 4000, throttle: 0.35 };
    expect(quick.before.torque).toBe(runPoint(before, { trace: false }).result.torque);
    expect(quick.after.torque).toBe(runPoint(withChosen(sr500, quick), { trace: false }).result.torque);
    const full = calibrateCell(sr500, 4000, 0.35, 'power');
    expect(Math.abs(quick.after.torque / full.after.torque - 1)).toBeLessThan(0.01);
  }, 300000);

  it('searches the spark again in full where knock holds it back', () => {
    const knocking = cloneConfig(sr500);
    knocking.cylinders.compressionRatio = 12;
    const quick = inQuick(() => calibrateCell(knocking, 2500, 0.75, 'power'));
    expect(quickRuns()).toBeGreaterThan(10);
    expect(fullRuns()).toBeGreaterThan(8);
    // Only the spark: the rest of the cell stays in quick.
    expect(sims.made.slice(0, 10).every((s) => s.quick)).toBe(true);
    const full = calibrateCell(knocking, 2500, 0.75, 'power');
    expect(quick.lambda).toBe(full.lambda);
    expect(quick.spark).toBe(full.spark);
  }, 300000);

  it('searches a cell where a limit rules out a better value again in full', () => {
    // Stage 1 boost at 3/4 pedal, against the peak pressure: in quick, the EGR valve shut looked out of bounds
    // and it opened it, for 290 N·m.
    const hdi = cloneConfig(PRESETS.psa_dw10cted4);
    hdi.ecu!.boost = { x: [2000], z: [2.17e5] };
    const c = inQuick(() => calibrateCell(hdi, 2000, 0.75, 'stage1'));
    expect(quickRuns()).toBeGreaterThan(0);
    // It ends in full: from the first full run on, there is no more quick.
    const first = sims.made.findIndex((s) => !s.quick);
    expect(sims.made.slice(first).every((s) => !s.quick)).toBe(true);
    expect(sims.made.length - first).toBeGreaterThan(10);
    expect(c.egr).toBe(0);
    expect(c.after.ok).toBe(true);
    expect(c.after.torque).toBeGreaterThan(310);
  }, 600000);
});
