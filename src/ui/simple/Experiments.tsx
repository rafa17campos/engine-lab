import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { CycleResult } from '../../core/simulator';
import { effectiveConfig, type UiState } from '../params';
import { Spinner } from '../stale';
import type { Failure, PointOutput, useSimulation } from '../useSimulation';
import { Experiment, experimentBefore, EXPERIMENTS } from './experiments';
import { experimentValues, figures } from './figures';
import { Failed, isLong, PassingButton } from './Failed';
import type { SimpleModeState } from './useSimpleMode';

const COLUMNS = ['force', 'power', 'fuel'] as const;

/** The "Try this" buttons of the engine on screen and, once one is pressed, what it did. */
export function Experiments({ ui, sim, out, failed, told, onRetry, simple }: { ui: UiState; sim: ReturnType<typeof useSimulation>; /** The result for the engine as it is now; null while it computes. */ out: PointOutput | null; /** It could not be computed. */ failed: Failure | null; /** And the screen says so somewhere else. */ told: boolean; onRetry: () => void; simple: SimpleModeState }) {
  const { t } = useTranslation();
  const list = EXPERIMENTS[ui.presetId] ?? [];
  const buttons = useRef<HTMLUListElement>(null);
  const running = simple.experiment ? list.find((x) => x.id === simple.state.applied!.id) : undefined;
  if (simple.own) return <section className="simple-try"><h2>{t('simple.experiments.title')}</h2><p className="note">{t('simple.experiments.own')}</p></section>;
  return (
    <section className="simple-try">
      <h2>{t('simple.experiments.title')}</h2>
      <p className="note">{t('simple.experiments.intro')}</p>
      {running && <Running key={`${ui.presetId} ${running.id}`} x={running} here={simple.experiment === 'here'} ui={ui} sim={sim} out={out} failed={failed} told={told} onRetry={onRetry} onUndo={() => {
        // The button pressed goes with its box: the keyboard goes back to the experiment's.
        buttons.current?.querySelector<HTMLElement>(`[data-try="${running.id}"]`)?.focus({ preventScroll: true });
        simple.undoExperiment();
      }} />}
      <ul className="simple-try-list" ref={buttons}>
        {list.map((x) => (
          <li key={x.id}>
            <button data-try={x.id} aria-pressed={running === x} onClick={() => simple.runExperiment(x.id)}>
              <b>{t(`simple.experiments.items.${x.text ?? x.id}.title`)}</b>
              <span>{t(`simple.experiments.items.${x.text ?? x.id}.change`)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Running({ x, here, ui, sim, out, failed, told, onRetry, onUndo }: { x: Experiment; here: boolean; ui: UiState; sim: ReturnType<typeof useSimulation>; out: PointOutput | null; failed: Failure | null; told: boolean; onRetry: () => void; onUndo: () => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const key = `simple.experiments.items.${x.text ?? x.id}`;
  // With its change on, the engine is compared with itself without it, wherever it is running now.
  const { rpm, throttle } = ui.config.operating;
  const beforeConfig = useMemo(() => effectiveConfig(experimentBefore(ui.presetId, x, x.change ? { rpm, throttle } : x.at)), [ui.presetId, x, rpm, throttle]);
  // Looked up only when there may be a new one: it turns the engine into text, and this renders on every frame.
  const before = useMemo(() => sim.referenceFor(beforeConfig, true, true), [beforeConfig, sim.references]); // eslint-disable-line react-hooks/exhaustive-deps
  const compute = () => sim.runReference(beforeConfig, true, true);
  useEffect(() => {
    // One stopped halfway the last time gets another go.
    if (before?.converged) return;
    const h = setTimeout(compute, 200);
    // Nobody waits for it any more, and it could take minutes.
    return () => { clearTimeout(h); sim.cancelReference(); };
  }, [beforeConfig]); // eslint-disable-line react-hooks/exhaustive-deps
  // It opens above the buttons: into view if the one pressed was further down.
  useEffect(() => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.current?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }, []);
  const after = out?.result;
  const ready = before && after;
  const failedBefore = useMemo(() => (before ? undefined : sim.referenceError(beforeConfig, true, true)), [before, beforeConfig, sim.referenceErrors]); // eslint-disable-line react-hooks/exhaustive-deps
  const long = (sim.referenceBusy && isLong(sim.referenceSeconds)) || (!after && isLong(sim.live?.seconds));
  const cell = (r: CycleResult | undefined, c: (typeof COLUMNS)[number], none: boolean) => {
    if (!r) return none ? '—' : '…';
    const value = figures(r)[c];
    return c === 'force' ? `${value} N·m` : c === 'power' ? `${value} ${t('units.hp')}` : t('simple.experiments.litres', { value });
  };
  return (
    <div className="simple-result card" ref={box}>
      <div className="simple-result-head">
        <h3 ref={title} tabIndex={-1}>{t(`${key}.title`)}</h3>
        <button onClick={onUndo}>↺ {t('simple.experiments.undo')}</button>
      </div>
      <p>{t(`${key}.change`)} <b>{here && t(`simple.experiments.look.${x.watch}`)}</b></p>
      <table>
        <thead><tr><td /><th scope="col">{t('simple.experiments.before')}</th><th scope="col">{t('simple.experiments.after')}</th></tr></thead>
        <tbody>
          {COLUMNS.map((c) => (
            <tr key={c} className={here && c === x.watch ? 'watch' : undefined}>
              <th scope="row">{t(`simple.figures.${c}`)}</th>
              <td>{cell(before, c, !!failedBefore)}</td>
              <td>{cell(after, c, !!failed)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* A failure is an alert of its own, or silent if told somewhere else: outside what is read as it changes. */}
      {(failed || failedBefore) && <Failed then={title} unloaded={failed?.unloaded || failedBefore?.unloaded} quiet={told} onRetry={() => { if (failed) onRetry(); if (!before?.converged) compute(); }} />}
      <div className={failed || failedBefore ? undefined : 'simple-result-text'} aria-live="polite">
        {failed || failedBefore ? null
          : ready && !(before.converged && after.converged) ? <p>{t('simple.experiments.unsettled')}</p>
          : !here ? <p>{t('simple.experiments.moved')}</p>
          : ready ? <p><b>{t('simple.experiments.happened')}.</b> {t(`${key}.result`, experimentValues(before, after))}</p>
            : <p className="note"><Spinner /> {t('simple.experiments.computing')}</p>}
        {long && <PassingButton then={title} className="simple-stop" aria-label={t('simple.stopBoth')} onClick={() => { sim.stopPoint(); sim.stopReference(); }}>{t('simple.stop')}</PassingButton>}
      </div>
    </div>
  );
}
