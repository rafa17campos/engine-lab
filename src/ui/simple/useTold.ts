import { useEffect, useRef } from 'react';
import type { Learned, useRoad } from '../roadTab';

/**
 * How learning to drive the engine on screen ended, while there is still that to tell. It has been told
 * once the visitor leaves the screen (`place`; null where it is not told) or the engine it was told on.
 */
export function useTold({ learned, mapKeyNow, forget }: ReturnType<typeof useRoad>, place: string | null): Learned | null {
  const told = place !== null && learned?.key === mapKeyNow ? learned : null;
  const said = useRef<{ learned: Learned; here: string } | null>(null);
  const here = `${place} ${mapKeyNow}`;
  useEffect(() => {
    if (said.current && said.current.here !== here) forget(said.current.learned);
    said.current = told && { learned: told, here };
  }, [told, here]); // eslint-disable-line react-hooks/exhaustive-deps
  return told;
}
