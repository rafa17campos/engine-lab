// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { appScreen } from './appScreen';
import { madeUp } from './madeUp';

/** What is asked of the sound: a browser's, which this page has not. */
const heard = vi.hoisted(() => [] as string[]);
vi.mock('../src/ui/sound', async (original) => ({
  ...(await original<object>()),
  EngineSound: class { constructor() { return new Proxy(this, { get: (_, k) => () => { heard.push(String(k)); return null; } }); } },
}));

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

  /** The bore, typed and not yet finished. */
  const typeBore = async (app: App, mm: string) => {
    const bore = app.all('.control').find((c) => c.textContent!.startsWith('Bore'))!;
    await app.click(bore.querySelector<HTMLElement>('button.value')!);
    await app.typeIn(bore.querySelector<HTMLInputElement>('.value-edit')!, mm);
  };

  it.each([
    ['the drive test', 'drive', 'Compute the test'],
    ['the map to drive on', 'drive', 'Learn the engine'],
    ['the map of the routes', 'road', 'Learn the engine'],
    ['the dyno', 'dyno', 'Run dyno sweep'],
    ['the spark sweep', 'spark', 'Run spark sweep'],
    ['the turbo response', 'turbo', /^Floor the pedal/],
    ['the diagnosis', 'doctor', 'Diagnose at full pedal'],
  ] as const)('a setting of the engine, for %s', async (_, tab, button) => {
    const app = await appScreen();
    await app.preset(tab === 'turbo' ? 'vw_14tsi' : PETROL);
    await app.tab(tab);
    await app.settle();
    await typeBore(app, '80');
    await app.click(app.button(button));
    expect(app.jobs.length).toBeGreaterThan(0);
    for (const j of app.jobs) expect(j.config.cylinders.bore).toBeCloseTo(0.08, 9);
  });

  it('a setting of the engine, for the repair: it does not start from the diagnosis of the one before', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('doctor');
    await app.click(app.button('Diagnose at full pedal'));
    for (let i = 0; i < app.jobs.length; i++) await app.jobs[i].answer({ kind: 'diagPoint', rpm: app.jobs[i].rpm, result: { ...madeUp(app.jobs[i].config, app.jobs[i].rpm), pMax: 200e5 } });
    const diagnosed = app.jobs.length;
    await typeBore(app, '80');
    await app.click(app.button('Find fixes'));
    await app.settle();
    const asked = app.jobs.slice(diagnosed);
    expect(asked.length).toBeGreaterThan(0);
    // The engine itself first, which nobody has diagnosed, and not yet a change to it.
    const typed = cloneConfig(app.jobs[0].config);
    typed.cylinders.bore = asked[0].config.cylinders.bore;
    expect(typed.cylinders.bore).toBeCloseTo(0.08, 9);
    for (const j of asked) expect({ ...j.config, operating: null }).toEqual({ ...typed, operating: null });
  });
});

