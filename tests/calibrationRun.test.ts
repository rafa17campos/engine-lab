import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calibrationPedals, calibrationRpms, CellResult } from '../src/core/calibrate';
import { mapKey } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { CalibrationRun, forgetRun, restoreRun, saveRun, shownRun, workDone } from '../src/ui/calibrationRun';

const outcome = { torque: 100, bsfc: 250, ok: true };
const run = (id: string, more: Partial<CalibrationRun> = {}): CalibrationRun => ({
  config: PRESETS[id], goal: 'power', quick: true, phase: 'cells', boosts: [], cells: [], checked: [], done: 0, total: 100, startedAt: performance.now(), ...more,
});

describe('a calibration saved in the browser', () => {
  const kept = new Map<string, string>();
  beforeEach(() => {
    kept.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('comes back in the mode it started in, with the time spent', () => {
    for (const quick of [true, false]) {
      saveRun(run('yamaha_sr500', { quick, done: 3, startedAt: performance.now() - 60000 }));
      const back = restoreRun()!;
      expect(back.quick).toBe(quick);
      expect(back.done).toBe(3);
      expect((back.lastAt! - back.startedAt) / 1000).toBeCloseTo(60, 0);
    }
    forgetRun();
    expect(restoreRun()).toBeNull();
  });

  it('is full if it was saved before there was a quick one', () => {
    saveRun(run('yamaha_sr500'));
    const [key, text] = [...kept][0];
    const old = JSON.parse(text);
    delete old.quick;
    kept.set(key, JSON.stringify(old));
    expect(restoreRun()!.quick).toBe(false);
  });

  it('is dropped if it was made with another physics or other rules; without either, only on a diesel', () => {
    /** What comes back of a run of this engine, its saved text changed. */
    const back = (id: string, change: (saved: Record<string, unknown>) => void) => {
      saveRun(run(id, { done: 3 }));
      const [key, text] = [...kept][0];
      const saved = JSON.parse(text);
      change(saved);
      kept.set(key, JSON.stringify(saved));
      return restoreRun()?.done;
    };
    for (const id of ['yamaha_sr500', 'vw_15etsi', 'psa_dw10cted4']) {
      expect(back(id, () => {}), id).toBe(3);
      expect(back(id, (s) => { s.physics = (s.physics as number) - 1; }), id).toBeUndefined();
      expect(back(id, (s) => { s.rules = (s.rules as number) - 1; }), id).toBeUndefined();
      // As they were saved before, with physics 21 and rules 2: today's for petrol, not for a diesel.
      expect(back(id, (s) => { delete s.physics; delete s.rules; }), id).toBe(id === 'psa_dw10cted4' ? undefined : 3);
    }
  });

  it('leaves out one shipped with the site', () => {
    saveRun(run('yamaha_sr500', { shipped: 90 }));
    expect(restoreRun()).toBeNull();
  });
});

describe('the progress of a calibration', () => {
  it('goes from nothing to all the work, in both modes, with and without a boost phase', () => {
    for (const id of ['yamaha_sr500', 'vw_15etsi', 'psa_dw10cted4']) for (const quick of [true, false]) {
      const turbo = id !== 'yamaha_sr500', rpms = calibrationRpms(PRESETS[id]), n = rpms.length * calibrationPedals(PRESETS[id]).length;
      const boosts = turbo ? rpms.map((rpm) => ({ rpm, boost: 1e5, before: outcome, after: outcome })) : [];
      const cells = Array.from({ length: n }, (): CellResult => ({ rpm: 0, pedal: 0, charge: 1, before: outcome, after: outcome }));
      expect(workDone(run(id, { quick }))).toBe(0);
      const searched = workDone(run(id, { quick, boosts, cells, done: boosts.length + n }));
      expect(searched).toBeGreaterThan(0.75);
      expect(searched).toBeLessThan(1);
      expect(workDone(run(id, { quick, boosts, cells, done: boosts.length + n * (turbo ? 3 : 2) }))).toBeCloseTo(1, 9);
    }
  });
});

it('the one shipped with the site shows for its engine and goal, and the user’s own is there on the way back', () => {
  const own = run('yamaha_sr500', { phase: 'done' }), shipped = run('vw_14tsi', { phase: 'done', shipped: 60 });
  const sr500 = mapKey(own.config), tsi = mapKey(shipped.config);
  expect(shownRun(own, shipped, tsi, 'power')).toBe(shipped);
  expect(shownRun(own, shipped, sr500, 'power')).toBe(own);
  // Nothing shipped for what is on screen: the last one of the user's, marked as another engine's.
  expect(shownRun(own, shipped, sr500, 'economy')).toBe(own);
  expect(shownRun(own, null, tsi, 'power')).toBe(own);
  // One half done is always there, to go on with.
  const half = run('yamaha_sr500');
  expect(shownRun(half, shipped, tsi, 'power')).toBe(half);
  // Its own for the same engine and goal comes before the shipped one.
  const again = run('vw_14tsi', { phase: 'done' });
  expect(shownRun(again, shipped, tsi, 'power')).toBe(again);
});
