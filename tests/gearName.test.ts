import { describe, expect, it } from 'vitest';
import i18n from '../src/ui/i18n';
import { gearName } from '../src/ui/format';

describe('the name of a gear', () => {
  const names = (lng: string) => [1, 2, 3, 4, 8].map((g) => gearName(i18n.getFixedT(lng), g));

  it('is an ordinal of the language on screen', () => {
    expect(names('en')).toEqual(['1st', '2nd', '3rd', '4th', '8th']);
    expect(names('es')).toEqual(['1ª', '2ª', '3ª', '4ª', '8ª']);
  });
});
