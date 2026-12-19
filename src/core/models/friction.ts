/** Chen-Flynn friction mean effective pressure, Pa. */
export function chenFlynnFmep(f: { a: number; b: number; c: number; d: number }, pMax: number, meanPistonSpeed: number): number {
  const bar = f.a + f.b * (pMax / 1e5) + f.c * meanPistonSpeed + f.d * meanPistonSpeed * meanPistonSpeed;
  return bar * 1e5;
}
