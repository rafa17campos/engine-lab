import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { assembleEcu, calibrateCell, CellResult, withinLimits } from '../src/core/calibrate';
import { lookup1D, lookup2D } from '../src/core/ecu';
import { simulate, withQuick } from '../src/core/backend';
import { runPoint, sharingRuns } from '../src/core/analysis';

const sr500 = PRESETS.yamaha_sr500;

describe('ECU calibration', () => {
  it('finds spark and mixture for power at full pedal that do at least as well, within the limits', () => {
    const c = calibrateCell(sr500, 4000, 1, 'power');
    expect(c.after.ok).toBe(true);
    expect(c.after.torque).toBeGreaterThanOrEqual(c.before.torque * 0.999);
    expect(c.lambda!).toBeLessThan(1);
  }, 300000);

  it('keeps lambda 1 for economy with a catalyst', () => {
    const e = cloneConfig(sr500);
    e.aftertreatment = { ...(e.aftertreatment ?? { filter: false, sootLoad: 0 }), catalyst: true };
    const c = calibrateCell(e, 3000, 0.2, 'economy');
    expect(c.lambda).toBe(1);
    expect(c.after.ok).toBe(true);
  }, 300000);

  it('does not count an engine on overrun as out of the limits, nor make it rich', () => {
    const c = calibrateCell(sr500, 7000, 0.06, 'economy');
    expect(c.before.torque).toBeLessThan(0);
    expect(c.after.ok).toBe(true);
    expect(c.lambda!).toBeGreaterThanOrEqual(1);
  }, 300000);

  it('puts the cells into the maps along charge, on their own axes', () => {
    const cell = (pedal: number, charge: number, spark: number, lambda: number): CellResult => ({
      rpm: 3000, pedal, charge, spark, lambda, before: { torque: 1, bsfc: 1, ok: true }, after: { torque: 1, bsfc: 1, ok: true },
    });
    const ecu = assembleEcu(sr500, [], [cell(0.1, 0.3, 30, 1.04), cell(1, 0.9, 20, 0.9)]);
    expect(ecu.spark!.x).toEqual(sr500.ecu!.spark!.x);
    // On the rows: held flat below the lightest cell, interpolated in charge between cells.
    expect(lookup2D(ecu.spark!, 3000, 0.2)).toBe(30);
    expect(lookup2D(ecu.spark!, 3000, 0.6)).toBe(25);
    // Mixture: part pedal into the lambda map, full pedal into the enrichment map only.
    expect(lookup2D(ecu.lambda!, 3000, 1.2)).toBe(1.04);
    expect(lookup1D(ecu.enrich!, 3000)).toBe(0.9);
    expect(lookup1D(ecu.enrich!, 6000)).toBe(0.9);
    expect(lookup1D(ecu.enrich!, 2000)).toBe(1);
    // Other speeds keep their values.
    expect(lookup2D(ecu.spark!, 5000, 0.6)).toBe(lookup2D(sr500.ecu!.spark!, 5000, 0.6));
  });

  it('a turbo gets its full-pedal cells whole: rows up to their charge, and their spark on the way there', () => {
    const tsi = PRESETS.vw_15etsi;
    const cell = (pedal: number, charge: number, spark: number): CellResult => ({
      rpm: 1500, pedal, charge, spark, lambda: 1, before: { torque: 1, bsfc: 1, ok: true }, after: { torque: 1, bsfc: 1, ok: true },
    });
    const old = tsi.ecu!.spark!, last = old.y[old.y.length - 1];
    const ecu = assembleEcu(tsi, [], [cell(0.5, 1, 0), cell(0.75, 2.23, -10), cell(1, last + 0.9, -16)]);
    const spark = ecu.spark!;
    expect(spark.y[spark.y.length - 1]).toBeGreaterThanOrEqual(last + 0.9);
    expect(spark.z.every((row) => row.length === spark.x.length)).toBe(true);
    expect(lookup2D(spark, 1500, last + 0.9)).toBe(-16);
    // Part pedal blends; from the last part-pedal cell up, what the full-pedal one runs with.
    expect(lookup2D(spark, 1500, 1.6)).toBe(-5);
    expect(lookup2D(spark, 1500, 2.4)).toBe(-16);
    // A next cell half way up to a row reads that row: it keeps its blend, and the cell its spark.
    const near = assembleEcu(tsi, [], [cell(0.5, 1, 0), cell(0.75, 2.3, -10), cell(1, last + 0.9, -16)]).spark!;
    expect(Math.abs(lookup2D(near, 1500, 2.3) + 10)).toBeLessThanOrEqual(0.5);
    expect(lookup2D(near, 1500, 2.6)).toBe(-16);
    // Speeds without cells go on flat.
    expect(lookup2D(spark, 4000, last + 0.9)).toBe(lookup2D(old, 4000, last));
  });

  it('a diesel takes the injection start its boost was chosen with at full pedal, until the cell has its own', () => {
    const hdi = PRESETS.psa_dw10cted4;
    const outcome = { torque: 0, bsfc: 0, ok: true };
    const boosts = [{ rpm: 2000, boost: 2e5, injection: -3, before: outcome, after: outcome }];
    const top = Math.max(...hdi.ecu!.injection!.y);
    const ecu = assembleEcu(hdi, boosts, []);
    expect(lookup2D(ecu.injection!, 2000, top)).toBe(-3);
    // Other speeds and pedals keep the map's own.
    expect(lookup2D(ecu.injection!, 3000, top)).toBe(lookup2D(hdi.ecu!.injection!, 3000, top));
    expect(lookup2D(ecu.injection!, 2000, 0.5)).toBe(lookup2D(hdi.ecu!.injection!, 2000, 0.5));
    const cells = [{ rpm: 2000, pedal: top, charge: 2, injection: 1.5, before: outcome, after: outcome }];
    expect(lookup2D(assembleEcu(hdi, boosts, cells).injection!, 2000, top)).toBe(1.5);
  });

  it('shares the runs of engines whose ECUs agree at the speed they run at, and only those', () => {
    const at = (rpm: number, change: (z: number[][], x: number[]) => void) => {
      const e = cloneConfig(sr500);
      e.operating = { rpm, throttle: 0.5 };
      change(e.ecu!.spark!.z, e.ecu!.spark!.x);
      return runPoint(e, { trace: false, refine: false });
    };
    const later = (speed: number) => (z: number[][], x: number[]) => { for (const row of z) row[x.indexOf(speed)] -= 5; };
    const alone = at(4000, later(6000));
    const [stock, elsewhere, here] = sharingRuns(() => [at(4000, () => {}), at(4000, later(6000)), at(4000, later(4000))]);
    expect(elsewhere).toBe(stock);
    expect(alone).not.toBe(stock);
    expect(alone.result.torque).toBe(stock.result.torque);
    expect(here.result.torque).not.toBe(stock.result.torque);
  }, 60000);

  it('does not hold what only the hardware decides (piston speed) against the maps', () => {
    const e = cloneConfig(PRESETS.cosworth_ca2006);
    e.operating = { rpm: 19000, throttle: 1 };
    const r = simulate(e, { trace: false });
    expect(r.meanPistonSpeed).toBeGreaterThan(25);
    expect(withinLimits(e, r)).toBe(true);
  }, 300000);

  it('judges limits as the diagnosis does: a knocking point is out', () => {
    const e = cloneConfig(sr500);
    e.ecu = { ...e.ecu!, spark: undefined, knockControl: false };
    e.combustion.sparkAdvance = 45;
    e.operating = { rpm: 2000, throttle: 1 };
    const r = simulate(e, { trace: false });
    expect(r.knock.occurs).toBe(true);
    expect(withinLimits(e, r)).toBe(false);
  });
});

