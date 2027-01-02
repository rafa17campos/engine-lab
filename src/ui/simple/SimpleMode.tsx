import { memo, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { knockAtEdge } from '../../core/diagnostics';
import { EngineView, strokeOf } from '../EngineView';
import type { UiState } from '../params';
import type { Learned } from '../roadTab';
import { Spinner, StaleZone } from '../stale';
import type { Failure, PointOutput, useSimulation } from '../useSimulation';
import { Controls } from './Controls';
import { DriveScreen, type Driving } from './DriveScreen';
import { EngineCards } from './EngineCards';
import { Experiments } from './Experiments';
import { FigureTiles } from './FigureTiles';
import { Failed, isLong, PassingButton } from './Failed';
import { Now } from './Now';
import type { SimpleModeState } from './useSimpleMode';

/** Something the visitor started in the complete mode that is still going. */
export interface Job {
  id: 'learn' | 'calibrate' | 'repair' | 'design' | 'test';
  busy: boolean;
  stop: () => void;
}

interface Props {
  ui: UiState;
  sim: ReturnType<typeof useSimulation>;
  simple: SimpleModeState;
  /** The last result; `current` if it is for the engine as it is now. */
  out: PointOutput | null;
  current: boolean;
  /** It has been for another one long enough to say so. */
  stale: boolean;
  /** Why the last thing computed failed, if nothing is being computed since. */
  error: Failure | null;
  onRetry: () => void;
  /** All there could be, always in the same order. */
  jobs: Job[];
  /** How learning to drive this engine ended, if it has and it is still to be told. */
  learned: Learned | null;
  /** What it takes to drive the engine on screen, while it is being driven. */
  driving: Driving;
  onDrive: () => void;
  /** Crank position of the animation, in degrees from the start of the trace. */
  index: number;
  playing: boolean;
  setPlaying: (on: boolean) => void;
  soundOn: boolean;
  setSoundOn: (on: boolean) => void;
  onMove: (key: 'throttle' | 'rpm', value: number) => void;
  /** The language switch, shared with the complete mode. */
  language: React.ReactNode;
  sourceUrl?: string;
  /** Something to tell of the engine loaded. */
  notice: React.ReactNode;
}

/** The whole app on one screen, for someone who knows nothing about engines. */
export function SimpleMode({ ui, sim, simple, out, current, error, onRetry, jobs, learned, driving, onDrive, stale, index, playing, setPlaying, soundOn, setSoundOn, onMove, language, sourceUrl, notice }: Props) {
  const { t } = useTranslation();
  const now = useRef<HTMLHeadingElement>(null);
  const failed = !!error && !current;
  /** The experiments only take figures computed from nothing. */
  const fresh = current && out?.fresh ? out : null;
  const busy = !failed && (!out || stale);
  const old = stale || failed;
  const long = isLong(sim.live?.seconds);
  // Back from driving: to the button that led there, where the page was.
  const driveButton = useRef<HTMLButtonElement>(null);
  const left = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (simple.wheel || left.current === null) return;
    window.scrollTo(0, left.current);
    left.current = null;
    driveButton.current?.focus({ preventScroll: true });
  }, [simple.wheel]);
  const running = jobs.filter((j) => j.busy).map((j, i) => <p key={i}><Spinner /> <span>{t(`simple.jobs.${j.id}`)}</span> <PassingButton then={simple.title} aria-label={t(`simple.stopJob.${j.id}`)} onClick={j.stop}>{t('simple.stop')}</PassingButton></p>);
  if (learned) running.push(<p key="learned"><span aria-hidden>{learned.ok ? '✓' : '⚠'}</span> <span>{t(learned.ok ? 'simple.learned' : 'simple.notLearned')}</span></p>);
  if (simple.wheel) {
    const back = () => simple.drive(null);
    return (
      <div className="app simple">
        <header>
          <h1 ref={simple.title} tabIndex={-1}>{t('app.title')}</h1>
          <div className="header-controls">
            {language}
            <button className="primary" aria-label={t('simple.drive.leaveLong')} onClick={back}><span aria-hidden>←</span> {t('simple.drive.leave')}</button>
          </div>
        </header>
        <DriveScreen ui={ui} simple={simple} driving={driving} failed={learned?.ok === false} wheel={simple.wheel} />
        <div className="simple-actions simple-drive-end"><button onClick={back}><span aria-hidden>←</span> {t('simple.drive.leaveLong')}</button></div>
      </div>
    );
  }
  return (
    <div className="app simple">
      <header>
        <h1 ref={simple.title} tabIndex={-1}>{t('app.title')}</h1>
        <div className="header-controls">
          {language}
          <button className="primary" title={t('simple.leaveHelp')} onClick={() => simple.show(false)}>{t('simple.leave')} <span className="simple-arrow" aria-hidden>→</span></button>
        </div>
      </header>
      {notice}
      {running.length ? <div className="simple-intro simple-jobs" role="status">{running}</div> : <p className="simple-intro">{t('simple.intro')}</p>}
      <EngineCards current={simple.own ? null : ui.presetId} own={simple.state.own} open={simple.state.open} unsaved={simple.unsaved} removed={simple.removed}
        onPick={simple.pickEngine} onPickOwn={simple.pickOwn} onRemove={simple.removeOwn} onUndo={simple.undoRemove} />
      <main className="simple-main">
        <div className="simple-look">
          <Drawing out={out} stale={old} failed={failed} index={index} playing={playing} setPlaying={setPlaying} />
          <StaleZone stale={stale} className="simple-figures-zone"><FigureTiles r={failed ? undefined : out?.result} /></StaleZone>
        </div>
        <Controls ui={ui} onMove={onMove} />
        <div className="simple-actions">
          <button disabled={!out} title={t('anim.soundHelp')} onClick={() => setSoundOn(!soundOn)}>
            <span aria-hidden>{soundOn ? '🔇' : '🔊'}</span> {t(soundOn ? 'simple.controls.quiet' : 'simple.controls.hear')}
          </button>
          <button ref={driveButton} title={t('simple.drive.help')} onClick={() => { left.current = window.scrollY; onDrive(); }}><span aria-hidden>🛞</span> {t('simple.drive.open')}</button>
        </div>
        <section className="simple-now card">
          <div className="simple-now-head">
            <h2 ref={now} tabIndex={-1}>{t('simple.now.title')}</h2>
            <span className={`simple-busy${busy ? ' on' : ''}`} role="status">{busy && <><Spinner /> {t(long ? 'simple.computingLong' : 'simple.computing')}</>}</span>
            {busy && long && <PassingButton then={now} className="simple-stop" aria-label={t('simple.stopPoint')} onClick={sim.stopPoint}>{t('simple.stop')}</PassingButton>}
          </div>
          {failed ? <Failed then={now} unloaded={error?.unloaded} onRetry={onRetry} /> : <StaleZone stale={stale}><Now out={out} /></StaleZone>}
        </section>
      </main>
      <Experiments ui={ui} sim={sim} out={fresh} failed={fresh ? null : error} told={failed} onRetry={onRetry} simple={simple} />
      <footer className="hint">
        <p>{t('simple.about')} {t('about.license')}{sourceUrl && <> <a href={sourceUrl} target="_blank" rel="noreferrer">{t('about.source')}</a></>}</p>
      </footer>
    </div>
  );
}

