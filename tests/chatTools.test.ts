import { describe, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { mapKey } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import type { CycleResult } from '../src/core/simulator';
import { live } from '../src/ui/chat/live';
import { CHANGES_ENGINE, type ChatContext, runTool, TOOLS } from '../src/ui/chat/tools';
import i18n from '../src/ui/i18n';
import type { UiState } from '../src/ui/params';

vi.mock('../src/ui/calibrationCache', async (original) => ({ ...(await original<object>()), loadCalibration: async () => ({ boosts: [], cells: [], ecu: {} }) }));

/** The chat's tools on a screen that, like React, only draws a change after the reply's step has ended. */
function screen(id: string) {
  const first: UiState = { presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } };
  const s = { ui: first, pending: [] as UiState[], draw() { for (const x of s.pending.splice(0)) s.ui = x; s.again(); },
    /** Drawn for something else: with the engine as it was drawn last, whatever has been changed since. */
    again() { engine.shown(s.ui); } };
  const engine = live(first, (next) => s.pending.push(next));
  // Nothing here simulates: what a tool would wait for comes, empty, with `arrive`.
  let arrive = () => {};
  const wait = <T,>(nothing: T) => () => new Promise<T>((r) => { arrive = () => r(nothing); });
  const point = { rpm: 2000, result: {} as CycleResult };
  const ctx: ChatContext = { ui: engine.get, setUi: engine.edit, place: engine.place, evaluate: wait([[point]]), point: wait(point.result), t: i18n.t, designs: new Map([['d', { config: PRESETS[id], template: id }]]) };
  const call = async (name: string, input: Record<string, unknown> = {}) => JSON.parse(await runTool(name, input, ctx));
  return { s, call, arrive: () => arrive() };
}

describe('the chat’s tools within one reply', () => {
  it('say what they changed, and the next one reads it', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    const set = await call('set_parameters', { changes: [{ key: 'compressionRatio', value: 9 }, { key: 'nonsense', value: 1 }] });
    expect(JSON.stringify(set)).toContain('compressionRatio');
    expect(JSON.stringify(set)).toContain('unknown parameter nonsense');
    expect((await call('get_engine')).compression_ratio).toBe(9);
    expect(await call('set_ecu', { rev_limit_rpm: 6100 })).toMatchObject({ enabled: true, rev_limit_rpm: 6100 });
    expect(s.pending).toHaveLength(2);
    s.draw();
    expect([s.ui.config.cylinders.compressionRatio, s.ui.config.ecu!.revLimit]).toEqual([9, 6100]);
  });

  it('two changes to one map add up', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    const before = s.ui.config.ecu!.spark!.z[3][3];
    for (let i = 0; i < 2; i++) await call('set_ecu_map', { map: 'spark', add: -1 });
    s.draw();
    expect(s.ui.config.ecu!.spark!.z[3][3]).toBeCloseTo(before - 2, 9);
  });

  it('drawn again before a change is, the screen does not undo it', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call('set_parameters', { changes: [{ key: 'compressionRatio', value: 9 }] });
    s.again();
    expect((await call('get_engine')).compression_ratio).toBe(9);
    await call('set_ecu', { rev_limit_rpm: 6100 });
    s.draw();
    expect([s.ui.config.cylinders.compressionRatio, s.ui.config.ecu!.revLimit]).toEqual([9, 6100]);
  });

  it('what the user changes meanwhile counts', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call('set_parameters', { changes: [{ key: 'compressionRatio', value: 9 }] });
    s.draw();
    s.ui = { ...s.ui, extras: { ...s.ui.extras, altitude: 2000 } };
    s.draw();
    expect(await call('get_engine')).toMatchObject({ compression_ratio: 9, altitude_m: 2000 });
  });

  it('say how each setting ends up, not how it was asked for', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    const set = await call('set_parameters', { changes: [{ key: 'compressionRatio', value: 99 }, { key: 'bore', value: 60 }, { key: 'bore', value: 70 }] });
    s.draw();
    expect(set.applied).toEqual([{ key: 'compressionRatio', value: s.ui.config.cylinders.compressionRatio }, { key: 'bore', value: 70 }]);
  });
});

