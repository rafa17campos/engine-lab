import { useEffect, useState } from 'react';

/**
 * A number to type in. It counts when it is finished, on Enter or on leaving the field, and only
 * within its range: a half-typed one (1 on the way to 1500) never reaches what is computed with it.
 */
export function NumField({ label, value, onChange, min, max, step, unit }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; unit?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (text !== '' && Number.isFinite(v) && v >= min && v <= max && v !== value) onChange(v);
    // Back to the value in use; if the new one is taken, it comes in with it.
    setText(String(value));
  };
  return (
    <label>
      {label}
      <input type="number" className="num-input" min={min} max={max} step={step} value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
        onBlur={commit} />
      {unit}
    </label>
  );
}