/** The cutaway with the stroke it is on, or its place while the first point computes. */
const Drawing = memo(function Drawing({ out, stale, failed, index, playing, setPlaying }: { out: PointOutput | null; stale: boolean; failed: boolean; index: number; playing: boolean; setPlaying: (on: boolean) => void }) {
  const { t } = useTranslation();
  const r = out?.result;
  const theta = r?.trace ? r.trace.theta[Math.min(index, r.trace.theta.length - 1)] : -180;
  return (
    <div className="simple-drawing">
      <div className="simple-stage">
        {r?.trace
          ? <StaleZone stale={stale}><EngineView drawingOnly config={out!.config} trace={r.trace} index={index} sparkAngle={r.sparkAngle} diesel={r.diesel} knock={r.knock} knockEdge={knockAtEdge(out!.config, r)} ecu={r.ecu} rpm={r.rpm} /></StaleZone>
          : <p>{failed ? '⚠' : <><Spinner /> {t('simple.first')}</>}</p>}
        <span className="simple-slow">{t('simple.slowMotion')}</span>
        <button className="simple-play" aria-label={t(playing ? 'simple.controls.pause' : 'simple.controls.play')} onClick={() => setPlaying(!playing)}><span aria-hidden>{playing ? '❚❚' : '▶'}</span></button>
      </div>
      <p className="simple-stroke">{r && t(`simple.strokes.${strokeOf(theta)}`)}</p>
    </div>
  );
});
