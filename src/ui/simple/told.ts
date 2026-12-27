import { useLayoutEffect, useRef } from 'react';
import type { Learned, useRoad } from '../roadTab';

/** Where the visitor is: the screen, null if it says nothing of how learning ended, and the engine on it, by the key of its map. */
export interface Here { place: string | null; key: string }
/** What has been told, and where. */
export type Said = { learned: Learned; here: Here } | null;

/** What there is to tell here: only of this engine, and never that it could not be learned if it has its map. */
export const toTell = (learned: Learned | null, { place, key }: Here, map: { key: string } | null): Learned | null =>
  (place !== null && learned?.key === key && (learned.ok || map?.key !== key) ? learned : null);

/** With `now` being told here, what has been said, and what is `over`: told on another screen or engine, which the visitor has left. */
export function tell(before: Said, now: Learned | null, here: Here): { said: Said; over: Learned | null } {
  const left = before !== null && (before.here.place !== here.place || before.here.key !== here.key);
  return { said: now && { learned: now, here }, over: left ? before.learned : null };
}

/** How learning to drive the engine on screen ended, while there is still that to tell at `place`. */
export function useTold({ learned, mapKeyNow: key, map, forget }: ReturnType<typeof useRoad>, place: string | null): Learned | null {
  const now = toTell(learned, { place, key }, map);
  const said = useRef<Said>(null);
  // Before the new screen is painted, so that it does not show there for a moment.
  useLayoutEffect(() => {
    const x = tell(said.current, now, { place, key });
    said.current = x.said;
    if (x.over) forget(x.over);
  }, [now, place, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return now;
}