describe('quick ECU calibration', () => {
  it('leaves the full-pedal cells to the full model', () => {
    const quick = withQuick(true, () => calibrateCell(sr500, 6000, 1, 'power'));
    expect(quick).toEqual(calibrateCell(sr500, 6000, 1, 'power'));
  }, 300000);

  it('gives what the cells it searched in quick do in full, close to the full search', () => {
    const quick = withQuick(true, () => calibrateCell(sr500, 4000, 0.35, 'power'));
    const full = calibrateCell(sr500, 4000, 0.35, 'power');
    const before = cloneConfig(sr500);
    before.operating = { rpm: 4000, throttle: 0.35 };
    expect(quick.before.torque).toBe(runPoint(before, { trace: false }).result.torque);
    expect(Math.abs(quick.after.torque / full.after.torque - 1)).toBeLessThan(0.01);
  }, 300000);

  it('searches a cell a limit decided again in full', () => {
    // Stage 1 boost at 3/4 pedal, against the peak pressure: in quick, the EGR valve shut looked out of bounds
    // and it opened it, for 290 N·m.
    const hdi = cloneConfig(PRESETS.psa_dw10cted4);
    hdi.ecu!.boost = { x: [2000], z: [2.17e5] };
    const c = withQuick(true, () => calibrateCell(hdi, 2000, 0.75, 'stage1'));
    expect(c.egr).toBe(0);
    expect(c.after.ok).toBe(true);
    expect(c.after.torque).toBeGreaterThan(310);
  }, 600000);
});
