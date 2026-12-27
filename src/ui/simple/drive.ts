import { originalEngine } from '../originalEngine';
import type { UiState } from '../params';
import { EXPERIMENTS } from './experiments';

/** What is at the wheel of the simple mode: the engine on screen, or that one without the experiment it has on. */
export type Wheel = 'asIs' | 'before';

/** The engine to drive. The one on screen is not touched: it is still there, as it was, on the way back. */
export const engineToDrive = <T extends UiState>(ui: T, wheel: Wheel | null): T | UiState => (wheel === 'before' ? originalEngine(ui.presetId) : ui);

/**
 * How driving stands: 'ready' only with this very engine's map. Without one, why: another engine has the
 * learning taken up; an experiment's change or the visitor's own make an engine to be learned; one that
 * comes with its map could not get it.
 */
export type DriveStatus = 'ready' | 'checking' | 'learning' | 'learningOther' | 'changed' | 'own' | 'missing';

export function driveStatus(o: {
  map: { key: string } | null;
  /** Of the engine to drive. */
  key: string;
  /** It has been looked for. */
  checked: boolean;
  /** The engine being learned, which may be another. */
  learning: string | null;
  ui: UiState;
  wheel: Wheel;
  /** The experiment on, if any. */
  experiment: string | null;
  own: boolean;
}): DriveStatus {
  // With a map in hand, whatever is being learned goes on in the background.
  if (o.map?.key === o.key) return 'ready';
  if (o.learning === o.key) return 'learning';
  if (!o.checked) return 'checking';
  if (o.learning !== null) return 'learningOther';
  if (o.wheel === 'before') return 'missing';
  if (o.own) return 'own';
  return o.experiment && EXPERIMENTS[o.ui.presetId]?.find((x) => x.id === o.experiment)?.change ? 'changed' : 'missing';
}
