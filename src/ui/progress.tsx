import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { num } from './format';

/** A long job under way: how far it has got. */
export interface JobProgress {
  done: number;
  total: number;
  /** performance.now() when it started. */
  startedAt: number;
}

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Seconds left at the pace so far, rounded to 5 s; null until there is enough to go on.
 * `f` is the fraction of the work done in `elapsed` seconds; `ready` says the pace can be trusted (by default
 * from 10 %). `idle`: seconds since that work was measured, already spent on what is left.
 */
export function timeLeft(f: number, elapsed: number, ready = f >= 0.1 && elapsed >= 10, idle = 0): number | null {
  return ready && f > 0 ? Math.max(5, Math.ceil(((elapsed * (1 - f)) / f - idle) / 5) * 5) : null;
}

/** How far the learning has got and, once there is enough to go on, how long is left. */
export function LearnProgress({ done, total, startedAt, label, work, ready, lastAt }: {
  done: number;
  total: number;
  startedAt: number;
  label?: string;
  /** Fraction of the work done, when steps do not all cost the same (defaults to done / total). */
  work?: number;
  /** The pace can already be trusted (defaults to 10 % of the work). */
  ready?: boolean;
  /**
   * performance.now() when the last step finished. Steps that finish in bursts (many cores at once)
   * would make the pace look slow between bursts: it is measured up to the last step instead.
   */
  lastAt?: number;
}) {
  const { t } = useTranslation();
  // Ticks every second, so the clock moves between steps of a slow job.
  const [, tick] = useState(0);
  useEffect(() => {
    const h = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, []);
  const now = performance.now();
  const elapsed = (now - startedAt) / 1000;
  const f = work ?? (total > 0 ? done / total : 0);
  const left = lastAt === undefined ? timeLeft(f, elapsed, ready) : timeLeft(f, (lastAt - startedAt) / 1000, ready, (now - lastAt) / 1000);
  return (
    // The clock ticks every second: read out it would never stop, so only the label is.
    <div className="learn-progress">
      <div className="bar" role="progressbar" aria-label={label ?? t('road.map.learning')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f * 100)}>
        <div style={{ width: `${(f * 100).toFixed(1)}%` }} />
      </div>
      <span className="hint">
        {label && <><span role="status">{label}</span> · </>}
        {t('road.map.progress', { percent: num(f * 100, 0), elapsed: clock(elapsed) })}
        {' · '}
        {left === null ? t('road.map.etaPending') : t('road.map.eta', { left: clock(left) })}
      </span>
    </div>
  );
}

