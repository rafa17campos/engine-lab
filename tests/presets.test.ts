import { describe, expect, it } from 'vitest';
import { diagnose, isNote } from '../src/core/diagnostics';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';

// Every preset must open the app in a clean state: converged, no knock, nothing that would stop or break it.
describe('presets', () => {
  for (const [id, config] of Object.entries(PRESETS)) {
    it(`${id} runs cleanly at its default point`, () => {
      const r = simulate(config);
      expect(r.converged).toBe(true);
      expect(r.knock.occurs).toBe(false);
      expect(r.torque).toBeGreaterThan(0);
      const serious = diagnose(config, r).filter((d) => !isNote(d.severity));
      expect(serious).toEqual([]);
    }, 180000);
  }
});
