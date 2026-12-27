import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EngineConfig } from '../../core/config';
import { defaultVehicle, Vehicle } from '../../core/drive';
import { EngineMap, mapKey } from '../../core/engineMap';
import { PRESETS } from '../../core/engines/presets';
import { advanceLive, askGear, liveModel, LiveState, startLive, topSpeed } from '../../core/liveDrive';
import { FUELS } from '../../core/thermo/fuels';
import { num } from '../format';
import { mapSums, sameSums } from '../mapCache';
import { finishTyping } from '../numField';
import { LiveAudio } from './liveAudio';
import { History, Kind } from './history';
import { drawDial, drawStrips, screenColors, ScreenColors, Strip } from './liveScreen';
import { liveVoice } from './liveSynth';
import { MEASURED, worstFuel } from './precision';
import type { LiveSoundSource } from './soundPoints';

/** How fast a key moves a pedal and a finger's pedal follows the finger, full travels per second. */
const KEY_PRESS = 4, KEY_LIFT = 8, FINGER = 20;
/** How far the arrows, and Page Up and Down, move a pedal that has the focus. */
const NUDGE = 0.1, NUDGE_FAR = 0.3;
/** The figures on the page are written this often, s: read, not watched. */
const FIGURES = 0.1;
/** With reduced motion the charts step on instead of rolling, s. */
const STILL = 1;

type Pedal = 'gas' | 'brake';
const GAS = new Set(['ArrowUp', 'KeyW']), BRAKE = new Set(['ArrowDown', 'KeyS']);
const UP = new Set(['ArrowRight', 'KeyE']), DOWN = new Set(['ArrowLeft', 'KeyQ']);

export interface LivePanelProps {
  /** The engine, its own learned map (never another's) and the vehicle around it. */
  engine: EngineConfig;
  map: EngineMap;
  vehicle: Vehicle;
  sound: LiveSoundSource;
  /** The preset the engine comes from, for its measured precision. */
  presetId?: string;
  /** Told when the panel starts and stops being heard, so that nothing else sounds with it. */
  onAudible?: (on: boolean) => void;
  /** Told when the car starts and stops moving on, so that the page can rest what else it draws. */
  onRunning?: (on: boolean) => void;
  /** Only the pedals, the dial and what they need, in plain words (the simple mode): the gears change by themselves. */
  plain?: boolean;
}

/**
 * Driving in real time: pedals (keys, touch or mouse), gears, rev counter, rolling charts and
 * sound on the learned map (core/liveDrive.ts). Self-contained: it holds the car's state and stops
 * by itself when it loses the focus, the page is hidden or it goes off the page.
 */
