/**
 * Whether the audio thread keeps up, from the share of its time the sound takes (one check a second).
 * Past half of it, it drops the oversampling; if for several checks in a row that is not enough
 * either, it is too slow (one slow second is some other program, not the device).
 */
const HEAVY = 0.5, TOO_HEAVY = 0.7;
/** Checks in a row past the last one before giving up. */
const PATIENCE = 4;

export interface Load {
  /** Oversampling. */
  over: 1 | 2;
  /** Checks in a row too heavy without it. */
  slow: number;
  tooSlow: boolean;
}

export const LIGHT: Load = { over: 2, slow: 0, tooSlow: false };

export function nextLoad(was: Load, load: number): Load {
  const slow = was.over === 1 && load > TOO_HEAVY ? was.slow + 1 : 0;
  return { over: load > HEAVY ? 1 : was.over, slow, tooSlow: slow >= PATIENCE };
}
