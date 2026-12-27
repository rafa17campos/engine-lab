/** The last seconds of what the panel charts. */

/** Seconds the charts show, and how often a point is kept, s. */
export const HISTORY = 10;
const EVERY = 1 / 50;

/** What is kept: rpm, km/h, N·m, both pedals in % and bar. The only list of them: the rings, what is pushed and the charts go by these names. */
export const KINDS = ['rpm', 'speed', 'torque', 'gas', 'brake', 'boost'] as const;
export type Kind = (typeof KINDS)[number];

/** A ring of fixed length for each figure. */
export class History {
  readonly size = Math.ceil(HISTORY / EVERY) + 2;
  readonly t = new Float64Array(this.size);
  readonly values = Object.fromEntries(KINDS.map((k) => [k, new Float32Array(this.size)])) as Record<Kind, Float32Array>;
  private head = 0;
  count = 0;

  clear() { this.count = 0; }

  /** Keep these figures, unless the last ones are too recent. */
  push(t: number, v: Record<Kind, number>) {
    if (this.count && t - this.t[this.head] < EVERY) return;
    this.head = (this.head + 1) % this.size;
    this.t[this.head] = t;
    for (const k of KINDS) this.values[k][this.head] = v[k];
    this.count = Math.min(this.count + 1, this.size);
  }

  /** Index of the i-th point back from the newest. */
  back(i: number): number { return (this.head - i + this.size) % this.size; }
}
