import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { simulate } from '../src/core/backend';
import { PRESETS } from '../src/core/engines/presets';
import { diagnoseRange } from '../src/core/diagnostics';
import { assess, candidates, hasProblems } from '../src/core/repair';
import { CycleResult } from '../src/core/simulator';
import { runTool } from '../src/ui/chat/tools';
import { retardText } from '../src/ui/doctorTab';
import i18n from '../src/ui/i18n';

/** The ECU's command with its spark map asking for 20 deg, held back by `knockRetard`. */
const held = (knockRetard: number) => ({ sparkMap: 20, knockRetard, spark: 20 - knockRetard });

/** A healthy full-load point, with the fields the checks read; `patch` makes it sick. */
function point(rpm: number, patch: Record<string, unknown> = {}): { rpm: number; result: CycleResult } {
  const base = {
    torque: 200, imepNet: 12e5, pMax: 70e5, volumetricEfficiency: 0.9, meanExhaustTemperature: 1100,
    burnedAtExhaustOpen: 0.99, knock: { occurs: false, integral: 0 }, ecu: held(0),
    meanPistonSpeed: 12, bmep: 12e5, residualFraction: 0.06, emissions: { lambda: 1 }, converged: true,
  };
  return { rpm, result: { ...base, ...patch } as unknown as CycleResult };
}

