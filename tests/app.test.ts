// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { appScreen } from './appScreen';

// The whole app, with workers that run no engine (`appScreen`).
beforeEach(() => localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

type App = Awaited<ReturnType<typeof appScreen>>;
const last = (app: App, kind: string) => app.jobs.filter((j) => j.kind === kind).at(-1)!;
const PETROL = 'mazda_skyactiv_20';

describe('a number still being typed counts for what the button starts', () => {
  it('the rev limit, for the calibration', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('ecu');
    await app.typeIn(app.field('Rev limit'), '5432');
    await app.click(app.button('Calibrate'));
    expect(app.jobs.at(-1)!.config.ecu!.revLimit).toBe(5432);
  });

  it('the power, for the design', async () => {
    const app = await appScreen();
    await app.click(app.button(/^✎/));
    await app.typeIn(app.field('Power wanted'), '300');
    await app.click(app.button('Design'));
    expect(app.field('Power wanted').value).toBe('300');
    expect(app.jobs.at(-1)!.config.cylinders.count).toBeGreaterThan(4);
  });

  it('the speed the drive test starts at, from the least it can be', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('drive');
    await app.typeIn(app.field('Starting at'), '5');
    await app.click(app.button('Compute the test'));
    expect(app.field('Starting at').value).toBe('800');
    expect(last(app, 'drive').spec).toMatchObject({ startRpm: 800 });
  });

  it('a setting of the engine, for the drive test', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('drive');
    const bore = app.all('.control').find((c) => c.textContent!.startsWith('Bore'))!;
    await app.click(bore.querySelector<HTMLElement>('button.value')!);
    await app.typeIn(bore.querySelector<HTMLInputElement>('.value-edit')!, '80');
    await app.click(app.button('Compute the test'));
    expect(last(app, 'drive').config.cylinders.bore).toBeCloseTo(0.08, 9);
  });
});
