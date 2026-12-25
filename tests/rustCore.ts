import { readFileSync } from 'node:fs';
import { initWasmSync } from '../src/core/wasmSim';

// The tests run on the Rust core, as the app does, wherever they simulate through `backend.ts`: about
// three times faster, and at low rpm a point can take the TypeScript core a minute or two. Those that
// import `simulate` or `EngineSimulator` from `simulator.ts` run on the TypeScript one, and
// wasm.test.ts holds the two to the same numbers.
initWasmSync(readFileSync(new URL('../src/core/wasm/engine_core.wasm', import.meta.url)));
