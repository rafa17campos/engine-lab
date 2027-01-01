import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { cloneConfig, type EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { assess } from '../src/core/repair';
import { RepairBox } from '../src/ui/repairBox';
import '../src/ui/i18n';

// Drawn from a made-up search: no engine runs.
it('the changes found for an engine cannot be applied to another', () => {
  const searched = cloneConfig(PRESETS.vw_14tsi), state = assess(searched, []);
  const step = { remedy: 'lowerCompression', values: { from: 10, to: 9 }, targets: [], tried: [], before: state, after: state };
  const repair = { run: { config: searched, steps: [step], final: state }, busy: false, start() {}, cancel() {}, discard() {} } as unknown as Parameters<typeof RepairBox>[0]['repair'];
  const html = (config: EngineConfig) => renderToStaticMarkup(createElement(RepairBox, { repair, config, onStart: () => {}, onApply: () => {} }));
  const applies = (x: string) => /<button class="primary"( disabled="")?>Apply/.exec(x)![1] === undefined;

  const atAnotherPoint = cloneConfig(searched), other = cloneConfig(searched);
  atAnotherPoint.operating = { rpm: 4321, throttle: 0.3 };
  other.turbo!.boost *= 1.2;
  expect(applies(html(atAnotherPoint))).toBe(true);
  expect(applies(html(other))).toBe(false);
  expect(html(other)).toContain('The engine has changed since this search');
});
