import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../../core/config';
import { LineChart, Series } from '../charts/LineChart';
import { num } from '../format';
import { mix, RGB, rgb, STAGE } from '../stage';
import { GasId, loadWaveLab, PulseRun, PulseSpec, soundSpeed, unfit, WaveLab } from './waveLab';
import wasmUrl from './wave_lab.wasm?url';

/** Seconds of screen time for the whole run. */
const PLAY_SECONDS = 8;
/** The run lasts this many trips from end to end. */
const TRIPS = 8;
const REST: RGB = [22, 28, 37], HIGH: RGB = [255, 122, 51], LOW: RGB = [61, 155, 255];

type Form = { length: number; dLeft: number; dRight: number; gas: GasId; leftOpen: boolean; rightOpen: boolean; pulse: number };

/** Colour of a gauge pressure: orange above the air's, blue below, dark at rest. */
const colour = (p: number, scale: number): RGB => {
  const f = Math.min(Math.abs(p) / scale, 1);
  return mix(REST, p >= 0 ? HIGH : LOW, Math.sqrt(f));
};

/** The runner of the engine on screen as a plain pipe: the valve shut at the left, the plenum or collector at the right. */
function runnerOf(config: EngineConfig, gas: GasId): Form {
  const r = gas === 'intake' ? config.intake : config.exhaust;
  const length = Math.round((r.runnerLength || 0.4) * 1000), d = Math.round((r.runnerDiameter || 0.04) * 1000);
  return { length, dLeft: d, dRight: d, gas, leftOpen: false, rightOpen: true, pulse: gas === 'intake' ? -0.2 : 0.5 };
}

export default function WavesTab({ config }: { config: EngineConfig }) {
  const { t } = useTranslation();
  const [lab, setLab] = useState<WaveLab | 'failed' | null>(null);
  const [form, setForm] = useState<Form>(() => runnerOf(config, 'exhaust'));
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const set = (change: Partial<Form>) => setForm((f) => ({ ...f, ...change }));

  useEffect(() => {
    let live = true;
    loadWaveLab(fetch(wasmUrl)).then((l) => live && setLab(l), () => live && setLab('failed'));
    return () => { live = false; };
  }, []);

  const run = useMemo(() => {
    if (!lab || lab === 'failed') return null;
    const length = form.length / 1000;
    const spec: PulseSpec = { ...form, length, dLeft: form.dLeft / 1000, dRight: form.dRight / 1000, pulse: form.pulse * 1e5, duration: (TRIPS * length) / soundSpeed(form.gas) };
    return lab.pulse(spec);
  }, [lab, form]);

  useEffect(() => {
    if (!playing || !run) return;
    let id = 0, last = performance.now(), at = frame;
    const tick = (now: number) => {
      at += ((now - last) / 1000 / PLAY_SECONDS) * run.frames;
      last = now;
      if (at >= run.frames - 1) { setFrame(run.frames - 1); setPlaying(false); return; }
      setFrame(Math.floor(at));
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
    // The frame is only read when it starts playing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, run]);

  const rpm = config.operating.rpm;
  const degrees = (s: number) => s * 6 * rpm;
  const back = (2 * form.length) / 1000 / soundSpeed(form.gas);
  const scale = Math.max(Math.abs(form.pulse) * 1e5, 1);

  const series: Series[] = useMemo(() => {
    if (!run) return [];
    const x = Array.from({ length: run.frames }, (_, f) => (f / (run.frames - 1)) * run.duration * 1000);
    const at = (cell: number) => x.map((_, f) => run.p[f * run.cells + cell] / 1e5);
    return [
      { id: 'left', label: t('waves.leftEnd'), color: 'var(--series-1)', x, y: at(0) },
      { id: 'middle', label: t('waves.middle'), color: 'var(--series-2)', x, y: at(run.cells >> 1), dashed: true },
    ];
  }, [run, t]);

  const number = (key: 'length' | 'dLeft' | 'dRight' | 'pulse', min: number, max: number, step: number, unit: string) => (
    <label className="wave-field">
      <span>{t(`waves.${key}`)} <b>{num(form[key], step < 1 ? 2 : 0)} {unit}</b></span>
      <input type="range" min={min} max={max} step={step} value={form[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} />
    </label>
  );
  const end = (key: 'leftOpen' | 'rightOpen') => (
    <label className="wave-field">
      <span>{t(`waves.${key}`)}</span>
      <select value={form[key] ? 'open' : 'closed'} onChange={(e) => set({ [key]: e.target.value === 'open' })}>
        <option value="closed">{t('waves.closed')}</option>
        <option value="open">{t('waves.open')}</option>
      </select>
    </label>
  );
  const now = run ? (frame / (run.frames - 1)) * run.duration : 0;

  return (
    <div className="tab-body">
      <h3 className="section-title">{t('waves.title')}</h3>
      <p className="note">{t('waves.intro')}</p>
      <div className="wave-presets">
        <button onClick={() => setForm(runnerOf(config, 'exhaust'))}>{t('waves.useExhaust')}</button>
        <button onClick={() => setForm(runnerOf(config, 'intake'))}>{t('waves.useIntake')}</button>
      </div>
      <div className="wave-form">
        {number('length', 50, 2000, 10, 'mm')}
        {number('dLeft', 15, 120, 1, 'mm')}
        {number('dRight', 15, 120, 1, 'mm')}
        {number('pulse', -0.5, 1, 0.05, 'bar')}
        {end('leftOpen')}
        {end('rightOpen')}
        <label className="wave-field">
          <span>{t('waves.gas')}</span>
          <select value={form.gas} onChange={(e) => set({ gas: e.target.value as GasId })}>
            <option value="intake">{t('waves.gasIntake')}</option>
            <option value="exhaust">{t('waves.gasExhaust')}</option>
          </select>
        </label>
      </div>
      {(lab === 'failed' || (lab && !run)) && <p className="note" role="alert">{t(lab === 'failed' ? 'waves.failed' : 'waves.invalid')}</p>}
      {run && (
        <>
          <WaveCanvas run={run} frame={frame} form={form} scale={scale} label={t('waves.mapLabel')} onPick={(f) => { setPlaying(false); setFrame(f); }} />
          <div className="wave-play">
            <button className="primary" onClick={() => { if (!playing && frame >= run.frames - 1) setFrame(0); setPlaying((p) => !p); }}>{t(playing ? 'waves.pause' : 'waves.play')}</button>
            <input type="range" aria-label={t('waves.time')} min={0} max={run.frames - 1} value={frame} onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value)); }} />
            <span className="note">{t('waves.now', { ms: num(now * 1000, 2), deg: num(degrees(now), 0) })}</span>
          </div>
          <p className="note">{t('waves.read')}</p>
          <div className="callout">
            <b>{t('waves.return', { ms: num(back * 1000, 2), deg: num(degrees(back), 0), rpm: num(rpm, 0) })}</b>
            <p>{t('waves.returnHelp', { c: num(run.c0, 0) })}</p>
          </div>
          <LineChart title={t('waves.chart')} xLabel={t('waves.timeMs')} series={series} unit="bar" height={220} formatX={(v) => num(v, 1)} formatY={(v) => num(v, 2)} guides={[now * 1000]} />
        </>
      )}
      <p className="note">{t('waves.limits')}</p>
      <p className="note">{t(unfit(config) ? 'waveCheck.elsewhereUnfit' : 'waveCheck.elsewhere')}</p>
    </div>
  );
}

