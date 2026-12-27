import { describe, expect, it } from 'vitest';
import type { EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import type { CycleResult } from '../src/core/simulator';
import i18n from '../src/ui/i18n';
import { originalEngine } from '../src/ui/originalEngine';
import { effectiveConfig } from '../src/ui/params';
import { controlRange, SIMPLE_ENGINES } from '../src/ui/simple/engines';
import { experimentAfter, EXPERIMENTS } from '../src/ui/simple/experiments';
import { explain } from '../src/ui/simple/explain';
import { EMPTY, experimentStatus, isOwn, SimpleState, track } from '../src/ui/simple/simpleState';
import { startsSimple } from '../src/ui/simple/useSimpleMode';

const engine = (id: string, change?: (e: EngineConfig) => void) => { const s = originalEngine(id); change?.(s.config); return s; };

describe('which mode opens', () => {
  it('is the simple one only for someone with no engine saved, until one is chosen', () => {
    expect(startsSimple(null, false)).toBe(true);
    expect(startsSimple(null, true)).toBe(false);
    expect(startsSimple('simple', true)).toBe(true);
    expect(startsSimple('complete', false)).toBe(false);
  });
});

describe('the cards and their experiments', () => {
  it('are of engines that exist, with four to six experiments each', () => {
    expect(Object.keys(EXPERIMENTS).sort()).toEqual(SIMPLE_ENGINES.map((e) => e.id).sort());
    for (const { id } of SIMPLE_ENGINES) {
      expect(PRESETS[id], id).toBeDefined();
      expect(EXPERIMENTS[id].length).toBeGreaterThanOrEqual(4);
      expect(EXPERIMENTS[id].length).toBeLessThanOrEqual(6);
    }
  });

  it('have their texts in both languages', () => {
    const keys = SIMPLE_ENGINES.flatMap(({ id }) => [
      ...['name', 'what', 'why'].map((k) => `simple.cards.${id}.${k}`),
      ...EXPERIMENTS[id].flatMap((x) => ['title', 'change', 'result'].map((k) => `simple.experiments.items.${x.text ?? x.id}.${k}`)),
    ]);
    for (const lng of ['en', 'es']) for (const k of keys) expect(i18n.exists(k, { lng }), `${lng} ${k}`).toBe(true);
  });

  it('run within reach of the two controls', () => {
    for (const { id } of SIMPLE_ENGINES) {
      const { rpm, pedal } = controlRange(originalEngine(id));
      for (const x of EXPERIMENTS[id]) for (const p of [x.at, x.to ?? x.at]) {
        expect(p.rpm, `${id} ${x.id}`).toBeGreaterThanOrEqual(rpm[0]);
        expect(p.rpm, `${id} ${x.id}`).toBeLessThanOrEqual(rpm[1]);
        expect(p.throttle, `${id} ${x.id}`).toBeGreaterThanOrEqual(pedal[0]);
      }
    }
  });

  it('change the engine, or where it runs', () => {
    for (const { id } of SIMPLE_ENGINES) for (const x of EXPERIMENTS[id]) {
      const s = originalEngine(id);
      s.config.operating = { ...x.at };
      expect(JSON.stringify(experimentAfter(id, x)), `${id} ${x.id}`).not.toBe(JSON.stringify(s));
    }
  });
});

describe('what the simple mode remembers', () => {
  const edited = engine('yamaha_sr500', (e) => { e.cylinders.bore = 0.095; });

  it('keeps an engine of the visitor when a card is picked, and brings it back', () => {
    const opened = track(EMPTY, edited);
    expect(opened).toMatchObject({ open: 0, own: [edited] });
    const card = track(opened, engine('vw_15etsi'));
    expect(card).toMatchObject({ open: null, own: [edited] });
    expect(track(card, card.own[0])).toMatchObject({ open: 0, own: [edited] });
  });

  it('counts a preset without a card as one of theirs, and a card at another point as the card', () => {
    expect(isOwn(engine('toyota_1kr'), null)).toBe(true);
    expect(isOwn(engine('vw_15etsi', (e) => { e.operating = { rpm: 1500, throttle: 0.2 }; }), null)).toBe(false);
  });

  it('replaces the one that was open when it comes back changed, and adds a different one', () => {
    const opened = track(EMPTY, edited);
    const again = engine('yamaha_sr500', (e) => { e.cylinders.bore = 0.097; });
    expect(track(opened, again).own).toEqual([again]);
    const other = engine('toyota_1kr');
    expect(track(opened, other).own).toEqual([other, edited]);
    // One seen before is found again, not repeated.
    expect(track(track(opened, other), edited)).toMatchObject({ open: 1, own: [other, edited] });
  });

  it('knows an experiment by its change, not as an engine of the visitor', () => {
    const x = EXPERIMENTS.vw_15etsi.find((e) => e.id === 'noTurbo')!;
    const applied: SimpleState['applied'] = { id: x.id, from: { rpm: 2000, throttle: 0.5 } };
    const after = experimentAfter('vw_15etsi', x);
    expect(experimentStatus(after, applied)).toBe('here');
    expect(isOwn(after, applied)).toBe(false);
    after.config.operating = { rpm: 3000, throttle: 1 };
    expect(experimentStatus(after, applied)).toBe('moved');
    // Touched in the complete mode, it is theirs; and the experiment is over.
    after.config.cylinders.compressionRatio += 1;
    expect(experimentStatus(after, applied)).toBeNull();
    expect(track({ ...EMPTY, applied }, after)).toEqual({ own: [after], open: 0, applied: null });
  });

  it('gives an experiment that only moves the engine up once it is moved again', () => {
    const x = EXPERIMENTS.mazda_skyactiv_20.find((e) => e.id === 'rev')!;
    const applied = { id: x.id, from: { rpm: 3000, throttle: 1 } };
    const s = experimentAfter('mazda_skyactiv_20', x);
    expect(experimentStatus(s, applied)).toBe('here');
    s.config.operating.rpm = 4000;
    expect(experimentStatus(s, applied)).toBeNull();
    expect(track({ ...EMPTY, applied }, s).applied).toBeNull();
  });
});

describe('explain', () => {
  /** A made-up point: only what the sentences look at. */
  const point = (o: { throttle?: number; rpm?: number; torque?: number; inside?: number; eff?: number; boost?: number; target?: number; lambda?: number; phi?: number; retard?: number; knock?: boolean; friction?: number; residual?: number }, diesel = false) => ({
    throttle: o.throttle ?? 1, rpm: o.rpm ?? 3000, torque: o.torque ?? 100, bmep: 8e5, imepNet: 9e5, power: 30000, pMax: 60e5, meanPistonSpeed: 10,
    brakeEfficiency: o.eff ?? 0.33, meanIntakePressure: (o.inside ?? 1) * 101325, meanExhaustTemperature: 900, burnedAtExhaustOpen: 0.99,
    residualFraction: o.residual ?? 0.08, egrRate: 0, volumetricEfficiency: 0.9, converged: true, cycles: 10,
    knock: { occurs: o.knock ?? false, integral: 0.5 }, emissions: { lambda: o.lambda ?? 1 },
    ecu: { phi: o.phi ?? 1, knockRetard: o.retard ?? 0 },
    energy: { fuel: 1000, friction: o.friction ?? 60, pumping: 10 },
    turbo: o.target === undefined ? undefined : { boost: o.boost ?? o.target, target: o.target, tipSpeed: 100, speed: 1e5, compressorEfficiency: 0.7, compressorOutletT: 350, chokeShare: 0 },
    diesel: diesel ? { trappedLambda: o.lambda ?? 1, ignitionAngle: 0, maxPressureRise: 5 } : undefined,
  }) as unknown as CycleResult;
  const ids = (id: string, r: CycleResult) => explain(effectiveConfig(originalEngine(id)), r).map((s) => s.id);

  it('tells how open the throttle is by what gets past it', () => {
    expect(ids('mazda_skyactiv_20', point({ throttle: 0.2, inside: 0.5 }))[0]).toBe('choked');
    expect(ids('mazda_skyactiv_20', point({ throttle: 0.4, inside: 0.9 }))[0]).toBe('partly');
    expect(ids('mazda_skyactiv_20', point({ throttle: 0.6, inside: 0.99 }))[0]).toBe('nearlyAll');
    expect(ids('mazda_skyactiv_20', point({}))[0]).toBe('wideOpen');
  });

  it('tells a turbo that blows from one asked to, and from one at rest', () => {
    expect(ids('vw_15etsi', point({ target: 1e5 }))[0]).toBe('turbo');
    expect(ids('vw_15etsi', point({ target: 1e5, boost: 0.3e5 }))[0]).toBe('turboShort');
    expect(ids('vw_15etsi', point({ target: 1e5, boost: 0.04e5 }))[0]).toBe('turboNone');
    expect(ids('vw_15etsi', point({ throttle: 0.45, target: 0 }))[0]).toBe('turboWaiting');
  });

  it('never gives a diesel a throttle or a spark', () => {
    for (const throttle of [0, 0.1, 0.5, 1]) for (const lambda of [1.3, 2, 6]) for (const torque of [-10, 5, 300]) for (const target of [0, 0.5e5, 1.2e5]) {
      const said = ids('psa_dw10cted4', point({ throttle, lambda, torque, target, phi: 1 / 1.3, eff: torque > 100 ? 0.38 : 0.05, inside: 0.9 }, true));
      expect(said.length).toBeLessThanOrEqual(3);
      for (const id of said) expect(['brakingDiesel', 'dieselLean', 'dieselLimit', 'turboDiesel', 'turboShort', 'turboNone', 'friction', 'pace', 'limiter']).toContain(id);
    }
  });

  it('says the diesel gets all the fuel its air can burn only with the pedal down', () => {
    const at = (throttle: number) => ids('psa_dw10cted4', point({ throttle, lambda: 1.3, target: 1e5, phi: 1 / 1.3 }, true))[0];
    expect(at(0.5)).toBe('dieselLean');
    expect(at(1)).toBe('dieselLimit');
  });

  it('says one thing of what stands out: knock, the limit, the spark held back', () => {
    expect(ids('vw_15etsi', point({ target: 1e5, knock: true }))[1]).toBe('knock');
    expect(ids('vw_15etsi', point({ target: 1e5, retard: 19 }))[1]).toBe('knockHeld');
    expect(ids('vw_15etsi', point({ target: 1e5, retard: 19, rpm: originalEngine('vw_15etsi').config.ecu!.revLimit }))[1]).toBe('limiter');
    expect(ids('mazda_skyactiv_20', point({ friction: 200 }))[1]).toBe('friction');
  });

  it('does not call it broken when there is too little pedal, but does when it could not run', () => {
    expect(ids('mazda_skyactiv_20', point({ throttle: 0, torque: -20, eff: -0.5, inside: 0.3, residual: 0.5 }))[0]).toBe('braking');
    expect(ids('mazda_skyactiv_20', point({ throttle: 0.02, torque: 3, residual: 0.5 }))).toEqual(['rough']);
    const e = effectiveConfig(engine('mazda_skyactiv_20', (c) => { c.fuel.equivalenceRatio = 0.5; }));
    if (e.ecu) e.ecu.enabled = false;
    expect(explain(e, point({}))).toEqual([{ id: 'broken' }]);
  });

  it('has a text for everything it says, in both languages', () => {
    const all = ['broken', 'rough', 'braking', 'brakingDiesel', 'barely', 'choked', 'partly', 'nearlyAll', 'wideOpen', 'turboWaiting', 'turbo', 'turboDiesel', 'turboShort', 'turboNone', 'dieselLean', 'dieselLimit', 'knock', 'knockHeld', 'limiter', 'friction', 'pace'];
    for (const lng of ['en', 'es']) for (const id of all) expect(i18n.exists(`simple.now.${id}`, { lng }), `${lng} ${id}`).toBe(true);
  });
});
