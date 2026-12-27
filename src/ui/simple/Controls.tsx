import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { num } from '../format';
import type { UiState } from '../params';
import { controlRange, FLAT_OUT, PEDAL_STEP, RPM_STEP } from './engines';

function Dial({ label, text, value, min, max, step, onChange }: { label: string; text: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <label className="simple-dial">
      <span className="simple-dial-head"><span>{label}</span> <b>{text}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={text}
        style={{ '--filled': `${(100 * (value - min)) / (max - min || 1)}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

/** The two things that can be moved: the pedal and the engine speed. */
export const Controls = memo(function Controls({ ui, onMove }: { ui: UiState; onMove: (key: 'throttle' | 'rpm', value: number) => void }) {
  const { t } = useTranslation();
  const { rpm, throttle } = ui.config.operating;
  const range = controlRange(ui);
  const word = throttle < 0.005 ? 'released' : throttle < 0.35 ? 'little' : throttle < 0.7 ? 'half' : throttle < FLAT_OUT ? 'much' : 'floored';
  return (
    <div className="simple-controls card" role="group" aria-label={t('simple.controls.label')}>
      <Dial label={t('simple.controls.pedal')} text={`${num(100 * throttle)} % · ${t(`simple.controls.${word}`)}`} value={Math.round(100 * throttle)} min={100 * range.pedal[0]} max={100 * range.pedal[1]} step={100 * PEDAL_STEP} onChange={(v) => onMove('throttle', v)} />
      <Dial label={t('simple.controls.speed')} text={t('simple.controls.rpm', { value: num(rpm) })} value={rpm} min={range.rpm[0]} max={range.rpm[1]} step={RPM_STEP} onChange={(v) => onMove('rpm', v)} />
    </div>
  );
});
