import type { EngineConfig } from '../src/core/config';
import { diagnoseGeometry, diagnoseResult } from '../src/core/diagnostics';
import type { CycleResult } from '../src/core/simulator';
import { explain, type SentenceId } from '../src/ui/simple/explain';

/** Where what the simple mode says of a result and its diagnosis cannot both be right. */
export function contradictions(e: EngineConfig, r: CycleResult): string[] {
  const said = explain(e, r).map((s) => s.id), found = [...diagnoseGeometry(e), ...diagnoseResult(e, r)];
  const says = (...ids: SentenceId[]) => ids.some((id) => said.includes(id));
  const finds = (...ids: string[]) => found.some((d) => ids.includes(d.id));
  const stalls = found.some((d) => d.severity === 'stall' || d.severity === 'impossible');
  const brakes = says('braking', 'brakingDiesel'), stuck = says('broken', 'unsettled', 'rough', 'diluted');
  const wrong: [string, boolean][] = [
    ['a stall it does not tell', stalls && !brakes && !stuck],
    ['a fault nobody finds', says('broken', 'rough', 'diluted') && !stalls],
    ['it brakes, but pulls', brakes && r.torque >= 0],
    ['no harm, with damage', says('knockHeld') && found.some((d) => d.severity === 'damage')],
    ['a turbo that delivers, but falls short', says('turbo', 'turboDiesel') && finds('boostShort')],
    ['a turbo that falls short, but delivers', says('turboShort', 'turboNone', 'turboChoked', 'turboRestricted') && !finds('boostShort')],
    ['clean, with smoke', says('dieselLimit', 'dieselLean') && finds('smoke')],
    ['smoke nobody finds', says('dieselSmoke') && !finds('smoke')],
    ['knock nobody finds', says('knock', 'knockEdge') && !finds('knock', 'knockLimit', 'knockEdge')],
    // The diagnosis can call any knock `knock`, held at its edge or not: the sentence that goes with it is either.
    ['knock it does not tell', finds('knock', 'knockLimit', 'knockEdge') && !says('knock', 'knockEdge') && !brakes && !stuck],
    ['knock at the edge, past all its retard', says('knockEdge') && finds('knockLimit')],
  ];
  return wrong.filter(([, is]) => is).map(([what]) => `${what}: says ${said.join(', ')}; finds ${found.map((d) => d.id).join(', ')}`);
}
