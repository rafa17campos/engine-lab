import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mapKey } from '../src/core/engineMap';
import i18n from '../src/ui/i18n';
import { mapHash } from '../src/ui/mapCache';
import { originalEngine } from '../src/ui/originalEngine';
import { changed } from '../src/ui/edits';
import { effectiveConfig, PARAMS, type UiState } from '../src/ui/params';
import { type DriveStatus, driveStatus, engineToDrive } from '../src/ui/simple/drive';
import { SIMPLE_ENGINES } from '../src/ui/simple/engines';
import { experimentAfter, EXPERIMENTS } from '../src/ui/simple/experiments';

const key = (s: UiState) => mapKey(effectiveConfig(s));

describe('driving from the simple mode', () => {
  const ui = originalEngine('vw_15etsi');
  const at = (o: Partial<Parameters<typeof driveStatus>[0]> = {}) => driveStatus({ map: null, key: 'this', checked: true, learning: null, ui, wheel: 'asIs', experiment: null, own: false, ...o });

  it('only drives an engine on its own map', () => {
    expect(at({ map: { key: 'this' } })).toBe('ready');
    for (const o of [{}, { checked: false }, { learning: 'this' }, { learning: 'another' }, { own: true }, { experiment: 'noTurbo' }, { wheel: 'before' as const }]) expect(at({ ...o, map: { key: 'another' } }), JSON.stringify(o)).not.toBe('ready');
  });

  it('drives while something else is being learned, if it can', () => {
    for (const learning of ['this', 'another']) expect(at({ map: { key: 'this' }, learning })).toBe('ready');
    expect(at({ learning: 'this' })).toBe('learning');
    expect(at({ learning: 'this', checked: false })).toBe('learning');
  });

  it('never shows the learning of another engine as this one\'s', () => {
    for (const o of [{}, { own: true }, { experiment: 'noTurbo' }, { experiment: 'noTurbo', wheel: 'before' as const }, { map: { key: 'another' } }]) {
      expect(at({ ...o, learning: 'another' }), JSON.stringify(o)).toBe('learningOther');
      // It may have its map all the same: it is looked for first.
      expect(at({ ...o, learning: 'another', checked: false }), JSON.stringify(o)).toBe('checking');
    }
  });

  it('says why there is no map, once it has been looked for', () => {
    expect(at({ checked: false, own: true })).toBe('checking');
    expect(at({ own: true })).toBe('own');
    expect(at({ experiment: 'noTurbo' })).toBe('changed');
    // A card as it comes brings its map, also without the experiment: it could not be fetched.
    expect(at()).toBe('missing');
    expect(at({ experiment: 'noTurbo', wheel: 'before' })).toBe('missing');
    // An experiment that only moves the engine leaves it as it comes.
    const mazda = originalEngine('mazda_skyactiv_20');
    expect(at({ ui: mazda, experiment: 'rev' })).toBe('missing');
    expect(at({ ui: mazda, experiment: 'lowCompression' })).toBe('changed');
  });

  it('brings the map of every card, whatever only moves it, and none for what changes it', () => {
    const read = (file: string) => JSON.parse(new TextDecoder().decode(readFileSync(`public/maps/${file}.json`)));
    const shipped = new Set(read('index') as string[]);
    for (const { id } of SIMPLE_ENGINES) {
      const hash = mapHash(key(originalEngine(id)));
      expect(shipped.has(hash), id).toBe(true);
      expect(read(hash).key, id).toBe(key(originalEngine(id)));
      for (const x of EXPERIMENTS[id]) {
        const after = experimentAfter(id, x);
        expect(shipped.has(mapHash(key(after))), `${id} ${x.id}`).toBe(!x.change);
        // Without the change it is the card, and the engine on screen keeps it.
        const was = JSON.stringify(after);
        expect(key(engineToDrive(after, 'before')), `${id} ${x.id}`).toBe(key(originalEngine(id)));
        expect(engineToDrive(after, 'asIs')).toBe(after);
        expect(JSON.stringify(after)).toBe(was);
      }
    }
  });

  it('learns the visitor\'s own on the other fuel or with the ECU off, and has the card\'s map again once back', () => {
    const fuel = PARAMS.find((p) => p.key === 'fuelType')!, card = originalEngine('psa_dw10cted4');
    const petrol = changed(card, fuel, 'gasoline'), off = originalEngine('yamaha_sr500');
    off.config.ecu!.enabled = false;
    expect(new Set([card, petrol, originalEngine('yamaha_sr500'), off].map(key)).size).toBe(4);
    for (const s of [petrol, off]) expect(at({ ui: s, key: key(s), own: true, map: { key: key(originalEngine(s.presetId)) } })).toBe('own');
    expect(key(changed(petrol, fuel, 'diesel'))).toBe(key(card));
  });

  it('says that an experiment changes nothing only where the model gives the same', () => {
    // tests/simpleExperiments.test.ts holds these two to it.
    expect(Object.entries(EXPERIMENTS).flatMap(([id, list]) => list.filter((x) => x.nothing).map((x) => `${id} ${x.text ?? x.id}`))).toEqual(['yamaha_sr500 premium', 'cosworth_ca2006 pumpFuel']);
  });

  it('has a text for every reason, in both languages', () => {
    const reasons: DriveStatus[] = ['checking', 'learning', 'learningOther', 'changed', 'own', 'missing'];
    for (const lng of ['en', 'es']) for (const r of reasons) expect(i18n.getResource(lng, 'translation', `simple.drive.${r}`), `${lng} ${r}`).toBeTruthy();
  });
});