describe('another engine in the place of the one loaded', () => {
  /** Gives the searches and the chat the points they ask for, until they ask for no more. */
  const points = async (app: App) => {
    for (const given = new Set<unknown>(); ;) {
      const next = app.jobs.find((j) => j.kind === 'diagPoint' && !given.has(j) && !j.cancelled);
      if (!next) return;
      given.add(next);
      await next.answer({ kind: 'diagPoint', rpm: next.rpm, result: madeUp(next.config, next.rpm) });
      await app.settle();
    }
  };
  const bore = async (app: App) => { await open(app, PETROL, (c) => { c.cylinders.bore *= 1.02; }); };
  const change = (app: App) => app.type(app.all('.control').find((c) => c.textContent!.startsWith('Bore'))!.querySelector<HTMLInputElement>('input[type=range]')!, '85');

  // All but the first keep the preset, or can: that is no way to tell them from a change.
  const WAYS: Record<string, (app: App) => Promise<void>> = {
    'another preset': (app) => app.preset('honda_ra121e'),
    'the same preset, from a file': bore,
    'the original again': async (app) => { await change(app); await app.click(app.button('↺ Original engine')); },
    'the one of a guide': (app) => app.click(app.button(/^Too much compression/)),
    'a design': async (app) => {
      await app.click(app.button(/^✎/));
      await app.click(app.button('Design'));
      await app.settle();
      await points(app);
      await app.click(app.button('Use this engine'));
    },
    'a design of the chat': async (app) => {
      const calls = [['design_engine', { use: 'sport', power_kw: 110 }], ['use_design', { design_id: 'design-1' }]] as const;
      let step = 0;
      vi.stubGlobal('fetch', async (url: string) => {
        if (!url.endsWith('/chat/completions')) return Response.json({ data: [] });
        const call = calls[step++];
        return Response.json({ choices: [{ message: { role: 'assistant', content: call ? null : 'There it is.', tool_calls: call ? [{ id: call[0], type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] : undefined } }] });
      });
      for (const [k, v] of Object.entries({ provider: 'openrouter', 'key.openrouter': 'k', 'model.openrouter': 'x/y' })) localStorage.setItem(`engine-lab-chat.${k}`, v);
      await app.click(app.button(/^💬/));
      await vi.waitFor(() => { if (!app.all('.chat-input textarea').length) throw new Error('no chat yet'); });
      await app.type(app.all<HTMLTextAreaElement>('.chat-input textarea')[0], 'Design one');
      await app.click(app.button('Send'));
      await app.settle();
      await points(app);
      await app.settle();
      expect(app.text()).toContain('There it is.');
    },
    'a card of the simple mode': async (app) => {
      await change(app);
      await app.click(app.button(/Simple mode/));
      await app.click(app.all('.simple-card:not(.own)').find((x) => x.textContent!.includes('🚗'))!);
      await app.click(app.button(/Complete mode/));
    },
  };

  const start = async (before: (app: App) => Promise<void> = async () => {}) => {
    const app = await appScreen();
    await app.preset(PETROL);
    await before(app);
    await app.tab('road');
    await app.typeIn(app.field('Mass'), '1234');
    await app.key(app.field('Mass'), 'Enter');
    await app.tab('drive');
    await app.typeIn(app.field('Mass'), '4321');
    await app.click(app.button('Compute the test'));
    const job = last(app, 'drive');
    expect([job.cancelled, job.config.cylinders.bore, app.field('Mass').value]).toEqual([false, PRESETS[PETROL].cylinders.bore, '4321']);
    return { app, job };
  };

  it.each(Object.keys(WAYS))('%s: its drive test stops, and the vehicles stay while the preset does', async (way) => {
    const { app, job } = await start();
    await WAYS[way](app);
    expect(job.cancelled).toBe(true);
    const stays = app.engine().presetId === PETROL;
    await app.tab('drive');
    expect(app.field('Mass').value === '4321').toBe(stays);
    app.button('Compute the test');
    await app.tab('road');
    expect(app.field('Mass').value === '1234').toBe(stays);
  });

  it('one of the visitor\'s own, from its card: the drive test stops too', async () => {
    const { app, job } = await start(async (app) => {
      await bore(app);
      await app.click(app.button(/Simple mode/));
      await app.click(app.button(/Complete mode/));
      await app.click(app.button('↺ Original engine'));
    });
    await app.click(app.button(/Simple mode/));
    await app.click(app.all('.simple-card.own')[0]);
    await app.click(app.button(/Complete mode/));
    expect(app.engine().config.cylinders.bore).toBeCloseTo(PRESETS[PETROL].cylinders.bore * 1.02, 9);
    expect(job.cancelled).toBe(true);
  });

  it('the one pinned as the reference stays for the original, and not for another preset', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await change(app);
    await app.computed();
    await app.click(app.button('Use this engine as the reference'));
    await WAYS['the original again'](app);
    await app.computed();
    app.button('Back to the original engine');
    await WAYS['another preset'](app);
    await app.computed();
    expect(app.text()).not.toContain('Back to the original engine');
  });

  it('a change to the one loaded stops nothing', async () => {
    const { app, job } = await start();
    await change(app);
    expect(job.cancelled).toBe(false);
    expect(app.field('Mass').value).toBe('4321');
  });

  it('the full-pedal sweep before a test that changes gear stops too', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('drive');
    await app.type(app.field('Gearbox'), 'manual');
    await app.click(app.button('Compute the test'));
    const sweep = last(app, 'fullLoad');
    expect(sweep.cancelled).toBe(false);
    await bore(app);
    expect(sweep.cancelled).toBe(true);
  });

  it('and so does the sound of the test of the one before', async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('drive');
    await app.click(app.button('Compute the test'));
    const job = last(app, 'drive');
    const sample = { t: 0, dt: 0.1, rpm: 2000, pedal: 1, speed: 5, torque: 100, power: 2e4, gear: 1 };
    await job.answer({ kind: 'progress', cycles: [{ sample, sound: {} }, { sample: { ...sample, t: 0.1 }, sound: {} }] });
    await job.answer({ kind: 'drive' });
    await app.click(app.button(/Play at real speed/));
    expect(heard).toContain('playSequence');
    heard.length = 0;
    await bore(app);
    expect(heard).toContain('stopPull');
  });
});

