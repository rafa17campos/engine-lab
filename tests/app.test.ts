// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { appScreen } from './appScreen';

// The whole app, with workers that run no engine (`appScreen`).
beforeEach(() => localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

type App = Awaited<ReturnType<typeof appScreen>>;
/** Opens a file with an engine of this preset, `change`d. */
async function open(app: App, presetId: string, change: (c: ReturnType<typeof cloneConfig>) => void = () => {}) {
  const config = cloneConfig(PRESETS[presetId]);
  change(config);
  const input = app.all<HTMLInputElement>('input[type=file]')[0];
  const body = JSON.stringify({ format: 'engine-sim.engine', version: 1, presetId, config, extras: { frictionScale: 1, altitude: 0 } });
  Object.defineProperty(input, 'files', { configurable: true, value: [{ text: async () => body }] });
  await app.fire(input, 'change');
  await app.computed();
}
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

describe('another engine in the place of the one loaded', () => {
  const start = async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('drive');
    await app.typeIn(app.field('Mass'), '4321');
    await app.click(app.button('Compute the test'));
    const job = last(app, 'drive');
    expect([job.cancelled, job.config.cylinders.bore, app.field('Mass').value]).toEqual([false, PRESETS[PETROL].cylinders.bore, '4321']);
    return { app, job };
  };

  it('of another preset: the drive test stops, and its vehicle is the one of the new engine', async () => {
    const { app, job } = await start();
    await app.preset('honda_ra121e');
    expect(job.cancelled).toBe(true);
    expect(app.field('Mass').value).not.toBe('4321');
    app.button('Compute the test');
  });

  it('of the same preset, from a file: the same', async () => {
    const { app, job } = await start();
    await open(app, PETROL, (c) => { c.cylinders.bore *= 1.02; });
    expect(app.engine().config.cylinders.bore).toBeCloseTo(PRESETS[PETROL].cylinders.bore * 1.02, 9);
    expect(job.cancelled).toBe(true);
    expect(app.field('Mass').value).not.toBe('4321');
    app.button('Compute the test');
  });

  it('a change to the one loaded stops nothing', async () => {
    const { app, job } = await start();
    await app.type(app.all<HTMLInputElement>('.controls input[type=range]')[0], '40');
    expect(job.cancelled).toBe(false);
    expect(app.field('Mass').value).toBe('4321');
  });
});

describe('a run that fails says why, on its own engine only', () => {
  const WHY = 'RuntimeError: unreachable';
  for (const [tab, run, kind] of [['dyno', 'Run dyno sweep', 'sweep'], ['spark', 'Run spark sweep', 'spark']]) {
    it(tab, async () => {
      const app = await appScreen();
      await app.preset(PETROL);
      await app.tab(tab);
      await app.click(app.button(run));
      await last(app, kind).answer({ kind: 'error', message: WHY });
      expect(app.all('[role=alert]').map((x) => x.textContent).join()).toContain(WHY);
      await app.preset('honda_ra121e');
      expect(app.text()).not.toContain(WHY);
      await app.preset(PETROL);
      expect(app.text()).toContain(WHY);
    });
  }

  it('the drive test, and the sweep before one that changes gear', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('drive');
    await app.click(app.button('Compute the test'));
    await last(app, 'drive').answer({ kind: 'error', message: WHY });
    expect(app.text()).toContain(WHY);
    app.button('Compute again');
    await app.type(app.field('Gearbox'), 'manual');
    await app.click(app.button('Compute again'));
    expect(app.text()).not.toContain(WHY);
    await last(app, 'fullLoad').answer({ kind: 'error', message: WHY });
    expect(app.text()).toContain(WHY);
    app.button('Compute again');
  });
});

describe('the guided experiment of the cams', () => {
  const start = async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.click(app.button(/^Mild cams vs racing cams/));
    const sweeps = app.jobs.filter((j) => j.kind === 'sweep');
    return { app, sweeps, end: async () => { for (const j of sweeps) await j.answer({ kind: 'done', results: [] }); } };
  };

  it('goes on to the racing cams once the mild ones are measured', async () => {
    const { app, sweeps, end } = await start();
    const mild = app.engine().config;
    await end();
    expect(app.engine().config.intakeValve.open).toBeGreaterThan(mild.intakeValve.open);
    expect(app.jobs.filter((j) => j.kind === 'sweep').length).toBeGreaterThan(sweeps.length);
  });

  it('leaves alone another engine loaded meanwhile', async () => {
    const { app, sweeps, end } = await start();
    await app.preset('honda_ra121e');
    const engine = app.engine();
    await end();
    expect(app.engine()).toEqual(engine);
    expect(app.jobs.filter((j) => j.kind === 'sweep')).toHaveLength(sweeps.length);
  });
});

describe('the cells of an ECU map', () => {
  it('the arrows move the one chosen, and it takes the nearest value that makes sense', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('ecu');
    const before = app.engine().config.ecu.spark.z as number[][];
    const map = app.all('.map-table')[0];
    for (const key of ['ArrowDown', ...Array(30).fill('ArrowDown'), ...Array(30).fill('ArrowLeft'), 'ArrowRight']) await app.key(map, key);
    await app.type(app.all<HTMLInputElement>('.map-editor input')[0], '999');
    await app.key(app.all('.map-editor input')[0], 'Enter');
    const after = app.engine().config.ecu.spark.z as number[][];
    expect(after).toEqual(before.map((row, j) => row.map((v, i) => (j === 0 && i === 1 ? 60 : v))));
  });
});

describe('an engine saved with damaged ECU maps', () => {
  const LOST = 'The ECU maps of this engine were damaged';
  const save = () => {
    const config = cloneConfig(PRESETS[PETROL]);
    config.cylinders.bore *= 1.02;
    config.ecu!.spark!.z[0] = [];
    localStorage.setItem('engine-sim.state.v1', JSON.stringify({ presetId: PETROL, config, extras: { frictionScale: 1, altitude: 0 } }));
  };

  for (const mode of ['complete', 'simple']) {
    it(`keeps the rest, and says so: ${mode} mode`, async () => {
      save();
      const app = await appScreen(mode);
      expect(app.text()).toContain(LOST);
      const { presetId, config } = app.engine();
      expect([presetId, config.cylinders.bore]).toEqual([PETROL, PRESETS[PETROL].cylinders.bore * 1.02]);
      expect(config.ecu.spark.z[0]).toHaveLength(config.ecu.spark.x.length);
      await app.click(app.button('Close'));
      expect(app.text()).not.toContain(LOST);
    });
  }

  it('and one from a file, until another is loaded', async () => {
    const app = await appScreen();
    await open(app, PETROL, (c) => { c.ecu!.spark!.z[0] = []; });
    expect(app.text()).toContain(LOST);
    await open(app, PETROL);
    expect(app.text()).not.toContain(LOST);
  });
});