/** The pipe at one instant, and under it the whole run: position across, time downwards. */
function WaveCanvas({ run, frame, form, scale, label, onPick }: { run: PulseRun; frame: number; form: Form; scale: number; label: string; onPick: (frame: number) => void }) {
  const pipe = useRef<HTMLCanvasElement>(null), map = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = map.current!, ctx = c.getContext('2d')!;
    const img = ctx.createImageData(run.cells, run.frames);
    for (let i = 0; i < run.p.length; i++) {
      const [r, g, b] = colour(run.p[i], scale);
      img.data.set([r, g, b, 255], i * 4);
    }
    ctx.putImageData(img, 0, 0);
  }, [run, scale]);

  useEffect(() => {
    const c = pipe.current!, ctx = c.getContext('2d')!;
    const W = c.width, H = c.height, mid = H / 2;
    const px = (d: number) => (d / Math.max(form.dLeft, form.dRight)) * (H / 2 - 12);
    ctx.fillStyle = STAGE.bg;
    ctx.fillRect(0, 0, W, H);
    const half = (f: number) => px(form.dLeft + (form.dRight - form.dLeft) * f);
    for (let i = 0; i < run.cells; i++) {
      ctx.fillStyle = rgb(colour(run.p[frame * run.cells + i], scale));
      const h = half((i + 0.5) / run.cells);
      ctx.fillRect((i / run.cells) * W, mid - h, W / run.cells + 1, 2 * h);
    }
    ctx.strokeStyle = STAGE.steel;
    ctx.lineWidth = 4;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, mid + side * half(0));
      ctx.lineTo(W, mid + side * half(1));
      ctx.stroke();
    }
    ctx.lineWidth = 12;
    ctx.beginPath();
    if (!form.leftOpen) { ctx.moveTo(0, mid - half(0)); ctx.lineTo(0, mid + half(0)); }
    if (!form.rightOpen) { ctx.moveTo(W, mid - half(1)); ctx.lineTo(W, mid + half(1)); }
    ctx.stroke();
  }, [run, frame, form, scale]);

  return (
    <div className="wave-stage">
      <canvas ref={pipe} width={960} height={120} aria-hidden="true" />
      <div className="wave-map">
        <canvas ref={map} width={run.cells} height={run.frames} role="img" aria-label={label} onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          onPick(Math.max(0, Math.min(run.frames - 1, Math.round(((e.clientY - b.top) / b.height) * (run.frames - 1)))));
        }} />
        <div className="wave-now" style={{ top: `${(frame / (run.frames - 1)) * 100}%` }} />
      </div>
    </div>
  );
}
