import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { CVT, defaultVehicle, DRIVE, ecoLine, DriveSample, DriveSpec, fullLoadRpms, Gearbox, GEARBOXES, needsFullLoad, PedalPoint, ShiftMode, ShiftPlan, ShiftSpec, Vehicle } from '../core/drive';
import { Band, LineChart, Series } from './charts/LineChart';
import { gearName, num } from './format';
import type { EngineMap } from '../core/engineMap';
import { EngineSound, SoundPoint } from './sound';
import type { useSimulation } from './useSimulation';
import { Intro } from './intro';
import type { MapStatus } from './mapCache';
import { LearnProgress } from './progress';
import type { useRoad } from './roadTab';
import { LivePanel } from './live/livePanel';
import { useLiveSound } from './live/soundPoints';
import { NumField, useFinished } from './numField';

const C1 = 'var(--series-1)', C2 = 'var(--series-2)', C3 = 'var(--series-3)';
const DURATIONS = [3, 5, 8, 12, 20];

type PedalPreset = 'floor' | 'tipInOut' | 'blip' | 'ramp' | 'lift';

/** Pedal sequences to start from (times scale with the test length). */
function pedalPreset(kind: PedalPreset, d: number): PedalPoint[] {
  switch (kind) {
    case 'floor': return [{ t: 0, pedal: 0.15 }, { t: 0.3, pedal: 0.15 }, { t: 0.35, pedal: 1 }];
    case 'tipInOut': return [{ t: 0, pedal: 0.15 }, { t: 0.3, pedal: 0.15 }, { t: 0.35, pedal: 1 }, { t: 0.6 * d, pedal: 1 }, { t: 0.6 * d + 0.05, pedal: 0 }];
    case 'blip': return [{ t: 0, pedal: 0 }, { t: 0.5, pedal: 0 }, { t: 0.55, pedal: 1 }, { t: 0.9, pedal: 1 }, { t: 0.95, pedal: 0 }, { t: 0.5 * d, pedal: 0 }, { t: 0.5 * d + 0.05, pedal: 1 }, { t: 0.5 * d + 1.2, pedal: 1 }, { t: 0.5 * d + 1.25, pedal: 0 }];
    case 'ramp': return [{ t: 0, pedal: 0.1 }, { t: d, pedal: 1 }];
    case 'lift': return [{ t: 0, pedal: 1 }, { t: 0.4 * d, pedal: 1 }, { t: 0.4 * d + 0.05, pedal: 0 }];
  }
}

export interface DriveData {
  samples: DriveSample[];
  sounds: SoundPoint[];
  config: EngineConfig;
  spec: DriveSpec;
  done: boolean;
  /** Why it stopped before its end, if it did. */
  error?: string;
  stalled?: boolean;
  computeSeconds?: number;
  /** Time spent settling the starting point before the first cycle. */
  setupSeconds?: number;
  /** Wall-clock start, for the live speed while computing. */
  startedAt: number;
  /** Full-pedal sweep for the change points, running across the pool before the test. */
  preparing?: { done: number; total: number };
  shiftPlan?: ShiftPlan;
  /** The full-pedal curve came from the learned map rather than a sweep. */
  planFromMap?: boolean;
}

const BOXES: Gearbox[] = ['fixed', 'manual', 'amt', 'dct', 'seamless', 'dog', 'cvt'];
/** Change-time choices of a geared box, in order (the default first in GEARBOXES). */
const boxTimes = (b: Gearbox) => (b === 'fixed' || b === 'cvt' ? [] : [...GEARBOXES[b].times].sort((x, y) => x - y));
const geared = (b: Gearbox) => b !== 'fixed' && b !== 'cvt';

export type DriveView = 'live' | 'full';

