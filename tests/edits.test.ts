import { describe, expect, it } from 'vitest';
import { changed, nextStep } from '../src/ui/edits';
import { originalEngine } from '../src/ui/originalEngine';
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
