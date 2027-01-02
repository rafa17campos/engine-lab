import { act, createElement } from 'react';
import { vi } from 'vitest';
import type { EngineConfig } from '../src/core/config';
import type { CycleResult } from '../src/core/simulator';
import { madeUp } from './madeUp';
import { screen } from './screen';

/** What the app asks a worker to compute, and the way to answer it. */
export interface Job { kind: string; config: EngineConfig; rpm?: number; throttle?: number; rpms?: number[]; [k: string]: unknown; answer: (m: object) => Promise<void>; cancelled: boolean }

/**
 * The whole app on a page, with workers that run no engine: each point gets
 * made-up figures (`point`), and the rest of the jobs wait in `jobs` for the test to answer them.
 */
export async function appScreen(mode = 'complete', point: (e: EngineConfig) => CycleResult = madeUp) {
  const jobs: Job[] = [];
  class FakeWorker extends EventTarget {
    onmessage: ((ev: { data: object }) => void) | null = null;
    private gone = false;
    postMessage(m: { id: number; kind: string; config: EngineConfig; rpm?: number }) {
      const send = (x: object) => { if (!this.gone) this.onmessage?.({ data: { id: m.id, ...x } }); };
      const worker = this;
      if (m.kind === 'point') queueMicrotask(() => act(() => send({ kind: 'point', result: point(m.config), state: {}, ladder: [] })));
      else jobs.push({ ...m, answer: (x) => act(async () => send(x)), get cancelled() { return worker.gone; } });
    }
    terminate() { this.gone = true; }
  }
  const nothing = () => {};
  const pen: unknown = new Proxy(nothing, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : pen), set: () => true, apply: () => pen });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }));
  vi.stubGlobal('scrollTo', nothing);
  Element.prototype.scrollIntoView = nothing;
  HTMLCanvasElement.prototype.getContext = (() => pen) as never;
  localStorage.setItem('engine-lab-mode', mode);
  const { App } = await import('../src/ui/App');
  const page = await screen(createElement(App));
  // Changes wait a moment for the next one before they are computed.
  const computed = () => act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  await computed();
  const tab = (id: string) => page.click(document.getElementById(`tab-${id}`)!);
  const field = (label: string) => page.all<HTMLLabelElement>('label').find((l) => l.textContent?.includes(label))!.querySelector('input,select') as HTMLInputElement & HTMLSelectElement;
  /** The engine as the app saves it. */
  const engine = () => JSON.parse(localStorage.getItem('engine-sim.state.v1')!);
  return { ...page, jobs, computed, tab, field, engine, preset: (id: string) => page.type(page.all<HTMLSelectElement>('label.preset select')[0], id) };
}