describe('diagnosis across the range', () => {
  const e = cloneConfig(PRESETS.mazda_skyactiv_20);

  it('a healthy engine has nothing to report', () => {
    expect(diagnoseRange(e, [point(2000), point(4000), point(6000)])).toEqual([]);
  });

  it('one finding per problem, at its worst, with the speeds where it shows; the hot exhaust follows from the knock', () => {
    const knocking = { knock: { occurs: true, integral: 2 }, ecu: held(30) };
    const f = diagnoseRange(e, [
      point(2000, { ecu: held(15) }),
      point(3000, { ...knocking, meanExhaustTemperature: 273.15 + 1000 }),
      point(4000, { ...knocking, meanExhaustTemperature: 273.15 + 1080, bmep: 31e5 }),
    ]);
    const knock = f.find((x) => x.id === 'knockLimit')!;
    expect(knock.severity).toBe('damage');
    expect(knock.rpms).toEqual([2000, 3000, 4000]);
    expect(f.some((x) => x.id === 'knockRetard')).toBe(false);
    // Note and damage of the same quantity are one finding, under its worst form.
    const exhaust = f.filter((x) => x.id === 'exhaustHot' || x.id === 'exhaustWarm');
    expect(exhaust).toHaveLength(1);
    expect(exhaust[0].id).toBe('exhaustHot');
    expect(exhaust[0].worstRpm).toBe(4000);
    expect(exhaust[0].causedBy).toBe('knockRetard');
    expect(f.find((x) => x.id === 'bmepExtreme')!.rpms).toEqual([4000]);
    // Damage first.
    const order = f.map((x) => x.severity);
    expect(order.indexOf('warning') === -1 || order.lastIndexOf('damage') < order.indexOf('warning')).toBe(true);
  });

  describe('knock with and without knock control', () => {
    const knocks = { occurs: true, integral: 1, onsetAngle: 24 };
    const ids = (engine: typeof e, patch: Record<string, unknown>) => diagnoseRange(engine, [point(2000, { knock: knocks, ...patch })]).map((f) => `${f.id} ${f.severity}`);
    const off = cloneConfig(e);
    off.ecu!.knockControl = false;

    it('settled under the limit of the retard: the spark is at the edge, a note with the retard', () => {
      expect(diagnoseRange(e, [point(2000, { knock: knocks, ecu: held(5) })])).toMatchObject([{ id: 'knockEdge', severity: 'info', values: { deg: 5 }, rpms: [2000] }]);
      // Held far behind the map as well: both are said.
      expect(ids(e, { ecu: held(15) }).sort()).toEqual(['knockEdge info', 'knockRetard info']);
    });

    it('without knock control, or not settled, it is an engine that knocks', () => {
      expect(ids(off, {})).toEqual(['knock damage']);
      expect(ids(off, { ecu: undefined })).toEqual(['knock damage']);
      expect(ids(e, { ecu: held(5), converged: false })).toContain('knock damage');
    });

    it('with knock control but no spark map there is no spark for it to move: an engine that knocks, and one to cure', () => {
      const bare = cloneConfig(e);
      delete bare.ecu!.spark;
      expect(ids(bare, { ecu: { knockRetard: 0 } })).toEqual(['knock damage']);
      expect(hasProblems(assess(bare, [point(2000, { knock: knocks, ecu: { knockRetard: 0 } })]))).toBe(true);
    });

    it('simulated: spark so early that no retard is enough settles all the same, as damage with a spark map and without', () => {
      const early = cloneConfig(e);
      early.operating = { rpm: 2000, throttle: 1 };
      early.combustion.sparkAdvance = 50;
      early.ecu!.spark!.z = early.ecu!.spark!.z.map((row) => row.map(() => 50));
      const bare = cloneConfig(early);
      delete bare.ecu!.spark;
      const mapped = simulate(early, { trace: false }), fixed = simulate(bare, { trace: false });
      expect(mapped).toMatchObject({ converged: true, knock: { occurs: true }, ecu: { knockRetard: 30, spark: 20, knockSettled: true } });
      expect(fixed).toMatchObject({ converged: true, knock: { occurs: true }, sparkAngle: -50, ecu: { knockRetard: 0, knockSettled: true } });
      expect(fixed.ecu!.spark).toBeUndefined();
      const knock = (c: typeof e, result: CycleResult) => diagnoseRange(c, [{ rpm: 2000, result }]).filter((f) => f.id.startsWith('knock')).map((f) => `${f.id} ${f.severity}`);
      expect(knock(early, mapped)).toEqual(['knockLimit damage']);
      expect(knock(bare, fixed)).toEqual(['knock damage']);
    }, 240000);

    it('without a spark map less advance is a remedy, knock control on or not', () => {
      const bare = cloneConfig(e);
      delete bare.ecu!.spark;
      const remedies = (c: typeof e, ecu: Record<string, unknown>) => candidates(c, assess(c, [point(2000, { knock: knocks, ecu })])).map((x) => [x.remedy, x.config.combustion.sparkAdvance] as const);
      expect(remedies(bare, { knockRetard: 0 })).toContainEqual(['lessAdvance', bare.combustion.sparkAdvance - 4]);
      // With one, knock control is already doing it.
      expect(remedies(e, held(30)).map(([id]) => id)).not.toContain('lessAdvance');
    });

    it('the table says that it knocks where there is no retard to show', () => {
      const cell = (engine: typeof e, patch: Record<string, unknown>) => retardText(engine, point(2000, patch).result, (key) => key);
      const bare = cloneConfig(e);
      delete bare.ecu!.spark;
      expect(cell(bare, { knock: knocks, ecu: { knockRetard: 0 } })).toBe('doctor.knocks');
      expect(cell(off, { knock: knocks })).toBe('doctor.knocks');
      expect(cell(off, { knock: knocks, ecu: undefined })).toBe('doctor.knocks');
      expect(cell(e, { knock: knocks, ecu: held(30) })).toBe('30°');
      // Just at the limit, with the map's own spark.
      expect(cell(e, { knock: knocks })).toBe('0°');
      expect([cell(e, {}), cell(off, { ecu: undefined })]).toEqual(['0°', '—']);
    });

    it('the chat is told that it is only the limit', async () => {
      const ask = async (ecu: Record<string, unknown>) => JSON.parse(await runTool('simulate', { rpm: 2000, throttle: 1 }, {
        ui: () => ({ presetId: 'mazda_skyactiv_20', config: e, extras: { frictionScale: 1, altitude: 0 } }),
        point: async () => point(2000, { knock: knocks, ecu }).result,
        t: (key: string) => key,
      } as unknown as Parameters<typeof runTool>[2]));
      expect(await ask(held(5))).toMatchObject({ knock: true, knock_only_at_limit: true, diagnosis: [{ id: 'knockEdge', text: 'diag.items.knockEdge' }] });
      expect(await ask(held(30))).toMatchObject({ knock: true, knock_only_at_limit: false, diagnosis: [{ id: 'knockLimit' }] });
    });

    it('with no retard left the ECU cannot stop it', () => {
      expect(ids(e, { ecu: held(30) })).toEqual(['knockLimit damage']);
    });

    it('a hot exhaust does not follow from the edge, only from a heavy retard', () => {
      const hot = { knock: knocks, meanExhaustTemperature: 273.15 + 1080 };
      const exhaust = (deg: number) => diagnoseRange(e, [point(2000, { ...hot, ecu: held(deg) })]).find((f) => f.id === 'exhaustHot')!;
      expect(exhaust(5).causedBy).toBeUndefined();
      expect(exhaust(15).causedBy).toBe('knockRetard');
    });

    it('is nothing for the repair assistant to cure', () => {
      const a = assess(e, [point(2000, { knock: knocks, ecu: held(5) })]);
      expect(a.score).toBe(0);
      expect(hasProblems(a)).toBe(false);
      expect(candidates(e, a)).toEqual([]);
    });
  });

  it('the chat gets the texts with their figures, as the interface writes them', async () => {
    // The numbers go by the interface's language as well.
    await i18n.changeLanguage('en');
    const dz = cloneConfig(PRESETS.psa_dw10cted4);
    const { result } = point(2000, { pMax: 212.3e5, emissions: { lambda: 1.149 }, diesel: { ignitionAngle: -2, maxPressureRise: 5e5 } });
    const ctx = {
      ui: () => ({ presetId: 'psa_dw10cted4', config: dz, extras: { frictionScale: 1, altitude: 0 } }),
      point: async () => result,
      evaluate: async () => [[{ rpm: 2000, result }]],
      t: i18n.getFixedT('en'),
    } as unknown as Parameters<typeof runTool>[2];
    const simulated = JSON.parse(await runTool('simulate', { rpm: 2000, throttle: 1 }, ctx)).diagnosis;
    const diagnosed = JSON.parse(await runTool('diagnose', {}, ctx)).findings;
    for (const list of [simulated, diagnosed] as { id: string; text: string }[][]) {
      const text = (id: string) => list.find((f) => f.id === id)!.text;
      expect(text('smoke')).toContain('λ 1.15');
      expect(text('pressure')).toContain('212 bar');
    }
  });
});
