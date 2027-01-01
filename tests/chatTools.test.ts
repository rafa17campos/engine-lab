import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { live } from '../src/ui/chat/live';
import { type ChatContext, runTool } from '../src/ui/chat/tools';
import i18n from '../src/ui/i18n';
import type { UiState } from '../src/ui/params';

/** The chat's tools on a screen that, like React, only draws a change after the reply's step has ended. */
function screen(id: string) {
  const first: UiState = { presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } };
  const s = { ui: first, pending: [] as UiState[], draw() { for (const x of s.pending.splice(0)) s.ui = x; engine.shown(s.ui); } };
  const engine = live(first, (next) => s.pending.push(next));
  const none = () => { throw new Error('no tool here simulates'); };
  const ctx: ChatContext = { ui: engine.get, setUi: engine.edit, evaluate: none, point: none, t: i18n.t, designs: new Map() };
  const call = async (name: string, input: Record<string, unknown> = {}) => JSON.parse(await runTool(name, input, ctx));
  return { s, call };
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

  it('what the user changes meanwhile counts, and a late drawing does not undo', async () => {
    const { s, call } = screen('mazda_skyactiv_20');
    await call('set_parameters', { changes: [{ key: 'compressionRatio', value: 9 }] });
    s.draw();
    s.draw();
    s.ui = { ...s.ui, extras: { ...s.ui.extras, altitude: 2000 } };
    s.draw();
    expect(await call('get_engine')).toMatchObject({ compression_ratio: 9, altitude_m: 2000 });
  });
});
