import { cloneConfig } from '../core/config';
import { PRESETS } from '../core/engines/presets';
import type { UiState } from './params';

/** An engine as it comes, at its own operating point. */
export function originalEngine(presetId = 'yamaha_sr500'): UiState {
  return { presetId, config: cloneConfig(PRESETS[presetId]), extras: { frictionScale: 1, altitude: 0 } };
}

export const sameState = (a: UiState, b: UiState) => JSON.stringify(a.config) === JSON.stringify(b.config) && JSON.stringify(a.extras) === JSON.stringify(b.extras);
