import { describe, expect, it } from 'vitest';
import { displacedVolume } from '../src/core/config';
import { diagnoseGeometry } from '../src/core/diagnostics';
import { DESIGN_USES, designEngine } from '../src/core/design';

describe('engine design from a brief', () => {
  for (const use of DESIGN_USES) {
    it(`${use}: a buildable engine of the size the rules give`, () => {
      const { config: e, decisions } = designEngine({ use, power: 100 });
      // Nothing impossible or that would not run, from the geometry alone.
      expect(diagnoseGeometry(e).filter((d) => d.severity !== 'warning' && d.severity !== 'info')).toEqual([]);
      const litres = displacedVolume(e) * e.cylinders.count * 1000;
      const asked = decisions.find((d) => d.id.startsWith('displacement'))!.values.litres;
      expect(litres).toBeCloseTo(asked, 6);
      // The rev limit keeps the pistons within what the use allows.
      const speed = (2 * e.cylinders.stroke * e.ecu!.revLimit) / 60;
      expect(speed).toBeLessThanOrEqual(25);
      expect(e.cylinders.firingOrder.length).toBe(e.cylinders.count);
    });
  }

  it('honours a cylinder count and a resize', () => {
    const d = designEngine({ use: 'sport', power: 150, cylinders: 6 }, { litres: 2.4, got: 140, count: 6 });
    expect(d.config.cylinders.count).toBe(6);
    expect(displacedVolume(d.config) * 6 * 1000).toBeCloseTo(2.4, 6);
    expect(d.decisions[0].id).toBe('resized');
  });
});
