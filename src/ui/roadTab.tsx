import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { defaultVehicle, Vehicle } from '../core/drive';
import { assembleMap, EngineMap, jobWeight, lookup, mapJobs, mapKey, MapJobResult } from '../core/engineMap';
import { CircuitSegment, DEFAULT_ROUTE, lapLength, RouteId, RouteSpec } from '../core/routes';
import { RoadResult, RoadSample, SHIFT_STRATEGIES, ShiftStrategy } from '../core/roadSim';
import { performanceSheet, PerformanceSheet } from '../core/performance';
import { FUELS } from '../core/thermo/fuels';
import { LineChart, Series } from './charts/LineChart';
import { gearName, num } from './format';

/** A lap time as m:ss.s. */
const lapTime = (sec: number) => { const m = Math.floor(sec / 60); const r = sec - 60 * m; return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`; };
/** The quickest lap; the first is from a standing start, so it only counts when it is the only one. */
const bestLap = (r: RoadResult) => { const laps = r.phases.length > 1 ? r.phases.slice(1) : r.phases; return Math.min(...laps.map((p) => p.time)); };
/** A duration as m:ss. */
const minSec = (sec: number) => { const r = Math.round(sec); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
import { mapFor, mapInHand, type MapStatus, mapStatus, saveMap } from './mapCache';
import { RoadSound } from './roadSound';
import { EngineSound, SoundPoint } from './sound';
import { keptSoundPoints, makeSoundPoints } from './live/soundPoints';
import { NumField, useFinished } from './numField';
import type { useSimulation } from './useSimulation';
import { Intro } from './intro';
import { LearnProgress } from './progress';

const C1 = 'var(--series-1)', C2 = 'var(--series-2)';

/** How learning an engine ended, by the key of its map. Stopped by the visitor, it does not count as an end. */
export interface Learned { key: string; ok: boolean }

/**
 * Route, vehicle, learned map and result live in the app, so they survive switching tabs. `use`: what for.
 * The simple mode wants only the `map`, to drive in real time, and until then `nothing`: no map is
 * fetched and no route driven until they are wanted.
 */
export function useRoad(sim: ReturnType<typeof useSimulation>, presetId: string, /** Counts the engines put in place (`App`). */ placed: number, config: EngineConfig, use: 'all' | 'map' | 'nothing' = 'all') {
  const [vehicle, setVehicle] = useState<Vehicle>(() => defaultVehicle(presetId));
  const [route, setRoute] = useState<RouteSpec>(DEFAULT_ROUTE);
  const [map, setMap] = useState<EngineMap | null>(null);
  /** The last engine whose map has been looked for. */
  const [checked, setChecked] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; startedAt: number } | null>(null);
  /** Why an engine could not be learned the last time, by its key. */
  const [learnError, setLearnError] = useState<{ key: string; message: string } | null>(null);
  /** The engine being learned, which may no longer be the one on screen. */
  const [learner, setLearner] = useState<string | null>(null);
  /** How the last learning ended, until it has been told or another starts. */
  const [learned, setLearned] = useState<Learned | null>(null);
  const [result, setResult] = useState<{ results: Record<ShiftStrategy, RoadResult>; seconds: number; route: RouteSpec } | null>(null);
  const [strategy, setStrategy] = useState<ShiftStrategy>('driver');
  const key = useMemo(() => mapKey(config), [config]);
  const keyNow = useRef(key);
  keyNow.current = key;

  useEffect(() => {
    setVehicle(defaultVehicle(presetId));
    setResult(null);
  }, [presetId, placed]);

  // A map for this engine: already in hand, kept in the browser, or shipped with the site.
  useEffect(() => {
    if (use === 'nothing' || map?.key === key) return;
    let live = true;
    mapFor(config).then((m) => {
      if (!live) return;
      if (m) setMap(m);
      setChecked(key);
    });
    return () => { live = false; };
  }, [key, use === 'nothing']); // eslint-disable-line react-hooks/exhaustive-deps

  const learning = sim.learn.busy ? learner : null;
  const status: MapStatus = mapStatus(map, key, checked === key, learning);

  const finished = useFinished({ config, key });
  const learn = () => {
    const { config: c, key } = finished();
    // Learned again and failing, it still has the one it had: there is no news for the rest of the app.
    const had = map?.key === key;
    const jobs = mapJobs(c);
    const weights = jobs.map(jobWeight);
    const total = weights.reduce((a, w) => a + w, 0);
    const work = jobs.map(() => 0);
    const results: MapJobResult[] = [];
    const startedAt = performance.now();
    const update = () => setProgress({ done: work.reduce((a, w) => a + w, 0), total, startedAt });
    setLearnError(null);
    setLearner(key);
    setLearned(null);
    update();
    sim.learn.run(
      jobs.map((job) => ({ kind: 'mapJob' as const, config: c, job })),
      (i, m) => {
        results.push(m.result);
        work[i] = weights[i];
        update();
      },
      () => {
        const m = assembleMap(c, results, (performance.now() - startedAt) / 1000);
        saveMap(m);
        setMap((now) => mapInHand(now, m, keyNow.current));
        setLearned({ key, ok: true });
        setProgress(null);
      },
      (message) => { setLearnError({ key, message }); if (!had) setLearned({ key, ok: false }); setProgress(null); },
      (i, m) => {
        work[i] = Math.min(m.work, weights[i]);
        update();
      },
    );
  };

  // Driving with the map is quick: redo it whenever something changes.
  const driven = useRef<unknown[]>([]);
  useEffect(() => {
    if (use !== 'all' || !map) return;
    // Back from the simple mode with nothing changed: the result is still good.
    const now = [map, vehicle, route];
    if (now.every((x, i) => x === driven.current[i])) return;
    driven.current = now;
    const spec = route;
    sim.road.run({ kind: 'road', config, map, vehicle, route: spec }, (m) => {
      if (m.kind === 'road') setResult({ results: m.results, seconds: m.seconds, route: spec });
    });
  }, [map, vehicle, route, use]); // eslint-disable-line react-hooks/exhaustive-deps

  // Performance figures straight from the map: a few milliseconds.
  const perf = useMemo<PerformanceSheet | null>(() => (map && map.key === key ? performanceSheet(config, map, vehicle) : null), [map, key, vehicle]); // eslint-disable-line react-hooks/exhaustive-deps

  const forget = (told: Learned) => setLearned((now) => (now === told ? null : now));

  return { vehicle, setVehicle, route, setRoute, map, status, progress, learn, cancelLearn: () => { sim.learn.cancel(); setProgress(null); }, learnError: learnError?.key === key ? learnError.message : null, result, strategy, setStrategy, perf, checked: checked === key, learning, learned, forget, busy: sim.road.busy, soundPool: sim.sound, mapKeyNow: key };
}

type ListenState = { status: 'idle' } | { status: 'preparing'; done: number; total: number } | { status: 'playing'; time: number; duration: number };

/**
 * Listening to a drive: full-throttle cycles of the full model at the map's engine speeds
 * (once per engine), then the drive played in real time from a chosen moment.
 */
function useListen(road: ReturnType<typeof useRoad>, config: EngineConfig, r: RoadResult | undefined) {
  const [state, setState] = useState<ListenState>({ status: 'idle' });
  const engine = useRef<EngineSound | null>(null);
  const current = useRef<RoadSound | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stop = () => {
    engine.current?.stopStream();
    road.soundPool.cancel();
    current.current = null;
    setState({ status: 'idle' });
  };
  // A new result, strategy or engine: what was playing no longer belongs.
  useEffect(() => stop, [r]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = (pts: SoundPoint[], from: number) => {
    if (!r || !road.map) return;
    const rs = new RoadSound(r, road.map, pts, config);
    current.current = rs;
    engine.current ??= new EngineSound();
    engine.current.playStream((a, d, rate) => rs.chunk(a, d, rate), Math.min(from, rs.duration), rs.duration, () => { current.current = null; setState({ status: 'idle' }); });
    setState({ status: 'playing', time: from, duration: rs.duration });
  };

  const play = (from = 0) => {
    const map = road.map;
    if (!r || !map || road.status !== 'ready') return;
    setError(null);
    const kept = keptSoundPoints(road.mapKeyNow);
    if (kept) { start(kept, from); return; }
    engine.current?.stopStream();
    makeSoundPoints(road.soundPool.run, config, map, {
      progress: (done, total) => setState({ status: 'preparing', done, total }),
      done: (points) => start(points, from),
      failed: (message) => { if (message) setError(message); setState({ status: 'idle' }); },
    });
  };

  // Where the sound is, for the charts' marker.
  useEffect(() => {
    if (state.status !== 'playing') return;
    // A few times a second: every chart redraws with the marker.
    const id = window.setInterval(() => {
      const time = engine.current?.streamTime();
      if (time != null) setState((s) => (s.status === 'playing' ? { ...s, time } : s));
    }, 250);
    return () => window.clearInterval(id);
  }, [state.status]);
  useEffect(() => () => { engine.current?.stopStream(); }, []);

  const marker = state.status === 'playing' && current.current ? current.current.sampleAt(state.time) : undefined;
  return { state, play, stop, marker, error };
}

/** The circuit's layout: each row a straight and the corner after it. */
function CircuitField({ segments, onChange }: { segments: CircuitSegment[]; onChange: (s: CircuitSegment[]) => void }) {
  const { t } = useTranslation();
  const set = (i: number, p: Partial<CircuitSegment>) => onChange(segments.map((g, k) => (k === i ? { ...g, ...p } : g)));
  const cell = (i: number, k: keyof CircuitSegment, min: number, max: number, step: number) => (
    <NumField label="" value={segments[i][k]} min={min} max={max} step={step} onChange={(x) => set(i, { [k]: x })} />
  );
  return (
    <div className="circuit-field">
      <table className="energy-table">
        <thead><tr><th>#</th><th>{t('road.circuit.straight')} (m)</th><th>{t('road.circuit.radius')} (m)</th><th>{t('road.circuit.angle')} (°)</th><th /></tr></thead>
        <tbody>
          {segments.map((_, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{cell(i, 'straight', 0, 5000, 10)}</td>
              <td>{cell(i, 'radius', 5, 2000, 5)}</td>
              <td>{cell(i, 'angle', 5, 270, 5)}</td>
              <td>{segments.length > 1 && <button className="link" onClick={() => onChange(segments.filter((__, k) => k !== i))} aria-label={t('road.circuit.remove')} title={t('road.circuit.remove')}>✕</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="link" onClick={() => onChange([...segments, { straight: 300, radius: 60, angle: 90 }])}>+ {t('road.circuit.add')}</button>
    </div>
  );
}

function GearsField({ gears, onChange }: { gears: number[]; onChange: (g: number[]) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(gears.map((g) => num(g, 2)).join('  '));
  useEffect(() => setText(gears.map((g) => num(g, 2)).join('  ')), [gears]);
  return (
    <label title={t('road.gearsHelp')}>
      {t('road.gears')}
      <input className="gears-input" value={text} onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const g = text.replace(/,(?=\d)/g, '.').split(/[\s;]+/).map(Number).filter((x) => x > 0.5 && x < 50);
          if (g.length >= 1) onChange(g); else setText(gears.map((x) => num(x, 2)).join('  '));
        }} />
    </label>
  );
}

export function RoadTab({ road, config }: { road: ReturnType<typeof useRoad>; config: EngineConfig }) {
  const { t } = useTranslation();
  const { vehicle: v, setVehicle, route, setRoute, map, status, progress, result, strategy, perf } = road;
  const set = (p: Partial<Vehicle>) => setVehicle({ ...v, ...p });
  const setClimb = (p: Partial<RouteSpec['climb']>) => setRoute({ ...route, climb: { ...route.climb, ...p } });
  const setCruise = (p: Partial<RouteSpec['cruise']>) => setRoute({ ...route, cruise: { ...route.cruise, ...p } });
  const setCircuit = (p: Partial<RouteSpec['circuit']>) => setRoute({ ...route, circuit: { ...route.circuit, ...p } });
  const listen = useListen(road, config, result?.results[strategy]);
  const diesel = !!FUELS[config.fuel.id].compressionIgnition;
  const density = FUELS[config.fuel.id].liquidDensity ?? 745;

  // Tick the learning clock.
  const [, tick] = useState(0);
  const timer = useRef<number>(0);
  useEffect(() => {
    if (!progress) return;
    timer.current = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer.current);
  }, [progress]);

  const r = result?.results[strategy];
  const onCircuit = result?.route.id === 'circuit';
  const byDistance = result?.route.id === 'climb' || result?.route.id === 'cruise' || onCircuit;
  const phaseName = (name: string) => (name.startsWith('lap:') ? t('road.circuit.lapN', { n: name.slice(4) }) : t(`road.phases.${name}`));
  const samples = r?.samples;
  // Click a chart to hear the drive from there. The same function from render to render, for the charts.
  const playFrom = useRef(listen.play);
  playFrom.current = listen.play;
  const pick = useCallback((i: number) => playFrom.current(samples?.[i]?.t ?? 0), [samples]);

  return (
    <div className="tab-body road-tab">
      <Intro text={t('road.intro')} />

      <div className="toolbar">
        <label>
          {t('road.route')}
          <select value={route.id} onChange={(e) => setRoute({ ...route, id: e.target.value as RouteId })}>
            {(['wltp', 'nedc', 'climb', 'cruise', 'circuit'] as RouteId[]).map((id) => <option key={id} value={id}>{t(`road.routes.${id}`)}</option>)}
          </select>
        </label>
        {route.id === 'climb' && (
          <>
            <NumField label={t('road.length')} value={route.climb.length} min={0.5} max={50} step={0.5} unit="km" onChange={(x) => setClimb({ length: x })} />
            <NumField label={t('road.gradient')} value={route.climb.gradient} min={0} max={20} step={0.5} unit="%" onChange={(x) => setClimb({ gradient: x })} />
            <NumField label={t('road.startAltitude')} value={route.climb.startAltitude} min={0} max={4000} step={50} unit="m" onChange={(x) => setClimb({ startAltitude: x })} />
            <NumField label={t('road.speedLimit')} value={route.climb.speed} min={20} max={250} step={5} unit="km/h" onChange={(x) => setClimb({ speed: x, hairpinSpeed: Math.min(route.climb.hairpinSpeed, x) })} />
            <NumField label={t('road.hairpins')} value={route.climb.hairpins} min={0} max={40} step={1} onChange={(x) => setClimb({ hairpins: x })} />
            {route.climb.hairpins > 0 && <NumField label={t('road.hairpinSpeed')} value={route.climb.hairpinSpeed} min={10} max={route.climb.speed} step={5} unit="km/h" onChange={(x) => setClimb({ hairpinSpeed: x })} />}
            <label className="check"><input type="checkbox" checked={route.climb.descend} onChange={(e) => setClimb({ descend: e.target.checked })} /> {t('road.descend')}</label>
          </>
        )}
        {route.id === 'cruise' && (
          <>
            <NumField label={t('road.speedLimit')} value={route.cruise.speed} min={20} max={350} step={5} unit="km/h" onChange={(x) => setCruise({ speed: x })} />
            <NumField label={t('road.gradient')} value={route.cruise.gradient} min={-15} max={20} step={0.5} unit="%" onChange={(x) => setCruise({ gradient: x })} />
            <NumField label={t('road.length')} value={route.cruise.length} min={1} max={200} step={1} unit="km" onChange={(x) => setCruise({ length: x })} />
            <NumField label={t('road.altitude')} value={route.cruise.altitude} min={0} max={4000} step={50} unit="m" onChange={(x) => setCruise({ altitude: x })} />
          </>
        )}
      </div>
      {(route.id === 'wltp' || route.id === 'nedc' || route.id === 'circuit') && <p className="hint">{t(`road.routeHelp.${route.id}`)}</p>}
      {route.id === 'circuit' && (
        <>
          <div className="toolbar">
            <NumField label={t('road.circuit.laps')} value={route.circuit.laps} min={1} max={20} step={1} onChange={(x) => setCircuit({ laps: Math.round(x) })} />
            <span className="hint">{t('road.circuit.lap', { km: num(lapLength(route.circuit) / 1000, 2) })}</span>
            <NumField label={t('road.circuit.grip')} value={v.grip ?? 1} min={0.3} max={2.5} step={0.05} onChange={(x) => set({ grip: x })} />
            <NumField label={t('road.circuit.downforce')} value={v.downforceArea ?? 0} min={0} max={8} step={0.1} unit="m²" onChange={(x) => set({ downforceArea: x })} />
          </div>
          <CircuitField segments={route.circuit.segments} onChange={(segments) => setCircuit({ segments })} />
        </>
      )}

      <div className="toolbar">
        <NumField label={t('road.mass')} value={v.mass} min={50} max={5000} step={10} unit="kg" onChange={(x) => set({ mass: x })} />
        <NumField label={t('drive.dragArea')} value={v.dragArea} min={0.1} max={3} step={0.01} unit="m²" onChange={(x) => set({ dragArea: x })} />
        <NumField label={t('road.rolling')} value={v.rollingResistance} min={0.003} max={0.05} step={0.001} onChange={(x) => set({ rollingResistance: x })} />
        <NumField label={t('drive.wheel')} value={v.wheelRadius} min={0.15} max={0.6} step={0.005} unit="m" onChange={(x) => set({ wheelRadius: x })} />
        <GearsField gears={v.gears} onChange={(g) => set({ gears: g, gear: Math.min(v.gear, g.length - 1) })} />
      </div>

      <div className={`learn-box ${status}`}>
        <div>
          <strong>{t(`road.map.${status}`)}</strong>
          {status === 'ready' && map && <span className="hint"> · {t('road.map.readySub', { seconds: num(map.computeSeconds, 0) })}</span>}
          {progress && <LearnProgress {...progress} label={status === 'ready' ? t('road.map.learningOther') : undefined} />}
          <div className="hint">{t('road.map.explain')}</div>
        </div>
        {road.learning !== null
          ? <button onClick={road.cancelLearn}>■ {t(status === 'learning' ? 'road.map.cancel' : 'road.map.cancelOther')}</button>
          : status !== 'ready' && status !== 'checking' && <button className="primary" onClick={road.learn}>{t('road.map.learn')}</button>}
        {status === 'ready' && road.learning === null && <button onClick={road.learn}>{t('road.map.relearn')}</button>}
        {road.learnError && <span className="warn-text">⚠ {road.learnError}</span>}
      </div>

      {perf && <Performance perf={perf} />}

      {r && (
        <>
          <div className="road-warning" role="note"><span aria-hidden="true">⚠</span> <span><strong>{t('road.hotOnlyTitle')}</strong> {t('road.hotOnly')}</span></div>
          <div className="headline">
            <Tile label={t('road.consumption')} value={`${num(r.litresPer100km, 2)} l/100 km`} sub={t('road.consumptionSub', { litres: num(r.litres, 2), km: num(r.distance / 1000, 1), minutes: num(r.time / 60, 1) })} />
            <Tile label="CO₂" value={`${num(r.co2PerKm, 0)} g/km`} sub={t('road.co2Sub')} />
            <Pollutant label="NOx" value={r.pollutants.nox} limit={diesel ? 80 : 60} />
            <Pollutant label="CO" value={r.pollutants.co} limit={diesel ? 500 : 1000} />
            {diesel
              ? <Pollutant label={t('road.pm')} value={r.pollutants.pm} limit={4.5} digits={1} />
              : <Pollutant label="HC" value={r.pollutants.hc} limit={100} />}
            {onCircuit
              ? <Tile label={t('road.circuit.best')} value={lapTime(bestLap(r))} sub={t('road.circuit.bestSub', { kmh: num(Math.max(...r.samples.map((p) => p.v)) * 3.6, 0) })} />
              : <Tile label={t('road.follow')} value={r.timeShort < 1 ? '✓' : `${num(r.timeShort, 0)} s`} sub={r.timeShort < 1 ? t('road.followOk') : t('road.followShort', { kmh: num(r.maxShort * 3.6, 0) })} />}
          </div>
          {(status === 'stale' || status === 'learningOther') && <p className="hint">{t('road.staleMap')}</p>}

          <h3 className="section-title">{t('road.strategy.title')}</h3>
          <p className="hint">{t('road.strategy.help')}</p>
          <div className="table-scroll"><table className="energy-table road-strategies">
            <thead><tr><th>{t('road.strategy.name')}</th><th>l/100 km</th><th>CO₂ g/km</th><th>NOx mg/km</th>{byDistance && <th>{t('road.strategy.time')}</th>}{onCircuit && <th>{t('road.circuit.best')}</th>}<th>{t('road.strategy.meanRpm')}</th><th>{t('road.strategy.maxRpm')}</th><th>{t('road.strategy.shifts')}</th><th>{t('road.strategy.short')}</th></tr></thead>
            <tbody>
              {SHIFT_STRATEGIES.map((k) => {
                const x = result!.results[k];
                const base = result!.results.driver;
                const delta = base.litresPer100km > 0 ? (x.litresPer100km / base.litresPer100km - 1) * 100 : 0;
                return (
                  <tr key={k} className={k === strategy ? 'selected' : undefined} onClick={() => road.setStrategy(k)} style={{ cursor: 'pointer' }}>
                    <td><label className="check"><input type="radio" name="strategy" checked={k === strategy} onChange={() => road.setStrategy(k)} /> {t(`road.strategy.names.${k}`)}</label></td>
                    <td>{num(x.litresPer100km, 2)}{k !== 'driver' && Math.abs(delta) >= 0.05 ? ` (${delta > 0 ? '+' : ''}${num(delta, 1)} %)` : ''}</td>
                    <td>{num(x.co2PerKm, 0)}</td>
                    <td>{num(x.pollutants.nox, 0)}</td>
                    {byDistance && <td>{minSec(x.time)}{k !== 'driver' && Math.abs(x.time - base.time) >= 1 ? ` (${x.time < base.time ? '−' : '+'}${minSec(Math.abs(x.time - base.time))})` : ''}</td>}
                    {onCircuit && <td>{lapTime(bestLap(x))}</td>}
                    <td>{num(x.meanRpm, 0)}</td>
                    <td>{num(x.maxRpm, 0)}</td>
                    <td>{x.shifts}</td>
                    <td>{x.timeShort < 1 ? '—' : `${num(x.timeShort, 0)} s`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>

          <div className="table-scroll"><table className="energy-table road-phases">
            <thead><tr><th>{t('road.phase')}</th><th>km</th><th>{t('road.strategy.time')}</th><th>l/100 km</th></tr></thead>
            <tbody>
              {r.phases.map((p) => (
                <tr key={p.name}><td>{phaseName(p.name)}</td><td>{num(p.distance / 1000, onCircuit ? 2 : 1)}</td><td>{onCircuit ? lapTime(p.time) : minSec(p.time)}</td><td>{num(p.litresPer100km, 1)}</td></tr>
              ))}
            </tbody>
          </table></div>

          <div className="road-listen">
            {listen.state.status === 'idle' && <button onClick={() => listen.play(0)} disabled={status !== 'ready'}>🔊 {t('road.listen.play')}</button>}
            {listen.state.status === 'preparing' && <><button onClick={listen.stop}>■ {t('road.listen.stop')}</button> <span className="hint">{t('road.listen.preparing', { done: listen.state.done, total: listen.state.total })}</span></>}
            {listen.state.status === 'playing' && <><button onClick={listen.stop}>■ {t('road.listen.stop')}</button> <span className="tabular">{minSec(listen.state.time)} / {minSec(listen.state.duration)}</span></>}
            <span className="hint">{status === 'ready' ? t('road.listen.help') : t('road.listen.needMap')}</span>
            {listen.error && <span className="warn-text">⚠ {listen.error}</span>}
          </div>
          <RoadCharts samples={r.samples} byDistance={byDistance} onCircuit={onCircuit} density={density} marker={listen.marker} onPick={status === 'ready' ? pick : undefined} />

          {map && <OperatingMap map={map} samples={r.samples} density={density} />}
        </>
      )}
    </div>
  );
}

/**
 * The drive along the route. Drawn again only when something in it changes: the app renders on every
 * frame of its animation, and these are thousands of points.
 */
const RoadCharts = memo(function RoadCharts({ samples: s, byDistance, onCircuit, density, marker, onPick }: { samples: RoadSample[]; byDistance: boolean; onCircuit: boolean; density: number; marker?: number; onPick?: (i: number) => void }) {
  const { t } = useTranslation();
  const [hoverX, setHoverX] = useState<number | null>(null);
  const xs = useMemo(() => s.map((p) => (byDistance ? p.x / 1000 : p.t)), [s, byDistance]);
  const line = (id: string, label: string, color: string, f: (p: RoadSample) => number, dashed = false): Series => ({ id, label, color, x: xs, y: s.map(f), dashed });
  const common = {
    xLabel: t(byDistance ? 'road.distance' : 'road.time'),
    xDomain: [0, xs.length ? xs[xs.length - 1] : 1] as [number, number],
    syncX: hoverX,
    onHoverX: setHoverX,
    hideXLabel: true,
    height: 150,
    markerIndex: marker,
    onPick,
    pickHint: t('road.listen.pick'),
  };
  return (
    <div className="stack">
      <LineChart {...common} title={t('road.speedTitle')} unit="km/h" series={[line('v', t('road.actual'), C1, (p) => p.v * 3.6), ...(onCircuit ? [] : [line('target', t('road.target'), C2, (p) => p.target * 3.6, true)])]} />
      {byDistance && !onCircuit && <LineChart {...common} title={t('road.altitudeTitle')} unit="m" series={[line('alt', t('road.altitude'), C1, (p) => p.altitude)]} />}
      <LineChart {...common} title={t('road.rpmTitle')} unit="rpm" series={[line('rpm', 'rpm', C1, (p) => p.rpm)]} />
      <LineChart {...common} title={t('road.gearTitle')} series={[line('gear', t('road.gear'), C1, (p) => p.gear)]} height={110} />
      <LineChart {...common} title={t('road.fuelTitle')} unit="l/h" series={[line('fuel', t('road.fuelRate'), C1, (p) => (p.fuelRate * 3600) / density)]} />
      <LineChart {...common} hideXLabel={false} title={t('road.pedalTitle')} unit="%" yDomain={[0, 100]} series={[line('pedal', t('road.pedal'), C1, (p) => p.pedal * 100)]} />
    </div>
  );
});

/** Performance figures from the learned map, for the car as set above. */
function Performance({ perf }: { perf: PerformanceSheet }) {
  const { t } = useTranslation();
  const time = (s?: number) => (s === undefined ? t('road.perf.never') : `${num(s, 1)} s`);
  const gears = perf.gradeability.map((g) => g.gear);
  return (
    <section className="road-perf">
      <h3 className="section-title">{t('road.perf.title')}</h3>
      <div className="headline">
        <Tile label="0–100 km/h" value={time(perf.zeroTo100)} sub={t('road.perf.launch', { rpm: num(perf.launchRpm, 0), shift: num(perf.shiftTime, 1) })} />
        <Tile label={t('road.perf.quarter')} value={time(perf.quarter?.time)} sub={perf.quarter ? t('road.perf.atLine', { kmh: num(perf.quarter.speed * 3.6, 0) }) : undefined} />
        <Tile label={t('road.perf.top')} value={`${num(perf.topSpeed.speed * 3.6, 0)} km/h`} sub={t(`road.perf.topBy.${perf.topSpeed.by}`, { gear: perf.topSpeed.gear, rpm: num(perf.topSpeed.rpm, 0) })} />
      </div>
      <div className="table-scroll"><table className="energy-table road-perf-table">
        <thead><tr><th>{t('road.perf.gear')}</th>{gears.map((g) => <th key={g}>{gearName(t, g)}</th>)}</tr></thead>
        <tbody>
          <tr>
            <td>{t('road.perf.elasticity')}</td>
            {gears.map((g) => {
              const e = perf.elasticity.find((x) => x.gear === g);
              return <td key={g}>{!e ? '' : e.time === undefined ? '—' : `${num(e.time, 1)} s`}</td>;
            })}
          </tr>
          <tr>
            <td>{t('road.perf.grade')}</td>
            {perf.gradeability.map((x) => <td key={x.gear} title={t('road.perf.gradeAt', { kmh: num(x.speed * 3.6, 0) })}>{x.percent > 0 ? `${num(x.percent, 0)} %` : '—'}</td>)}
          </tr>
        </tbody>
      </table></div>
      <p className="hint">{t('road.perf.help', { points: perf.shiftRpm.map((r, i) => `${i + 1}→${i + 2} ${num(r, 0)}`).join(' · ') })}</p>
    </section>
  );
}

/** A pollutant against its Euro 6 limit: over it, the tile says by how much, with an icon (not colour alone). */
function Pollutant({ label, value, limit, digits = 0 }: { label: string; value: number; limit: number; digits?: number }) {
  const { t } = useTranslation();
  const over = value > limit;
  return (
    <div className={`tile${over ? ' over-limit' : ''}`}>
      <div className="tile-label">{label}</div>
      <div className="tile-value">{num(value, digits)}<small> mg/km</small></div>
      <div className="tile-sub">
        {over && <><span className="over-icon" aria-hidden>⚠</span> <b>{t('road.overLimit', { times: num(value / limit, 1) })}</b> · </>}
        {t('road.limit', { limit: num(limit, digits) })}
      </div>
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      <div className="tile-sub">{sub ?? ' '}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- where the engine works */

const W = 720, H = 360, M = { l: 54, r: 14, t: 12, b: 40 };

/**
 * The engine's efficiency map (specific consumption over speed × torque, from the learned
 * map) with the points where it ran during the route: the picture of why a gear or a
 * driving style uses more or less fuel.
 */
const OperatingMap = memo(function OperatingMap({ map, samples, density }: { map: EngineMap; samples: RoadSample[]; density: number }) {
  const { t } = useTranslation();
  const tMax = Math.max(...map.points.map((row) => row[row.length - 1].torque)) * 1.05;
  const rpmLo = map.rpms[0], rpmHi = map.rpms[map.rpms.length - 1];
  const X = (n: number) => M.l + ((n - rpmLo) / (rpmHi - rpmLo)) * (W - M.l - M.r);
  const Y = (tq: number) => M.t + (1 - tq / tMax) * (H - M.t - M.b);
  // Cells: between neighbouring grid points in rpm and pedal; coloured by g/kWh.
  const cells: { d: string; bsfc: number }[] = [];
  let lo = Infinity, hi = 0;
  for (let i = 0; i < map.rpms.length - 1; i++) {
    for (let j = 0; j < map.pedals.length - 1; j++) {
      const corner = (a: number, b: number) => map.points[i + a][j + b];
      const ps = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
      const ns = [map.rpms[i], map.rpms[i + 1], map.rpms[i + 1], map.rpms[i]];
      const mid = lookup(map, (map.rpms[i] + map.rpms[i + 1]) / 2, (map.pedals[j] + map.pedals[j + 1]) / 2);
      const bsfc = (mid.fuel * 3.6e9) / (mid.torque * ((map.rpms[i] + map.rpms[i + 1]) / 2) * Math.PI / 30);
      if (!(mid.torque > 0 && bsfc > 0)) continue;
      lo = Math.min(lo, bsfc);
      hi = Math.max(hi, Math.min(bsfc, 600));
      cells.push({ d: ps.map((p, k) => `${k ? 'L' : 'M'}${X(ns[k]).toFixed(1)},${Y(Math.max(p.torque, 0)).toFixed(1)}`).join(' ') + 'Z', bsfc });
    }
  }
  // Best efficiency at the low end of the scale: the darker, the less fuel per kWh.
  const cap = Math.min(hi, lo * 1.8);
  const heat = (b: number) => Math.round(Math.max(0, Math.min(1, (Math.min(b, cap) - lo) / Math.max(cap - lo, 1))) * 100);
  const pts = samples.filter((p) => p.clutch === 'engaged' && p.torque > 0 && !p.fuelCut);
  const rpmTicks: number[] = [];
  const step = rpmHi > 10000 ? 2000 : 1000;
  for (let n = Math.ceil(rpmLo / step) * step; n <= rpmHi; n += step) rpmTicks.push(n);
  const tStep = tMax > 300 ? 100 : 50;
  const tTicks: number[] = [];
  for (let q = 0; q <= tMax; q += tStep) tTicks.push(q);
  const full = map.rpms.map((n, i) => `${i ? 'L' : 'M'}${X(n)},${Y(map.points[i][map.pedals.length - 1].torque)}`).join(' ');
  return (
    <figure className="operating-map">
      <figcaption>{t('road.mapTitle')}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('road.mapTitle')}>
        {cells.map((c, k) => (
          <path key={k} d={c.d} className="bsfc-cell" style={{ '--heat': `${100 - heat(c.bsfc)}%` } as React.CSSProperties}>
            <title>{c.bsfc > 600 ? '> 600 g/kWh' : `${num(c.bsfc, 0)} g/kWh`}</title>
          </path>
        ))}
        <path d={full} className="full-load" />
        {tTicks.map((q) => (
          <g key={q}>
            <line x1={M.l} x2={W - M.r} y1={Y(q)} y2={Y(q)} className="grid" />
            <text x={M.l - 6} y={Y(q) + 4} textAnchor="end" className="axis-text">{q}</text>
          </g>
        ))}
        {rpmTicks.map((n) => <text key={n} x={X(n)} y={H - M.b + 16} textAnchor="middle" className="axis-text">{num(n, 0)}</text>)}
        <text x={(M.l + W - M.r) / 2} y={H - 6} textAnchor="middle" className="axis-text">rpm</text>
        <text x={14} y={(M.t + H - M.b) / 2} textAnchor="middle" className="axis-text" transform={`rotate(-90 14 ${(M.t + H - M.b) / 2})`}>N·m</text>
        {pts.map((p, k) => <circle key={k} cx={X(Math.min(p.rpm, rpmHi))} cy={Y(p.torque)} r={2.2} className="op-point" />)}
      </svg>
      <div className="hint">{t('road.mapHelp', { lo: num(lo, 0), hi: num(cap, 0), density: num(density, 0) })}</div>
    </figure>
  );
});