it.each([
  [[['turbo', 'yes'], ['turbo', 'no']]],
  [[['turbo', 'yes'], ['bore', 90], ['turbo', 'no'], ['bore', 83.5]]],
])('settings changed and put back leave the engine as it came, as from the controls of the page: %j', async (changes) => {
  const { s, call } = screen('mazda_skyactiv_20');
  for (const [key, value] of changes) { await call('set_parameters', { changes: [{ key, value }] }); s.draw(); }
  expect(mapKey(s.ui.config)).toBe(mapKey(PRESETS.mazda_skyactiv_20));
});

describe('a tool that waits', () => {
  const late = { simulate: { rpm: 2000, throttle: 1 }, diagnose: {}, find_fixes: {}, get_ecu: {} };
  it.each(Object.entries(late))('%s does not answer for an engine that is no longer there', async (name, input) => {
    const { s, call, arrive } = screen('mazda_skyactiv_20');
    const answer = call(name, input);
    s.ui = { ...s.ui, config: cloneConfig(PRESETS.yamaha_sr500), presetId: 'yamaha_sr500' };
    s.draw();
    arrive();
    expect((await answer).error).toContain('changed the engine');
  });

  it('a change of the point being looked at is no other engine', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    const answer = call('get_ecu');
    s.ui = { ...s.ui, config: { ...s.ui.config, operating: { rpm: 4321, throttle: 0.3 } } };
    s.draw();
    expect((await answer).enabled).toBe(true);
  });
});

describe('an engine the user changes between two steps of a reply', () => {
  const swap = (s: ReturnType<typeof screen>['s']) => { s.draw(); s.ui = { ...s.ui, config: cloneConfig(PRESETS.yamaha_sr500), presetId: 'yamaha_sr500' }; s.draw(); };
  const lower = ['set_parameters', { changes: [{ key: 'compressionRatio', value: 7 }] }] as const;

  it.each([['what the model read', 'get_engine', {}], ['its own change', ...lower]] as const)('after %s: the next change is not made on it, once', async (_, name, input) => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call(name, input);
    swap(s);
    expect((await call(...lower)).error).toContain('changed the engine');
    expect(s.pending).toEqual([]);
    expect((await call(...lower)).applied).toEqual([{ key: 'compressionRatio', value: 7 }]);
  });

  it('nor is a design put in its place', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call('get_engine');
    swap(s);
    expect((await call('use_design', { design_id: 'd' })).error).toContain('changed the engine');
    expect(s.pending).toEqual([]);
  });

  it('looked at again, it can be changed', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call('get_engine');
    swap(s);
    await call('get_engine');
    expect((await call(...lower)).applied).toBeDefined();
  });

  it('a call with an error tells the model nothing of it', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call('get_engine');
    swap(s);
    await call('simulate', { rpm: 1, throttle: 1 });
    expect((await call(...lower)).error).toContain('changed the engine');
  });

  it('at another point it is the same one', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call('get_engine');
    s.ui = { ...s.ui, config: { ...s.ui.config, operating: { rpm: 4321, throttle: 0.3 } } };
    s.draw();
    expect((await call(...lower)).applied).toBeDefined();
  });
});

it('the tools that change the engine are the ones that say so', async () => {
  const input: Record<string, Record<string, unknown>> = {
    set_parameters: { changes: [{ key: 'compressionRatio', value: 9 }] }, set_ecu: { rev_limit_rpm: 6100 }, set_ecu_map: { map: 'spark', add: -1 },
    apply_calibration: { goal: 'power' }, apply_fixes: { remedies: ['compression'] }, use_design: { design_id: 'd' },
  };
  const changed: string[] = [];
  for (const { name } of TOOLS) {
    if (['simulate', 'diagnose', 'find_fixes', 'design_engine'].includes(name)) continue;
    const { s, call } = screen('mazda_skyactiv_20');
    await call(name, input[name]);
    if (s.pending.length) changed.push(name);
  }
  expect(changed.sort()).toEqual([...CHANGES_ENGINE].sort());
});
