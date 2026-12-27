import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { CycleResult } from '../../core/simulator';
import { effectiveConfig, type UiState } from '../params';
import { Spinner } from '../stale';
import type { PointOutput, useSimulation } from '../useSimulation';
import { Experiment, experimentBefore, EXPERIMENTS } from './experiments';
import { experimentValues, figures } from './figures';
import type { SimpleModeState } from './useSimpleMode';

const COLUMNS = ['force', 'power', 'fuel'] as const;

/** The "Try this" buttons of the engine on screen and, once one is pressed, what it did. */
export function Experiments({ ui, sim, out, simple }: { ui: UiState; sim: ReturnType<typeof useSimulation>; /** The result for the engine as it is now; null while it computes. */ out: PointOutput | null; simple: SimpleModeState }) {
  const { t } = useTranslation();
  const list = EXPERIMENTS[ui.presetId] ?? [];
  const running = simple.experiment ? list.find((x) => x.id === simple.state.applied!.id) : undefined;
  if (simple.own) return <section className="simple-try"><h2>{t('simple.experiments.title')}</h2><p className="note">{t('simple.experiments.own')}</p></section>;
  return (
    <section className="simple-try">
      <h2>{t('simple.experiments.title')}</h2>
      <p className="note">{t('simple.experiments.intro')}</p>
      {running && <Running key={`${ui.presetId} ${running.id}`} x={running} here={simple.experiment === 'here'} ui={ui} sim={sim} out={out} onUndo={simple.undoExperiment} />}
      <ul className="simple-try-list">
        {list.map((x) => (
          <li key={x.id}>
            <button aria-pressed={running === x} onClick={() => simple.runExperiment(x.id)}>
              <b>{t(`simple.experiments.items.${x.text ?? x.id}.title`)}</b>
              <span>{t(`simple.experiments.items.${x.text ?? x.id}.change`)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Running({ x, here, ui, sim, out, onUndo }: { x: Experiment; here: boolean; ui: UiState; sim: ReturnType<typeof useSimulation>; out: PointOutput | null; onUndo: () => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const key = `simple.experiments.items.${x.text ?? x.id}`;
  // With its change on, the engine is compared with itself without it, wherever it is running now.
  const { rpm, throttle } = ui.config.operating;
  const beforeConfig = useMemo(() => effectiveConfig(experimentBefore(ui.presetId, x, x.change ? { rpm, throttle } : x.at)), [ui.presetId, x, rpm, throttle]);
  const before = sim.referenceFor(beforeConfig, true);
  useEffect(() => {
    if (before) return;
    const h = setTimeout(() => sim.runReference(beforeConfig, true, true), 200);
    return () => clearTimeout(h);
  }, [beforeConfig]); // eslint-disable-line react-hooks/exhaustive-deps
  // It opens above the buttons: into view if the one pressed was further down.
  useEffect(() => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.current?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }, []);
  const after = out?.result;
  const ready = before && after;
  const cell = (r: CycleResult | undefined, c: (typeof COLUMNS)[number]) => {
    if (!r) return '…';
    const value = figures(r)[c];
    return c === 'force' ? `${value} N·m` : c === 'power' ? `${value} ${t('units.hp')}` : t('simple.experiments.litres', { value });
  };
  return (
    <div className="simple-result card" ref={box}>
      <div className="simple-result-head">
        <h3>{t(`${key}.title`)}</h3>
        <button onClick={onUndo}>↺ {t('simple.experiments.undo')}</button>
      </div>
      <p>{t(`${key}.change`)} <b>{here && t(`simple.experiments.look.${x.watch}`)}</b></p>
      <table>
        <thead><tr><td /><th scope="col">{t('simple.experiments.before')}</th><th scope="col">{t('simple.experiments.after')}</th></tr></thead>
        <tbody>
          {COLUMNS.map((c) => (
            <tr key={c} className={here && c === x.watch ? 'watch' : undefined}>
              <th scope="row">{t(`simple.figures.${c}`)}</th>
              <td>{cell(before, c)}</td>
              <td>{cell(after, c)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="simple-result-text" aria-live="polite">
        {!here ? <p>{t('simple.experiments.moved')}</p>
          : ready ? <p><b>{t('simple.experiments.happened')}.</b> {t(`${key}.result`, experimentValues(before, after))}</p>
            : <p className="note"><Spinner /> {t('simple.experiments.computing')}</p>}
      </div>
    </div>
  );
}
