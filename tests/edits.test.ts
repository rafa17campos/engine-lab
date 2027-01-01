import { describe, expect, it } from 'vitest';
import { changed, nextStep } from '../src/ui/edits';
import { originalEngine } from '../src/ui/originalEngine';
import { PRESETS } from '../src/core/engines/presets';
import { PARAMS } from '../src/ui/params';

const param = (key: string) => PARAMS.find((p) => p.key === key)!;

describe('the second half of a guided experiment', () => {
  const first = changed(originalEngine('mazda_skyactiv_20'), param('intakeOpen'), 5);

  it('goes on from the engine the first one left, at the point it is now', () => {
    const now = changed(first, param('rpm'), 4000);
    const next = nextStep(now, first, [['intakeOpen', 40]])!;
    expect(param('intakeOpen').get(next)).toBe(40);
    expect(param('rpm').get(next)).toBe(4000);
  });

  it('does not take the place of what the user has done meanwhile', () => {
    for (const now of [changed(first, param('compressionRatio'), 10), originalEngine('vw_14tsi'), { ...first, extras: { ...first.extras, altitude: 1500 } }]) {
      expect(nextStep(now, first, [['intakeOpen', 40]])).toBeUndefined();
    }
  });
});

describe('a setting put back as the preset has it', () => {
  const text = (s: ReturnType<typeof originalEngine>) => JSON.stringify([s.config, s.extras]);

  it('leaves the engine to the letter as it was: its map and calibrations are found by it', () => {
    for (const id of Object.keys(PRESETS)) for (const p of PARAMS) {
      const original = originalEngine(id);
      if (p.visible && !p.visible(original)) continue;
      const v = p.get(original);
      const others = p.kind === 'slider' ? [p.min, p.max] : (p.optionsOf?.(original) ?? p.options).filter((x) => x !== v);
      for (const other of others) expect(text(changed(changed(original, p, other), p, v)), `${id} ${p.key} ${other}`).toBe(text(original));
    }
  });

  it('with several changed at once, when the last one is back', () => {
    const original = originalEngine('honda_cbr600rr');
    const keys = ['turbo', 'boost', 'vvtIntake', 'intakeDiameter', 'catalyst', 'cylinderCount', 'compressionRatio'];
    const values: Record<string, number | string> = { turbo: 'yes', boost: 1.5, vvtIntake: 20, intakeDiameter: 33, catalyst: 'no', cylinderCount: '6', compressionRatio: 9 };
    const moved = keys.reduce((s, k) => changed(s, param(k), values[k]), original);
    for (const order of [keys, [...keys].reverse()]) {
      expect(text(order.reduce((s, k) => changed(s, param(k), param(k).get(original)), moved))).toBe(text(original));
    }
  });

  it('keeps what else was changed', () => {
    const original = originalEngine('mazda_skyactiv_20');
    const s = changed(changed(changed(original, param('bore'), 90), param('cylinderCount'), '6'), param('cylinderCount'), '4');
    expect(param('bore').get(s)).toBe(90);
    expect(s.config.cylinders.firingOrder).toEqual(original.config.cylinders.firingOrder);
  });
});
