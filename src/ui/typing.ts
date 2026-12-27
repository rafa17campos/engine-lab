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

/** What it holds after an event, and the number to hand on, if there is a new one. */
export function fieldStep(event: FieldEvent, value: number, min: number, max: number): { text: string | null; send?: number } {
  if (event.kind === 'typed') return { text: event.text };
  if (event.kind === 'given') return { text: null };
  const typed = event.shown.trim() === '' ? NaN : Number(event.shown);
  // What is no number leaves the value there was; one out of range, the nearest that is in it.
  const v = Number.isFinite(typed) ? Math.min(Math.max(typed, min), max) : value;
  return v === value ? { text: null } : { text: null, send: v };
}