export function LivePanel({ engine, map, vehicle, sound, presetId, onAudible, onRunning, plain }: LivePanelProps) {
  const { t } = useTranslation();
  const vehicleKey = JSON.stringify(vehicle);
  const model = useMemo(() => liveModel(engine, map, vehicle), [map, vehicleKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const turbo = map.turbo.length > 0;
  const density = FUELS[engine.fuel.id].liquidDensity ?? 745;

  const [running, setRunning] = useState(false);
  const [started, setStarted] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [soundOn, setSoundOn] = useState(true);
  /** Why there is no live sound, once known; asking for it again tries again. */
  const [mute, setMute] = useState<'tooSlow' | 'noSound' | null>(LiveAudio.supported ? null : 'noSound');

  const stage = useRef<HTMLDivElement>(null);
  const dial = useRef<HTMLCanvasElement>(null);
  const charts = useRef<HTMLCanvasElement>(null);
  const state = useRef<LiveState>(startLive(model));
  const colors = useRef<ScreenColors | null>(null);
  const history = useMemo(() => new History(), []);
  /** What each pedal is asked for: by a finger (0 to 1), the keys held, or where it was `left` from its own slider; and where it is. */
  const pedals = useRef({ gas: 0, brake: 0, finger: {} as Partial<Record<Pedal, { id: number; at: number }>>, keys: new Set<string>(), left: { gas: 0, brake: 0 } });
  const audio = useRef<LiveAudio | null>(null);
  /** Elements written to directly, by name. */
  const out = useRef<Record<string, HTMLElement | null>>({});
  const put = (name: string) => (el: HTMLElement | null) => { out.current[name] = el; };

  const strips = useMemo<Strip[]>(() => {
    const full = map.points.map((row) => row[row.length - 1]);
    const round = (x: number, by: number) => Math.ceil(x / by) * by;
    const line = (kind: Kind, color: 'line' | 'second' = 'line') => ({ kind, color });
    return [
      { label: t('live.charts.rpm'), unit: 'rpm', digits: 0, lo: 0, hi: round(model.revLimit * 1.04, 500), lines: [line('rpm')] },
      { label: t('live.charts.speed'), unit: 'km/h', digits: 0, lo: 0, hi: Math.max(round(topSpeed(model) * 3.6, 20), 100), lines: [line('speed')] },
      { label: t('live.charts.torque'), unit: 'N·m', digits: 0, lo: -round(-Math.min(...map.motoring), 10), hi: round(Math.max(...full.map((p) => p.torque)), 10), lines: [line('torque')] },
      ...(turbo ? [{ label: t('live.charts.boost'), unit: 'bar', digits: 1, lo: 0, hi: round(Math.max(...full.map((p) => p.boost)) / 1e5, 0.5), lines: [line('boost')] }] : []),
      { label: t('live.charts.pedals'), unit: '%', digits: 0, lo: 0, hi: 100, lines: [line('gas'), line('brake', 'second')] },
    ];
  }, [model, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const text = (name: string, value: string) => { const el = out.current[name]; if (el && el.textContent !== value) el.textContent = value; };
  const light = (name: string, on: boolean) => { const el = out.current[name]; if (el && (el.dataset.on === '1') !== on) el.dataset.on = on ? '1' : '0'; };

  const figures = useCallback(() => {
    const s = state.current;
    const neutral = s.phase === 'neutral';
    text('rpm', num(Math.round(s.rpm / 10) * 10));
    text('speed', num(s.speed * 3.6));
    text('gear', neutral ? 'N' : String((s.phase === 'open' ? s.next : s.gear) + 1));
    text('torque', num(s.torque));
    text('boost', num(s.boost / 1e5, 2));
    text('fuel', num(s.speed > 3 ? (100 * s.fuelRate * 1000) / (density * (s.speed / 1000)) : 0, 1));
    text('to100', s.to100 !== undefined ? t('live.to100', { seconds: num(s.to100, 1) }) : '');
    text('refused', s.refused && s.t - s.refused.t < 2.5 ? t('live.refused', { gear: s.refused.gear + 1 }) : '');
    for (const k of ['gas', 'brake'] as const) {
      const v = pedals.current[k];
      const pad = out.current[`${k}Pad`];
      pad?.setAttribute('aria-valuenow', String(Math.round(v * 100)));
      text(`${k}Value`, `${num(v * 100)} %`);
    }
  }, [t, density]); // eslint-disable-line react-hooks/exhaustive-deps

  const still = useRef(typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const draw = useCallback((withCharts = true) => {
    const s = state.current;
    if (!dial.current) return;
    colors.current ??= screenColors(dial.current);
    drawDial(dial.current, colors.current, s.rpm, model.revLimit, s.limiting);
    if (withCharts && charts.current) drawStrips(charts.current, colors.current, history, s.t, strips);
    light('limiter', s.limiting);
    light('cut', s.cut === 'overrun');
    light('clutch', s.phase === 'open' || s.phase === 'engaging' || (s.phase === 'launch' && s.speed > 0));
    light('traction', s.tractionControl);
    for (const k of ['gas', 'brake'] as const) { const bar = out.current[`${k}Bar`]; if (bar) bar.style.transform = `scaleY(${pedals.current[k].toFixed(3)})`; }
  }, [model, strips, history]);

  /** The pedals set from their sliders come up as soon as they are driven in any other way. */
  const letGo = () => { pedals.current.left = { gas: 0, brake: 0 }; };
  const release = () => {
    pedals.current.keys.clear();
    pedals.current.finger = {};
    letGo();
    pedals.current.gas = pedals.current.brake = 0;
  };
  const pause = useCallback(() => {
    release();
    setRunning(false);
  }, []);
  const restart = useCallback(() => {
    state.current = { ...startLive(model), automatic: state.current.automatic };
    history.clear();
    figures();
    draw();
  }, [model, history, figures, draw]);

  // Another map or vehicle: a new start.
  useEffect(() => { pause(); setStarted(false); restart(); }, [model]); // eslint-disable-line react-hooks/exhaustive-deps

  // Colours again when the theme changes, and the drawing when its box does.
  useEffect(() => {
    const again = () => { colors.current = null; draw(); };
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const onMotion = () => { still.current = motion.matches; };
    dark.addEventListener('change', again);
    motion.addEventListener('change', onMotion);
    const box = new ResizeObserver(() => draw());
    if (dial.current) box.observe(dial.current);
    if (charts.current) box.observe(charts.current);
    figures();
    return () => { dark.removeEventListener('change', again); motion.removeEventListener('change', onMotion); box.disconnect(); };
  }, [draw, figures]);

  // ---- sound
  const canSound = !mute;
  const wantSound = soundOn && canSound;
  const control = (share: number) => {
    const s = state.current;
    return { rpm: s.rpm, amp: s.airShare, cut: share, temperature: s.exhaustT, boost: s.boost };
  };
  useEffect(() => {
    if (!running || !wantSound) { audio.current?.pause(); onAudible?.(false); return; }
    if (!sound.points) { sound.prepare(); return; }
    let live = true;
    const a = audio.current;
    const points = sound.points;
    void a?.open().then((ok) => {
      if (!live) return;
      if (!ok) { setMute('noSound'); return; }
      a.voice(liveVoice(points, engine), control(state.current.cut ? 1 : 0));
      a.play(0.3);
      onAudible?.(true);
    });
    return () => { live = false; };
  }, [running, wantSound, sound.points]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { audio.current?.close(); onAudible?.(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!running) return;
    onRunning?.(true);
    return () => onRunning?.(false);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the loop
  useEffect(() => {
    if (!running) return;
    let raf = 0, last = performance.now(), wrote = 0, charted = 0;
    const tick = (now: number) => {
      const dt = Math.max((now - last) / 1000, 0);
      last = now;
      const p = pedals.current;
      for (const k of ['gas', 'brake'] as const) {
        const finger = p.finger[k];
        const goal = finger ? finger.at : Math.max(keyed(p.keys, k), p.left[k]);
        const rate = finger ? FINGER : goal > p[k] ? KEY_PRESS : KEY_LIFT;
        p[k] += Math.min(Math.max(goal - p[k], -rate * dt), rate * dt);
      }
      const before = state.current;
      const s = advanceLive(model, before, { pedal: p.gas, brake: p.brake }, dt);
      state.current = s;
      const passed = s.t - before.t;
      if (passed > 0) audio.current?.set(control((s.cutTime - before.cutTime) / passed), Math.min(Math.max(dt, 0.008), 0.05));
      history.push(s.t, { rpm: s.rpm, speed: s.speed * 3.6, torque: s.torque, gas: p.gas * 100, brake: p.brake * 100, boost: s.boost / 1e5 });
      const withCharts = !still.current || now - charted > STILL * 1000;
      if (withCharts) charted = now;
      draw(withCharts);
      if (now - wrote > FIGURES * 1000) { wrote = now; figures(); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const hidden = () => { if (document.hidden) pause(); };
    document.addEventListener('visibilitychange', hidden);
    return () => { cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', hidden); figures(); draw(); };
  }, [running, model, history, draw, figures, pause]); // eslint-disable-line react-hooks/exhaustive-deps

  /** From the click, the key or the finger itself: browsers let sound start nowhere else. */
  const openSound = () => { audio.current ??= new LiveAudio(() => setMute('tooSlow')); void audio.current.open(); };
  const start = (scroll = true, focus: HTMLElement | null = stage.current) => {
    // A mass still being typed makes another car, and that a new start: first, not once under way.
    finishTyping();
    if (wantSound) openSound();
    setStarted(true);
    setRunning(true);
    focus?.focus({ preventScroll: true });
    if (scroll && matchMedia('(max-width: 900px)').matches) stage.current?.scrollIntoView({ block: 'start' });
  };
  const toggleSound = () => {
    const on = !wantSound;
    if (on && running) openSound();
    if (on) setMute(null);
    setSoundOn(on);
  };

  // ---- gears
  const setAuto = (on: boolean) => { state.current = { ...state.current, automatic: on, due: 0 }; setAutomatic(on); };
  const gear = (ask: 'up' | 'down' | 'neutral') => {
    // Changing by hand takes the box out of automatic, as the paddles of a real one do.
    if (ask !== 'neutral' && automatic) setAuto(false);
    state.current = askGear(model, state.current, ask);
    figures();
  };

  // ---- keys
  const onKeyDown = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable) return;
    const code = e.code;
    if (!running) {
      if (code === 'KeyP' || (el === stage.current && (code === 'Enter' || code === 'Space'))) { e.preventDefault(); start(); }
      // Someone who knows nothing of the panel tries the accelerator: it goes.
      else if (plain && el === stage.current && GAS.has(code) && !e.repeat) { e.preventDefault(); start(); pedals.current.keys.add(code); }
      return;
    }
    let mine = true;
    if (GAS.has(code) || BRAKE.has(code) || /^(Digit|Numpad)[1-9]$/.test(code)) { letGo(); pedals.current.keys.add(code); }
    else if (plain && (UP.has(code) || DOWN.has(code) || code === 'KeyN' || code === 'KeyM')) mine = false;
    else if (e.repeat && (UP.has(code) || DOWN.has(code))) { /* one change per press */ }
    else if (UP.has(code)) gear('up');
    else if (DOWN.has(code)) gear('down');
    else if (code === 'KeyN' && !e.repeat) gear('neutral');
    else if (code === 'KeyM' && !e.repeat) setAuto(!automatic);
    else if (code === 'KeyR' && !e.repeat) restart();
    else if (code === 'KeyP' || code === 'Escape') pause();
    // The space bar would scroll the page, unless it is pressing a button.
    else if (code !== 'Space' || el !== stage.current) mine = false;
    if (mine) e.preventDefault();
  };
  const onKeyUp = (e: React.KeyboardEvent) => { pedals.current.keys.delete(e.code); };
  const onBlur = (e: React.FocusEvent) => { if (running && !stage.current?.contains(e.relatedTarget as Node | null)) pause(); };

  /** A pedal with the focus is a slider: its keys move it and leave it there, and do not reach the panel's. */
  const nudge = (k: Pedal) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = pedals.current.left[k];
    const to = ({ ArrowUp: at + NUDGE, ArrowRight: at + NUDGE, ArrowDown: at - NUDGE, ArrowLeft: at - NUDGE, PageUp: at + NUDGE_FAR, PageDown: at - NUDGE_FAR, Home: 0, End: 1, Space: at } as Record<string, number>)[e.code];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (!running && to > 0) start(false, e.currentTarget);
    pedals.current.left[k] = Math.min(Math.max(Math.round(to * 100) / 100, 0), 1);
  };

  // ---- pedals under a finger (or the mouse): how far up the pad sets how far down the pedal goes
  const press = (k: Pedal) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.type === 'pointerdown') {
      // Not moving the page: the pedal would slip from under the finger.
      if (!running) start(false);
      letGo();
      e.currentTarget.setPointerCapture(e.pointerId);
    } else if (pedals.current.finger[k]?.id !== e.pointerId) return;
    const box = e.currentTarget.getBoundingClientRect();
    const at = Math.min(Math.max((box.bottom - 10 - e.clientY) / (box.height - 30), 0.05), 1);
    pedals.current.finger[k] = { id: e.pointerId, at };
    e.preventDefault();
  };
  const lift = (k: Pedal) => (e: React.PointerEvent) => {
    // A drive started by a finger coming down gets its sound when it is lifted: only that counts as asking for it.
    if (e.type === 'pointerup' && running && wantSound) openSound();
    if (pedals.current.finger[k]?.id === e.pointerId) delete pedals.current.finger[k];
  };
  /** Buttons keep the focus on the panel: taking it away would stop the car. */
  const hold = (e: React.PointerEvent | React.MouseEvent) => { if (running) e.preventDefault(); };

  const pad = (k: Pedal) => (
    <div
      ref={put(`${k}Pad`)}
      className={`live-pad ${k}`}
      role="slider" tabIndex={0} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={0}
      aria-label={t(`live.${k}Label`)}
      // With the mouse the focus stays on the panel, and with it the panel's keys.
      onKeyDown={nudge(k)} onMouseDown={(e) => e.preventDefault()}
      onPointerDown={press(k)} onPointerMove={press(k)} onPointerUp={lift(k)} onPointerCancel={lift(k)} onLostPointerCapture={lift(k)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="live-pad-bar" ref={put(`${k}Bar`)} />
      <span className="live-pad-name">{t(`live.${k}`)}</span>
      <span className="live-pad-value" ref={put(`${k}Value`)}>0 %</span>
    </div>
  );

  return (
    <section className="live">
      {!plain && <LivePrecision map={map} vehicle={vehicle} presetId={presetId} />}
      {!plain && !engine.ecu?.enabled && <p className="hint live-no-ecu">{t('live.noEcu', { end: num(model.revLimit) })}</p>}
      <div
        ref={stage}
        className={`live-stage card${running ? ' running' : ''}`}
        role="group" tabIndex={0} aria-label={t('live.stage')} aria-describedby="live-keys"
        onKeyDown={onKeyDown} onKeyUp={onKeyUp} onBlur={onBlur}
      >
        <div className="live-cluster">
          <div className="live-dial">
            <canvas ref={dial} aria-hidden="true" />
            <div className="live-readout">
              <span className="live-speed"><b ref={put('speed')}>0</b> km/h</span>
              <span className="live-gear" title={t('live.gear')}><b ref={put('gear')}>1</b></span>
              <span className="live-rpm"><b ref={put('rpm')}>0</b> {plain ? t('simple.drive.turns') : 'rpm'}</span>
            </div>
            {!running && (
              <button className="primary live-go" onClick={() => start()}>▶ {t(started ? 'live.resume' : 'live.start')}</button>
            )}
          </div>
          {!plain && <div className="live-lights" aria-hidden="true">
            {(['limiter', 'cut', 'clutch', 'traction'] as const).map((k) => <span key={k} className={`live-light ${k}`} ref={put(k)} data-on="0" title={t(`live.lights.${k}Help`)}>{t(`live.lights.${k}`)}</span>)}
          </div>}
          <dl className="live-figures">
            {!plain && <div><dt>{t('live.torque')}</dt><dd><b ref={put('torque')}>0</b> N·m</dd></div>}
            {!plain && turbo && <div><dt>{t('live.boost')}</dt><dd><b ref={put('boost')}>0</b> bar</dd></div>}
            <div><dt>{t('live.consumption')}</dt><dd><b ref={put('fuel')}>0</b> l/100 km</dd></div>
          </dl>
          <p className="live-note" role="status"><span ref={put('refused')} className="warn-text" /> <span ref={put('to100')} /></p>
        </div>

        <div className="live-controls">
          {pad('brake')}
          {!plain && <div className="live-gears" onPointerDown={hold} onMouseDown={hold}>
            <button onClick={() => gear('up')} aria-label={t('live.up')}>▲ <span aria-hidden="true">+</span></button>
            <button onClick={() => gear('neutral')} aria-label={t('live.neutral')}>N</button>
            <button onClick={() => gear('down')} aria-label={t('live.down')}>▼ <span aria-hidden="true">−</span></button>
          </div>}
          {pad('gas')}
        </div>

        <div className="live-buttons" onPointerDown={hold} onMouseDown={hold}>
          {!plain && <div className="seg" role="group" aria-label={t('live.box')}>
            <button className={automatic ? 'active' : ''} aria-pressed={automatic} onClick={() => setAuto(true)}>{t('live.automatic')}</button>
            <button className={automatic ? '' : 'active'} aria-pressed={!automatic} onClick={() => setAuto(false)}>{t('live.manual')}</button>
          </div>}
          {running ? <button onClick={pause}>❚❚ {t('live.pause')}</button> : <button onClick={() => start()}>▶ {t(started ? 'live.resume' : 'live.start')}</button>}
          <button onClick={restart}>↺ {t('live.restart')}</button>
          <button onClick={toggleSound} aria-pressed={wantSound} disabled={!LiveAudio.supported}>{wantSound ? '🔊' : '🔇'} {t('live.sound')}</button>
        </div>
        <p className="live-note hint" role="status">
          {mute ? t(`live.${mute}`)
            : sound.failed ? t('live.soundFailed')
            : wantSound && sound.preparing ? t(plain ? 'simple.drive.preparing' : 'live.preparing', sound.preparing) : ''}
        </p>

        {!plain && <canvas ref={charts} className={`live-charts${turbo ? ' five' : ''}`} role="img" aria-label={t('live.charts.label')} />}
      </div>
      <p id="live-keys" className="hint live-keys">{t(plain ? 'simple.drive.keys' : 'live.keys')}</p>
      <p className="hint live-touch">{t(plain ? 'simple.drive.touch' : 'live.touch')}</p>
    </section>
  );
}

/** Pedal the keys ask for: full with an arrow, tenths with the numbers. */
function keyed(keys: Set<string>, k: Pedal): number {
  let v = 0;
  for (const code of keys) {
    if ((k === 'gas' ? GAS : BRAKE).has(code)) return 1;
    if (k === 'gas' && /[1-9]$/.test(code)) v = Math.max(v, Number(code.slice(-1)) / 10);
  }
  return v;
}

/** What sets how a vehicle drives, to tell whether it is the one the engine comes with. */
const driven = ({ gear: _gear, mode: _mode, ...v }: Vehicle) => JSON.stringify(v);

/** Which model is running and how far it is from the full one, measured on this preset. */
function LivePrecision({ map, vehicle, presetId }: { map: EngineMap; vehicle: Vehicle; presetId?: string }) {
  const { t } = useTranslation();
  const p = presetId ? MEASURED[presetId] : undefined;
  // What does not hold of the figures here: another engine, another map of the same one, another vehicle.
  const but = useMemo(() => {
    if (!p || !presetId) return [];
    const engine = map.key !== mapKey(PRESETS[presetId]) ? 'stock' : !sameSums(p.map, mapSums(map)) ? 'older' : null;
    return [engine, driven(vehicle) !== driven(defaultVehicle(presetId)) ? 'vehicle' : null].filter((x) => x !== null);
  }, [map, vehicle, presetId, p]);
  const answers = !!p && map.turbo.length > 0;
  const worst = p && worstFuel(p);
  const signed = (x: number) => `${x > 0 ? '+' : ''}${num(x, 1)}`;
  return (
    <details className="live-precision">
      <summary>
        <b>{t('live.model')}</b>{' '}
        {p ? t('live.precision.short', { torque: num(p.torque, 0) }) : t('live.precision.none')}
        {but.map((k) => ` ${t(`live.precision.${k}`)}`)}
      </summary>
      {p && (
        <ul>
          <li>{t('live.precision.torque', { torque: num(p.torque, 1), free: num(p.torqueFree, 1) })}</li>
          <li>{t('live.precision.speed', { full: num(p.speed[0], 0), live: num(p.speed[1], 0), timeFull: num(p.time[0], 2), timeLive: num(p.time[1], 2) })}</li>
          {answers && <li>{t('live.precision.response', { full: num(p.response[0], 2), live: num(p.response[1], 2) })}</li>}
          <li>{t('live.precision.fuel', { fuel: signed(p.fuel), worst: signed(worst!.fuel), move: t(`live.precision.moves.${worst!.move}`) })}</li>
        </ul>
      )}
      <p>{t('live.precision.lost')}</p>
    </details>
  );
}
