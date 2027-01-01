/** Cells selected in an ECU map, from the one it started on (i0, j0) to the one it reaches: i along the rpm, j up the load. */
export interface Selection { i0: number; j0: number; i1: number; j1: number }

const STEPS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/**
 * The selection after an arrow key, in a map of `columns` by `rows`; undefined for any other key. With
 * shift it grows or shrinks; without, it is the next cell. With nothing selected, it starts at `from`.
 */
export function moveSelection(sel: Selection | null, key: string, extend: boolean, from: { i: number; j: number }, columns: number, rows: number): Selection | undefined {
  const step = Object.hasOwn(STEPS, key) ? STEPS[key] : undefined;
  if (!step) return undefined;
  if (!sel) return { i0: from.i, j0: from.j, i1: from.i, j1: from.j };
  const inside = (v: number, n: number) => Math.min(Math.max(v, 0), n - 1);
  const i = inside(sel.i1 + step[0], columns), j = inside(sel.j1 + step[1], rows);
  return extend ? { ...sel, i1: i, j1: j } : { i0: i, j0: j, i1: i, j1: j };
}
