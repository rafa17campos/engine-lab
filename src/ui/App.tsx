import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { displacedVolume, EngineConfig } from '../core/config';
import { PRESETS } from '../core/engines/presets';
import { CycleResult } from '../core/simulator';
import { AirPathView } from './airPath';
import { JobProgress } from './progress';
import { EngineView } from './EngineView';
import { deg, inHorsepower, num, pct, signed } from './format';
import { SettlePanel } from './settlePanel';
import { useCalibration } from './calibrateBox';
import { effectiveConfig, Group, GROUPS, isDiesel, type Loaded, PARAMS, ParamDef, SliderDef, UiState, VALVE_EVENT_KEYS } from './params';
import { openSaved, type Saved, toSave } from './savedEngine';
import { useFinished } from './numField';
import { forget, readStored, store } from './storage';
import { changed, designed, nextStep, repaired, setParam, withEcu } from './edits';
import { originalEngine as initialState, sameState } from './originalEngine';
import { engineToDrive } from './simple/drive';
import { type Job, SimpleMode } from './simple/SimpleMode';
import { startApp, useSimpleMode } from './simple/useSimpleMode';
import { useTold } from './simple/told';
import { configKey, CycleTab, DynoTab, EmissionsTab, EnergyTab, LadderTab, LagData, SparkData, sparkKey, SparkTab, SweepData, TurboTab } from './tabs';
import { useBackend, useSimulation } from './useSimulation';
import { EcuTab } from './ecuTab';
import { isQuick, usePrecision } from './precision';
import { BalanceTab } from './balanceTab';
import { DriveTab, driveView, useDrive } from './driveTab';
import { RoadTab, useRoad } from './roadTab';
import { DoctorTab, useDoctor } from './doctorTab';
import { useRepair } from './repairBox';
import { DesignPanel, useDesign } from './designPanel';
import { LoadBoundary, part } from './LoadBoundary';
// The chat (and the Anthropic SDK with it) loads only when opened.
const ChatPanel = part(() => import('./chat/ChatPanel'));
const WavesTab = part(() => import('./waves/wavesTab'));
import { temperatures } from './temperatures';
import { defaultEcu, EcuConfig } from '../core/ecu';
import { mapKey } from '../core/engineMap';
import { Spinner, StaleBadge, StaleZone, useDelayedFlag } from './stale';
import { typedNumber } from './typing';
import { EngineSound, PullPosition, SoundPoint, soundPoint } from './sound';
import { CycleStrip, DiagnosticsPanel, GeometrySummary, indexOfAngle } from './inspector';
import { diagnoseGeometry, diagnoseResult, SEVERITY_ORDER, unseen } from '../core/diagnostics';

/** Where the source is published (AGPL: offered to every user); set at build time. */
const SOURCE_URL: string | undefined = import.meta.env.VITE_SOURCE_URL;

const STORAGE = 'engine-sim.state.v1';
const GUIDE_STORAGE = 'engine-sim.guide.hidden';
type Tab = 'cycle' | 'balance' | 'ecu' | 'drive' | 'road' | 'doctor' | 'ladder' | 'dyno' | 'spark' | 'turbo' | 'energy' | 'emissions' | 'waves';
/** The tabs in groups: what the engine does at this point, tests that run it over a range, the car, the ECU. */
const TAB_GROUPS: { id: string; tabs: Tab[] }[] = [
  { id: 'engine', tabs: ['cycle', 'energy', 'emissions', 'balance', 'ladder', 'waves'] },
  { id: 'tests', tabs: ['dyno', 'spark', 'turbo', 'doctor'] },
  { id: 'car', tabs: ['drive', 'road'] },
  { id: 'ecu', tabs: ['ecu'] },
];
const TABS: Tab[] = TAB_GROUPS.flatMap((g) => g.tabs);
/** Pedal step for the turbo response: from part load (no boost asked), for a few seconds. */
const LAG_FROM_PEDAL = 0.25, LAG_SECONDS = 3;

/** Why a sweep failed, and of which engine: with another one loaded, it says nothing. */
interface JobError { message: string; engine: string }

/** File format for exported engines: the preset it started from and everything changed. */
const EXPORT_FORMAT = 'engine-sim.engine';

