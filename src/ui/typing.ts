/**
 * What a number field does with what happens to it: a number counts when it is finished, and only
 * then. The field (numField.tsx) keeps `text`, what is being typed (null: nothing, it shows its value).
 */
export type FieldEvent =
  | { kind: 'typed'; text: string }
  /** Finished, with this in the field: Enter, its arrows, leaving it, or an action that uses the number. */
  | { kind: 'finished'; shown: string }
  /** Another value from outside. */
  | { kind: 'given' };

/** A number as someone writes it, with a decimal comma or a typographic minus too; undefined if it is none, or nothing. */
export function typedNumber(text: string): number | undefined {
  const v = text.trim() === '' ? NaN : Number(text.replace(',', '.').replace('−', '-'));
  return Number.isFinite(v) ? v : undefined;
}

/** What it holds after an event, and the number to hand on, if there is a new one. */
export function fieldStep(event: FieldEvent, value: number, min: number, max: number): { text: string | null; send?: number } {
  if (event.kind === 'typed') return { text: event.text };
  if (event.kind === 'given') return { text: null };
  const typed = typedNumber(event.shown);
  // What is no number leaves the value there was; one out of range, the nearest that is in it.
  const v = typed === undefined ? value : Math.min(Math.max(typed, min), max);
  return v === value ? { text: null } : { text: null, send: v };
}
