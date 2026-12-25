import { describe, expect, it } from 'vitest';
import { simulate } from '../src/core/backend';
import { diagnose } from '../src/core/diagnostics';
import { at } from './turboPoint';

// Two turbos that take hundreds of cycles to settle.
describe('turbocharger', () => {
  it('falls short below the threshold, and variable geometry spools up sooner', () => {
    const fixed = simulate(at(1250), { trace: false });
    expect(fixed.turbo!.boost).toBeLessThan(0.9 * fixed.turbo!.target);
    expect(diagnose(at(1250), fixed).map((d) => d.id)).toContain('boostShort');
    const vgt = simulate(at(1250, 1, true), { trace: false });
    expect(vgt.turbo!.boost).toBeGreaterThan(fixed.turbo!.boost + 0.1e5);
  }, 240000);
});