function exportState({ mine: _, ...ui }: Loaded): void {
  const body = JSON.stringify({ format: EXPORT_FORMAT, version: 1, exportedAt: new Date().toISOString(), ...toSave(ui) }, null, 2);
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${ui.presetId}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** An exported engine back into the app; fields added since it was saved take the preset's values. */
function parseImport(text: string, lostEcu: () => void): UiState {
  const s = JSON.parse(text) as Partial<Saved> & { format?: string };
  const ui = s.format === EXPORT_FORMAT ? openSaved(s, lostEcu) : undefined;
  if (!ui) throw new Error('format');
  return ui;
}

function loadState(lostEcu: () => void): UiState {
  try {
    const raw = localStorage.getItem(STORAGE);
    if (raw) {
      const { physics, ...s } = JSON.parse(raw) as Saved<Loaded>;
      const ui = openSaved({ ...s, physics }, lostEcu);
      if (ui) return { ...s, otherFuel: undefined, ...ui };
    }
  } catch { /* ignore */ }
  return initialState();
}

/**
 * The reference engine run at the operating point and ambient of `at`: the comparison
 * shows what changed in the engine, not what changes with rpm, pedal or weather.
 */
function referenceAt(reference: UiState, at: EngineConfig): EngineConfig {
  const c = effectiveConfig(reference);
  c.operating = { ...at.operating };
  c.ambient = { ...at.ambient };
  return c;
}

export function App() {
  const { t, i18n } = useTranslation();
  const backend = useBackend();
  // Read before the effects below save anything: someone with nothing saved starts in the simple mode.
  const [{ start, lost }] = useState(() => { let lost = false; const ui = loadState(() => { lost = true; }); return { start: startApp(STORAGE, ui), lost }; });
  /** The engine loaded was saved with damaged ECU maps, and has others now. */
  const [ecuLost, setEcuLost] = useState(lost);
  const [ui, setUiNow] = useState<Loaded>(start.ui);
  /** How many engines have taken the place of another (a preset or the original again, a file, a design, a guide's, one of the visitor's own): what was going on about the one before is not about it, though it can be of the same preset. */
  const [placed, setPlaced] = useState(0);
  const placeNow = useCallback((engine: Loaded) => { setUiNow(engine); setPlaced((n) => n + 1); setEcuLost(false); }, []);
  const simple = useSimpleMode(start, ui, setUiNow, placeNow);
  const setUi = simple.fromComplete, place = simple.placeFromComplete;
  const uiNow = useRef(ui);
  uiNow.current = ui;
  const importInput = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>('cycle');
  const [sheetOpen, setSheetOpen] = useState(false);
  // The engine drawings filling the window; Escape brings the page back.
  const [expanded, setExpanded] = useState(false);
  // Where the whole-engine drawing goes on a wide window: the wide column, not the narrow engine card.
  const [blockSlot, setBlockSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setExpanded(false);
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [expanded]);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [designOpen, setDesignOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  // First steps: a one-line bar until opened; "Hide" removes it (the header button brings it back).
  const [guideShown, setGuideShown] = useState(() => readStored(GUIDE_STORAGE) !== '1');
  const [guideOpen, setGuideOpen] = useState(false);
  const sim = useSimulation();
  const config = useMemo(() => effectiveConfig(ui), [ui.presetId, ui.config, ui.extras]); // eslint-disable-line react-hooks/exhaustive-deps
  const original = useMemo(() => initialState(ui.presetId), [ui.presetId]);
  const finished = useFinished(config);

  // Quick or full computing (the whole app); a switch runs the point again.
  const [precision, setPrecision] = usePrecision();
  const quick = simple.on || precision === 'quick';
  // An experiment's figures start from nothing, as those they are compared with: where a quick run
  // starts moves them by up to 1 %.
  const fresh = simple.on && simple.experiment !== null;
  // Persist and re-simulate (debounced) on every change.
  useEffect(() => { store(STORAGE, JSON.stringify(toSave(ui))); }, [ui]);
  // At rest while the simple mode drives: the engine on its screen waits as it was.
  const atWheel = simple.on ? simple.wheel : null, resting = atWheel !== null;
  const rested = useRef(false);
  useEffect(() => {
    const back = rested.current, last = sim.output;
    rested.current = resting;
    if (resting) { sim.cancelPoint(); return; }
    if (back && last?.config === config && last.quick === quick && last.fresh === fresh) return;
    const h = setTimeout(() => sim.runPoint(config, quick, fresh), 200);
    return () => clearTimeout(h);
  }, [config, quick, fresh, resting]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = useCallback((p: ParamDef, v: number | string) => setUi((s) => changed(s, p, v)), [setUi]);
  const param = (key: string) => PARAMS.find((p) => p.key === key)!;
  /** The simple mode's two controls. */
  const move = useCallback((key: 'throttle' | 'rpm', v: number) => setUiNow((s) => changed(s, PARAMS.find((p) => p.key === key)!, v)), []);
  // A spark found on the sweep: with the ECU on it goes into the map cell for this point.
  const applySpark = (v: number) => {
    const ecu = ui.config.ecu;
    if (!ecu?.enabled || !ecu.spark || !r?.ecu) { update(param('sparkAdvance'), v); return; }
    const near = (axis: number[], x: number) => axis.reduce((b, a, i) => (Math.abs(a - x) < Math.abs(axis[b] - x) ? i : b), 0);
    const i = near(ecu.spark.x, r.rpm), j = near(ecu.spark.y, r.ecu.charge);
    const z = ecu.spark.z.map((row, jj) => row.map((c, ii) => (ii === i && jj === j ? v : c)));
    setEcu({ ...ecu, spark: { ...ecu.spark, z } });
  };
  const setEcu = useCallback((ecu: EcuConfig) => setUi((s) => withEcu(s, ecu)), [setUi]);

  // ---- reference engine for the "what changed" chips: the preset as it comes, or one the
  // user pinned. It runs at the current operating point, so moving rpm or pedal shows no change.
  const out = sim.output;
  const r = out?.result;
  const [pinned, setPinned] = useState<UiState | null>(null);
  useEffect(() => setPinned(null), [ui.presetId]);
  const reference = pinned ?? original;
  const referenceNow = useMemo(() => referenceAt(reference, config), [reference, config]);
  const sameAsReference = useMemo(() => JSON.stringify(referenceNow) === JSON.stringify(config), [referenceNow, config]);
  useEffect(() => {
    if (simple.on || sameAsReference || sim.referenceFor(referenceNow)) return;
    const h = setTimeout(() => sim.runReference(referenceNow), 250);
    return () => clearTimeout(h);
  }, [referenceNow, precision, simple.on]); // eslint-disable-line react-hooks/exhaustive-deps
  // Compare only results for the same operating point as the one shown.
  // Worked out only as they change: each turns whole engines into text, and this renders on every frame
  // of the animation. The simple mode compares nothing here.
  const prev = useMemo(() => {
    const shownReference = simple.on || !out ? null : referenceAt(reference, out.config);
    return !shownReference || JSON.stringify(shownReference) === JSON.stringify(out!.config) ? null : sim.referenceFor(shownReference) ?? null;
  }, [simple.on, out, reference, sim.references, precision]); // eslint-disable-line react-hooks/exhaustive-deps
  const comparing = useMemo(() => !simple.on && !sameAsReference && !sim.referenceFor(referenceNow), [simple.on, sameAsReference, referenceNow, sim.references, precision]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- animation
  // The simple mode starts it stopped, on the burn, for someone who asks for less motion.
  const [still] = useState(() => simple.on && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [playing, setPlaying] = useState(!still);
  // Driving in real time stops it: each of its frames draws the whole app again.
  const [driving, setDriving] = useState(false);
  const [speed, setSpeed] = useState(90); // crank degrees per second
  const [index, setIndex] = useState(still ? indexOfAngle(30) : 0);
  const angle = useRef(index);
  useEffect(() => {
    if (!playing || driving || resting) return;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      angle.current = (angle.current + ((now - last) / 1000) * speed) % 720;
      last = now;
      setIndex(Math.floor(angle.current));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, driving, resting, speed]);

  const pickIndex = useCallback((i: number) => {
    setPlaying(false);
    angle.current = i;
    setIndex(i);
  }, []);
  const pickAngle = useCallback((d: number) => pickIndex(indexOfAngle(d)), [pickIndex]);

  // ---- sound
  const sound = useRef<EngineSound | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  useEffect(() => {
    const point = r && soundPoint(r);
    if (!soundOn || !point || !out) return;
    sound.current ??= new EngineSound();
    sound.current.play(point, out.config);
  }, [soundOn, r]);
  useEffect(() => {
    if (!soundOn) sound.current?.stop();
  }, [soundOn]);
  useEffect(() => () => sound.current?.stop(), []);

  /** Which of the runs going on a guided experiment started, by the worker that has them. */
  const guided = useRef({ sweep: false, analysis: false });

  // ---- dyno sweep
  const [sweep, setSweep] = useState<SweepData | null>(null);
  const [baseline, setBaseline] = useState<SweepData | null>(null);
  const [maxRpm, setMaxRpm] = useState(7000);
  // The dyno runs up to the rev limiter by default.
  useEffect(() => {
    const lim = ui.config.ecu?.enabled ? ui.config.ecu.revLimit : 0;
    if (lim) setMaxRpm(lim);
  }, [ui.presetId, ui.config.ecu?.enabled, ui.config.ecu?.revLimit]); // eslint-disable-line react-hooks/exhaustive-deps
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [sweepError, setSweepError] = useState<JobError | null>(null);
  const runSweep = (cfg: EngineConfig, onDone?: (s: SweepData) => void, quick = isQuick(), byGuide = false) => {
    const top = Math.max(maxRpm, cfg.operating.rpm);
    const rpms: number[] = [];
    // Quick: a point every 250 rpm (500 past 9000), checked to keep the peaks within a few %.
    const step = quick ? (top > 9000 ? 500 : 250) : top > 9000 ? 250 : 100;
    for (let v = 1000; v <= top; v += step) rpms.push(v);
    const key = configKey(cfg);
    const startedAt = performance.now();
    setProgress({ done: 0, total: rpms.length, startedAt });
    setSweepError(null);
    guided.current.sweep = byGuide;
    const partial: CycleResult[] = [];
    const sounds: SoundPoint[] = [];
    sim.sweep.run(
      cfg,
      rpms,
      (point, snd) => {
        partial.push(point);
        partial.sort((a, b) => a.rpm - b.rpm);
        if (snd) sounds.push(snd);
        setProgress({ done: partial.length, total: rpms.length, startedAt });
        setSweep({ results: [...partial], configKey: key });
      },
      (results) => {
        guided.current.sweep = false;
        setProgress(null);
        const s = { results, configKey: key, sounds: [...sounds].sort((a, b) => a.rpm - b.rpm), config: cfg, quick };
        setSweep(s);
        onDone?.(s);
      },
      (message) => { guided.current.sweep = false; setProgress(null); setSweepError({ message, engine: mapKey(cfg) }); },
      quick,
    );
  };

  const errorOf = (e: JobError | null) => (e && e.engine === mapKey(config) ? e.message : null);

  const cancelSweep = () => { guided.current.sweep = false; sim.sweep.cancel(); setProgress(null); };

  // ---- sound of a full-throttle pull through the sweep's points
  const [pulling, setPulling] = useState(false);
  const togglePull = () => {
    if (pulling) { sound.current?.stopPull(); return; }
    if (!sweep?.sounds?.length || !sweep.config) return;
    sound.current ??= new EngineSound();
    setPulling(true);
    sound.current.playPull(sweep.sounds, sweep.config, () => { setPulling(false); setPullAt(null); });
  };
  // Engine speed of the pull being heard, for the dyno charts.
  const [pullAt, setPullAt] = useState<PullPosition | null>(null);
  useEffect(() => {
    if (!pulling) return;
    let raf = 0;
    const tick = () => {
      setPullAt(sound.current?.pullPosition() ?? null);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pulling]);

  // ---- transient test
  const calibration = useCalibration(sim);
  const drive = useDrive(sim, ui.presetId, placed, sound, config.ecu?.enabled ? config.ecu.revLimit : undefined);
  const roadConfig = useMemo(() => (atWheel === 'before' ? effectiveConfig(engineToDrive(ui, atWheel)) : config), [atWheel, config]); // eslint-disable-line react-hooks/exhaustive-deps
  const road = useRoad(sim, ui.presetId, roadConfig, !simple.on ? 'all' : resting ? 'map' : 'nothing');
  // The complete mode shows it on the two tabs that drive on the map: told there, it is no news in the simple one.
  const showsLearning = tab === 'road' || (tab === 'drive' && driveView(drive, road.status) === 'live');
  const told = useTold(road, simple.on ? (resting ? 'driving' : 'engine') : showsLearning ? 'complete' : null);
  const doctor = useDoctor(sim);
  const repair = useRepair(sim);
  const design = useDesign(sim);
  const applyRepair = (remedies: string[]) => setUi((s) => repaired(s, remedies));

  // ---- spark sweep and turbo response, on the same worker: either one takes the other's place
  const cancelAnalysis = () => { guided.current.analysis = false; sim.analysis.cancel(); setSparkProgress(null); setLagBusy(false); };
  const [spark, setSpark] = useState<SparkData | null>(null);
  const [sparkProgress, setSparkProgress] = useState<JobProgress | null>(null);
  const [sparkError, setSparkError] = useState<JobError | null>(null);
  const runSpark = (cfg: EngineConfig, byGuide = false) => {
    cancelAnalysis();
    guided.current.analysis = byGuide;
    const advances: number[] = [];
    // Turbo engines at full boost often need the spark after TDC to stay clear of knock.
    for (let a = cfg.turbo?.enabled ? -12.5 : 0; a <= 50; a += 2.5) advances.push(a);
    const startedAt = performance.now();
    setSparkProgress({ done: 0, total: advances.length, startedAt });
    setSparkError(null);
    const key = sparkKey(cfg);
    const pts: SparkData['points'] = [];
    sim.analysis.run({ kind: 'spark', config: cfg, advances }, (m) => {
      if (m.kind === 'progress') {
        pts.push(m.point);
        setSparkProgress({ done: pts.length, total: advances.length, startedAt });
        setSpark({ key, points: [...pts] });
      } else {
        guided.current.analysis = false;
        setSparkProgress(null);
        if (m.kind === 'spark') setSpark({ key, points: m.points, mbt: m.mbt, knockLimit: m.knockLimit });
        else setSparkError({ message: m.message, engine: mapKey(cfg) });
      }
    });
  };

  // ---- turbo response: floor the pedal at constant rpm and follow the boost over time
  const [lag, setLag] = useState<LagData | null>(null);
  const [lagBusy, setLagBusy] = useState(false);
  const [lagStarted, setLagStarted] = useState(0);
  const runLag = (cfg: EngineConfig) => {
    cancelAnalysis();
    const key = JSON.stringify(cfg);
    const pts: LagData['points'] = [];
    setLagBusy(true);
    setLagStarted(performance.now());
    setLag({ points: [], key });
    sim.analysis.run({ kind: 'lag', config: cfg, from: LAG_FROM_PEDAL, seconds: LAG_SECONDS }, (m) => {
      if (m.kind === 'progress') {
        pts.push(m.point);
        setLag({ points: [...pts], key });
      } else {
        setLagBusy(false);
        setLag(m.kind === 'lag' ? { points: m.points, key } : { points: [...pts], key, error: m.message });
      }
    });
  };

  // ---- guided experiments
  const tabsRef = useRef<HTMLElement>(null);
  const goTab = (k: Tab) => {
    setTab(k);
    setTimeout(() => tabsAnchor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };
  // Experiments start from the original engine so they give the same result every time.
  const withChanges = (changes: [string, number][]) => {
    const n: UiState = JSON.parse(JSON.stringify(original));
    for (const [k, v] of changes) setParam(n, param(k), v);
    place(n);
    return n;
  };
  const allExperiments: { id: string; run: () => void }[] = [
    { id: 'throttle', run: () => { withChanges([['throttle', 25]]); goTab('energy'); } },
    { id: 'spark', run: () => { const n = withChanges([]); goTab('spark'); runSpark(effectiveConfig(n), true); } },
    {
      id: 'cams',
      run: () => {
        goTab('dyno');
        const mild = withChanges([['intakeOpen', 5], ['intakeClose', 35], ['exhaustOpen', 35], ['exhaustClose', 5]]);
        runSweep(effectiveConfig(mild), (s) => {
          setBaseline(s);
          // The user may have gone on to something else while the sweep ran.
          const wild = nextStep(uiNow.current, mild, [['intakeOpen', 40], ['intakeClose', 70], ['exhaustOpen', 65], ['exhaustClose', 35]]);
          if (!wild) return;
          setUi(wild);
          runSweep(effectiveConfig(wild), undefined, undefined, true);
        }, undefined, true);
      },
    },
    { id: 'knock', run: () => { withChanges([['compressionRatio', 14], ['throttle', 100]]); goTab('cycle'); } },
    { id: 'overlap', run: () => { withChanges([]); pickAngle(360); goTab('cycle'); } },
  ];
  const experiments = allExperiments.filter((x) => !isDiesel(original) || (x.id !== 'spark' && x.id !== 'knock' && x.id !== 'throttle'));
  const hideGuide = () => {
    setGuideOpen(false);
    setGuideShown(false);
    store(GUIDE_STORAGE, '1');
  };

  // ---- stale result: the controls have moved on but the shown result is for an
  // older config (debounce + worker time). Not while a failed run is idle: the
  // error box explains that.
  const pending = !!out && out.config !== config && !(sim.error && !sim.pointBusy);
  const stale = useDelayedFlag(pending);
  // Dyno and spark tabs do not show the point result; they have their own progress.
  const tabUsesPoint = tab !== 'dyno' && tab !== 'spark' && tab !== 'turbo' && tab !== 'drive' && tab !== 'road' && tab !== 'doctor' && tab !== 'waves';
  // The turbo tab only exists for engines with a turbo.
  // The spark sweep makes no sense for a diesel (no spark).
  const tabs = TABS.filter((k) => (k !== 'turbo' || config.turbo?.enabled) && (k !== 'spark' || !isDiesel(config)));
  useEffect(() => {
    if (!tabs.includes(tab)) setTab('cycle');
  });

  const lang = i18n.language.startsWith('es') ? 'es' : 'en';

  const groupOf = (k: Tab) => TAB_GROUPS.find((g) => g.tabs.includes(k))!;
  const lastInGroup = useRef<Record<string, Tab>>({});
  lastInGroup.current[groupOf(tab).id] = tab;
  const tabsAnchor = useRef<HTMLDivElement>(null);
  // A new tab starts at its top: when the bar is stuck to the top of the window, scroll back to it.
  const openTab = (k: Tab) => {
    setTab(k);
    const a = tabsAnchor.current;
    if (a && a.getBoundingClientRect().top < 0) a.scrollIntoView({ block: 'start' });
  };
  const onTabKey = (e: React.KeyboardEvent) => {
    const i = tabs.indexOf(tab);
    const next = e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(i - 1 + tabs.length) % tabs.length] : null;
    if (!next) return;
    e.preventDefault();
    openTab(next);
    setTimeout(() => document.getElementById(`tab-${next}`)?.focus(), 0);
  };

  // From a drawing to the settings that govern what was clicked: open that group and show it.
  const openGroup = useCallback((g: Group) => {
    // On a phone the settings are a sheet: bring it up.
    if (window.matchMedia('(max-width: 900px)').matches) setSheetOpen(true);
    setTimeout(() => {
      const el = document.querySelector<HTMLDetailsElement>(`.controls details[data-group="${g}"]`);
      if (!el) return;
      el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }, 50);
  }, []);

  const language = (
    <div className="seg" role="group" aria-label={t('app.language')}>
      {(['en', 'es'] as const).map((l) => (
        <button key={l} className={lang === l ? 'active' : ''} aria-pressed={lang === l} onClick={() => { i18n.changeLanguage(l); store('engine-sim.lang', l); }}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );

  // To the simple mode without what only the complete one shows, and could stop: a sound being played
  // back and a guide's run (the chat stops as it leaves the screen). What the visitor asked for goes on.
  const openSimple = () => {
    sound.current?.stopPull();
    if (guided.current.sweep) cancelSweep();
    if (guided.current.analysis) cancelAnalysis();
    simple.show(true);
  };
  const notice = ecuLost && <div className="error" role="alert">{t('app.ecuLost')} <button className="link" onClick={() => setEcuLost(false)}>{t('app.close')}</button></div>;
  if (simple.on) {
    const jobs: Job[] = [
      { id: 'learn', busy: sim.learn.busy, stop: road.cancelLearn },
      { id: 'calibrate', busy: calibration.busy, stop: calibration.cancel },
      { id: 'repair', busy: repair.busy, stop: repair.cancel },
      { id: 'design', busy: design.busy, stop: design.stop },
      { id: 'test', busy: sim.sweep.busy, stop: cancelSweep },
      { id: 'test', busy: sim.analysis.busy, stop: cancelAnalysis },
      { id: 'test', busy: drive.busy, stop: drive.stop },
      { id: 'test', busy: doctor.busy, stop: doctor.cancel },
    ];
    return (
      <SimpleMode ui={ui} sim={sim} simple={simple} out={out} current={!!out && out.config === config} error={sim.pointBusy ? null : sim.error}
        onRetry={() => sim.runPoint(config, quick, fresh)} jobs={jobs} learned={told}
        driving={{ road, config: roadConfig, vehicle: drive.vehicle, onAudible: (on) => sound.current?.hush(on) }} onDrive={() => { setSoundOn(false); simple.drive('asIs'); }} stale={stale} index={index} playing={playing} setPlaying={setPlaying}
        soundOn={soundOn} setSoundOn={setSoundOn} onMove={move} language={language} sourceUrl={SOURCE_URL} notice={notice} />
    );
  }

  // ---- only of the complete mode: the simple one renders on every frame as well, and has no use for it
  const modified = !sameState(ui, original);
  const here = r && out?.config ? diagnoseResult(out.config, r) : [];
  const diagnostics = r ? [...unseen(diagnoseGeometry(config), here), ...here].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)) : [];
  const knockEdge = diagnostics.some((d) => d.id === 'knockEdge');
  const invalid = diagnostics.some((d) => d.severity === 'stall' || d.severity === 'impossible');
  const total = displacedVolume(config) * config.cylinders.count;
  const theta = r?.trace ? r.trace.theta[Math.min(index, r.trace.theta.length - 1)] : 0;

  const sidebar = (
    <>
      <p className="slider-legend hint">
        <span><i className="lg-typical" aria-hidden /> {t('app.typical')}</span>
        <span><i className="lg-original" aria-hidden /> {t('app.original')}</span>
      </p>
      {GROUPS.map((g) => (
        <details key={g} data-group={g} className={g === 'model' ? 'advanced' : undefined} open={g === 'drive' || g === 'ecu' || g === 'block'}>
          <summary>{t(`groups.${g}`)}</summary>
          {g === 'model' && <p className="hint">{t('groups.modelHint')}</p>}
          {PARAMS.filter((p) => p.group === g && (!p.visible || p.visible(ui))).map((p) => <Control key={p.key} def={p} ui={ui} original={original} onChange={update} />)}
          {g === 'block' && <GeometrySummary config={config} />}
        </details>
      ))}
    </>
  );

  return (
    <div className="app">
      <header>
        <div className="title-block">
          <h1 ref={simple.title} tabIndex={-1}>{t('app.title')}</h1>
          <p className="subtitle">{t('app.cta')}</p>
        </div>
        <div className="header-controls">
          <div className="seg precision" role="radiogroup" aria-label={t('precision.label')} title={t('precision.help')}>
            {(['quick', 'full'] as const).map((p) => (
              <button key={p} role="radio" aria-checked={precision === p} className={precision === p ? 'active' : ''} onClick={() => setPrecision(p)}>{t(`precision.${p}`)}</button>
            ))}
          </div>
          <label className="preset">
            <span>{t('app.preset')}</span>
            <select value={ui.presetId} onChange={(e) => place(initialState(e.target.value))}>
              {Object.keys(PRESETS).map((k) => (
                <option key={k} value={k}>{t(`presets.${k}`).split(' · ')[0]}{k === ui.presetId && modified ? ` (${t('app.modified')})` : ''}</option>
              ))}
            </select>
          </label>
          <button onClick={() => place(initialState(ui.presetId))} disabled={!modified}>↺ {t('app.reset')}</button>
          <button onClick={() => { design.reset(); setDesignOpen((o) => !o); }} aria-expanded={designOpen} title={t('design.help')}>✎ {t('design.button')}</button>
          <button onClick={() => setChatOpen((o) => !o)} aria-expanded={chatOpen} title={t('chat.help')}>💬 {t('chat.button')}</button>
          <button onClick={() => exportState(ui)} title={t('app.exportHelp')}>⤓ {t('app.export')}</button>
          <button onClick={() => importInput.current?.click()} title={t('app.importHelp')}>⤒ {t('app.import')}</button>
          <input ref={importInput} type="file" accept="application/json,.json" hidden onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            let lost = false;
            try { place(parseImport(await f.text(), () => { lost = true; })); setEcuLost(lost); } catch { window.alert(t('app.importError')); }
          }} />
          <button onClick={() => { const o = !(guideShown && guideOpen); setGuideShown(true); setGuideOpen(o); if (o) forget(GUIDE_STORAGE); }} aria-expanded={guideShown && guideOpen}>{t('guide.button')}</button>
          <button onClick={() => setAboutOpen((o) => !o)} aria-expanded={aboutOpen}>{t('about.button')}</button>
          {backend === 'ts' && (
            <span className={`backend-pill ${backend}`} title={t(`app.backend.${backend}Help`)}>
              {t(`app.backend.${backend}`)}
            </span>
          )}
          {language}
          <button onClick={openSimple} title={t('simple.enterHelp')}>← {t('simple.enter')}</button>
        </div>
      </header>

      {notice}
      {chatOpen && (
        <LoadBoundary fallback={(notice) => <aside className="chat-panel" aria-label={t('chat.title')}>{notice}</aside>} onClose={() => setChatOpen(false)}>
          <Suspense fallback={null}>
            <ChatPanel sim={sim} ui={ui} setUi={setUi} onPlace={place} onClose={() => setChatOpen(false)} />
          </Suspense>
        </LoadBoundary>
      )}

      {designOpen && (
        <DesignPanel design={design} onClose={() => { design.reset(); setDesignOpen(false); }}
          onUse={(c, template) => place(designed(template, c))} />
      )}

      {aboutOpen && (
        <section className="about card">
          <h2>{t('about.title')}</h2>
          <p>{t('about.model')}</p>
          <p>{t('about.limits')}</p>
          {backend && <p className="hint">{t('about.backend', { name: t(`app.backend.${backend}`) })} {t(`app.backend.${backend}Help`)}</p>}
          {r && <p className="hint">{t('about.closure', { value: num(Math.abs(r.energy.closureError) * 100, 2) })}</p>}
          <p className="hint">
            {t('about.license')}
            {SOURCE_URL && <> <a href={SOURCE_URL} target="_blank" rel="noreferrer">{t('about.source')}</a></>}
          </p>
          <button className="link" onClick={() => setAboutOpen(false)}>{t('app.close')}</button>
        </section>
      )}

      {guideShown && (
        <details className="guide card" open={guideOpen} onToggle={(e) => setGuideOpen((e.target as HTMLDetailsElement).open)}>
          <summary>
            <b>{t('guide.title')}</b>
            {!guideOpen && <span className="guide-peek">{experiments.map((x) => t(`guide.items.${x.id}.title`)).join(' · ')}</span>}
          </summary>
          <div className="guide-body">
            <div className="guide-head">
              <p className="note">{t('guide.intro')}</p>
              <button className="link" onClick={hideGuide}>{t('guide.hide')}</button>
            </div>
            <ol className="guide-list">
              {experiments.map((x) => (
                <li key={x.id}>
                  <button className="guide-item" onClick={() => { setGuideOpen(false); x.run(); }}>
                    <b>{t(`guide.items.${x.id}.title`)}</b>
                    <span>{t(`guide.items.${x.id}.text`)}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </details>
      )}

      <div className="layout">
        <aside className={`controls${sheetOpen ? ' open' : ''}`} aria-label={t('app.parameters')}>
          <div className="sheet-head">
            <b>{t('app.parameters')}</b>
            {/* What the changes do, without closing the sheet. */}
            {r && <span className="sheet-figures">{num(r.torque, 1)} N·m · {num(r.power / 1000, 1)} kW · {r.brakeEfficiency > 0 ? `${pct(r.brakeEfficiency)} %` : '—'}</span>}
            <span className={`sheet-status${stale ? ' on' : ''}`} aria-hidden><Spinner /> {t('app.computing')}</span>
            <button onClick={() => setSheetOpen(false)}>{t('app.close')}</button>
          </div>
          {sidebar}
        </aside>

        <main>
          {sim.error && <div className="error">{sim.error.message}</div>}
          {!r ? (
            <p className="note">{t('app.computing')}</p>
          ) : (
            <>
              <section className="top">
                <div className={`engine-panel card${expanded ? ' expanded' : ''}`}>
                  <button className="expand" onClick={() => setExpanded((x) => !x)} aria-pressed={expanded}>{expanded ? `✕ ${t('anim.collapse')}` : `⤢ ${t('anim.expand')}`}</button>
                  <div className="engine-title">
                    <b>{t('app.engineLine', { count: config.cylinders.count, cc: num(total * 1e6, 0), litres: num(total * 1000, 1) })}</b>
                    <span className="engine-kind">{t(`presets.${ui.presetId}`).split(' · ').slice(1).join(' · ')}</span>
                  </div>
                  {/* While a new engine computes, the drawing is still the old one's: dimmed like the figures. */}
                  <StaleZone stale={stale}>
                    <EngineView config={out?.config ?? config} trace={r.trace!} index={index} sparkAngle={r.sparkAngle} diesel={r.diesel} knock={r.knock} knockEdge={knockEdge} ecu={r.ecu} onPickAngle={pickAngle} rpm={r.rpm} expanded={expanded} blockSlot={expanded ? null : blockSlot} />
                  </StaleZone>
                  <CycleStrip theta={theta} onChange={pickAngle} />
                  <div className="anim-controls">
                    <button className="play" style={{ minWidth: `${Math.max(t('anim.pause').length, t('anim.play').length) * 0.62 + 2.6}em` }} onClick={() => setPlaying((p) => !p)} aria-pressed={!playing}>
                      {playing ? `❚❚ ${t('anim.pause')}` : `▶ ${t('anim.play')}`}
                    </button>
                    <button className={soundOn ? 'active' : ''} aria-pressed={soundOn} title={t('anim.soundHelp')} onClick={() => setSoundOn((s) => !s)}>
                      {soundOn ? `🔊 ${t('anim.soundOn')}` : `🔈 ${t('anim.soundOff')}`}
                    </button>
                  <label className="speed">
                    <span>{t('anim.slow')}</span>
                    <input type="range" min={0} max={1} step={0.01} aria-label={t('anim.speed')} value={Math.log(speed / 15) / Math.log(720 / 15)} onChange={(e) => setSpeed(15 * Math.pow(720 / 15, Number(e.target.value)))} />
                    <span>{t('anim.fast')}</span>
                  </label>
                  </div>
                  <details className="hint-details">
                    <summary>{t('inspector.conventionTitle')}</summary>
                    <p className="hint">{t('inspector.convention')}</p>
                  </details>
                </div>
                <div className="right-col">
                  <SettlePanel live={sim.live} onStop={sim.stopPoint} />
                  <span className="sr-only" role="status">{stale ? t('app.computing') : ''}</span>
                  <StaleZone stale={stale} badge={<StaleBadge title={t('app.previousResult')} />}>
                    <DiagnosticsPanel items={diagnostics} />
                  </StaleZone>
                  <StaleZone stale={stale} badge={<StaleBadge title={t('app.computing')} detail={t('app.staleValues')} />}>
                    <Headline r={r} prev={prev} invalid={invalid} knockEdge={knockEdge} />
                    {out && (out.quick || out.previous) && (
                      <div className="precision-line hint">
                        {out.quick ? (
                          <>
                            <span>{t('precision.pointQuick')}</span>
                            <button className="link small" disabled={sim.pointBusy} onClick={() => sim.runPoint(out.config, false)}>{t('precision.checkFull')}</button>
                          </>
                        ) : out.previous && (
                          <span>{t('precision.pointChecked', { torque: num(r!.torque, 1), quick: num(out.previous.torque, 1), diff: signed((100 * (out.previous.torque - r!.torque)) / Math.abs(r!.torque), 2), fuel: signed((100 * (out.previous.bsfc - r!.bsfc)) / r!.bsfc, 2) })}</span>
                        )}
                      </div>
                    )}
                    {/* Nothing to compare and nothing to undo: the line would only be noise. */}
                    {!(sameAsReference && !pinned) && <div className="reference-line hint">
                      <span>
                        {t(pinned ? 'reference.pinned' : 'reference.original')}
                        {sameAsReference ? ` · ${t('reference.same')}` : comparing ? ` · ${t('reference.computing')}` : ''}
                      </span>
                      {!sameAsReference && <button className="link small" onClick={() => setPinned(JSON.parse(JSON.stringify(ui)))}>{t('reference.pin')}</button>}
                      {pinned && <button className="link small" onClick={() => setPinned(null)}>{t('reference.unpin')}</button>}
                    </div>}
                  </StaleZone>
                  <div className="mobile-drive card">
                    {PARAMS.filter((p) => p.group === 'drive' && (!p.visible || p.visible(ui))).map((p) => <Control key={p.key} def={p} ui={ui} original={original} onChange={update} />)}
                  </div>
                  <AirPathView config={config} result={r} index={index} onOpenGroup={openGroup} />
                  <div className="block-slot card" ref={setBlockSlot} />
                  <StaleZone stale={stale}>
                    <MoreData r={r} config={config} />
                  </StaleZone>
                </div>
              </section>

              <div ref={tabsAnchor} className="tabs-anchor" />
              <div className="tab-bar">
                <div className="tab-groups" role="group" aria-label={t('tabGroups.label')}>
                  {TAB_GROUPS.filter((g) => g.tabs.some((k) => tabs.includes(k))).map((g) => {
                    const here = groupOf(tab).id === g.id;
                    return (
                      <button key={g.id} className={here ? 'active' : ''} aria-pressed={here} onClick={() => !here && openTab(tabs.includes(lastInGroup.current[g.id]) ? lastInGroup.current[g.id] : g.tabs.find((k) => tabs.includes(k))!)}>
                        {t(`tabGroups.${g.id}`)}
                      </button>
                    );
                  })}
                </div>
                <nav className={`tabs${groupOf(tab).tabs.length === 1 ? ' single' : ''}`} role="tablist" ref={tabsRef} onKeyDown={onTabKey}>
                  {tabs.map((k) => (
                    <button key={k} id={`tab-${k}`} role="tab" aria-selected={tab === k} aria-controls="tab-panel" tabIndex={tab === k ? 0 : -1} className={tab === k ? 'active' : ''} hidden={groupOf(k) !== groupOf(tab)} onClick={() => openTab(k)}>
                      {t(`tabs.${k}`)}
                    </button>
                  ))}
                </nav>
                <select className="tab-select" aria-label={t('tabGroups.label')} value={tab} onChange={(e) => openTab(e.target.value as Tab)}>
                  {TAB_GROUPS.map((g) => (
                    <optgroup key={g.id} label={t(`tabGroups.${g.id}`)}>
                      {g.tabs.filter((k) => tabs.includes(k)).map((k) => <option key={k} value={k}>{t(`tabs.${k}`)}</option>)}
                    </optgroup>
                  ))}
                </select>
              </div>
              <StaleZone stale={stale && tabUsesPoint} sticky badge={<StaleBadge title={t('app.computing')} detail={t('app.staleCharts')} />}>
                <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
                  {tab === 'cycle' && <CycleTab config={out?.config ?? config} result={r} markerIndex={index} onPickIndex={pickIndex} onPickAngle={pickAngle} />}
                  {tab === 'ecu' && (
                    <EcuTab
                      config={config}
                      computed={out?.config ?? config}
                      ui={ui}
                      result={r}
                      onChange={setEcu}
                      calibration={calibration}
                      onEnable={() => setEcu(ui.config.ecu ? { ...ui.config.ecu, enabled: true } : defaultEcu(ui.config))}
                    />
                  )}
                  {tab === 'road' && <RoadTab road={road} config={config} />}
                  {tab === 'doctor' && <DoctorTab doctor={doctor} repair={repair} config={config} onRepair={applyRepair} stale={!!doctor.data && configKey(doctor.data.config) !== configKey(config)} />}
                  {tab === 'drive' && <DriveTab drive={drive} config={config} road={road} presetId={ui.presetId} sound={sound} onDriving={setDriving} stale={!!drive.data && configKey(drive.data.config) !== configKey(config)} />}
                  {tab === 'ladder' && <LadderTab result={r} ladder={out!.ladder} />}
                  {tab === 'dyno' && (
                    <DynoTab
                      sweep={sweep}
                      baseline={baseline}
                      progress={progress}
                      error={errorOf(sweepError)}
                      stale={!!sweep && sweep.configKey !== configKey(config)}
                      rpm={config.operating.rpm}
                      maxRpm={maxRpm}
                      setMaxRpm={setMaxRpm}
                      onRun={() => runSweep(finished())}
                      onRunFull={() => runSweep(sweep?.config ?? finished(), undefined, false)}
                      onCancel={cancelSweep}
                      onPin={() => setBaseline(sweep)}
                      onClearPin={() => setBaseline(null)}
                      pulling={pulling}
                      pullAt={pullAt}
                      onPull={togglePull}
                    />
                  )}
                  {tab === 'spark' && (
                    <SparkTab data={spark} stale={!!spark && spark.key !== sparkKey(config)} current={r.ecu?.spark ?? config.combustion.sparkAdvance} progress={sparkProgress} error={errorOf(sparkError)} onRun={() => runSpark(finished())} onCancel={cancelAnalysis} onApply={applySpark} />
                  )}
                  {tab === 'turbo' && (
                    <TurboTab data={lag} busy={lagBusy} stale={!!lag && !lagBusy && lag.key !== JSON.stringify(config)} rpm={config.operating.rpm} fromPedal={LAG_FROM_PEDAL} seconds={LAG_SECONDS} startedAt={lagStarted} onRun={() => runLag(finished())} onCancel={cancelAnalysis} />
                  )}
                  {tab === 'energy' && <EnergyTab result={r} />}
                  {tab === 'balance' && <BalanceTab config={out?.config ?? config} result={r} presetId={ui.presetId} theta={theta} />}
                  {tab === 'waves' && <LoadBoundary><Suspense fallback={<Spinner />}><WavesTab config={config} /></Suspense></LoadBoundary>}
                  {tab === 'emissions' && <EmissionsTab result={r} />}
                </div>
              </StaleZone>
            </>
          )}
        </main>
      </div>
      <button className="sheet-button primary" onClick={() => setSheetOpen(true)} aria-expanded={sheetOpen}>⚙ {t('app.parameters')}</button>
    </div>
  );
}

/* ------------------------------------------------------------ controls */

function valueText(def: SliderDef, v: number, t: TFunction): string {
  if (def.format) return def.format(v);
  const n = num(v, def.digits ?? 0);
  const ev = VALVE_EVENT_KEYS[def.key];
  // A negative event is on the other side of the dead centre (e.g. Miller: intake closes before BDC).
  const flip = { beforeTdc: 'afterTdc', afterTdc: 'beforeTdc', afterBdc: 'beforeBdc', beforeBdc: 'afterBdc' } as const;
  if (ev) return t(`valveEvent.${v < 0 ? flip[ev] : ev}`, { value: num(Math.abs(v), def.digits ?? 0) });
  if (def.key === 'sparkAdvance' || def.key === 'injectionStart') return t(v >= 0 ? 'valveEvent.beforeTdc' : 'valveEvent.afterTdc', { value: num(Math.abs(v), def.digits ?? 0) });
  if (def.unit === '°' || def.unit === ':1' || def.unit === '×') return `${n}${def.unit === '×' ? ' ×' : def.unit}`;
  return def.unit ? `${n} ${def.unit}` : n;
}

function Control({ def, ui, original, onChange }: { def: ParamDef; ui: UiState; original: UiState; onChange: (p: ParamDef, v: number | string) => void }) {
  const { t } = useTranslation();
  const [helpOpen, setHelpOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const textKey = def.textKey?.(ui) ?? def.key;
  const label = t(`params.${textKey}.label`);
  const help = t(`params.${textKey}.help`);
  const labelId = `lbl-${def.key}`, helpId = `help-${def.key}`;
  const base = def.get(original);
  const changed = def.kind === 'slider' ? Math.abs((def.get(ui) as number) - (base as number)) > 1e-9 : def.get(ui) !== base;
  const locked = def.kind === 'slider' && !!def.ecuControlled?.(ui);
  const head = (value?: React.ReactNode) => (
    <div className="control-head">
      <span id={labelId} className="control-label">{label}</span>
      <button
        type="button"
        className={`help-toggle${helpOpen ? ' open' : ''}`}
        aria-expanded={helpOpen}
        aria-controls={helpId}
        aria-label={t('app.helpFor', { label })}
        onClick={() => setHelpOpen((o) => !o)}
      >?</button>
      {changed && !locked && (
        <button type="button" className="reset-one" aria-label={t('app.resetOne', { label })} title={t('app.resetOne', { label })} onClick={() => onChange(def, base)}>↺</button>
      )}
      {value}
    </div>
  );
  const helpText = helpOpen && <p id={helpId} className="help">{help}</p>;
  if (def.kind === 'select') {
    const note = def.note?.(ui);
    return (
      <div className="control">
        {head()}
        <select aria-labelledby={labelId} value={def.get(ui)} onChange={(e) => onChange(def, e.target.value)}>
          {(def.optionsOf?.(ui) ?? def.options).map((o) => <option key={o} value={o}>{def.rawLabels ? o : t(def.optionKey?.(ui, o) ?? `options.${o}`)}</option>)}
        </select>
        {note && <p className="control-note">{t(note[0], note[1])}</p>}
        {helpText}
      </div>
    );
  }
  const v = def.get(ui);
  const typical = def.typicalOf?.(ui) ?? def.typical;
  const f = (x: number) => (x - def.min) / (def.max - def.min);
  // The thumb centre runs from 8 px to width − 8 px.
  const at = (x: number) => `calc(8px + (100% - 16px) * ${Math.min(Math.max(f(x), 0), 1)})`;
  const commit = (raw: string) => {
    setEditing(false);
    const x = typedNumber(raw);
    if (x !== undefined) onChange(def, Math.min(Math.max(x, def.min), def.max));
  };
  return (
    <div className={`control${locked ? ' locked' : ''}`}>
      {head(
        locked ? (
          <span className="value">{valueText(def, v, t)}</span>
        ) : editing ? (
          <input
            className="value-edit"
            autoFocus
            defaultValue={String(v)}
            inputMode="decimal"
            aria-label={label}
            onBlur={(e) => commit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
              if (e.key === 'Escape') setEditing(false);
            }}
          />
        ) : (
          <button type="button" className="value" title={t('app.typeValue')} onClick={() => setEditing(true)}>{valueText(def, v, t)}</button>
        ),
      )}
      <div className="slider">
        {typical && (
          <span className="typical" style={{ left: at(typical[0]), width: `calc((100% - 16px) * ${f(typical[1]) - f(typical[0])})` }} title={t('app.typical')} />
        )}
        <span className="default-tick" style={{ left: at(base as number) }} title={t('app.original')} />
        <input type="range" min={def.min} max={def.max} step={def.step} value={v} disabled={locked} onChange={(e) => onChange(def, Number(e.target.value))} aria-labelledby={labelId} aria-valuetext={valueText(def, v, t)} aria-describedby={locked ? `ecu-${def.key}` : undefined} />
      </div>
      {locked && <p id={`ecu-${def.key}`} className="control-note">{t('app.ecuControlled')}</p>}
      {helpText}
    </div>
  );
}

/* ------------------------------------------------------------ results */

function Delta({ value, digits, unit, better }: { value: number | undefined; digits: number; unit: string; better: 'up' | 'down' }) {
  const { t } = useTranslation();
  if (value === undefined || !Number.isFinite(value) || Math.abs(value) < 0.5 * Math.pow(10, -digits)) return <span className="delta none">&nbsp;</span>;
  const good = better === 'up' ? value > 0 : value < 0;
  return (
    <span className={`delta ${good ? 'good' : 'bad'}`} title={t('results.vsReference')}>
      {value > 0 ? '▲' : '▼'} {signed(value, digits)}{unit ? ` ${unit}` : ''}
    </span>
  );
}

function Headline({ r, prev, invalid, knockEdge }: { r: CycleResult; prev: CycleResult | null; invalid: boolean; /** It knocks, but just at the limit knock control holds it at. */ knockEdge: boolean }) {
  const { t } = useTranslation();
  const knock = r.knock;
  const d = (pick: (x: CycleResult) => number) => (prev ? pick(r) - pick(prev) : undefined);
  // Which tile has its explanation open (the "?" works by touch as well as with a mouse).
  const [hintOpen, setHintOpen] = useState<string | null>(null);
  const effOk = r.brakeEfficiency > 0;
  const bsfcOk = r.bsfc > 0 && Number.isFinite(r.bsfc);
  // Value and unit: the unit small on the same line, so a long one does not wrap the figure.
  const tiles: { id: string; value: string; unit?: string; sub?: string; hint?: string; delta: React.ReactNode }[] = [
    { id: 'torque', value: num(r.torque, 1), unit: 'N·m', delta: <Delta value={d((x) => x.torque)} digits={1} unit="N·m" better="up" /> },
    { id: 'power', value: num(r.power / 1000, 1), unit: 'kW', sub: t('results.hp', { value: num(inHorsepower(r.power), 0) }), delta: <Delta value={d((x) => x.power / 1000)} digits={1} unit="kW" better="up" /> },
    { id: 'brakeEfficiency', value: effOk ? pct(r.brakeEfficiency) : '—', unit: effOk ? '%' : undefined, hint: t('results.efficiencyHint'), delta: <Delta value={effOk ? d((x) => x.brakeEfficiency * 100) : undefined} digits={1} unit={t('units.points')} better="up" /> },
    { id: 'bsfc', value: bsfcOk ? num(r.bsfc, 0) : '—', unit: bsfcOk ? 'g/kWh' : undefined, hint: t('results.bsfcHint'), delta: <Delta value={r.bsfc > 0 && prev && prev.bsfc > 0 ? d((x) => x.bsfc) : undefined} digits={0} unit="g/kWh" better="down" /> },
  ];
  // The fifth tile: knock (petrol) or ignition (diesel), a word and a line under it.
  const status = ((): { cls: string; icon: string; value: string; sub: string; label: string } => {
    const dz = r.diesel;
    if (invalid) return { cls: 'neutral', icon: '', value: '—', sub: t('results.knockNA'), label: t(dz ? 'results.ignition' : 'results.knock') };
    if (dz) {
      return dz.ignitionAngle !== undefined
        ? { cls: 'good', icon: '✓', value: `${num(dz.ignitionDelay, 1)}°`, sub: t('results.ignitionSub', { ms: num(dz.ignitionDelayMs, 2), premixed: pct(dz.premixedFraction, 0) }), label: t('results.ignition') }
        : { cls: 'critical', icon: '⚠', value: t('results.noIgnitionShort'), sub: t('results.noIgnition'), label: t('results.ignition') };
    }
    if (knock.occurs && !knockEdge) {
      const before = (knock.onsetAngle ?? 0) < 0;
      return { cls: 'critical', icon: '⚠', value: t('results.knockYesShort'), sub: t(before ? 'results.knockYesBeforeSub' : 'results.knockYesSub', { angle: deg(Math.abs(knock.onsetAngle ?? 0)), fraction: pct(knock.endGasFraction ?? 0, 0) }), label: t('results.knock') };
    }
    const margin = Math.max(0, (1 - knock.integral) * 100);
    const retard = r.ecu?.knockRetard ?? 0;
    // Held at the edge by knock control, or with next to no margin: not a plain "fine".
    if (retard > 0.5) return { cls: 'edge', icon: '◐', value: t('results.knockEdge'), sub: t('results.knockHeldSub', { deg: num(retard, 1) }), label: t('results.knock') };
    if (margin < 5) return { cls: 'edge', icon: '◐', value: t('results.knockEdge'), sub: t('results.knockMarginSub', { margin: num(margin, 0) }), label: t('results.knock') };
    return { cls: 'good', icon: '✓', value: t('results.knockNoShort'), sub: t('results.knockMarginSub', { margin: num(margin, 0) }), label: t('results.knock') };
  })();
  return (
    <div className={`headline${invalid ? ' invalid' : ''}`} aria-live="polite">
      {tiles.map((x) => (
        <div className="tile" key={x.id}>
          <div className="tile-label">
            {t(`results.${x.id}`)}
            {x.hint && <button className={`help-toggle${hintOpen === x.id ? ' open' : ''}`} aria-expanded={hintOpen === x.id} aria-label={t('results.whatIs', { name: t(`results.${x.id}`) })} title={x.hint} onClick={() => setHintOpen((o) => (o === x.id ? null : x.id))}>?</button>}
          </div>
          <div className="tile-value">{x.value}{x.unit && <small>{x.unit === '%' ? ' %' : ` ${x.unit}`}</small>}</div>
          <div className="tile-sub">{x.sub ?? ' '}</div>
          {x.delta}
          {hintOpen === x.id && <div className="tile-hint">{x.hint}</div>}
        </div>
      ))}
      <div className={`tile status ${status.cls}`}>
        <div className="tile-label">{status.label}</div>
        <div className="tile-value status-text">{status.icon && <span aria-hidden>{status.icon} </span>}{status.value}</div>
        <div className="tile-sub">{status.sub}</div>
      </div>
    </div>
  );
}

function MoreData({ r, config }: { r: CycleResult; config: EngineConfig }) {
  const { t } = useTranslation();
  const total = displacedVolume(config) * config.cylinders.count;
  // Rows: label, value and, for some, an explanation on hover.
  const groups: { id: string; rows: ([string, string] | [string, string, string])[] }[] = [
    {
      id: 'filling',
      rows: [
        [t('results.volumetricEfficiency'), `${pct(r.volumetricEfficiency)} %`],
        [t('results.map'), `${num(r.meanIntakePressure / 1e5, 2)} bar`],
        [t('results.residual'), `${pct(r.residualFraction)} %`],
        ...(r.egrRate > 0 ? [[t('results.egrRate'), `${pct(r.egrRate)} %`] as [string, string]] : []),
      ],
    },
    ...(r.turbo ? [{
      id: 'turbo',
      rows: [
        [t('results.boost'), `${num(r.turbo.boost / 1e5, 2)} / ${num(r.turbo.target / 1e5, 2)} bar`],
        [t('results.turboSpeed'), `${num(r.turbo.speed / 1000, 0)} ${t('results.thousandRpm')}`],
        r.turbo.vanes !== undefined && r.turbo.wastegate < 0.005
          ? [t('results.vanes'), `${pct(r.turbo.vanes)} %`]
          : [t('results.wastegate'), `${pct(r.turbo.wastegate)} %`],
        [t('results.compressorEfficiency'), `${pct(r.turbo.compressorEfficiency)} %`],
        [t('results.backpressure'), `${num(r.turbo.exhaustBackpressure / 1e5, 2)} bar`],
        [t('results.turbinePower'), `${num(r.turbo.turbinePower / 1000, 1)} kW`],
      ] as [string, string][],
    }] : []),
    {
      id: 'combustion',
      rows: [
        [t('results.pMax'), `${num(r.pMax / 1e5, 1)} bar · ${deg(r.pMaxAngle)}`],
        [t('results.ca50'), deg(r.ca50, 1)],
        [t('results.bmep'), `${num(r.bmep / 1e5, 2)} bar`],
        ...(r.diesel ? [
          [t('results.injection'), `${deg(r.diesel.injectionStart, 1)} → ${deg(r.diesel.injectionEnd, 1)}`],
          [t('results.fuelPerStroke'), `${num(r.diesel.fuelPerStroke * 1e6, 1)} mg`],
          [t('results.railPressure'), `${num(r.diesel.railPressure / 1e5, 0)} bar`],
          [t('results.pressureRise'), `${num(r.diesel.maxPressureRise / 1e5, 1)} bar/°`],
          [t('results.flameTemperature'), `${num(r.diesel.flameTemperature - 273.15, 0)} °C`],
          [t('results.lambdaNow'), num(r.emissions.lambda, 2)],
        ] as [string, string][] : []),
      ],
    },
    {
      id: 'temperatures',
      rows: temperatures(r, config).map(({ id, kelvin }) => [t(`temperatures.${id}`), `${num(kelvin - 273.15, 0)} °C`, t(`temperatures.help.${id}`)] as [string, string, string]),
    },
    {
      id: 'limits',
      rows: [
        [t('results.pistonSpeed'), `${num(r.meanPistonSpeed, 1)} m/s`],
        [t('results.displacement'), `${num(total * 1e6, 0)} cm³`],
      ],
    },
  ];
  return (
    <details className="more-data card">
      <summary>{t('results.more')}</summary>
      <div className="more-grid">
        {groups.map((g) => (
          <dl key={g.id}>
            <dt className="group-title">{t(`results.groups.${g.id}`)}</dt>
            {g.rows.map(([k, v, help]) => (
              <div key={k} className="row"><dt title={help}>{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
        ))}
      </div>
    </details>
  );
}
