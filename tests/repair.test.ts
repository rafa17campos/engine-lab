import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/engines/presets';
import { runPoint } from '../src/core/analysis';
import { cloneConfig } from '../src/core/config';
import { assess, candidates, hasProblems, Points, problemsLeft, repair, replay } from '../src/core/repair';
import type { CycleResult } from '../src/core/simulator';
import { problemName } from '../src/ui/format';
import i18n from '../src/ui/i18n';

describe('repair assistant', () => {
  it('offers smaller valves for valves that do not fit, and they fit after', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.intakeValve.diameter = 0.05;
    const a = assess(e, []);
    expect(a.geometry.map((d) => d.id)).toContain('valvesDontFit');
    const c = candidates(e, a).find((x) => x.remedy === 'smallerValves');
    expect(c).toBeDefined();
    expect(assess(c!.config, []).geometry.map((d) => d.id)).not.toContain('valvesDontFit');
  });

  it('replays remedies as rules on another copy of the engine', () => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    const out = replay(e, ['lessBoost', 'lowerCompression']);
    expect(out.turbo!.boost).toBeCloseTo(e.turbo!.boost * 0.85);
    expect(out.ecu!.boost!.z[0]).toBeCloseTo(e.ecu!.boost!.z[0] * 0.85);
    expect(out.cylinders.compressionRatio).toBe(e.cylinders.compressionRatio - 1);
    // The original is untouched.
    expect(e.cylinders.compressionRatio).toBe(PRESETS.vw_14tsi.cylinders.compressionRatio);
  });

  it('a stock engine has no geometry problem to fix', () => {
    expect(hasProblems(assess(PRESETS.mazda_skyactiv_20, []))).toBe(false);
  });

  it('counts the power lost once: after a step that costs some, one that only costs more is no repair', async () => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    e.operating = { rpm: 2500, throttle: 0.5 };
    const { result } = runPoint(e, { trace: false });
    const point = (bar: number, power: number): Points => [{ rpm: 2500, result: { ...result, settling: undefined, converged: true, pMax: bar * 1e5, power: power * result.power } }];
    // Peak pressure that breaks it, 100 points; then a warning, 10, and what the power costs, 2 a percent.
    const start = point(300, 1), steps = [point(130, 0.9), point(130, 0.85)];
    const scores = [start, ...steps].map((p) => assess(e, p, assess(e, start)).score);
    [100, 10 + 20, 10 + 30].forEach((x, i) => expect(scores[i]).toBeCloseTo(x, 6));
    let step = 0;
    const out = await repair(e, async (configs) => { const p = steps[step++]; return configs.map(() => p); }, () => {}, 2, start);
    // The second was tried, and is 10 points worse than what it had.
    expect(step).toBe(2);
    expect(out.steps.map((s) => s.after.score)).toEqual([scores[1]]);
    expect([out.stuck, out.final.peakPower]).toEqual([true, 0.9 * result.power]);
  }, 60000);

  it('prefers on a diesel a change that settles at every speed to one that seems to give more, if it helps at all', async () => {
    const at = (id: string, rpm: number, throttle: number) => {
      const e = cloneConfig(PRESETS[id]);
      e.operating = { rpm, throttle };
      return { e, rpm, result: runPoint(e, { trace: false }).result };
    };
    /** Which change it takes with too much peak pressure, when they leave these results (the rest cure nothing). */
    const choice = async ({ e, rpm, result }: ReturnType<typeof at>, changes: Partial<CycleResult>[]) => {
      const point = (change: Partial<CycleResult>): Points => [{ rpm, result: { ...result, settling: undefined, ...change } }];
      const start = point({ pMax: 300e5 });
      const tried = candidates(e, assess(e, start)).map((c) => c.remedy);
      expect(tried.length).toBeGreaterThan(1);
      const { steps, stuck } = await repair(e, async (configs) => configs.map((_, i) => point(changes[i] ?? { pMax: 300e5 })), () => {}, 1, start);
      expect(steps.length).toBe(stuck ? 0 : 1);
      expect(steps[0]?.tried[0].remedy).toBe(steps[0]?.remedy);
      return steps.length ? tried.indexOf(steps[0].remedy) : undefined;
    };
    const diesel = at('psa_dw10cted4', 2000, 0.5), petrol = at('vw_14tsi', 2500, 0.5);
    // The first change cures it and does not settle, the second costs 1 % of power.
    const two = (r: CycleResult) => [{ converged: false }, { power: 0.99 * r.power }];
    expect(await choice(diesel, two(diesel.result))).toBe(1);
    // Petrol points can settle slowly for harmless reasons: only what they give counts.
    expect(await choice(petrol, two(petrol.result))).toBe(0);
    // Those that settle cure nothing: the one that does not is still a repair.
    expect(await choice(diesel, [{ converged: false }])).toBe(0);
    expect(await choice(diesel, [])).toBeUndefined();
    // What it leaves is then told apart from a clean repair, on a diesel only.
    const left = ({ e, rpm, result }: ReturnType<typeof at>, change: Partial<CycleResult>) => assess(e, [{ rpm, result: { ...result, settling: undefined, ...change } }]);
    expect(left(diesel, { converged: false }).unsettled).toEqual([2000]);
    expect(left(diesel, { converged: true }).unsettled).toEqual([]);
    expect(left(petrol, { converged: false }).unsettled).toEqual([]);
    // Also where the diagnosis has something worse to say, and stops there.
    for (const [id, change] of [['noSolution', { torque: NaN }], ['noIgnition', { diesel: { ...diesel.result.diesel!, ignitionAngle: undefined } }]] as [string, Partial<CycleResult>][]) {
      const a = left(diesel, { converged: false, ...change });
      expect([problemsLeft(a).map((x) => x.id), a.unsettled]).toEqual([[id], [2000]]);
    }
    // How it settled is not a problem of the engine, but for what would break it; the search has no change for either.
    const slow = left(petrol, { converged: false }), before = problemsLeft(left(petrol, { converged: true }));
    const note = (id: string, severity: 'damage' | 'warning', values = {}) => ({ id: `settle.${id}`, severity, values, rpms: [2500], severityAt: { 2500: severity }, worstRpm: 2500 });
    const spooling = note('turboSpooling', 'warning'), bursting = note('turboWouldBurst', 'damage', { krpm: 190, rate: 3, cycles: 20, burst: 207 });
    const and = (...more: (typeof spooling)[]) => ({ ...slow, findings: [...slow.findings, ...more] });
    expect(slow.findings.map((f) => f.id)).toContain('notConverged');
    expect(problemsLeft(and(spooling))).toEqual(before);
    expect(problemsLeft(and(spooling, bursting))).toEqual([...before, bursting]);
    expect(hasProblems(and(bursting))).toBe(hasProblems(slow));
    // By its text in the diagnosis, with its figures.
    const name = (lng: string) => problemName(i18n.getFixedT(lng), bursting.id, bursting.values);
    expect(name('en')).toBe('The turbo was running away (190 krpm; its maker allows 207 krpm)');
    expect(name('es')).toBe('El turbo se embalaba (190 krpm; su fabricante permite 207 krpm)');
  }, 60000);
});
