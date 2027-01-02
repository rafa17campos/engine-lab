import { useTranslation } from 'react-i18next';
import { SettleNote, settleNotes, SLOW_POINT_CYCLES } from '../core/settling';
import type { LivePoint } from './useSimulation';
import { figures, num } from './format';
import { Spinner } from './stale';

/**
 * A point that takes long to settle says why while it runs: what is still moving (the
 * turbo, the knock control, an oscillation), where it is heading and how long it may take.
 * It keeps going until it settles or the user stops it (and sees the point as it is then).
 * Shown once it passes the cycles a normal point needs.
 */
export function SettlePanel({ live, onStop }: { live: LivePoint | null; onStop: () => void }) {
  const { t } = useTranslation();
  if (!live || live.settling.imep.length < SLOW_POINT_CYCLES) return null;
  const log = live.settling;
  const n = log.imep.length;
  const perCycle = live.seconds / n;
  const notes = settleNotes(log, live.config);
  const left = Math.max(0, ...notes.map((x) => x.values.cyclesLeft ?? 0));
  const known = notes.some((x) => x.values.cyclesLeft !== undefined);
  const eta = known ? t('settle.eta', { seconds: num(Math.max(1, left * perCycle), 0), engine: num(engineSeconds(live, left), 1) }) : t('settle.stillGoing');
  return (
    <div className="settle-panel card">
      {/* Read out once: the figures below change with every cycle. */}
      <span className="sr-only" role="status">{t('settle.slow')}</span>
      <p className="settle-title">
        <Spinner /> <b>{t('settle.title', { n, seconds: num(live.seconds, 0), engine: num(engineSeconds(live, n), 1) })}</b>
        <button className="settle-stop" onClick={onStop} title={t('settle.stopHelp')}>■ {t('settle.stop')}</button>
      </p>
      <ul>
        {notes.map((x) => (
          <li key={x.id} className={x.damage ? 'damage' : ''}>{noteText(t, x)}</li>
        ))}
        {!notes.length && <li>{t('settle.nothingObvious')}</li>}
      </ul>
      <p className="hint">{eta}</p>
      <div className="settle-charts">
        {log.turboSpeed && <Spark label={t('settle.chartTurbo')} values={log.turboSpeed.map((v) => v / 1000)} digits={0} />}
        <Spark label={t('settle.chartImep')} values={log.imep.map((v) => v / 1e5)} digits={1} />
      </div>
    </div>
  );
}

/** Seconds of the engine's own running that so many cycles take (two turns each). */
const engineSeconds = (live: LivePoint, cycles: number) => (cycles * 120) / live.config.operating.rpm;

type T = ReturnType<typeof useTranslation>['t'];

function noteText(t: T, x: SettleNote): string {
  const v = figures(x.values);
  const parts = [t(`settle.notes.${x.id}`, v)];
  if (x.values.projected !== undefined) parts.push(t(x.values.tip !== undefined ? 'settle.notes.projectedBurst' : 'settle.notes.projected', v));
  if (x.values.decaying !== undefined) parts.push(t(x.values.decaying ? 'settle.notes.dying' : x.id === 'turboOscillating' ? 'settle.notes.sustainedTurbo' : 'settle.notes.sustainedEngine'));
  return parts.join(' ');
}

/** First cycles left out of the charts: they move from the starting guess, not from the engine. */
const CHART_SKIP = 6;

/** A cycle-by-cycle line, with its last value and its range. */
function Spark({ label, values: all, digits }: { label: string; values: number[]; digits: number }) {
  const values = all.length > 2 * CHART_SKIP ? all.slice(CHART_SKIP) : all;
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || Math.abs(hi) || 1;
  const W = 200, H = 44;
  const pts = values.map((v, i) => `${((i / Math.max(values.length - 1, 1)) * W).toFixed(1)},${(H - 3 - ((v - lo) / span) * (H - 6)).toFixed(1)}`).join(' ');
  return (
    <figure className="settle-spark">
      <figcaption>
        {label}: <b>{num(values[values.length - 1], digits)}</b> <span className="hint">({num(lo, digits)}–{num(hi, digits)})</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
        <polyline points={pts} fill="none" stroke="var(--series-1)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
    </figure>
  );
}
