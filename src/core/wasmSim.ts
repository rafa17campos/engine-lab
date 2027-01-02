/**
 * The Rust port of the simulator (rust/engine-core), compiled to WebAssembly, behind the
 * same API as EngineSimulator. The module has to be loaded once (`initWasm`) before any
 * simulator is built; the TypeScript simulator stays as the reference implementation.
 */
import type { EngineConfig } from './config';
import type { CycleResult, SettleLog, SimulationOptions, WarmStart } from './simulator';

interface Exports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  out_ptr(): number;
  out_len(): number;
  sim_new(cfg: number, cfgLen: number, opt: number, optLen: number): number;
  sim_free(h: number): void;
  sim_run(h: number): number;
  sim_run_begin(h: number): number;
  sim_run_advance(h: number, cycles: number): number;
  sim_run_finish(h: number): number;
  sim_step(h: number, trace: number): number;
  sim_snapshot(h: number): number;
  sim_set_operating(h: number, rpm: number, pedal: number): number;
  sim_begin_transient(h: number): number;
  sim_set_fuel_cut(h: number, on: number): number;
  sim_set_intervention(h: number, retard: number, fuelScale: number): number;
  sim_step_size(h: number): number;
  sim_state_len(h: number): number;
  sim_cycle_steps(h: number): number;
}

/** JavaScript's Math, for the build that matches the TypeScript simulator bit for bit. */
const mathImports = { math: { exp: Math.exp, log: Math.log, pow: Math.pow, sin: Math.sin, cos: Math.cos, cbrt: Math.cbrt } };

/** The log of the `run` going on, if its caller wants live progress (NaN = not on this engine). */
let liveLog: { log: SettleLog; onCycle: (log: SettleLog) => void } | null = null;
function hostCycle(imep: number, air: number, turboSpeed: number, wastegate: number, knockRetard: number): void {
  if (!liveLog) return;
  const { log, onCycle } = liveLog;
  log.imep.push(imep);
  log.air.push(air);
  if (!Number.isNaN(turboSpeed)) (log.turboSpeed ??= []).push(turboSpeed);
  if (!Number.isNaN(wastegate)) (log.wastegate ??= []).push(wastegate);
  if (!Number.isNaN(knockRetard)) (log.knockRetard ??= []).push(knockRetard);
  onCycle(log);
}
const imports = { ...mathImports, host: { cycle: hostCycle } };

/** The instance new simulators are built on; each one keeps its own for life. */
let wasm: Exports | null = null;

/**
 * Use this instance from now on. A call that ends in a trap (a Rust panic) leaves it with its stack and
 * its memory half used, and after some of them nothing runs on it: the next simulators get a new one.
 */
function use(module: WebAssembly.Module, instance: WebAssembly.Instance): void {
  const w: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(instance.exports)) {
    w[name] = typeof f !== 'function' ? f : (...args: number[]) => {
      try {
        return f(...args);
      } catch (e) {
        if (wasm === (w as unknown as Exports)) use(module, new WebAssembly.Instance(module, imports));
        throw e;
      }
    };
  }
  wasm = w as unknown as Exports;
}

/** Instantiate the module synchronously (Node, tests, workers that already hold the bytes). */
export function initWasmSync(module: WebAssembly.Module | BufferSource): void {
  const mod = module instanceof WebAssembly.Module ? module : new WebAssembly.Module(module);
  use(mod, new WebAssembly.Instance(mod, imports));
}

/** Fetch and instantiate the module (browser). */
export async function initWasm(url: string | URL): Promise<void> {
  const { module, instance } = await WebAssembly.instantiateStreaming(fetch(url), imports);
  use(module, instance);
}

