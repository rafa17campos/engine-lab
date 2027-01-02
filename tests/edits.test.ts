import { describe, expect, it } from 'vitest';
import { diagnoseGeometry } from '../src/core/diagnostics';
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

  // Each: what is changed first, a control moved away and back, and what must be as before it was moved.
  const there = (id: string, first: [string, string | number][], key: string, ...values: (string | number)[]) => {
    const before = first.reduce((s, [k, v]) => changed(s, param(k), v), originalEngine(id));
    return { before, after: values.reduce((s, v) => changed(s, param(key), v), before) };
  };
  it.each([
    ['cosworth_ca2006', [['layout', 'inline']], 'cylinderCount', '6', '8'],
    ['cosworth_ca2006', [['layout', 'inline']], 'cylinderCount', '3', '8'],
    ['cosworth_ca2006', [['bankAngle', 120]], 'cylinderCount', '6', '8'],
    ['cosworth_ca2006', [['bankAngle', 120]], 'cylinderCount', '3', '5', '8'],
    ['cosworth_ca2006', [['bankAngle', 120]], 'layout', 'boxer', 'inline', 'v'],
    ['cosworth_tj2005', [['bankAngle', 72]], 'cylinderCount', '8', '10'],
    ['honda_ra121e', [['bankAngle', 75]], 'cylinderCount', '6', '12'],
    ['mazda_skyactiv_20', [['intakeDiameter', 30]], 'valveLayout', '2', '4'],
    ['mazda_skyactiv_20', [['bore', 84]], 'valveLayout', '2', '4'],
    ['mazda_skyactiv_20', [['bore', 90], ['intakeDiameter', 36.5]], 'valveLayout', '2', '5', '4'],
    ['cosworth_tj2005', [['bankAngle', 91]], 'crank', 'shared', 'even'],
    ['mazda_skyactiv_20', [['wallConductance', 5]], 'wallMode', 'fixed', 'balance'],
  ] as [string, [string, string | number][], string, ...(string | number)[]][])('%s with %j comes back from %s as the user had it', (id, first, key, ...values) => {
    const { before, after } = there(id, first, key, ...values);
    expect(text(before)).not.toBe(text(originalEngine(id)));
    expect(text(after)).toBe(text(before));
  });

  it('so does the trim of a compressor', () => {
    const original = param('compressorType').get(originalEngine('vw_14tsi'));
    expect(param('compressorTrim').get(there('vw_14tsi', [['compressorTrim', 50]], 'compressorType', 'highFlow', 'racing', original).after)).toBe(50);
  });

  it('valves for another bore are not the preset’s, which do not fit', () => {
    const { after } = there('mazda_skyactiv_20', [['bore', 70]], 'valveLayout', '2', '4');
    expect(param('valveLayout').get(after)).toBe('4');
    expect(diagnoseGeometry(after.config).map((d) => d.id)).not.toContain('valvesDontFit');
  });

  it('nor those of a bore changed while away', () => {
    const away = changed(changed(originalEngine('mazda_skyactiv_20'), param('valveLayout'), '2'), param('bore'), 75);
    const back = changed(away, param('valveLayout'), '4');
    expect(param('intakeDiameter').get(back)).not.toBe(param('intakeDiameter').get(originalEngine('mazda_skyactiv_20')));
    // And in its own again, they are its own.
    const there = changed(away, param('bore'), param('bore').get(originalEngine('mazda_skyactiv_20')));
    expect(text(changed(there, param('valveLayout'), '4'))).toBe(text(originalEngine('mazda_skyactiv_20')));
  });

  it('what is changed while away stays', () => {
    const away = changed(originalEngine('cosworth_ca2006'), param('cylinderCount'), '6');
    expect(param('bankAngle').get(changed(changed(away, param('bankAngle'), 60), param('cylinderCount'), '8'))).toBe(60);
    const two = changed(originalEngine('mazda_skyactiv_20'), param('valveLayout'), '2');
    const own = changed(changed(two, param('intakeLift'), 7), param('valveLayout'), '4');
    expect(own.config.intakeValve.diameter).not.toBe(originalEngine('mazda_skyactiv_20').config.intakeValve.diameter);
  });

  it('a turbo tried and taken off leaves nothing behind, in whatever order', () => {
    const original = originalEngine('mazda_skyactiv_20');
    for (const steps of [
      [['bore', 90], ['turbo', 'yes'], ['turbo', 'no'], ['bore', 86]],
      [['turbo', 'yes'], ['bore', 90], ['turbo', 'no'], ['bore', 86]],
      [['turbo', 'yes'], ['cylinderCount', '6'], ['turbo', 'no'], ['cylinderCount', '4']],
    ] as [string, string | number][][]) {
      // The bore of the preset is the one its control shows.
      const end = steps.reduce((s, [k, v]) => changed(s, param(k), k === 'bore' && v === 86 ? param('bore').get(original) : v), original);
      expect(text(end), JSON.stringify(steps)).toBe(text(original));
    }
  });

  it('a turbo set to one’s own stays when something else is put back', () => {
    const s = [['turbo', 'yes'], ['compressorDiameter', 55], ['turbo', 'no'], ['bore', 90], ['bore', 86]].reduce((x, [k, v]) => changed(x, param(k as string), v), originalEngine('mazda_skyactiv_20'));
    expect(param('compressorDiameter').get(s)).toBe(55);
  });

  it('what has no control, in an engine from a file, stays too', () => {
    const s = originalEngine('mazda_skyactiv_20');
    s.config.cylinders.firingOrder = [1, 2, 4, 3];
    const moved = changed(changed(s, param('altitude'), 1000), param('altitude'), 0);
    expect(moved.config.cylinders.firingOrder).toEqual([1, 2, 4, 3]);
  });
});
