import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/**
 * A number to type in. It counts when it is finished (Enter, leaving the field, or each press of its
 * arrows): a half-typed one (1 on the way to 1500) never reaches what is computed with it. One out
 * of range becomes the nearest that is in it, there in the field to be seen.
 */
export function NumField({ label, value, onChange, min, max, step, unit }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; unit?: string }) {
  /** What is being typed; null: the value itself. */
  const [text, setText] = useState<string | null>(null);
  useEffect(() => setText(null), [value]);
  const input = useRef<HTMLInputElement>(null);
  const commit = () => {
    const typed = input.current!.value;
    const v = typed !== '' && Number.isFinite(Number(typed)) ? Math.min(Math.max(Number(typed), min), max) : value;
    setText(null);
    if (v !== value) onChange(v);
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
      <input ref={input} type="number" className="num-input" min={min} max={max} step={step} value={text ?? String(value)}
        onChange={(e) => setText(e.target.value)}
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