export function wasmReady(): boolean {
  return wasm !== null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function api(): Exports {
  if (!wasm) throw new Error('engine-core wasm not loaded');
  return wasm;
}

function readOut(w: Exports): string {
  return decoder.decode(new Uint8Array(w.memory.buffer, w.out_ptr(), w.out_len()));
}

/** JSON has no Infinity/NaN: they go to Rust as strings (a warm start can hold them). */
function nonFinite(_key: string, v: unknown): unknown {
  return typeof v === 'number' && !Number.isFinite(v) ? String(v) : v;
}

/** JSON has no Infinity/NaN: Rust writes them as strings. */
function revive(_key: string, v: unknown): unknown {
  if (v === 'Infinity') return Infinity;
  if (v === '-Infinity') return -Infinity;
  if (v === 'NaN') return NaN;
  return v;
}

function check(w: Exports, code: number): void {
  if (code !== 0) throw new Error(code === -2 ? 'engine-core: simulator was freed' : `engine-core: ${readOut(w)}`);
}

function put(w: Exports, text: string): [number, number] {
  const bytes = encoder.encode(text);
  const ptr = w.alloc(bytes.length);
  new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}

/** Free a simulator; on an instance replaced after a trap it goes with the instance, which may not even be able to. */
function release(w: Exports, h: number): void {
  if (w === wasm) w.sim_free(h);
}
const registry = typeof FinalizationRegistry !== 'undefined' ? new FinalizationRegistry<{ w: Exports; h: number }>(({ w, h }) => release(w, h)) : null;

export class WasmEngineSimulator {
  private readonly w = api();
  private handle: number;
  private cut = false;
  private retard = 0;
  private scale = 1;
  private onCycle?: (log: SettleLog) => void;
  /** Cycle log of a run going a few cycles at a time (its live progress spans the calls). */
  private runLog: SettleLog | null = null;

  constructor(config: EngineConfig, options: SimulationOptions = {}) {
    const w = this.w;
    this.onCycle = options.onCycle;
    const [cp, cl] = put(w, JSON.stringify(config, nonFinite));
    const [op, ol] = put(w, JSON.stringify(options, nonFinite));
    const h = w.sim_new(cp, cl, op, ol);
    w.dealloc(cp, cl);
    w.dealloc(op, ol);
    if (h < 0) throw new Error(`engine-core: ${readOut(w)}`);
    this.handle = h;
    registry?.register(this, { w, h }, this);
  }

  /** Crank-angle step in use, deg. */
  get h(): number {
    return this.w.sim_step_size(this.handle);
  }

  /** Accepted steps in the last cycle (adaptive step); the fraction ×1e4 = rejected ones. */
  get cycleSteps(): number {
    return this.w.sim_cycle_steps(this.handle);
  }

  get stateLength(): number {
    return this.w.sim_state_len(this.handle);
  }

  get fuelCut(): boolean {
    return this.cut;
  }

  set fuelCut(on: boolean) {
    this.cut = on;
    check(this.w, this.w.sim_set_fuel_cut(this.handle, on ? 1 : 0));
  }

  get sparkRetard(): number {
    return this.retard;
  }

  set sparkRetard(deg: number) {
    this.retard = deg;
    check(this.w, this.w.sim_set_intervention(this.handle, this.retard, this.scale));
  }

  get fuelScale(): number {
    return this.scale;
  }

  set fuelScale(k: number) {
    this.scale = k;
    check(this.w, this.w.sim_set_intervention(this.handle, this.retard, this.scale));
  }

  beginTransient(): void {
    check(this.w, this.w.sim_begin_transient(this.handle));
  }

  setOperating(rpm: number, pedal: number): void {
    check(this.w, this.w.sim_set_operating(this.handle, rpm, pedal));
  }

  run(): CycleResult {
    const w = this.w;
    liveLog = this.onCycle ? { log: { imep: [], air: [] }, onCycle: this.onCycle } : null;
    try {
      check(w, w.sim_run(this.handle));
    } finally {
      liveLog = null;
    }
    return JSON.parse(readOut(w), revive) as CycleResult;
  }

  beginRun(): void {
    const w = this.w;
    check(w, w.sim_run_begin(this.handle));
    this.runLog = { imep: [], air: [] };
  }

  advanceRun(cycles: number): boolean {
    const w = this.w;
    liveLog = this.onCycle ? { log: this.runLog!, onCycle: this.onCycle } : { log: this.runLog!, onCycle: () => {} };
    let code: number;
    try {
      code = w.sim_run_advance(this.handle, Math.min(cycles, 0xffffffff));
    } finally {
      liveLog = null;
    }
    if (code < 0) check(w, code);
    return code === 1;
  }

  get runCycles(): number {
    return this.runLog?.imep.length ?? 0;
  }

  finishRun(): CycleResult {
    const w = this.w;
    this.runLog = null;
    check(w, w.sim_run_finish(this.handle));
    return JSON.parse(readOut(w), revive) as CycleResult;
  }

  step(trace = false): CycleResult {
    const w = this.w;
    check(w, w.sim_step(this.handle, trace ? 1 : 0));
    return JSON.parse(readOut(w), revive) as CycleResult;
  }

  stateSnapshot(): WarmStart {
    const w = this.w;
    check(w, w.sim_snapshot(this.handle));
    return JSON.parse(readOut(w), revive) as WarmStart;
  }

  /** Release the Rust side now instead of waiting for the garbage collector. */
  free(): void {
    if (this.handle < 0) return;
    registry?.unregister(this);
    release(this.w, this.handle);
    this.handle = -1;
  }
}
