import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { type FieldEvent, fieldStep } from './typing';

/**
 * A number to type in. It counts when it is finished (Enter, leaving the field, or each press of its
 * arrows): a half-typed one (1 on the way to 1500) never reaches what is computed with it. One out
 * of range becomes the nearest that is in it, there in the field to be seen.
 */
export function NumField({ label, value, onChange, min, max, step, unit, disabled }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; unit?: string; disabled?: boolean }) {
  /** What is being typed; null: the value itself. */
  const [text, setText] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const on = (event: FieldEvent) => {
    const { text, send } = fieldStep(event, value, min, max);
    setText(text);
    if (send !== undefined) onChange(send);
  };
  useEffect(() => on({ kind: 'given' }), [value]);
  const commit = () => {
    // Taken off the page while being typed in, there is nothing to finish.
    if (input.current) on({ kind: 'finished', shown: input.current.value });
  };
  // The browser's own `change`, which comes when a number is finished; React's comes with every key.
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => {
    const el = input.current!;
    const finished = () => latest.current();
    el.addEventListener('change', finished);
    return () => el.removeEventListener('change', finished);
  }, []);
  return (
    <label title={`${min} – ${max}${unit ? ` ${unit}` : ''}`}>
      {label}
      <input ref={input} type="number" className="num-input" min={min} max={max} step={step} disabled={disabled} value={text ?? String(value)}
        onChange={(e) => on({ kind: 'typed', text: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
        onBlur={commit} />
      {unit}
    </label>
  );
}

/**
 * Finish the number being typed, if there is one, before starting something that uses it: a tap on a
 * button or a pedal does not always take the focus away from the field. The page has it on return.
 */
export function finishTyping() {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement) flushSync(() => el.blur());
}

/**
 * For a button that starts something with the settings on screen: gives them as they are once a number
 * still being typed counts, not as they were when the button was drawn.
 */
export function useFinished<T>(settings: T): () => T {
  const latest = useRef(settings);
  latest.current = settings;
  return () => { finishTyping(); return latest.current; };
}
