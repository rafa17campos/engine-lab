import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { lagRpms, MAP_PHYSICS, mapRpms, physicsVersion } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';

// Only lists speeds and versions: it runs no engine.
describe('an engine map', () => {
  it('has each speed once, also with the rev limit down at its lowest', () => {
    for (const id of Object.keys(PRESETS)) for (const revLimit of [1000, 1100, 1200, 1300, 1400, 1500, 2000]) for (const enabled of [true, false]) {
      const e = cloneConfig(PRESETS[id]);
      Object.assign(e.ecu!, { revLimit, enabled });
      const rows = mapRpms(e), lag = lagRpms(e);
      for (const list of [rows, lag]) for (let i = 1; i < list.length; i++) expect(list[i], `${id} ${revLimit}`).toBeGreaterThan(list[i - 1]);
      for (const rpm of lag) expect(rows).toContain(rpm);
    }
  });

  it('the version kept with a saved engine is that of the last change to any engine', () => {
    const all = Object.values(PRESETS).map(physicsVersion);
    expect(Math.max(...all)).toBe(MAP_PHYSICS);
  });
});