describe('the spark a sweep found', () => {
  const swept = async () => {
    const app = await appScreen();
    await app.preset(PETROL);
    await app.tab('spark');
    await app.click(app.button('Run spark sweep'));
    const points = [10, 20, 30].map((advance) => ({ advance, result: madeUp(app.engine().config) }));
    await last(app, 'spark').answer({ kind: 'spark', points, mbt: 20 });
    return app;
  };
  const use = (app: App) => app.all('button').filter((b) => b.textContent!.startsWith('Use 20'));

  it('can be used on the engine swept, and again once it is', async () => {
    const app = await swept();
    await app.click(use(app)[0]);
    await app.computed();
    expect(use(app)).toHaveLength(1);
  });

  it('and not on another one', async () => {
    const app = await swept();
    await app.preset('honda_ra121e');
    await app.computed();
    expect(use(app)).toHaveLength(0);
    expect(app.text()).toContain('Parameters changed since this sweep');
    await app.preset(PETROL);
    await app.computed();
    expect(use(app)).toHaveLength(1);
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

  it('and so does one of the visitor\'s own, on its card', async () => {
    const config = cloneConfig(PRESETS[PETROL]);
    config.cylinders.bore *= 1.02;
    const own = { id: 1, rev: 1, engine: { presetId: PETROL, config, extras: { frictionScale: 1, altitude: 0 } }, stock: false, old: false };
    const damaged = structuredClone({ ...own, id: 2, rev: 2 });
    damaged.engine.config.ecu!.spark!.z[0] = [];
    localStorage.setItem('engine-lab-simple', JSON.stringify({ own: [own, damaged], open: null }));
    const app = await appScreen('simple');
    expect(app.all('.simple-card.own').map((x) => x.textContent!.includes('ECU maps were damaged'))).toEqual([false, true]);
    expect(app.all('.simple-card.own')[0].textContent).not.toContain('undefined');
  });

  it('and one from a file, until another is loaded', async () => {
    const app = await appScreen();
    await open(app, PETROL, (c) => { c.ecu!.spark!.z[0] = []; });
    expect(app.text()).toContain(LOST);
    await open(app, PETROL);
    expect(app.text()).not.toContain(LOST);
  });

  it('or until it goes back to the original', async () => {
    const app = await appScreen();
    await open(app, PETROL, (c) => { c.cylinders.bore *= 1.02; c.ecu!.spark!.z[0] = []; });
    expect(app.text()).toContain(LOST);
    await app.click(app.button('↺ Original engine'));
    expect(app.text()).not.toContain(LOST);
  });
});

describe('the list of what is wrong with the engine', () => {
  const list = async (lambda: number) => {
    const app = await appScreen('complete', (e) => { const r = madeUp(e); return { ...r, emissions: { ...r.emissions, lambda }, ecu: { ...r.ecu!, phi: 1 / lambda } }; });
    // A cell of full load: the catalyst has nothing to say of it.
    await open(app, PETROL, (c) => { c.ecu!.lambda!.z.at(-1)![0] = 1.5; });
    // The worst one is always in view; the rest, if there are more, behind a button.
    for (const more of app.all('.diag-slot > button')) await app.click(more);
    return app.all('.diag-text').map((x) => x.textContent!).filter((x) => x.includes('1.5'));
  };

  it('says of a mixture that only some cells of the ECU ask for that it is only in some', async () => {
    expect(await list(1)).toEqual([expect.stringMatching(/^In some cells of the ECU's maps\. ./)]);
  });

  it('and once, as what it is, where the engine runs on it', async () => {
    expect(await list(1.5)).toEqual([expect.not.stringContaining('In some cells')]);
  });
});
