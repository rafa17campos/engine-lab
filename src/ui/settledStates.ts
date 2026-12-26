import { EngineConfig, firingOffsets } from '../core/config';
import { startFrom } from '../core/analysis';
import type { WarmStart } from '../core/simulator';

/**
 * Engines worth starting one from where another settled: the same one, changed or not, with each
 * cylinder at the same point of its cycle. The core checks for itself that the state fits
 * (`WarmStart.layout`).
 */
const engineKey = (e: EngineConfig) => [e.name, e.cylinders.count, e.fuel.id, ...firingOffsets(e)].join(' ');

/**
 * Where the quick runs of an engine last settled, by `Key` (the speed in a dyno sweep), for the next
 * ones to start there. Full runs neither start from here nor leave anything.
 */
export class SettledStates<Key> {
  private engine = '';
  private states = new Map<Key, { of: EngineConfig; state: WarmStart }>();

  /** The state for a run to start from, if there is one for this engine. */
  from(e: EngineConfig, key: Key, quick: boolean): WarmStart | undefined {
    const kept = quick && this.engine === engineKey(e) ? this.states.get(key) : undefined;
    return kept && startFrom(e, kept.of, kept.state);
  }

  /** Keep where a run settled; one that did not (no `state`) leaves nothing to start from. */
  keep(e: EngineConfig, key: Key, quick: boolean, state: WarmStart | undefined) {
    if (!quick) return;
    const engine = engineKey(e);
    if (this.engine !== engine) {
      this.engine = engine;
      this.states.clear();
    }
    if (state) this.states.set(key, { of: e, state });
    else this.states.delete(key);
  }
}
