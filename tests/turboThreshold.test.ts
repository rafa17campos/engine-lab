import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { diagnose } from '../src/core/diagnostics';
import { initWasmSync, WasmEngineSimulator } from '../src/core/wasmSim';
import { at } from './turboPoint';

// Two turbos that take hundreds of cycles to settle: on the Rust core, the same numbers as the
// TypeScript one (wasm.test.ts) in a third of the time.
describe('turbocharger', () => {
  it('falls short below the threshold, and variable geometry spools up sooner', () => {
    initWasmSync(readFileSync(new URL('../src/core/wasm/engine_core.wasm', import.meta.url)));
    const fixed = new WasmEngineSimulator(at(1250), { trace: false }).run();
    expect(fixed.turbo!.boost).toBeLessThan(0.9 * fixed.turbo!.target);
    expect(diagnose(at(1250), fixed).map((d) => d.id)).toContain('boostShort');
    const vgt = new WasmEngineSimulator(at(1250, 1, true), { trace: false }).run();
    expect(vgt.turbo!.boost).toBeGreaterThan(fixed.turbo!.boost + 0.1e5);
  }, 240000);
});
