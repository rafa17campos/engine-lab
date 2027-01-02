import { expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { WasmEngineSimulator } from '../src/core/wasmSim';

// Only builds simulators: it runs no engine.
it('an engine the core cannot take does not leave it unable to build the next ones', () => {
  const bad = cloneConfig(PRESETS.mazda_skyactiv_20);
  bad.ecu!.spark = { x: [], y: bad.ecu!.spark!.y, z: bad.ecu!.spark!.y.map(() => []) };
  const before = new WasmEngineSimulator(PRESETS.mazda_skyactiv_20);
  const step = before.h;
  // It used to be over after 47.
  for (let i = 0; i < 100; i++) expect(() => new WasmEngineSimulator(bad)).toThrow('unreachable');
  const after = new WasmEngineSimulator(PRESETS.mazda_skyactiv_20);
  expect(after.h).toBe(step);
  // One built before goes on working, on its own instance, and is let go without touching the new one's.
  expect(before.h).toBe(step);
  before.free();
  expect(after.h).toBe(step);
  after.free();
});