/** The test's settings and results live in the app, so they survive switching tabs. */
/** `placed`: counts the engines put in the place of the one loaded, which can be of the same preset (`App`). */
export function useDrive(sim: ReturnType<typeof useSimulation>, presetId: string, placed: number, sound: React.MutableRefObject<EngineSound | null>, revLimit?: number) {
  const defaultShiftRpm = () => Math.round(((revLimit ?? 6000) * 0.75) / 100) * 100;
  const [shift, setShift] = useState<ShiftSpec>(() => ({ box: 'fixed', mode: 'optimal', rpm: defaultShiftRpm(), time: 0.3, torqueCut: true, blip: true }));
  const [vehicle, setVehicle] = useState<Vehicle>(() => defaultVehicle(presetId));
  const [duration, setDuration] = useState(8);
  const [pedal, setPedal] = useState<PedalPoint[]>(() => pedalPreset('floor', 8));
  const [startRpm, setStartRpm] = useState(1500);
  const finished = useFinished({ vehicle, shift, startRpm });
  const [data, setData] = useState<DriveData | null>(null);
  // Real time or full model, once chosen; until then, real time if the engine has a map.
  const [view, setView] = useState<DriveView | null>(null);
  useEffect(() => {
    // A test still being computed, or heard, is of the engine before.
    sim.prep.cancel();
    sim.drive.cancel();
    sound.current?.stopPull();
    setView(null);
    setData(null);
  }, [presetId, placed]); // eslint-disable-line react-hooks/exhaustive-deps
  // The car stays while the preset does: to try the original, or a variant of it, in the same one.
  useEffect(() => {
    setVehicle(defaultVehicle(presetId));
    setShift((s) => ({ ...s, rpm: defaultShiftRpm() }));
  }, [presetId]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * `map`: this engine's learned map, if there is one: its top row is the full-pedal torque
   * (which saves the sweep), and the CVT's line of least fuel comes from it.
   */
  const run = (config: EngineConfig, map?: EngineMap | null) => {
    const { vehicle, shift, startRpm } = finished();
    // A map that finishes learning meanwhile must not take the test off the screen.
    setView('full');
    const car = vehicle.mode === 'car';
    const fullLoad = map ? map.rpms.map((rpm, i) => ({ rpm, torque: map.points[i][map.pedals.length - 1].torque })) : undefined;
    const spec: DriveSpec = {
      vehicle, pedal, duration,
      startRpm: car ? startRpm : Math.min(startRpm, DRIVE.idleRpm + 50),
      shift: car && shift.box !== 'fixed' ? { ...shift, map: shift.box === 'cvt' && shift.cvtTarget === 'eco' && map ? map : undefined } : undefined,
    };
    const d: DriveData = { samples: [], sounds: [], config, spec, done: false, startedAt: performance.now() };
    setData(d);
    if (needsFullLoad(spec) && fullLoad) {
      spec.shift!.fullLoad = fullLoad;
      d.planFromMap = true;
      start(d);
    } else if (needsFullLoad(spec)) {
      // The full-pedal sweep has independent points: across the pool first, then the test.
      const rpms = fullLoadRpms(config);
      const torques: number[] = [];
      d.preparing = { done: 0, total: rpms.length };
      setData({ ...d });
      sim.prep.run(
        rpms.map((rpm) => ({ kind: 'fullLoad' as const, config, rpm, quick: false })),
        (i, m) => { torques[i] = m.torque; d.preparing = { done: d.preparing!.done + 1, total: rpms.length }; setData({ ...d }); },
        () => { spec.shift!.fullLoad = rpms.map((rpm, i) => ({ rpm, torque: torques[i] })); d.preparing = undefined; start(d); },
        (message) => setData({ ...d, preparing: undefined, done: true, error: message }),
      );
    } else start(d);
  };
  const start = (d: DriveData) => {
    const { config, spec } = d;
    sim.drive.run({ kind: 'drive', config, spec }, (m) => {
      if (m.kind === 'progress') {
        if (m.plan) d.shiftPlan = m.plan;
        if (m.setupSeconds !== undefined) d.setupSeconds = (performance.now() - d.startedAt) / 1000;
        for (const c of m.cycles) {
          d.samples.push(c.sample);
          if (c.sound) d.sounds.push(c.sound);
        }
        setData({ ...d });
      } else if (m.kind === 'drive') {
        // Wall-clock times, the parallel preparation included.
        setData({ ...d, done: true, stalled: m.stalled, shiftPlan: m.shiftPlan ?? d.shiftPlan, computeSeconds: (performance.now() - d.startedAt) / 1000, setupSeconds: d.setupSeconds ?? m.setupSeconds });
      } else if (m.kind === 'error') {
        setData({ ...d, done: true, error: m.message, computeSeconds: (performance.now() - d.startedAt) / 1000 });
      }
    });
  };
  const stop = () => {
    sim.prep.cancel();
    sim.drive.cancel();
    setData((d) => (d ? { ...d, done: true, computeSeconds: (performance.now() - d.startedAt) / 1000 } : d));
  };

  /** Live or full; a test being played stays with the full model. */
  const show = (v: DriveView) => {
    if (v !== 'full') sound.current?.stopPull();
    setView(v);
  };

  // Playback with sound; the charts follow the time being heard.
  const [playAt, setPlayAt] = useState<number | null>(null);
  const play = () => {
    if (playAt !== null) { sound.current?.stopPull(); return; }
    if (!data?.samples.length || data.sounds.length !== data.samples.length) return;
    sound.current ??= new EngineSound();
    const last = data.samples[data.samples.length - 1];
    setPlayAt(0);
    sound.current.playSequence(data.sounds, data.samples.map((s) => s.t), last.t + last.dt, data.config, () => setPlayAt(null));
  };
  const playing = playAt !== null;
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const t = sound.current?.clipTime();
      if (t !== null && t !== undefined) setPlayAt(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  return { view, setView: show, vehicle, setVehicle, shift, setShift, duration, setDuration, pedal, setPedal, startRpm, setStartRpm, data, run, stop, busy: sim.drive.busy || sim.prep.busy, play, playAt };
}

/** Index of the cycle running at time t. */
function sampleAt(samples: DriveSample[], t: number): number {
  let lo = 0, hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].t <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Which of the two ways to drive is on screen: until one is chosen, real time if the engine has its map. */
export const driveView = (drive: ReturnType<typeof useDrive>, status: MapStatus): DriveView => drive.view ?? (status === 'ready' || status === 'checking' ? 'live' : 'full');

/**
 * Two ways to drive: in real time on the learned map, or a pedal drawn beforehand through the full
 * model. Without a map of this very engine there is no real time until it is learned.
 */
export function DriveTab({ drive, config, stale, road, presetId, sound, onDriving }: { drive: ReturnType<typeof useDrive>; config: EngineConfig; stale: boolean; road: ReturnType<typeof useRoad>; presetId: string; sound: React.MutableRefObject<EngineSound | null>; onDriving?: (on: boolean) => void }) {
  const { t } = useTranslation();
  const map = road.status === 'ready' ? road.map : null;
  const view = driveView(drive, road.status);
  // Here and not in the tab's own view: an engine just changed can take that one off the screen while its map is looked for.
  const finished = useFinished({ config, map });
  const run = () => { const { config, map } = finished(); drive.run(config, map); };
  const learning = road.status === 'learning' || road.status === 'learningOther';
  const learn = () => { drive.setView('live'); road.learn(); };
  const liveSound = useLiveSound(road.soundPool, config, view === 'live' ? map : null);
  return (
    <div className="tab-body drive-tab">
      <div className="toolbar live-views">
        <div className="seg" role="group" aria-label={t('live.views.label')}>
          {(['live', 'full'] as const).map((k) => (
            <button key={k} className={view === k ? 'active' : ''} aria-pressed={view === k} onClick={() => drive.setView(k)}>{t(`live.views.${k}`)}</button>
          ))}
        </div>
        <span className="hint">{t(`live.views.${view}Help`)}</span>
      </div>
      {view === 'full' && !map && road.status !== 'checking' && (
        <p className="hint">{learning ? t(`road.map.${road.status}`) : <>{t('live.noMap.short')} <button className="link small" onClick={learn}>{t('live.noMap.learn')}</button></>}</p>
      )}
      {view === 'live' && road.status === 'checking' && <p className="hint" role="status">{t('live.noMap.checking')}</p>}
      {view === 'live' && !map && road.status !== 'checking' && (
        <div className={`learn-box ${road.status}`}>
          <div>
            <strong>{t(learning ? `road.map.${road.status}` : 'live.noMap.title')}</strong>
            {learning && road.progress && <LearnProgress {...road.progress} />}
            <div className="hint">{t('live.noMap.text')}</div>
          </div>
          {learning
            ? <button onClick={road.cancelLearn}>■ {t(road.status === 'learning' ? 'road.map.cancel' : 'road.map.cancelOther')}</button>
            : <button className="primary" onClick={learn}>{t('live.noMap.learn')}</button>}
          <button onClick={() => drive.setView('full')}>{t('live.noMap.full')}</button>
          {road.learnError && <span className="warn-text">⚠ {road.learnError}</span>}
        </div>
      )}
      {view === 'live' && map && (
        <>
          <LivePanel engine={config} map={map} vehicle={drive.vehicle} sound={liveSound} presetId={presetId} onAudible={(on) => sound.current?.hush(on)} onRunning={onDriving} />
          <details className="drive-more">
            <summary>{t('live.vehicle')}</summary>
            <VehicleFields vehicle={drive.vehicle} onChange={drive.setVehicle} mass />
          </details>
        </>
      )}
      {view === 'full' && <FullDrive drive={drive} config={config} stale={stale} engineMap={map} onRun={run} />}
    </div>
  );
}

/** The vehicle's figures that change how it drives. */
function VehicleFields({ vehicle: v, onChange, mass }: { vehicle: Vehicle; onChange: (v: Vehicle) => void; mass?: boolean }) {
  const { t } = useTranslation();
  const field = (key: 'mass' | 'engineInertia' | 'dragArea' | 'wheelRadius', label: string, unit: string, min: number, max: number, step: number) => (
    <NumField label={t(label)} value={v[key]} min={min} max={max} step={step} unit={unit} onChange={(x) => onChange({ ...v, [key]: x })} />
  );
  return (
    <>
      <div className="toolbar">
        {mass && field('mass', 'drive.mass', 'kg', 50, 5000, 10)}
        {field('engineInertia', 'drive.inertia', 'kg·m²', 0.005, 2, 0.01)}
        {field('dragArea', 'drive.dragArea', 'm²', 0.1, 3, 0.05)}
        {field('wheelRadius', 'drive.wheel', 'm', 0.15, 0.6, 0.01)}
      </div>
      <p className="hint">{t('drive.inertiaHelp')}</p>
    </>
  );
}

function FullDrive({ drive, config, stale, engineMap, onRun }: { drive: ReturnType<typeof useDrive>; config: EngineConfig; stale: boolean; engineMap?: EngineMap | null; onRun: () => void }) {
  const { t } = useTranslation();
  const { vehicle: v, setVehicle, data } = drive;
  const turbo = !!config.turbo?.enabled;
  const diesel = !!data?.samples.some((s) => s.injectionStart !== undefined);
  const set = (p: Partial<Vehicle>) => setVehicle({ ...v, ...p });
  const [hoverX, setHoverX] = useState<number | null>(null);

  const s = data?.samples ?? [];
  const time = useMemo(() => s.map((x) => x.t), [s.length, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const series = useMemo(() => {
    const line = (id: string, label: string, color: string, f: (x: DriveSample) => number, dashed = false): Series => ({ id, label, color, x: time, y: s.map(f), dashed });
    return {
      rpm: [line('rpm', t('drive.rpm'), C1, (x) => x.rpm)],
      speed: [line('speed', t('drive.speed'), C1, (x) => x.speed * 3.6)],
      gear: [line('gear', t('drive.gear'), C1, (x) => x.gear)],
      ratio: [line('ratio', t('drive.ratio'), C1, (x) => x.ratio)],
      torque: [line('torque', t('drive.engineTorque'), C1, (x) => x.torque), line('load', t('drive.loadTorque'), C2, (x) => x.loadTorque, true)],
      boost: [line('boost', t('drive.boost'), C1, (x) => x.boost / 1e5), line('target', t('drive.target'), C2, (x) => x.target / 1e5, true)],
      spark: diesel
        ? [line('soi', t('drive.injection'), C1, (x) => x.injectionStart ?? 0)]
        : [line('spark', t('drive.spark'), C1, (x) => x.spark ?? 0), line('retard', t('drive.retard'), C2, (x) => -x.knockRetard, true)],
      pedal: [line('pedal', t('drive.pedal'), C1, (x) => x.pedal * 100), line('throttle', t('drive.throttle'), C3, (x) => x.throttle * 100, true)],
    };
  }, [time, t, diesel]); // eslint-disable-line react-hooks/exhaustive-deps
  // Fuel cut periods as bands.
  const bands = useMemo(() => {
    const out: Band[] = [];
    const band = (from: number, to: number, kind: 'limiter' | 'overrun' | 'shift'): Band => ({ from, to, label: t(`drive.cut.${kind}`), kind: kind === 'limiter' ? 'alert' : 'zone' });
    let cur: { from: number; kind: 'limiter' | 'overrun' | 'shift' } | null = null;
    for (const x of s) {
      if (cur && x.cut !== cur.kind) { out.push(band(cur.from, x.t, cur.kind)); cur = null; }
      if (x.cut && !cur) cur = { from: x.t, kind: x.cut };
    }
    if (cur && s.length) out.push(band(cur.from, s[s.length - 1].t + s[s.length - 1].dt, cur.kind));
    // Gear changes: clutch out and slipping, as one neutral band each.
    let from: number | null = null;
    let assist: DriveSample['assist'];
    const label = (gear: number) => t('drive.clutch.change', { gear }) + (assist ? ` · ${t(`drive.assist.${assist}`)}` : '');
    for (const x of s) {
      if (x.clutch !== 'locked' && from === null) { from = x.t; assist = undefined; }
      if (from !== null && x.assist) assist = x.assist;
      if (x.clutch === 'locked' && from !== null) { out.push({ from, to: x.t, label: label(x.gear), kind: 'zone' }); from = null; }
    }
    if (from !== null && s.length) out.push({ from, to: s[s.length - 1].t + s[s.length - 1].dt, label: label(s[s.length - 1].gear), kind: 'zone' });
    return out;
  }, [time, t]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each gear change: from the cycle the gear (or the clutch) starts changing until locked again.
  const changes = useMemo(() => {
    const out: { from: number; to: number; t: number; rpmBefore: number; rpmAfter: number; gap: number; length: number; loss: number; assist?: DriveSample['assist'] }[] = [];
    let cur: (typeof out)[number] | null = null;
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1], x = s[i];
      if (!cur && x.gear > 0 && (x.gear !== a.gear || (x.clutch !== 'locked' && a.clutch === 'locked'))) {
        cur = { from: a.gear, to: x.gear, t: x.t, rpmBefore: a.rpm, rpmAfter: x.rpm, gap: 0, length: 0, loss: a.changeLoss };
      }
      if (cur) {
        if (x.clutch === 'open') cur.gap += x.dt;
        if (x.assist) cur.assist = x.assist;
        if (x.gear !== cur.from) cur.to = x.gear;
        if (x.clutch === 'locked') {
          cur.length = x.t - cur.t;
          cur.rpmAfter = x.rpm;
          cur.loss = x.changeLoss - cur.loss;
          out.push(cur);
          cur = null;
        }
      }
    }
    return out;
  }, [time]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = data?.spec.duration ?? drive.duration;
  const xDomain: [number, number] = [0, total];
  const at = drive.playAt;
  const common = {
    xLabel: t('drive.time'),
    xDomain,
    bands,
    vlines: at !== null ? [{ x: at, label: `▶ ${num(at, 1)} s`, kind: 'current' as const }] : [],
    syncX: hoverX,
    onHoverX: setHoverX,
    hideXLabel: true,
    height: 160,
  };
  const now = s.length ? s[at !== null ? sampleAt(s, at) : s.length - 1] : null;
  const simulated = s.length ? s[s.length - 1].t + s[s.length - 1].dt : 0;
  const elapsed = data ? (data.computeSeconds ?? (performance.now() - data.startedAt) / 1000) : 0;
  // The transient itself, without settling the starting point.
  const running = Math.max(elapsed - (data?.setupSeconds ?? 0), 0);

  return (
    <>
      <Intro text={t('drive.intro')} />
      <div className="toolbar drive-setup">
        <div className="seg" role="group" aria-label={t('drive.mode')}>
          {(['car', 'neutral'] as const).map((m) => (
            <button key={m} className={v.mode === m ? 'active' : ''} aria-pressed={v.mode === m} onClick={() => set({ mode: m })}>{t(`drive.modes.${m}`)}</button>
          ))}
        </div>
        {v.mode === 'car' && (
          <>
            <label>
              {t('drive.shift.box')}
              <select value={drive.shift.box} onChange={(e) => { const b = e.target.value as Gearbox; drive.setShift({ ...drive.shift, box: b, time: geared(b) ? GEARBOXES[b as keyof typeof GEARBOXES].times[0] : drive.shift.time }); }}>
                {BOXES.map((b) => <option key={b} value={b}>{t(`drive.shift.boxes.${b}`)}</option>)}
              </select>
            </label>
            {geared(drive.shift.box) && (
              <label>
                {t('drive.shift.mode')}
                <select value={drive.shift.mode} onChange={(e) => drive.setShift({ ...drive.shift, mode: e.target.value as ShiftMode })}>
                  {(['optimal', 'rpm'] as ShiftMode[]).map((m) => <option key={m} value={m}>{t(`drive.shift.modes.${m}`)}</option>)}
                </select>
              </label>
            )}
            {drive.shift.box === 'cvt' && (
              <label title={engineMap ? undefined : t('drive.shift.cvtNeedsMap')}>
                {t('drive.shift.cvtTarget')}
                <select value={engineMap ? drive.shift.cvtTarget ?? 'power' : 'power'} onChange={(e) => drive.setShift({ ...drive.shift, cvtTarget: e.target.value as 'power' | 'eco' })}>
                  <option value="power">{t('drive.shift.cvtTargets.power')}</option>
                  <option value="eco" disabled={!engineMap}>{t('drive.shift.cvtTargets.eco')}{engineMap ? '' : ` (${t('drive.shift.cvtNeedsMapShort')})`}</option>
                </select>
              </label>
            )}
            {geared(drive.shift.box) && drive.shift.mode === 'rpm' && (
              <NumField label={t('drive.shift.at')} value={drive.shift.rpm} min={1000} max={25000} step={100} unit="rpm" onChange={(rpm) => drive.setShift({ ...drive.shift, rpm })} />
            )}
            {boxTimes(drive.shift.box).length > 1 && (
              <label title={t(`drive.shift.timeHelp.${drive.shift.box}`)}>
                {t(`drive.shift.timeLabel.${drive.shift.box}`)}
                <select value={drive.shift.time} onChange={(e) => drive.setShift({ ...drive.shift, time: Number(e.target.value) })}>
                  {boxTimes(drive.shift.box).map((x) => <option key={x} value={x}>{num(x, 2)} s</option>)}
                </select>
              </label>
            )}
            {drive.shift.box === 'dct' && (
              <label className="check" title={t('drive.shift.torqueCutHelp')}>
                <input type="checkbox" checked={drive.shift.torqueCut !== false} onChange={(e) => drive.setShift({ ...drive.shift, torqueCut: e.target.checked })} /> {t('drive.shift.torqueCut')}
              </label>
            )}
            {geared(drive.shift.box) && drive.shift.box !== 'seamless' && (
              <label className="check" title={t('drive.shift.blipHelp')}>
                <input type="checkbox" checked={drive.shift.blip !== false} onChange={(e) => drive.setShift({ ...drive.shift, blip: e.target.checked })} /> {t('drive.shift.blip')}
              </label>
            )}
            <label>
              {t(drive.shift.box === 'fixed' ? 'drive.gear' : drive.shift.box === 'cvt' ? 'drive.shift.startSpeed' : 'drive.shift.startGear')}
              <select value={v.gear} onChange={(e) => set({ gear: Number(e.target.value) })}>
                {v.gears.map((g, i) => <option key={i} value={i}>{t('drive.gearN', { gear: gearName(t, i + 1), ratio: num(g, 1), kmh: num(((1000 * Math.PI) / 30) * v.wheelRadius / g * 3.6, 0) })}</option>)}
              </select>
            </label>
            <NumField label={t('drive.mass')} value={v.mass} min={50} max={5000} step={10} unit="kg" onChange={(x) => set({ mass: x })} />
            <NumField label={t('drive.startRpm')} value={drive.startRpm} min={800} max={20000} step={100} unit="rpm" onChange={drive.setStartRpm} />
          </>
        )}
        <label>
          {t('drive.duration')}
          <select value={drive.duration} onChange={(e) => drive.setDuration(Number(e.target.value))}>
            {DURATIONS.map((d) => <option key={d} value={d}>{d} s</option>)}
          </select>
        </label>
        <details className="drive-more">
          <summary>{t('drive.moreVehicle')}</summary>
          <VehicleFields vehicle={v} onChange={setVehicle} />
        </details>
      </div>

      <PedalEditor points={drive.pedal} duration={drive.duration} onChange={drive.setPedal} />
      <div className="toolbar">
        <span className="hint">{t('drive.presets')}</span>
        {(['floor', 'tipInOut', 'lift', 'ramp', 'blip'] as PedalPreset[]).map((k) => (
          <button key={k} onClick={() => { drive.setPedal(pedalPreset(k, drive.duration)); if (k === 'blip') set({ mode: 'neutral' }); }}>{t(`drive.pedalPresets.${k}`)}</button>
        ))}
      </div>

      <div className="toolbar">
        {drive.busy ? (
          <button onClick={drive.stop}>■ {t('drive.stop')}</button>
        ) : (
          <button className={data?.done && !stale ? '' : 'primary'} onClick={onRun}>{t(data ? 'drive.rerun' : 'drive.run')}</button>
        )}
        {data?.done && s.length > 0 && data.sounds.length === s.length && (
          <button onClick={drive.play} aria-pressed={at !== null} className={at !== null ? 'active' : ''}>
            {at !== null ? `■ ${t('drive.playStop')}` : `🔊 ${t('drive.play')}`}
          </button>
        )}
        {data?.preparing && (
          <span className="hint" role="status">{t('drive.shift.preparing', { done: data.preparing.done, total: data.preparing.total })}</span>
        )}
        {data && s.length > 0 && (
          <span className="hint" role="status">
            {t(drive.busy ? 'drive.computing' : 'drive.computed', {
              simulated: num(simulated, 2), total: num(total, 0), elapsed: num(running, 1), setup: num(data.setupSeconds ?? 0, 1),
              ratio: num(running / Math.max(simulated, 1e-6), 1), cycles: s.length, ms: num((running * 1000) / s.length, 0),
            })}
          </span>
        )}
        {data?.stalled && <span className="warn-text">⚠ {t('drive.stalled')}</span>}
        {stale && data && <span className="warn-text">⚠ {t('drive.stale')}</span>}
        {data?.error && <span className="warn-text" role="alert">⚠ {data.error}</span>}
      </div>

      {data?.shiftPlan && data.spec.shift && (
        <p className="hint">
          {data.spec.shift.box === 'cvt' && data.spec.shift.map
            ? t('drive.shift.cvtEcoPlan', { kw: num(ecoTop(data.spec.shift.map, data.shiftPlan.powerRpm ?? 0) / 1000, 0) })
            : data.spec.shift.box === 'cvt'
            ? t('drive.shift.cvtPlan', { rpm: num(data.shiftPlan.powerRpm ?? 0, 0), low: num(DRIVE.idleRpm + 650, 0) })
            : t('drive.shift.plan', { points: data.shiftPlan.up.map((r, i) => `${i + 1}→${i + 2} ${num(r, 0)}`).join(' · ') })}
          {data.spec.shift.box !== 'cvt' && data.spec.shift.mode === 'optimal' && ` ${t('drive.shift.optimalHelp')}`}
          {data.planFromMap && ` ${t('drive.shift.fromMap')}`}
        </p>
      )}
      {changes.length > 0 && (
        <table className="energy-table drive-changes">
          <thead><tr><th>{t('drive.changes.change')}</th><th>{t('drive.changes.at')}</th><th>{t('drive.changes.rpm')}</th><th>{t('drive.changes.gap')}</th><th>{t('drive.changes.length')}</th><th>{t('drive.changes.loss')}</th><th>{t('drive.changes.assist')}</th></tr></thead>
          <tbody>
            {changes.map((c, i) => (
              <tr key={i}>
                <td>{c.from}→{c.to}</td>
                <td>{num(c.t, 2)} s</td>
                <td>{num(c.rpmBefore, 0)} → {num(c.rpmAfter, 0)}</td>
                <td>{c.gap > 0 ? `${num(c.gap * 1000, 0)} ms` : '—'}</td>
                <td>{num(c.length * 1000, 0)} ms</td>
                <td>{num(c.loss / 1000, 1)} kJ</td>
                <td>{c.assist ? t(`drive.assist.${c.assist}`) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {now && (
        <div className="drive-gauges" aria-live="off">
          <Gauge label={t('drive.time')} value={`${num(now.t, 1)} s`} />
          <Gauge label={t('drive.rpm')} value={num(now.rpm, 0)} />
          {data!.spec.vehicle.mode === 'car' && <Gauge label={t('drive.speed')} value={`${num(now.speed * 3.6, 0)} km/h`} />}
          {data!.spec.vehicle.mode === 'car' && (now.gear > 0
            ? <Gauge label={t('drive.gear')} value={gearName(t, now.gear)} sub={now.clutch !== 'locked' ? t(`drive.clutch.${now.clutch}`) : undefined} />
            : <Gauge label={t('drive.ratio')} value={`×${num(now.ratio, 1)}`} />)}
          <Gauge label={t('drive.engineTorque')} value={`${num(now.torque, 0)} N·m`} />
          {turbo && <Gauge label={t('drive.boost')} value={`${num(now.boost / 1e5, 2)} bar`} />}
          {now.spark !== undefined && <Gauge label={t('drive.spark')} value={`${num(now.spark, 1)}°`} sub={now.knockRetard > 0.05 ? t('drive.retardSub', { deg: num(now.knockRetard, 1) }) : undefined} />}
          <Gauge label={t('drive.pedal')} value={`${num(now.pedal * 100, 0)} %`} sub={now.cut ? t(`drive.cut.${now.cut}`) : undefined} />
        </div>
      )}

      {s.length > 1 && (
        <div className="stack">
          <LineChart {...common} title={t('drive.rpm')} series={series.rpm} unit="rpm" />
          {data!.spec.vehicle.mode === 'car' && <LineChart {...common} title={t('drive.speedTitle')} series={series.speed} unit="km/h" />}
          {data!.spec.shift && (data!.spec.shift.box === 'cvt'
            ? <LineChart {...common} title={t('drive.ratioTitle')} series={series.ratio} height={130} />
            : <LineChart {...common} title={t('drive.gearTitle')} series={series.gear} height={110} />)}
          <LineChart {...common} title={t('drive.torqueTitle')} series={series.torque} unit="N·m" />
          {turbo && <LineChart {...common} title={t('drive.boostTitle')} series={series.boost} unit="bar" />}
          <LineChart {...common} title={t(diesel ? 'drive.injectionTitle' : 'drive.sparkTitle')} series={series.spark} unit="°" />
          <LineChart {...common} hideXLabel={false} title={t('drive.pedalTitle')} series={series.pedal} unit="%" yDomain={[0, 100]} />
        </div>
      )}
    </>
  );
}

/** The most power on the CVT's line of least fuel (what full pedal asks for), W. */
function ecoTop(map: EngineMap, powerRpm: number): number {
  const line = ecoLine(map, DRIVE.idleRpm + CVT.lowAboveIdle, powerRpm);
  return line[line.length - 1].power;
}

function Gauge({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="gauge">
      <div className="tile-label">{label}</div>
      <div className="gauge-value">{value}</div>
      <div className="tile-sub">{sub ?? ' '}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- pedal editor */

const PW = 720, PH = 150, PM = { l: 40, r: 10, t: 10, b: 24 };

function PedalEditor({ points, duration, onChange }: { points: PedalPoint[]; duration: number; onChange: (p: PedalPoint[]) => void }) {
  const { t } = useTranslation();
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const X = (s: number) => PM.l + (Math.min(s, duration) / duration) * (PW - PM.l - PM.r);
  const Y = (p: number) => PM.t + (1 - p) * (PH - PM.t - PM.b);
  const toData = useCallback((ev: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * PW, y = ((ev.clientY - r.top) / r.height) * PH;
    const time = Math.min(Math.max(((x - PM.l) / (PW - PM.l - PM.r)) * duration, 0), duration);
    const pedal = Math.min(Math.max(1 - (y - PM.t) / (PH - PM.t - PM.b), 0), 1);
    return { t: Math.round(time * 20) / 20, pedal: Math.round(pedal * 20) / 20 };
  }, [duration]);
  const visible = [...points.filter((p) => p.t <= duration)];
  const last = visible[visible.length - 1];
  const path = visible.map((p, i) => `${i ? 'L' : 'M'}${X(p.t)},${Y(p.pedal)}`).join(' ') + (last && last.t < duration ? ` L${X(duration)},${Y(last.pedal)}` : '');
  const move = (ev: React.PointerEvent) => {
    if (drag === null) return;
    const d = toData(ev);
    const n = points.map((p) => ({ ...p }));
    const lo = drag > 0 ? n[drag - 1].t : 0, hi = drag < n.length - 1 ? n[drag + 1].t : duration;
    n[drag] = { t: drag === 0 ? 0 : Math.min(Math.max(d.t, lo), hi), pedal: d.pedal };
    onChange(n);
  };
  const add = (ev: React.PointerEvent) => {
    if ((ev.target as Element).tagName === 'circle') return;
    const d = toData(ev);
    const n = [...points, d].sort((a, b) => a.t - b.t);
    onChange(n);
    setDrag(n.indexOf(d));
    svg.current?.setPointerCapture(ev.pointerId);
  };
  const ticks = Array.from({ length: Math.floor(duration) + 1 }, (_, i) => i).filter((i) => duration <= 12 || i % 2 === 0);
  return (
    <div className="pedal-editor">
      <div className="hint">{t('drive.pedalHelp')}</div>
      <svg
        ref={svg}
        viewBox={`0 0 ${PW} ${PH}`}
        role="img"
        aria-label={t('drive.pedalTitle')}
        onPointerDown={add}
        onPointerMove={move}
        onPointerUp={() => setDrag(null)}
        onPointerLeave={() => setDrag(null)}
      >
        {[0, 0.5, 1].map((p) => (
          <g key={p}>
            <line x1={PM.l} x2={PW - PM.r} y1={Y(p)} y2={Y(p)} className="grid" />
            <text x={PM.l - 6} y={Y(p) + 4} textAnchor="end" className="axis-text">{p * 100} %</text>
          </g>
        ))}
        {ticks.map((s) => <text key={s} x={X(s)} y={PH - 6} textAnchor="middle" className="axis-text">{s} s</text>)}
        <path d={path} className="pedal-line" />
        {points.map((p, i) => p.t <= duration && (
          <circle
            key={i}
            cx={X(p.t)} cy={Y(p.pedal)} r={7}
            className={drag === i ? 'pedal-point active' : 'pedal-point'}
            onPointerDown={(ev) => { ev.stopPropagation(); setDrag(i); svg.current?.setPointerCapture(ev.pointerId); }}
            onDoubleClick={() => i > 0 && onChange(points.filter((_, j) => j !== i))}
            onContextMenu={(ev) => { ev.preventDefault(); if (i > 0) onChange(points.filter((_, j) => j !== i)); }}
          >
            <title>{`${num(p.t, 2)} s · ${num(p.pedal * 100, 0)} %`}</title>
          </circle>
        ))}
      </svg>
    </div>
  );
}
