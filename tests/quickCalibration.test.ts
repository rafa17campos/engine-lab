import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CycleResult, SimulationOptions } from '../src/core/simulator';

/** Every simulator the calibration creates: whether on the quick options, and the pedal. `gives`: what they give, without running. */
const sims = vi.hoisted(() => ({
  made: [] as { quick: boolean; pedal: number }[],
  cycles: undefined as number | undefined,
  gives: undefined as ((e: Parameters<typeof import('../src/core/backend').createSimulator>[0], quick: boolean) => CycleResult) | undefined,
}));
vi.mock('../src/core/backend', async (original) => {
  const real = await original<typeof import('../src/core/backend')>();
  return {
    ...real,
    createSimulator: (e: Parameters<typeof real.createSimulator>[0], options?: SimulationOptions) => {
      sims.made.push({ quick: real.runsQuick(), pedal: e.operating.throttle });
      const { gives } = sims, quick = real.runsQuick();
      if (gives) return { run: () => gives(e, quick), stateSnapshot: () => ({ gas: [] }) };
      return real.createSimulator(e, sims.cycles ? { ...options, maxCycles: sims.cycles } : options);
    },
  };
});

import { withQuick } from '../src/core/backend';
import { calibrateBoost, calibrateCell, checkCell, CellResult } from '../src/core/calibrate';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { lookup1D, lookup2D } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { runPoint } from '../src/core/analysis';
import { boostDemand } from '../src/core/simulator';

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
    // 1.63 bar of boost, over the stock map's, within the stock limits: in quick, one of them rules out the EGR rate that gives most.
    const hdi = cloneConfig(PRESETS.psa_dw10cted4);
    hdi.operating = { rpm: 2000, throttle: 0.75 };
    hdi.ecu!.boost = { x: [2000], z: [1.63e5 / boostDemand(hdi)] };
    const c = inQuick(() => calibrateCell(hdi, 2000, 0.75, 'power'));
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

describe('calibration of points that do not settle', () => {
  const hdi = PRESETS.psa_dw10cted4;
  /** A point of each engine within the limits: what the simulators give here, but for the torque and whether they settle. */
  let diesel: CycleResult, petrol: CycleResult;
  beforeAll(() => {
    const point = (e: EngineConfig, rpm: number, throttle: number) => ({ ...runPoint({ ...e, operating: { rpm, throttle } }, { trace: false }).result, settling: undefined });
    sims.gives = undefined;
    sims.cycles = undefined;
    diesel = point(hdi, 2000, 0.5);
    petrol = point(sr500, 4000, 0.35);
  }, 60000);
  beforeEach(() => { sims.made = []; sims.cycles = undefined; });
  afterEach(() => { sims.gives = undefined; });

  it('a cell that settles in quick and not in full is searched again in full', () => {
    // 10 % of EGR gives the most, but in full it does not settle; then, 20 %.
    sims.gives = (e, quick) => {
      const egr = lookup2D(e.ecu!.egr!, 2000, 0.5);
      return { ...diesel, torque: egr === 0.1 ? 210 : egr === 0.2 ? 205 : 200, converged: quick || egr !== 0.1 };
    };
    const c = inQuick(() => calibrateCell(hdi, 2000, 0.5, 'power'));
    expect(c.egr).toBe(0.2);
    expect(c.after).toEqual({ torque: 205, bsfc: diesel.bsfc, ok: true });
    // A search is the point as it is, five starts, four EGR rates and five starts more; what it chooses
    // runs in full. First in quick, then in full.
    expect([quickRuns(), fullRuns()]).toEqual([15, 1 + 15 + 1]);
  });

  it('a cell where nothing settles in quick is searched in full, though the value it has is good there', () => {
    sims.gives = (e, quick) => ({ ...diesel, torque: lookup2D(e.ecu!.egr!, 2000, 0.5) === 0.2 ? 205 : 200, converged: !quick });
    const c = inQuick(() => calibrateCell(hdi, 2000, 0.5, 'power'));
    expect(c.egr).toBe(0.2);
    expect(c.after).toEqual({ torque: 205, bsfc: diesel.bsfc, ok: true });
    // Quick ends at the first search: the point as it is and five starts.
    expect([quickRuns(), fullRuns()]).toEqual([1 + 5, 15 + 1]);
  });

  it('a boost that does not settle holds back like a limit: the gap up to it is halved', () => {
    // It tries 1.12 bar and 1.40, which does not settle; between them 1.26, which does, and 1.33, which does not.
    sims.gives = (e) => {
      const boost = lookup1D(e.ecu!.boost!, 2000);
      return { ...diesel, torque: boost / 1000, converged: boost <= 1.3e5 };
    };
    const b = calibrateBoost(hdi, 2000, 'power');
    expect(b.boost).toBe(126000);
    expect(b.after).toEqual({ torque: 126, bsfc: diesel.bsfc, ok: true });
  });

  it('a diesel search where nothing settles leaves what the maps have, on or off what it tries', () => {
    // The more boost, EGR and advance, the more torque it seems to give.
    const e = cloneConfig(hdi), ecu = e.ecu!, one = (v: number) => ({ x: [2000], y: [0, 1], z: [[v], [v]] });
    ecu.boost = { x: [2000], z: [0.93e5] };
    ecu.injection = one(7.3);
    ecu.egr = one(0.13);
    ecu.smoke = { x: [2000], z: [1.33] };
    sims.gives = (c) => {
      const { boost, egr, injection } = c.ecu!;
      const start = injection ? lookup2D(injection, 2000, 1) : c.diesel!.injectionStart;
      return { ...diesel, converged: false, torque: lookup1D(boost!, 2000) / 1000 + 100 * lookup2D(egr!, 2000, 1) + start };
    };
    const b = calibrateBoost(e, 2000, 'power');
    expect(b).toMatchObject({ boost: 0.93e5, injection: 7.3, after: { ok: false, unsettled: true } });
    expect(b.after).toEqual(b.before);
    for (const pedal of [0.5, 1]) {
      const c = calibrateCell(e, 2000, pedal, 'power');
      expect(c).toMatchObject({ egr: 0.13, injection: 7.3, after: { ok: false, unsettled: true } });
      expect(c.smoke).toBe(pedal === 1 ? 1.33 : undefined);
      expect(c.after).toEqual(c.before);
    }
  });

  it('a diesel cell that does not settle is not good, and says why; on a petrol engine it counts', () => {
    for (const converged of [true, false]) {
      sims.gives = (e) => ({ ...(e.fuel.id === 'diesel' ? diesel : petrol), converged });
      const of = (r: CycleResult) => ({ torque: r.torque, bsfc: r.bsfc });
      const bad = converged ? { ok: true } : { ok: false, unsettled: true };
      expect(checkCell(hdi, 2000, 0.5, 'power')).toEqual({ ...of(diesel), ...bad });
      expect(calibrateCell(hdi, 2000, 0.5, 'power').after).toEqual({ ...of(diesel), ...bad });
      expect(checkCell(sr500, 4000, 0.35, 'power')).toEqual({ ...of(petrol), ok: true });
    }
  });
});
