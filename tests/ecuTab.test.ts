import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { inMapRange } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import type { CycleResult } from '../src/core/simulator';
import { EcuTab } from '../src/ui/ecuTab';
import { moveSelection } from '../src/ui/mapEdit';
import '../src/ui/i18n';

// The calibration box asks the browser for the precision chosen: none here.
vi.mock('../src/ui/calibrateBox', () => ({ CalibrationBox: () => null }));

// Drawn from a made-up result: no engine runs.
const result = { rpm: 3000, turbo: undefined } as unknown as CycleResult;
const none = { run: null, busy: false } as unknown as Parameters<typeof EcuTab>[0]['calibration'];

describe('the ECU tab', () => {
  it('shows the maps of the engine as set now, not those of the one computed last', () => {
    const computed = cloneConfig(PRESETS.mazda_skyactiv_20), config = cloneConfig(computed);
    config.ecu!.revLimit = 6123;
    const html = renderToStaticMarkup(createElement(EcuTab, {
      config, computed, result, calibration: none, onChange: () => {}, onEnable: () => {},
      ui: { presetId: 'mazda_skyactiv_20', config, extras: { frictionScale: 1, altitude: 0 } },
    }));
    expect(html).toContain('value="6123"');
  });
});

describe('selecting cells with the arrow keys', () => {
  const at = { i: 2, j: 1 }, cell = (i: number, j: number) => ({ i0: i, j0: j, i1: i, j1: j });
  const move = (sel: Parameters<typeof moveSelection>[0], key: string, extend = false) => moveSelection(sel, key, extend, at, 5, 3);

  it('starts where the engine is, moves a cell, up towards more load, and stays in the map', () => {
    expect(move(null, 'ArrowLeft')).toEqual(cell(2, 1));
    expect(move(cell(2, 1), 'ArrowLeft')).toEqual(cell(1, 1));
    expect(move(cell(2, 1), 'ArrowUp')).toEqual(cell(2, 2));
    expect(move(cell(2, 2), 'ArrowUp')).toEqual(cell(2, 2));
    expect(move(cell(0, 0), 'ArrowDown')).toEqual(cell(0, 0));
    expect(move(cell(4, 0), 'ArrowRight')).toEqual(cell(4, 0));
  });

  it('with shift it grows, and without it goes on from its end', () => {
    const grown = move(move(cell(2, 1), 'ArrowRight', true)!, 'ArrowUp', true)!;
    expect(grown).toEqual({ i0: 2, j0: 1, i1: 3, j1: 2 });
    expect(move(grown, 'ArrowRight')).toEqual(cell(4, 2));
  });

  it('leaves every other key alone', () => {
    for (const key of ['Enter', 'a', 'toString']) expect(move(cell(2, 1), key)).toBeUndefined();
  });
});

it('a map cell takes the nearest value that makes sense in it', () => {
  expect([inMapRange('spark', 999), inMapRange('lambda', 0), inMapRange('egr', 0.3), inMapRange('boost', -1)]).toEqual([60, 0.6, 0.3, 0]);
});
