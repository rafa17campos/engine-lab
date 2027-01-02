import { describe, expect, it } from 'vitest';
import type { EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import type { CycleResult } from '../src/core/simulator';
import i18n from '../src/ui/i18n';
import { originalEngine } from '../src/ui/originalEngine';
import { defaultEcu } from '../src/core/ecu';
import { changed, designed, repaired, withEcu } from '../src/ui/edits';
import { effectiveConfig, type Loaded, PARAMS } from '../src/ui/params';
import { controlRange, FLAT_OUT, SIMPLE_ENGINES } from '../src/ui/simple/engines';
import { experimentAfter, EXPERIMENTS } from '../src/ui/simple/experiments';
import { explain, type SentenceId, SENTENCES } from '../src/ui/simple/explain';
import { experimentValues } from '../src/ui/simple/figures';
import { aboutLoaded, asToday, EMPTY, experimentStatus, firstKnown, follow, isOwn, notSaved, ownToLoad, parseSimple, type Removed, remember, removeOwn, renumber, resume, runExperiment, type SimpleState, startsSimple, sync, toComplete, track, undoExperiment, undoRemove, whileComplete, written } from '../src/ui/simple/simpleState';
import { type ChatContext, runTool } from '../src/ui/chat/tools';
import { mergeConfig } from '../src/ui/savedEngine';

const param = (key: string) => PARAMS.find((p) => p.key === key)!;
const engine = (id: string, change?: (e: EngineConfig) => void): Loaded => { const s = originalEngine(id); change?.(s.config); return s; };
/** The text in that language and no other (i18n.exists falls back to English). */
const text = (lng: string, key: string) => i18n.getResource(lng, 'translation', key) as string | undefined;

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
    for (const lng of ['en', 'es']) for (const k of keys) expect(text(lng, k), `${lng} ${k}`).toBeTruthy();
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

  it('let the engine speed go as far with the ECU off as with it on, or further', () => {
    const top = (id: string, on: boolean) => controlRange(engine(id, (e) => { e.ecu!.enabled = on; })).rpm[1];
    // Past a piston speed of 20 m/s, where the range of an engine that never had one ends.
    expect(top('mazda_skyactiv_20', false)).toBe(7500);
    expect(top('cosworth_ca2006', false)).toBe(20000);
    for (const { id } of SIMPLE_ENGINES) expect(top(id, false), id).toBeGreaterThanOrEqual(top(id, true));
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
  const bore = (mm: number) => engine('yamaha_sr500', (e) => { e.cylinders.bore = mm / 1000; });
  const edited = bore(95);
  const bores = (s: SimpleState) => s.own.map((o) => Math.round(o.engine.config.cylinders.bore * 1000));

  it('keeps an engine of the visitor when a card is picked, and brings it back', () => {
    const opened = track(EMPTY, edited);
    const { id } = opened.own[0];
    expect(opened).toMatchObject({ open: id, own: [{ engine: edited }] });
    const card = track(opened, engine('vw_15etsi'));
    expect(card).toMatchObject({ open: null, own: [{ id }] });
    expect(track(card, ownToLoad(card.own[0]))).toMatchObject({ open: id, own: [{ id }] });
    // Nothing new, nothing to write.
    expect(track(opened, edited)).toBe(opened);
  });

  it('counts a preset without a card as one of theirs, and a card at another point as the card', () => {
    expect(isOwn(engine('toyota_1kr'), null)).toBe(true);
    expect(isOwn(engine('vw_15etsi', (e) => { e.operating = { rpm: 1500, throttle: 0.2 }; }), null)).toBe(false);
  });

  /** To the complete mode with the first own engine on screen, `there` changing what is loaded, and back. */
  const trip = (there: (ui: Loaded) => Loaded) => {
    const before = track(EMPTY, edited);
    return track(before, there(toComplete(before, edited)));
  };

  it('replaces a saved engine by its own edits', () => {
    // The sliders, the ECU's settings (and a calibration, which goes there) and a repair.
    expect(bores(trip((ui) => changed(ui, param('bore'), 97)))).toEqual([97]);
    const ecu = trip((ui) => withEcu(ui, { ...defaultEcu(ui.config), revLimit: 5000 }));
    expect(ecu.own).toHaveLength(1);
    expect(ecu.own[0].engine.config.ecu!.revLimit).toBe(5000);
    expect(trip((ui) => changed(repaired(ui, []), param('bore'), 98)).own).toHaveLength(1);
  });

  it('keeps it beside any other engine, even one of the same preset', () => {
    // Reset and then edited, imported, a guide's: all start from an engine of their own.
    const other = trip(() => bore(97));
    expect(bores(other)).toEqual([97, 95]);
    expect(other.open).toBe(other.own[0].id);
    // Reset and nothing more: the card.
    const reset = trip(() => engine('yamaha_sr500'));
    expect(reset.open).toBeNull();
    expect(bores(reset)).toEqual([95]);
    // A design, as the panel loads it.
    expect(bores(trip(() => designed('yamaha_sr500', bore(99).config)))).toEqual([99, 95]);
    // One seen before is found again, not repeated.
    expect(track(other, edited)).toMatchObject({ open: other.own[1].id, own: [{ id: other.own[0].id }, { id: other.own[1].id }] });
  });

  it('tells the chat\'s edits from the engines it designs', async () => {
    const chat = async (tool: string, input: Record<string, unknown>) => {
      const before = track(EMPTY, edited);
      let ui = toComplete(before, edited);
      const ctx = { ui: () => ui, setUi: (f: (s: Loaded) => Loaded) => { ui = f(ui); }, place: (x: Loaded) => { ui = x; }, designs: new Map([['design-1', { config: bore(99).config, template: 'yamaha_sr500' }]]) } as unknown as ChatContext;
      await runTool(tool, input, ctx);
      return track(before, ui);
    };
    expect(bores(await chat('set_parameters', { changes: [{ key: 'bore', value: 97 }] }))).toEqual([97]);
    expect((await chat('set_ecu', { rev_limit_rpm: 5000 })).own).toHaveLength(1);
    expect(bores(await chat('use_design', { design_id: 'design-1' }))).toEqual([99, 95]);
  });

  it('does not take an edit of a card for one of the engine that was on screen before it', () => {
    const opened = track(EMPTY, edited);
    // Put back by hand to what it was: the card, and what is changed from there on is another engine.
    const byHand = { ...engine('yamaha_sr500'), mine: opened.own[0].id };
    const card = track(opened, byHand);
    expect(card.open).toBeNull();
    const there = toComplete(card, byHand);
    expect(bores(track(card, { ...there, config: bore(97).config }))).toEqual([97, 95]);
  });

  it('keeps up in the complete mode with the edits of an engine of theirs, whatever is loaded after it', () => {
    const before = track(EMPTY, edited), there = toComplete(before, edited);
    let state = follow(before, there);
    state = follow(state, changed(there, param('bore'), 97));
    expect(bores(state)).toEqual([97]);
    // A preset, a reset, a guide, a file: another engine, and the first one stays as it was left.
    state = follow(state, engine('vw_15etsi'));
    state = follow(state, bore(99));
    expect(bores(state)).toEqual([97]);
    expect(bores(track(state, engine('vw_15etsi')))).toEqual([97]);
    // Back by hand to the engine of the card, it is theirs no more: what was saved stays.
    expect(bores(follow(before, { ...engine('yamaha_sr500'), mine: there.mine }))).toEqual([95]);
    // Nothing new, nothing to write.
    const same = follow(before, there);
    expect(follow(same, there)).toBe(same);
  });

  it('gives the complete mode the number of the engine it gets, though it is not yet the one drawn', () => {
    const two = track(track(EMPTY, edited), bore(97));
    // The card of the first one just pressed, the second still open.
    expect(toComplete(two, ownToLoad(two.own[1])).mine).toBe(two.own[1].id);
    expect(toComplete(two, { ...two.own[0].engine }).mine).toBe(two.own[0].id);
    expect(toComplete(two, engine('vw_15etsi')).mine).toBeUndefined();
  });

  it('takes one off the list, and puts it back where it was', () => {
    const three = track(track(track(EMPTY, edited), bore(97)), bore(99)), [, middle] = three.own;
    expect(removeOwn(three, 12345)).toBeNull();
    // One that is not on screen: nothing else moves.
    const x = removeOwn(three, middle.id)!, ui = three.own[0].engine;
    expect(bores(x.state)).toEqual([99, 95]);
    expect(x.state).toMatchObject({ open: three.open, removed: [middle.id] });
    expect(x.removed).toMatchObject({ at: 1, instead: null });
    const back = undoRemove(x.state, x.removed, ui);
    expect(bores(back.state)).toEqual([99, 97, 95]);
    expect(back.ui).toBe(ui);
    // Not under the number the other tabs have been told to take off.
    expect(back.state.removed).not.toContain(back.state.own[1].id);
  });

  it('puts the card in the place of the one on screen, and only takes that place back if nothing else has', () => {
    const one = track(EMPTY, edited), x = removeOwn(one, one.own[0].id)!;
    expect(x.removed.instead).toEqual(originalEngine('yamaha_sr500'));
    const state = track(x.state, x.removed.instead!);
    expect(state).toMatchObject({ open: null, own: [] });
    const back = undoRemove(state, x.removed, x.removed.instead!);
    expect(back.ui.config).toBe(edited.config);
    expect(track(back.state, back.ui)).toMatchObject({ open: back.state.own[0].id, own: [{ stock: false }] });
    const other = engine('vw_15etsi');
    expect(undoRemove(state, x.removed, other).ui).toBe(other);
    // One of a preset without a card leaves its place to the first card.
    const toyota = track(EMPTY, engine('toyota_1kr'));
    expect(removeOwn(toyota, toyota.open!)!.removed.instead!.presetId).toBe(SIMPLE_ENGINES[0].id);
  });

  it('lets nothing of the complete mode change the engine once the simple one is on', () => {
    let simple = false, ui = 0;
    const set = whileComplete<number>(() => simple, (x) => { ui = x; });
    set(1);
    expect(ui).toBe(1);
    // The same function, still held by a run that ends later.
    simple = true;
    set(2);
    expect(ui).toBe(1);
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
    const theirs = track({ ...EMPTY, applied }, after);
    expect(theirs).toMatchObject({ own: [{ engine: after }], open: theirs.own[0].id, applied: null });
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

describe('an engine switched to the other fuel', () => {
  const DIESEL = 'psa_dw10cted4', to = (ui: Loaded, fuel: 'gasoline' | 'diesel') => changed(ui, param('fuelType'), fuel);
  const later = (ui: Loaded) => changed(ui, param('injectionStart'), 3);
  const saved = (s: SimpleState) => parseSimple(JSON.stringify(s));
  const config = (s: Loaded) => JSON.stringify(s.config);

  it('goes back to what it was to the letter, kept on the list and opened again in between', () => {
    const ecu = (ui: Loaded) => { const n: Loaded = structuredClone(ui); n.config.ecu!.injection!.z[2][1] += 1.5; n.config.ecu!.revLimit = 4500; return n; };
    for (const [what, diesel] of [['as it comes', engine(DIESEL)], ['with changes', ecu(engine(DIESEL))]] as const) {
      const before = track(EMPTY, diesel);
      const kept = saved(track(before, to(toComplete(before, diesel), 'gasoline')));
      expect(kept.own.map((o) => o.engine.config.fuel.id), what).toEqual(['gasoline']);
      // Another engine on screen, and the page loaded again.
      const card = saved(track(kept, engine('vw_15etsi')));
      const opened = ownToLoad(card.own[0]);
      expect(opened.otherFuel?.fuel.id, what).toBe('diesel');
      const again = track(card, opened);
      const back = to(toComplete(again, opened), 'diesel');
      expect(config(back), what).toBe(config(diesel));
      // And there again: the petrol engine it was.
      expect(config(to(back, 'gasoline')), what).toBe(config(opened));
    }
  });

  it('leaves out what it kept for the other fuel if it is damaged, and only that', () => {
    const petrol = to(engine(DIESEL), 'gasoline');
    for (const otherFuel of [7, null, {}, { fuel: { id: 'water' } }, { ...petrol.otherFuel, ecu: { enabled: true, revLimit: 'x' } }]) {
      const s = parseSimple(JSON.stringify({ own: [{ id: 1, engine: { ...petrol, otherFuel } }], open: 1 }));
      expect(s.own.map((o) => config(o.engine)), JSON.stringify(otherFuel)).toEqual([config(petrol)]);
      expect(s.own[0].engine, JSON.stringify(otherFuel)).not.toHaveProperty('otherFuel');
      // The same engine as the app saves it, before anybody has checked it.
      const raw = JSON.stringify({ ...petrol, otherFuel });
      expect(resume({ mode: 'complete', notes: null, about: null, engine: raw }, s.own[0].engine).ui).toBe(s.own[0].engine);
    }
  });

  it('is the card if it is back as it comes, but not with work done on the other fuel', () => {
    const tried = to(to(engine('vw_15etsi'), 'diesel'), 'gasoline');
    expect(tried.otherFuel).toBeDefined();
    expect(isOwn(tried, null)).toBe(false);
    const worked = to(later(to(engine('vw_15etsi'), 'diesel')), 'gasoline');
    expect(config(worked)).toBe(config(engine('vw_15etsi')));
    expect(isOwn(worked, null)).toBe(true);
    // Kept when a card is picked, and not taken for one alike without that work.
    const state = saved(track(track(EMPTY, worked), engine('yamaha_sr500')));
    expect(state.own.map((o) => o.engine.otherFuel)).toEqual([worked.otherFuel]);
    const bored = changed(worked, param('bore'), 75), { otherFuel: _, ...plain } = bored;
    const two = track(track(EMPTY, bored), plain);
    expect(two.own.map((o) => !!o.engine.otherFuel)).toEqual([false, true]);
  });
});

describe('opening the app again', () => {
  // The eTSI as an earlier version of its preset had it, with a field that did not exist yet.
  const before = (change?: (e: EngineConfig) => void) => {
    const s = engine('vw_15etsi', (e) => { e.cylinders.bore += 0.001; e.operating = { rpm: 1800, throttle: 0.3 }; change?.(e); });
    delete (s.config.intakeValve as Partial<EngineConfig['intakeValve']>).cam;
    delete (s.config as Partial<EngineConfig>).egr;
    return s;
  };
  /** As the app reads a saved engine. */
  const read = (s: Loaded): Loaded => ({ ...JSON.parse(JSON.stringify(s)), config: mergeConfig(PRESETS[s.presetId], JSON.parse(JSON.stringify(s.config))) });
  const open = (mode: string | null, notes: SimpleState | object | null, s: Loaded, about: object | null = null) => resume({ mode, notes: notes && JSON.stringify(notes), about: about && JSON.stringify(about), engine: JSON.stringify(s) }, read(s));
  /** Notes taken by that earlier version, whose preset it was. */
  const noted = (s: Loaded, experiment: string | null = null, more: Partial<SimpleState> = {}): SimpleState => ({ ...EMPTY, stock: { print: JSON.stringify([s.presetId, { ...s.config, operating: null }, s.extras]), experiment }, ...more });

  it('starts with the first card for someone new', () => {
    expect(resume({ mode: null, notes: null, about: null, engine: null }, originalEngine())).toMatchObject({ on: true, state: EMPTY, ui: originalEngine() });
  });

  it('gives a card nobody touched as its preset is today, where it was', () => {
    const s = open('simple', noted(before()), before());
    expect(s.ui).toEqual(engine('vw_15etsi', (e) => { e.operating = { rpm: 1800, throttle: 0.3 }; }));
    expect(track(s.state, s.ui)).toMatchObject({ own: [], open: null });
  });

  it('and with its experiment on', () => {
    const x = EXPERIMENTS.vw_15etsi.find((e) => e.id === 'moreBoost')!;
    const applied = { id: x.id, from: { rpm: 2000, throttle: 0.5 } };
    const old = before((e) => { e.turbo!.boost *= 1.4; });
    const s = open('simple', noted(old, x.id, { applied }), old);
    expect(experimentStatus(s.ui, applied)).toBe('moved');
    expect(s.ui.config.operating).toEqual({ rpm: 1800, throttle: 0.3 });
    expect(track(s.state, s.ui)).toMatchObject({ own: [], applied });
  });

  it('gives the complete mode exactly what was saved, and the simple one today\'s card on the way there', () => {
    const s = open('complete', noted(before()), before());
    expect(s.ui).toEqual(read(before()));
    expect(isOwn(asToday(s.state, s.ui), null)).toBe(false);
    // Closed and opened again in between, with the fields added since now saved too.
    const again = open('complete', s.state, s.ui);
    expect(isOwn(asToday(again.state, again.ui), null)).toBe(false);
  });

  it('keeps one that was changed', () => {
    const changed = before((e) => { e.cylinders.stroke += 0.002; });
    const s = open('simple', noted(before()), changed);
    expect(s.ui).toEqual(read(changed));
    expect(track(s.state, s.ui)).toMatchObject({ own: [{ stock: false, old: false }] });
  });

  it('keeps an engine saved before there were notes, without saying who changed it', () => {
    // Opens in the complete mode with it untouched; the simple mode shows it as theirs, "as you left it".
    const s = open(null, null, before());
    expect(s).toMatchObject({ on: false, ui: read(before()) });
    const later = open('complete', s.state, s.ui);
    const kept = track(later.state, asToday(later.state, later.ui));
    expect(kept).toMatchObject({ own: [{ old: true, stock: false }] });
    // Looked at again after others, with whatever a later version fills in, it still is.
    expect(track({ ...kept, old: null }, { ...ownToLoad(kept.own[0]) }).own[0].old).toBe(true);
    // Changed after that, it is theirs with no doubt.
    const n = read(before()); n.config.cylinders.stroke += 0.002;
    expect(track(later.state, n).own[0].old).toBe(false);
    // And one that is still today's preset is the card.
    expect(open(null, null, engine('vw_15etsi')).state).toMatchObject({ old: null });
  });

  it('trusts the first notes of the simple mode, which only said when the engine was the visitor\'s', () => {
    const card = open('simple', { own: [], open: null, applied: null }, before());
    expect(track(card.state, card.ui).own).toEqual([]);
    const own = open('simple', { own: [before()], open: 0, applied: null }, before());
    expect(track(own.state, own.ui)).toMatchObject({ open: 1, own: [{ id: 1 }] });
  });

  it('carries an engine saved without notes over to a version that fills in more of it', () => {
    // Noted down by the version before, as it read it; this one reads a field more.
    const print = (s: Loaded) => JSON.stringify([s.presetId, { ...s.config, operating: null }, s.extras]);
    const notes = { ...EMPTY, old: print(before()) };
    const s = open('complete', notes, before());
    expect(s.state.old).toBe(print(read(before())));
    expect(track(s.state, asToday(s.state, s.ui)).own).toMatchObject([{ old: true, stock: false }]);
    // Nor does the simple mode take it for a card nobody touched, for want of a note that says so.
    const simple = open('simple', notes, before());
    expect(simple.state.stock).toBeNull();
    expect(track(simple.state, simple.ui).own).toMatchObject([{ old: true, stock: false }]);
  });

  it('goes by what was noted with the engine saved, not by what another tab left in the notes', () => {
    const x = EXPERIMENTS.vw_15etsi.find((e) => e.id === 'moreBoost')!;
    const applied = { id: x.id, from: { rpm: 2000, throttle: 0.5 } }, theirs = noted(engine('yamaha_sr500'));
    const old = before((e) => { e.turbo!.boost *= 1.4; }), about = aboutLoaded(noted(old, x.id, { applied }));
    const s = open('simple', theirs, old, about);
    expect(experimentStatus(s.ui, s.state.applied)).toBe('moved');
    expect(track(s.state, s.ui)).toMatchObject({ own: [], applied });
    // Of one saved before there were notes, the same.
    const left = open('simple', theirs, before(), aboutLoaded({ ...EMPTY, old: noted(before()).stock!.print }));
    expect(track(left.state, left.ui).own).toMatchObject([{ old: true }]);
    // About another engine, or not to be read, the notes count.
    for (const other of [aboutLoaded(theirs), {}, [], 'x', { stock: 3, applied: [], old: 1 }]) {
      const n = open('simple', noted(old, x.id, { applied }), old, other as object);
      expect(track(n.state, n.ui), JSON.stringify(other).slice(0, 40)).toMatchObject({ own: [], applied });
    }
  });

  it('brings a preset without a card kept as it comes up to date too', () => {
    const toyota = engine('toyota_1kr', (e) => { e.cylinders.bore += 0.001; });
    const s = open('simple', noted(toyota, null, { own: [{ id: 4, rev: 9, engine: toyota, stock: true, old: false }], open: 4 }), toyota);
    expect(track(s.state, s.ui)).toMatchObject({ open: 4, own: [{ id: 4, stock: true, engine: { config: PRESETS.toyota_1kr } }] });
  });
});

describe('reading what was saved of the simple mode', () => {
  const mine = engine('yamaha_sr500', (e) => { e.cylinders.bore = 0.095; });
  const good = (id: number) => ({ id, rev: 10 * id, engine: mine, stock: false, old: false });

  it('starts afresh with nothing, or nothing it can read', () => {
    for (const x of [null, '', '{', 'null', '3', '[]', '{}', '{"own":3,"open":"x","applied":[],"stock":1}']) expect(parseSimple(x), String(x)).toEqual(EMPTY);
  });

  it('reads back what it writes', () => {
    const s: SimpleState = { own: [good(3), good(1)], open: 1, removed: [2, 8], applied: { id: 'rev', from: { rpm: 3000, throttle: 1 } }, stock: { print: 'x', experiment: 'rev' }, old: 'y', unread: [{ id: 4, rev: 40, engine: { presetId: 'from_tomorrow', config: { cylinders: 3 } } }] };
    expect(parseSimple(written(s))).toEqual(s);
    expect(written(parseSimple(written(s)))).toBe(written(s));
  });

  it('leaves out only the entries it cannot read, and still knows which was open', () => {
    const bad = [null, 7, 'x', [], {}, { id: 9 }, { id: 9, engine: { presetId: 'nobody', config: {}, extras: {} } }, { id: 9, engine: { presetId: 'toString', config: {} } }, { id: 9, engine: { presetId: 'yamaha_sr500' } }];
    const s = parseSimple(JSON.stringify({ own: [...bad, good(2), ...bad, good(5)], open: 5, applied: { id: 'rev' } }));
    expect(s.own.map((o) => o.id)).toEqual([2, 5]);
    expect(s).toMatchObject({ open: 5, applied: null });
    // In the first notes `open` was a place in the list.
    expect(parseSimple(JSON.stringify({ own: [null, mine, engine('vw_15etsi')], open: 2, applied: null }))).toMatchObject({ open: 2, own: [{ id: 1 }, { id: 2, engine: { presetId: 'vw_15etsi' } }] });
    // Two with the same number: both stay.
    expect(new Set(parseSimple(JSON.stringify({ own: [good(1), good(1)], open: 1 })).own.map((o) => o.id)).size).toBe(2);
  });

  it('keeps an engine with damaged ECU maps, with the original ones, and knows it until it is changed', () => {
    const own = engine('vw_15etsi', (e) => { e.cylinders.bore = 0.08; }), damaged: Loaded = JSON.parse(JSON.stringify(own));
    damaged.config.ecu!.spark!.z[0] = [];
    const s = parseSimple(JSON.stringify({ own: [good(2), { ...good(5), engine: damaged }], open: 5 }));
    expect(s.own.map((o) => [o.id, o.rev, o.ecuLost])).toEqual([[2, 20, undefined], [5, 50, true]]);
    expect(s.own[1].engine.config).toEqual(own.config);
    expect(s).toMatchObject({ open: 5, unread: [] });
    expect(parseSimple(written(s))).toEqual(s);
    const on = (e: Loaded) => track(s, { ...e, mine: 5 }).own[1];
    expect(on({ ...own, config: { ...own.config, operating: { rpm: 4321, throttle: 0.3 } } }).ecuLost).toBe(true);
    expect(on(engine('vw_15etsi', (e) => { e.cylinders.bore = 0.079; }))).not.toHaveProperty('ecuLost');
  });

  it('writes back the engines of presets it does not have, within reason', () => {
    const unknown = (id: number, more = '') => ({ id, rev: id, engine: { presetId: 'from_tomorrow', config: { cylinders: 3, more } } });
    const s = parseSimple(JSON.stringify({ own: [unknown(7), good(2), null, { id: 9 }, unknown(8, 'x'.repeat(60_000))], open: 7 }));
    expect(s.own.map((o) => o.id)).toEqual([2]);
    expect(s.open).toBeNull();
    expect(s.unread).toEqual([unknown(7)]);
    // Whatever is done meanwhile.
    expect(parseSimple(written(removeOwn(track(s, engine('vw_15etsi', (e) => { e.cylinders.bore = 0.08; })), 2)!.state)).unread).toEqual([unknown(7)]);
    expect(parseSimple(JSON.stringify({ own: Array.from({ length: 50 }, (_, i) => unknown(i + 1)) })).unread).toHaveLength(20);
  });

  it('knows which engines are not in what was last saved', () => {
    const changed = { ...good(1), rev: 11 }, text = written({ ...EMPTY, own: [good(1), good(2)] });
    expect(notSaved({ ...EMPTY, own: [good(2), good(1)] }, text)).toEqual([]);
    // A new one, and one edited since: the rest are safe.
    expect(notSaved({ ...EMPTY, own: [good(3), changed, good(2)] }, text)).toEqual([3, 1]);
    // Only moved, it is the same engine.
    const moved = { ...good(2), engine: { ...mine, config: { ...mine.config, operating: { rpm: 1234, throttle: 0.5 } } } };
    expect(notSaved({ ...EMPTY, own: [moved] }, text)).toEqual([]);
    for (const nothing of [null, '{']) expect(notSaved({ ...EMPTY, own: [good(2)] }, nothing)).toEqual([2]);
    // From before they had a revision or a number.
    const old = JSON.stringify({ own: [mine, engine('vw_15etsi')], open: 0 });
    expect(notSaved(parseSimple(old), old)).toEqual([]);
  });

  it('reads the notes that counted the engines from one', () => {
    const { rev: _, ...first } = good(1);
    const s = parseSimple(JSON.stringify({ own: [{ ...first, id: 2 }, first], open: 2, next: 3, applied: null, stock: null, old: null }));
    expect(s).toEqual({ ...EMPTY, own: [{ ...first, id: 2, rev: 0 }, { ...first, rev: 0 }], open: 2 });
    // And a new one is none of those, nor the third that another tab may have.
    const { id } = track(s, engine('vw_15etsi', (e) => { e.cylinders.bore = 0.08; })).own[0];
    expect(id).toBeGreaterThan(3);
    expect(Number.isSafeInteger(id)).toBe(true);
  });

  it('fills in what is missing of an engine', () => {
    const s = parseSimple(JSON.stringify({ own: [{ id: 1, engine: { presetId: 'yamaha_sr500', config: { cylinders: { bore: 0.095 }, operating: { rpm: 'x' } }, extras: { altitude: 500 } } }], open: 1 }));
    expect(s.own[0].engine.extras).toEqual({ frictionScale: 1, altitude: 500 });
    expect(s.own[0].engine.config).toMatchObject({ cylinders: { bore: 0.095, stroke: PRESETS.yamaha_sr500.cylinders.stroke }, operating: PRESETS.yamaha_sr500.operating });
    expect(effectiveConfig(s.own[0].engine).ambient.pressure).toBeGreaterThan(9e4);
  });
});

describe('two tabs open at once', () => {
  const bore = (mm: number) => engine('yamaha_sr500', (e) => { e.cylinders.bore = mm / 1000; });
  const bores = (own: SimpleState['own']) => own.map((o) => Math.round(o.engine.config.cylinders.bore * 1000));

  /**
   * A browser's storage and the tabs that share it, each doing what the hook and the app do: the notes
   * up to date on every render, one step of `sync` after it, and the engine saved whenever it changes.
   */
  const browser = (saved: string | null = null) => {
    let text = saved, writes = 0, about: string | null = null, loaded: string | null = null;
    const tab = (first: Loaded, on = true, start = parseSimple(text)) => {
      let ui = first, notes: SimpleState = start, simple = on, known = firstKnown(text, notes), kept: Loaded | null = null, gone: Removed | null = null;
      const settle = () => {
        for (let i = 0; ; i++) {
          if (i > 9) throw new Error('never settles');
          const state = remember(simple, notes, ui), x = sync(known, text, simple, state, ui);
          known = x.known;
          if (x.write !== null) { text = x.write; writes++; }
          if (ui !== kept) { kept = ui; loaded = JSON.stringify(ui); about = JSON.stringify(aboutLoaded(state)); }
          ui = renumber(ui, x.renumbered);
          if (notes === x.state && ui === kept) return;
          notes = x.state;
        }
      };
      const act = (f: () => void) => { f(); settle(); };
      settle();
      return {
        /** Told that the other one has written. */
        hear: settle,
        load: (s: Loaded) => act(() => { ui = s; }),
        pick: (mm: number) => act(() => { ui = ownToLoad(notes.own.find((o) => Math.round(o.engine.config.cylinders.bore * 1000) === mm)!); }),
        edit: (mm: number) => act(() => { ui = changed(ui, param('bore'), mm); }),
        move: (rpm: number) => act(() => { ui = changed(ui, param('rpm'), rpm); }),
        complete: () => act(() => { ui = toComplete(notes, ui); simple = false; }),
        remove: (mm: number) => act(() => { const x = removeOwn(notes, notes.own.find((o) => Math.round(o.engine.config.cylinders.bore * 1000) === mm)!.id)!; gone = x.removed; notes = x.state; if (gone.instead) ui = gone.instead; }),
        undo: () => act(() => { const x = undoRemove(notes, gone!, ui); notes = x.state; ui = x.ui; }),
        /** An experiment on the preset loaded. */
        run: (id: string) => act(() => { const x = runExperiment(notes, ui, id); notes = x.state; ui = x.ui; }),
        undoRun: () => act(() => { const x = undoExperiment(notes, ui); if (x) { notes = x.state; ui = x.ui; } }),
        experiment: () => experimentStatus(ui, notes.applied),
        list: () => bores(notes.own),
        ui: () => ui,
        shown: () => Math.round(ui.config.cylinders.bore * 1000),
      };
    };
    /** One opened with what is saved: the engine and the notes of whichever tab wrote each last. */
    const reload = () => { const s = resume({ mode: 'simple', notes: text, about, engine: loaded }, JSON.parse(loaded!)); return tab(s.ui, true, s.state); };
    return { tab, reload, text: () => text!, write: (s: string) => { text = s; }, saved: () => bores(parseSimple(text).own).sort((a, b) => a - b), ids: () => parseSimple(text).own.map((o) => o.id), writes: () => writes };
  };
  /** Lets both hear of what the other writes until neither has anything to add. */
  const talk = (b: ReturnType<typeof browser>, ...tabs: { hear: () => void }[]) => {
    for (let i = 0; ; i++) {
      const n = b.writes();
      for (const t of tabs) t.hear();
      if (b.writes() === n) return;
      if (i > 5) throw new Error('they never stop writing');
    }
  };

  it('goes back to where the engine was before the first of several experiments', () => {
    const b = browser(), tab = b.tab(originalEngine('yamaha_sr500'));
    tab.undoRun();
    expect(tab.ui()).toEqual(originalEngine('yamaha_sr500'));
    tab.move(4300);
    const was = JSON.stringify(tab.ui().config);
    tab.run('compression');
    tab.run('altitude');
    expect(tab.experiment()).toBe('here');
    // Moved, its change is still on, and so is the point to go back to.
    tab.move(2500);
    expect(tab.experiment()).toBe('moved');
    tab.undoRun();
    expect(JSON.stringify(tab.ui().config)).toBe(was);
    expect(tab.experiment()).toBeNull();
    expect(tab.list()).toEqual([]);
    // One that only moves the engine is over once it is moved again: from there, the next.
    tab.run('rev');
    tab.move(3300);
    tab.run('premium');
    tab.undoRun();
    expect(tab.ui().config.operating.rpm).toBe(3300);
  });

  it('neither tab erases an engine that this version cannot read', () => {
    const entry = (id: number) => ({ id, rev: 10 * id, stock: false, old: false, engine: { presetId: 'from_tomorrow', config: { bore: id } } });
    const raw = (text: string) => (JSON.parse(text).own as { id: number; engine: { presetId: string } }[]).filter((o) => o.engine.presetId === 'from_tomorrow').map((o) => o.id);
    const b = browser(JSON.stringify({ own: [entry(5)], open: 5 })), one = b.tab(originalEngine('yamaha_sr500')), two = b.tab(originalEngine('vw_15etsi'));
    one.load(bore(95));
    two.edit(80);
    talk(b, one, two);
    expect(b.saved()).toEqual([80, 95]);
    expect(raw(b.text())).toEqual([5]);
    expect([...one.list(), ...two.list()].sort()).toEqual([80, 80, 95, 95]);
    // A tab of another version saves one more; one of an earlier version, none.
    const notes = JSON.parse(b.text());
    b.write(JSON.stringify({ ...notes, own: [...notes.own, entry(6)] }));
    talk(b, one, two);
    expect(raw(b.text())).toEqual([5, 6]);
    b.write(JSON.stringify(notes));
    talk(b, one, two);
    expect(raw(b.text())).toEqual([5, 6]);
    // And one that can read it takes it off.
    const now = JSON.parse(b.text());
    b.write(JSON.stringify({ ...now, own: now.own.filter((o: { id: number }) => o.id !== 5), removed: [5] }));
    talk(b, one, two);
    one.complete();
    one.edit(97);
    talk(b, one, two);
    expect(raw(b.text())).toEqual([6]);
    expect(b.saved()).toEqual([80, 97]);
  });

  it('a tab with an empty list does not erase the engine saved in another', () => {
    for (const told of [false, true]) {
      const b = browser(), one = b.tab(originalEngine('yamaha_sr500')), two = b.tab(originalEngine('yamaha_sr500'));
      two.load(bore(95));
      if (told) one.hear();
      one.load(engine('vw_15etsi'));
      expect(b.saved()).toEqual([95]);
      expect(one.list()).toEqual([95]);
      expect(one.ui().presetId).toBe('vw_15etsi');
    }
  });

  it('never gives two engines the same number', () => {
    const b = browser(), one = b.tab(originalEngine('yamaha_sr500')), two = b.tab(originalEngine('yamaha_sr500'));
    one.load(bore(95));
    two.load(bore(97));
    expect(b.saved()).toEqual([95, 97]);
    expect(new Set(b.ids()).size).toBe(2);
    talk(b, one, two);
    // Opened again with either of them loaded, it is that one, and the other stays.
    for (const mm of [95, 97]) {
      const again = b.tab(one.shown() === mm ? one.ui() : two.ui());
      expect(again.shown()).toBe(mm);
      again.move(4000);
      expect(b.saved()).toEqual([95, 97]);
    }
  });

  it('keeps both when the same engine is edited in the two', () => {
    for (const told of [false, true]) {
      const b = browser(), one = b.tab(bore(95)), two = b.tab(originalEngine('yamaha_sr500'));
      two.pick(95);
      one.complete();
      two.complete();
      one.edit(96);
      if (told) talk(b, one, two);
      two.edit(98);
      talk(b, one, two);
      // Told in time, the second one had already set its own apart as it was.
      expect(b.saved()).toEqual([96, 98]);
      expect([one.shown(), two.shown()]).toEqual([96, 98]);
      // From here on each edits its own.
      one.edit(100);
      two.edit(101);
      talk(b, one, two);
      expect(b.saved()).toEqual([100, 101]);
    }
  });

  it('follows an engine edited in the other tab if it is not on the screen of this one', () => {
    const b = browser(), one = b.tab(bore(95)), two = b.tab(originalEngine('vw_15etsi'));
    one.complete();
    for (const mm of [96, 97, 98]) one.edit(mm);
    talk(b, one, two);
    expect(two.list()).toEqual([98]);
    expect(b.saved()).toEqual([98]);
  });

  it('is not misled by what the other wrote before hearing of the last edits', () => {
    const b = browser(), one = b.tab(bore(95)), two = b.tab(originalEngine('yamaha_sr500'));
    two.pick(95);
    one.complete();
    one.edit(96);
    two.hear();
    // Two steps of a slider go by before the first tab gets word of the second's.
    one.edit(97);
    one.edit(98);
    talk(b, one, two);
    expect(b.saved()).toEqual([95, 98]);
    expect([one.shown(), two.shown()]).toEqual([98, 95]);
  });

  it('takes off the list what the other removes, and nothing else', () => {
    const b = browser(), one = b.tab(bore(95));
    one.load(bore(97));
    one.load(engine('vw_15etsi'));
    const two = b.tab(engine('vw_15etsi'));
    one.remove(95);
    expect(b.saved()).toEqual([97]);
    // Not even if the other writes before hearing of it.
    two.load(bore(99));
    expect(b.saved()).toEqual([97, 99]);
    talk(b, one, two);
    expect(one.list().sort()).toEqual([97, 99]);
    expect(two.list().sort()).toEqual([97, 99]);
  });

  it('does not take away the engine on the screen of the other, nor one it has just edited', () => {
    const b = browser(), one = b.tab(bore(95)), two = b.tab(originalEngine('vw_15etsi'));
    two.remove(95);
    talk(b, one, two);
    expect(one.shown()).toBe(95);
    expect(b.saved()).toEqual([95]);
    // Edited there before this one knew.
    one.complete();
    two.hear();
    const c = b.tab(originalEngine('vw_15etsi'));
    one.edit(96);
    c.remove(95);
    talk(b, one, two, c);
    expect(b.saved()).toEqual([96]);
    expect(one.shown()).toBe(96);
  });

  it('knows its experiment when opened again, whatever the other has written since', () => {
    const b = browser(), one = b.tab(originalEngine('vw_15etsi')), two = b.tab(bore(95));
    one.run('noTurbo');
    // No engine of its own saved after it, only the list.
    two.remove(95);
    two.load(bore(97));
    talk(b, one, two);
    one.move(3000);
    two.remove(97);
    one.move(3500);
    const again = b.reload();
    expect(again.ui().presetId).toBe('vw_15etsi');
    expect(again.experiment()).toBe('moved');
    expect(again.list()).toEqual([]);
  });

  it('puts back an engine removed only once, though the other had it on its screen', () => {
    const b = browser(), one = b.tab(bore(95)), two = b.tab(originalEngine('yamaha_sr500'));
    two.pick(95);
    one.remove(95);
    talk(b, one, two);
    // It stays for the other, which has it on its screen.
    expect(b.saved()).toEqual([95]);
    one.undo();
    talk(b, one, two);
    expect(b.saved()).toEqual([95]);
    expect([one.shown(), two.shown()]).toEqual([95, 95]);
    expect(one.list()).toEqual([95]);
  });

  it('writes nothing for what it only hears of, and agrees on the order', () => {
    const b = browser(), one = b.tab(bore(95)), two = b.tab(bore(97)), three = b.tab(engine('vw_15etsi'));
    talk(b, one, two, three);
    const n = b.writes();
    one.move(4000);
    talk(b, one, two, three);
    expect(b.writes()).toBe(n + 1);
    expect(two.list()).toEqual(one.list());
    expect(three.list()).toEqual(one.list());
  });
});

describe('explain', () => {
  /** A made-up point: only what the sentences look at. */
  const point = (o: { throttle?: number; rpm?: number; torque?: number; inside?: number; eff?: number; boost?: number; target?: number; lambda?: number; phi?: number; retard?: number; knock?: boolean; friction?: number; residual?: number; burned?: number; settled?: boolean; choke?: number; tip?: number; inlet?: number }, diesel = false) => ({
    throttle: o.throttle ?? 1, rpm: o.rpm ?? 3000, torque: o.torque ?? 100, bmep: 8e5, imepNet: 9e5, power: 30000, pMax: 60e5, meanPistonSpeed: 10,
    brakeEfficiency: o.eff ?? 0.33, meanIntakePressure: (o.inside ?? 1) * 101325, meanExhaustTemperature: 900, burnedAtExhaustOpen: o.burned ?? 0.99,
    residualFraction: o.residual ?? 0.08, egrRate: 0, volumetricEfficiency: 0.9, converged: o.settled ?? true, cycles: 10,
    knock: { occurs: o.knock ?? false, integral: 0.5 }, emissions: { lambda: o.lambda ?? 1 },
    ecu: { phi: o.phi ?? 1, knockRetard: o.retard ?? 0, sparkMap: 20, spark: 20 - (o.retard ?? 0) },
    energy: { fuel: 1000, friction: o.friction ?? 60, pumping: 10 },
    turbo: o.target === undefined ? undefined : { boost: o.boost ?? o.target, target: o.target, tipSpeed: o.tip ?? 400, inletPressure: o.inlet, speed: 1e5, compressorEfficiency: 0.7, compressorOutletT: 350, chokeShare: o.choke ?? 0.8 },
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
      for (const id of said) expect(['broken', 'brakingDiesel', 'holdingBack', 'dieselLean', 'dieselLimit', 'turboDiesel', 'turboShort', 'turboNone', 'friction', 'pace', 'limiter']).toContain(id);
    }
  });

  it('says the diesel gets all the fuel its air can burn only with the pedal down', () => {
    const at = (throttle: number) => ids('psa_dw10cted4', point({ throttle, lambda: 1.3, target: 1e5, phi: 1 / 1.3 }, true))[0];
    expect(at(0.5)).toBe('dieselLean');
    expect(at(1)).toBe('dieselLimit');
  });

  it('says that the computer allows no more only with one that does it, and to avoid smoke', () => {
    const r = (lambda: number) => point({ lambda, target: 1e5, phi: 1 / lambda }, true);
    // A limit set far above where smoke starts: it holds the fuel back, but not for that.
    for (const lambda of [1.21, 1.3, 1.35]) expect(ids('psa_dw10cted4', r(lambda))[0], String(lambda)).toBe('dieselLimit');
    for (const lambda of [1.5, 2, 3]) expect(ids('psa_dw10cted4', r(lambda))[0], String(lambda)).toBe('dieselLean');
    // Without the ECU, as much fuel as was set, limit or no limit.
    const off = effectiveConfig(engine('psa_dw10cted4', (c) => { c.ecu!.enabled = false; }));
    for (const lambda of [1.21, 1.3, 2]) {
      const none = r(lambda);
      delete none.ecu;
      expect(explain(off, none)[0].id, String(lambda)).toBe('dieselLean');
      expect(explain(off, r(lambda))[0].id, String(lambda)).toBe('dieselLean');
    }
  });

  it('says flat out only of the pedal the control calls flat out', () => {
    const mazda = (throttle: number, inside: number) => ids('mazda_skyactiv_20', point({ throttle, inside }))[0];
    expect(mazda(FLAT_OUT, 0.99)).toBe('wideOpen');
    expect(mazda(1, 0.99)).toBe('wideOpen');
    // Just short of it hardly anything is in the way, and what holds the air back is not the pedal.
    for (const throttle of [0.9, 0.95, 0.99]) for (const inside of [0.7, 0.9, 0.99]) expect(mazda(throttle, inside), `${throttle} ${inside}`).toBe('nearlyAll');
    expect(ids('vw_15etsi', point({ throttle: 0.95, target: 0 }))[0]).toBe('nearlyAll');
  });

  it('says one thing of what stands out: knock, the limit, the spark held back', () => {
    expect(ids('vw_15etsi', point({ target: 1e5, knock: true, retard: 30 }))[1]).toBe('knock');
    expect(ids('vw_15etsi', point({ target: 1e5, retard: 19 }))[1]).toBe('knockHeld');
    expect(ids('vw_15etsi', point({ target: 1e5, retard: 19, rpm: originalEngine('vw_15etsi').config.ecu!.revLimit }))[1]).toBe('limiter');
    expect(ids('mazda_skyactiv_20', point({ friction: 200 }))[1]).toBe('friction');
  });

  it('says why a turbo falls short, and when it does as the diagnosis does', () => {
    expect(ids('vw_15etsi', point({ target: 1e5, boost: 0.88e5 }))[0]).toBe('turboShort');
    expect(ids('vw_15etsi', point({ target: 1e5, boost: 0.91e5 }))[0]).toBe('turbo');
    expect(ids('vw_15etsi', point({ target: 1e5, boost: 0.6e5, choke: 1.1 }))[0]).toBe('turboChoked');
    const e = effectiveConfig(engine('vw_15etsi', (c) => { c.turbo!.restrictor = 0.02; }));
    expect(explain(e, point({ target: 1e5, boost: 0.6e5, inlet: 0.8e5 }))[0].id).toBe('turboRestricted');
  });

  it('tells the knock that goes on from the odd one with knock control at work', () => {
    const r = (retard: number) => point({ target: 1e5, retard, knock: true });
    for (const retard of [0, 10, 29]) expect(ids('vw_15etsi', r(retard))[1], String(retard)).toBe('knockEdge');
    expect(ids('vw_15etsi', r(29.5))[1]).toBe('knock');
    // Without that control, or without a computer at all, nothing holds it back.
    const without = (change: (c: EngineConfig) => void) => effectiveConfig(engine('vw_15etsi', change));
    expect(explain(without((c) => { c.ecu!.knockControl = false; }), r(0))[1].id).toBe('knock');
    // Nor does it with no spark map to act on: it runs out of retard, and the result shows none.
    const mapless = r(0);
    delete mapless.ecu!.spark;
    delete mapless.ecu!.sparkMap;
    expect(explain(without((c) => { delete c.ecu!.spark; }), mapless)[1].id).toBe('knock');
    // One that has not settled may still be knocking on: nothing is said of it but that.
    expect(ids('vw_15etsi', point({ target: 1e5, retard: 10, knock: true, settled: false }))).toEqual(['unsettled']);
    const none = r(0);
    delete none.ecu;
    expect(explain(without((c) => { c.ecu!.enabled = false; }), none)[1].id).toBe('knock');
  });

  it('says a diesel smokes when the diagnosis does', () => {
    for (const throttle of [0.5, 1]) expect(ids('psa_dw10cted4', point({ throttle, lambda: 1.15, target: 1e5, phi: 1 / 1.15 }, true))[0]).toBe('dieselSmoke');
    expect(ids('psa_dw10cted4', point({ lambda: 1.21, target: 1e5, phi: 1 / 1.21 }, true))[0]).toBe('dieselLimit');
  });

  it('does not say it comes to no harm when the diagnosis says it does', () => {
    expect(ids('vw_15etsi', point({ target: 1e5, retard: 10, tip: 900 }))).not.toContain('knockHeld');
  });

  it('blames the pedal only when it is what is in the way', () => {
    expect(ids('mazda_skyactiv_20', point({ throttle: 1, inside: 0.7 }))[0]).toBe('wideOpen');
    expect(ids('mazda_skyactiv_20', point({ throttle: 1, residual: 0.4 }))).toEqual(['diluted']);
    expect(ids('mazda_skyactiv_20', point({ throttle: 0.5, inside: 0.95, residual: 0.4 }))).toEqual(['diluted']);
    expect(explain(effectiveConfig(originalEngine('mazda_skyactiv_20')), point({ throttle: 0.05, inside: 0.4, residual: 0.36 }))).toEqual([{ id: 'rough', values: { burned: 36 } }]);
  });

  it('does not blame the pedal for an engine that holds back with air and fuel enough', () => {
    const petrol = (o: Parameters<typeof point>[0]) => ids('mazda_skyactiv_20', point({ torque: -5, ...o }));
    for (const [throttle, inside] of [[0.3, 0.99], [0.4, 0.85], [0.5, 0.7], [0.7, 0.99], [0.89, 0.99]]) expect(petrol({ throttle, inside })[0], `${throttle} ${inside}`).toBe('holdingBack');
    expect(petrol({ throttle: 0.4, inside: 0.6 })[0]).toBe('braking');
    // Nor is there too much burned gas in it for want of pedal.
    expect(petrol({ throttle: 0.6, inside: 0.99, residual: 0.4 })).toEqual(['diluted']);
    expect(petrol({ throttle: 0.6, inside: 0.99, burned: 0.4 })).toEqual(['broken']);
    const diesel = (throttle: number) => ids('psa_dw10cted4', point({ throttle, torque: -5 }, true))[0];
    expect([0.05, 0.4, 0.5, 0.8].map(diesel)).toEqual(['brakingDiesel', 'brakingDiesel', 'holdingBack', 'holdingBack']);
    // Nor is it for want of air that a diesel burns badly with little pedal: it has no throttle.
    for (const torque of [5, -5]) expect(ids('psa_dw10cted4', point({ throttle: 0.1, inside: 0.56, burned: 0.4, torque }, true))).toEqual(['broken']);
  });

  it('does not take one stopped halfway for settled', () => {
    expect(ids('vw_15etsi', point({ target: 1e5, boost: 0.3e5, settled: false }))).toEqual(['unsettled']);
    expect(ids('vw_15etsi', point({ target: 1e5, burned: 0.1, settled: false }))).toEqual(['unsettled']);
    // One that blew up is broken, settled or not.
    expect(ids('vw_15etsi', point({ torque: NaN, settled: false }))).toEqual(['broken']);
  });

  it('does not call it broken when there is too little pedal, but does when it could not run', () => {
    expect(ids('mazda_skyactiv_20', point({ throttle: 0, torque: -20, eff: -0.5, inside: 0.3, residual: 0.5 }))[0]).toBe('braking');
    expect(ids('mazda_skyactiv_20', point({ throttle: 0.02, inside: 0.3, torque: 3, residual: 0.5 }))).toEqual(['rough']);
    // Hardly any pedal at high speed: the little that burns does so too slowly, and it is still braking.
    expect(ids('yamaha_sr500', point({ throttle: 0, rpm: 6000, torque: -14, inside: 0.16, residual: 0.45, burned: 0.4 }))[0]).toBe('braking');
    expect(ids('yamaha_sr500', point({ throttle: 0, rpm: 6000, torque: -14, inside: 0.16, residual: 0.45, burned: 0 }))).toEqual(['broken']);
    expect(ids('yamaha_sr500', point({ throttle: 1, torque: -14, burned: 0.4 }))).toEqual(['broken']);
    // A touch more pedal and it just about pulls: by jerks, not broken all of a sudden.
    expect(ids('yamaha_sr500', point({ throttle: 0.02, rpm: 6000, torque: 0.1, inside: 0.17, residual: 0.45, burned: 0.4 }))).toEqual(['rough']);
    expect(ids('yamaha_sr500', point({ throttle: 0.02, rpm: 6000, torque: 0.1, inside: 0.17, residual: 0.45, burned: 0 }))).toEqual(['broken']);
    // With the pedal all the way down there is no more to press: an engine that cannot turn itself is broken.
    for (const throttle of [0.95, 1]) {
      expect(ids('mazda_skyactiv_20', point({ throttle, torque: -5 }))).toEqual(['broken']);
      expect(ids('mazda_skyactiv_20', point({ throttle, torque: -5, residual: 0.4 }))).toEqual(['broken']);
      expect(ids('psa_dw10cted4', point({ throttle, torque: -5 }, true))).toEqual(['broken']);
    }
    expect(ids('psa_dw10cted4', point({ throttle: 0.1, torque: -5 }, true))[0]).toBe('brakingDiesel');
    // One that never fires does not pull either, but that is no engine braking.
    expect(ids('mazda_skyactiv_20', point({ torque: -20, burned: 0 }))).toEqual(['broken']);
    const dead = point({ torque: -20 }, true);
    delete dead.diesel!.ignitionAngle;
    expect(ids('psa_dw10cted4', dead)).toEqual(['broken']);
    const e = effectiveConfig(engine('mazda_skyactiv_20', (c) => { c.fuel.equivalenceRatio = 0.5; }));
    if (e.ecu) e.ecu.enabled = false;
    expect(explain(e, point({}))).toEqual([{ id: 'broken' }]);
  });

  it('has a text for everything it says, in both languages, and no other', () => {
    for (const lng of ['en', 'es']) {
      for (const id of SENTENCES) expect(text(lng, `simple.now.${id}`), `${lng} ${id}`).toBeTruthy();
      expect(Object.keys(i18n.getResource(lng, 'translation', 'simple.now')).filter((k) => k !== 'title').sort()).toEqual([...SENTENCES].sort());
    }
  });

  it('gives every text the figures it names', () => {
    const now = [point({}), point({ throttle: 0.2, inside: 0.5 }), point({ throttle: 0.4, inside: 0.9, friction: 200 }), point({ target: 1e5, retard: 9 }), point({ target: 1e5, boost: 0.5e5 }), point({ target: 1e5, boost: 0.5e5, choke: 1.1 }), point({ throttle: 1, residual: 0.4 }), point({ throttle: 0.05, inside: 0.4, residual: 0.4 }), point({ rpm: originalEngine('vw_15etsi').config.ecu!.revLimit })];
    const said = [...now.flatMap((r) => explain(effectiveConfig(originalEngine('vw_15etsi')), r)), ...explain(effectiveConfig(originalEngine('psa_dw10cted4')), point({ target: 1e5, lambda: 2 }, true)), { id: 'turboRestricted' as SentenceId, values: { boost: 0.5 } }];
    for (const lng of ['en', 'es']) {
      const seen = new Set<string>();
      for (const s of said) { seen.add(s.id); expect(i18n.t(`simple.now.${s.id}`, { lng, ...s.values }), `${lng} ${s.id}`).not.toMatch(/\{\{|undefined|NaN/); }
      // Every text with a figure in it has had its turn.
      for (const [id, x] of Object.entries(i18n.getResource(lng, 'translation', 'simple.now') as Record<string, string>)) if (x.includes('{{')) expect([...seen], `${lng} ${id}`).toContain(id);
    }
    const before = point({ target: 1e5, torque: 200, retard: 4 }), after = point({ target: 1e5, torque: 150, eff: 0.25, retard: 12 });
    const values = experimentValues(before, after);
    for (const lng of ['en', 'es']) for (const x of Object.values(EXPERIMENTS).flat()) {
      expect(i18n.t(`simple.experiments.items.${x.text ?? x.id}.result`, { lng, ...values }), `${lng} ${x.id}`).not.toMatch(/\{\{|undefined|NaN/);
    }
  });

  it('works out the figures of an experiment from its two results', async () => {
    await i18n.changeLanguage('en');
    const before = { ...point({ torque: 200, eff: 0.33, retard: 4.2 }), power: 73550, pMax: 60e5 }, after = { ...point({ torque: 150, eff: 0.25, retard: 12 }), power: 36775, pMax: 81e5 };
    expect(experimentValues(before, after)).toEqual({
      forceBefore: '200', forceAfter: '150', powerBefore: '100', powerAfter: '50.0', fuelBefore: '3.3', fuelAfter: '2.5',
      forceLoss: '25', forceGain: '−25', forceShare: '75', powerLoss: '50', heldBefore: '4', held: '12', peakBefore: '60', peakAfter: '81',
    });
    // One that only holds back puts nothing to use.
    expect(experimentValues(before, point({ torque: -5, eff: -0.1 })).fuelAfter).toBe('0.0');
  });
});

describe('the figures written in the experiments\' texts', () => {
  /** The numbers of a text, whatever separates thousands and decimals in its language. */
  const numbers = (lng: string, key: string) => (text(lng, `simple.experiments.items.${key}`)!.match(/\d[\d.,]*/g) ?? []).map((n) => {
    const x = n.replace(/[.,]$/, '');
    return Number(lng === 'es' ? x.replace(/\./g, '').replace(',', '.') : x.replace(/,/g, ''));
  });
  const of = (id: string, key: string) => { const x = EXPERIMENTS[id].find((e) => (e.text ?? e.id) === key)!; return { x, from: originalEngine(id), to: experimentAfter(id, x) }; };

  it('are those of the engines and of the experiments', () => {
    for (const lng of ['en', 'es']) {
      const said = (key: string) => numbers(lng, `${key}.change`);
      for (const [id, key] of [['yamaha_sr500', 'compression'], ['mazda_skyactiv_20', 'lowCompression'], ['vw_15etsi', 'tooMuchCompression']]) {
        const { from, to } = of(id, key);
        expect(said(key), `${lng} ${key}`).toEqual([from.config.cylinders.compressionRatio, to.config.cylinders.compressionRatio]);
      }
      expect(PRESETS.yamaha_sr500.cylinders.compressionRatio).toBe(of('mazda_skyactiv_20', 'lowCompression').to.config.cylinders.compressionRatio);
      for (const [id, key] of [['yamaha_sr500', 'premium'], ['cosworth_ca2006', 'pumpFuel']]) {
        const { from, to } = of(id, key);
        expect(said(key), `${lng} ${key}`).toEqual([from, to].map((s) => PARAMS.find((p) => p.key === 'octane')!.get(s)));
      }
      const { from, to } = of('psa_dw10cted4', 'oldInjection');
      expect(said('oldInjection')).toEqual([from, to].map((s) => PARAMS.find((p) => p.key === 'railPressure')!.get(s)));
      for (const [id, key] of [['mazda_skyactiv_20', 'rev'], ['yamaha_sr500', 'revSingle'], ['psa_dw10cted4', 'revDiesel'], ['cosworth_ca2006', 'slow']]) {
        const { x } = of(id, key);
        expect(said(key), `${lng} ${key}`).toEqual([x.at.rpm, x.to!.rpm]);
      }
      for (const [id, key] of [['yamaha_sr500', 'altitude'], ['vw_15etsi', 'altitudeTurbo']]) expect(numbers(lng, `${key}.title`), `${lng} ${key}`).toEqual([of(id, key).to.extras.altitude]);
      expect(said('mexico')).toEqual([of('cosworth_ca2006', 'mexico').to.extras.altitude]);
      expect(said('barely')).toEqual([100 * of('yamaha_sr500', 'barely').x.to!.throttle]);
      const more = of('psa_dw10cted4', 'moreBoostDiesel');
      const [times, map] = [more.to.config.turbo!.boost / more.from.config.turbo!.boost, more.to.config.ecu!.boost!.z[0] / more.from.config.ecu!.boost!.z[0]];
      expect(said('moreBoostDiesel')).toEqual([Math.round(100 * (times - 1))]);
      expect(map).toBeCloseTo(times, 6);
    }
  });

  it('and so are those of what happened', () => {
    // Every other text only names figures of the results, "of every 10 litres" and Formula 1.
    const expected: Record<string, (x: (typeof EXPERIMENTS)[string][number]) => number[]> = {
      revSingle: (x) => [x.to!.rpm - x.at.rpm],
      pumpFuel: (x) => [x.at.rpm],
      raceCams: (x) => [x.next!],
      roadCams: (x) => [x.at.rpm, x.next!],
      slow: () => [1],
    };
    for (const lng of ['en', 'es']) for (const x of Object.values(EXPERIMENTS).flat()) {
      const key = x.text ?? x.id;
      expect(numbers(lng, `${key}.result`).filter((n) => n !== 10), `${lng} ${key}`).toEqual(expected[key]?.(x) ?? []);
    }
  });
});
