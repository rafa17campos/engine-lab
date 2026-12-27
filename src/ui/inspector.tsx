import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { displacedVolume, EngineConfig } from '../core/config';
import { Diagnostic, Severity } from '../core/diagnostics';
import { CylinderGeometry, wrapCycle } from '../core/geometry';
import { CycleResult } from '../core/simulator';
import { strokeOf } from './EngineView';
import { deg, num, tempBoth } from './format';

/** Trace index (1 sample per degree from -180) for a crank angle. */
export const indexOfAngle = (deg: number) => Math.min(Math.max(Math.round(wrapCycle(deg)) + 180, 0), 719);

const STROKES = [
  { id: 'compression', from: -180 },
  { id: 'power', from: 0 },
  { id: 'exhaust', from: 180 },
  { id: 'intake', from: 360 },
] as const;

/* ------------------------------------------------------------ cycle strip */

/**
 * The 720° cycle as a strip of the four strokes with a cursor: click or drag to
 * pick an angle, buttons for fine steps. Doubles as the animation timeline.
 */
export function CycleStrip({ theta, onChange }: { theta: number; onChange: (deg: number) => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const set = (v: number) => onChange(wrapCycle(Math.round(v)));
  const fromPointer = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const f = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 0.9999);
    set(-180 + f * 720);
  };
  const pos = ((theta + 180) / 720) * 100;
  return (
    <div className="cycle-strip-wrap">
      <div
        ref={ref}
        className="cycle-strip"
        role="slider"
        tabIndex={0}
        aria-label={t('inspector.angle')}
        aria-valuemin={-180}
        aria-valuemax={539}
        aria-valuenow={theta}
        aria-valuetext={`${deg(theta)} · ${t(`strokes.${strokeOf(theta)}`)}`}
        onPointerDown={(e) => { dragging.current = true; (e.target as Element).setPointerCapture?.(e.pointerId); fromPointer(e); }}
        onPointerMove={(e) => dragging.current && fromPointer(e)}
        onPointerUp={() => (dragging.current = false)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 10 : 1;
          if (e.key === 'ArrowRight') set(theta + step);
          else if (e.key === 'ArrowLeft') set(theta - step);
          else return;
          e.preventDefault();
        }}
      >
        {STROKES.map((s) => (
          <div key={s.id} className={`strip-seg strip-${s.id}${strokeOf(theta) === s.id ? ' current' : ''}`}>
            <span>{t(`strokes.${s.id}`)}</span>
          </div>
        ))}
        <div className="strip-cursor" style={{ left: `${pos}%` }} />
      </div>
      <div className="strip-scale" aria-hidden>
        {[-180, 0, 180, 360, 540].map((a) => (
          <span key={a} style={{ left: `${((a + 180) / 720) * 100}%` }}>{a === 0 || a === 360 ? t('inspector.tdc') : a === 180 || a === -180 || a === 540 ? t('inspector.bdc') : ''}</span>
        ))}
      </div>
      <div className="angle-buttons">
        <button onClick={() => set(theta - 10)} aria-label={t('inspector.step', { value: '−10' })}>−10</button>
        <button onClick={() => set(theta - 1)} aria-label={t('inspector.step', { value: '−1' })}>−1</button>
        <input type="number" min={-180} max={539} value={theta} onChange={(e) => set(Number(e.target.value))} aria-label={t('inspector.exactAngle')} />
        <span>°</span>
        <button onClick={() => set(theta + 1)} aria-label={t('inspector.step', { value: '+1' })}>+1</button>
        <button onClick={() => set(theta + 10)} aria-label={t('inspector.step', { value: '+10' })}>+10</button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ inspector */

export function Inspector({ config, result, index }: { config: EngineConfig; result: CycleResult; index: number }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const tr = result.trace!;
  const i = Math.min(index, tr.theta.length - 1);
  const theta = tr.theta[i];
  const c = config.cylinders;
  const g = new CylinderGeometry(c.bore, c.stroke, c.rodLength, c.compressionRatio);
  const pistonSpeed = (g.dVdTheta(theta) / g.pistonArea) * config.operating.rpm * 6;
  const inOpen = tr.liftIntake[i] > 0, exOpen = tr.liftExhaust[i] > 0;
  const xb = tr.burned[i];

  // What is going on, in words.
  const notes: string[] = [];
  if (inOpen && exOpen) notes.push(t('inspector.notes.overlap'));
  else if (inOpen) notes.push(t('inspector.notes.intakeOpen'));
  else if (exOpen) notes.push(t('inspector.notes.exhaustOpen'));
  else notes.push(t('inspector.notes.closed'));
  if (inOpen && tr.flowIntake[i] < 0) notes.push(t('inspector.notes.backflow'));
  if (exOpen && tr.flowExhaust[i] < 0) notes.push(t('inspector.notes.exhaustBackflow'));
  if (exOpen && tr.pressure[i] > 1.8 * tr.exhaustPortPressure[i]) notes.push(t('inspector.notes.blowdown'));
  const dz = result.diesel;
  if (dz) {
    if ([dz, dz.pilot].some((s) => s && theta >= s.injectionStart && theta <= s.injectionEnd)) notes.push(t('inspector.notes.injecting'));
    if (dz.ignitionAngle !== undefined && Math.abs(theta - dz.ignitionAngle) < 1.5) notes.push(t('inspector.notes.ignition'));
  } else if (Math.abs(theta - result.sparkAngle) < 1.5 && config.combustion.model === 'wiebe') notes.push(t('inspector.notes.spark'));
  if (xb > 0.005 && xb < 0.995) notes.push(t('inspector.notes.burning', { value: num(xb * 100, 0) }));

  const key: [string, string][] = [
    [t('inspector.pressure'), `${num(tr.pressure[i] / 1e5, 2)} bar`],
    [t('inspector.temperature'), tempBoth(tr.temperature[i])],
    [t('inspector.volume'), `${num(tr.volume[i] * 1e6, 0)} cm³`],
    [t('inspector.lift'), `${num(tr.liftIntake[i] * 1000, 1)} / ${num(tr.liftExhaust[i] * 1000, 1)} mm`],
    [t('inspector.burnedGas'), `${num(tr.burnedGas[i] * 100, 0)} %`],
  ];
  const more: [string, string][] = [
    [t('inspector.piston'), `${num(g.pistonTravel(theta) * 1000, 1)} mm · ${num(pistonSpeed, 1)} m/s`],
    [t('inspector.burned'), `${num(xb * 100, 0)} %`],
    [t('inspector.flowIn'), `${num(tr.flowIntake[i] * 1000, 1)} g/s`],
    [t('inspector.flowOut'), `${num(tr.flowExhaust[i] * 1000, 1)} g/s`],
    [t('inspector.ports'), `${num(tr.intakePortPressure[i] / 1e5, 2)} / ${num(tr.exhaustPortPressure[i] / 1e5, 2)} bar`],
    [t('inspector.heat'), `${num(tr.heatLoss[i] / 1000, 1)} kW`],
  ];
  const rows = all ? [...key, ...more] : key;
  return (
    <div className="inspector">
      <h3 className="section-title">{t('inspector.title', { angle: deg(theta), stroke: t(`strokes.${strokeOf(theta)}`) })}</h3>
      <ul className="inspector-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
      <table>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}><th>{k}</th><td>{v}</td></tr>
          ))}
        </tbody>
      </table>
      <button className="link small" aria-expanded={all} onClick={() => setAll((a) => !a)}>{t(all ? 'inspector.less' : 'inspector.all')}</button>
      {c.count > 1 && <p className="hint">{t('inspector.cylinderOne', { count: c.count })}</p>}
    </div>
  );
}

/* ------------------------------------------------------------ events */

export function cycleEvents(config: EngineConfig, r: CycleResult): { id: string; angle: number }[] {
  const iv = config.intakeValve, ev = config.exhaustValve;
  const list = [
    { id: 'tdcFiring', angle: 0 },
    { id: 'bdcPower', angle: 180 },
    { id: 'tdcOverlap', angle: 360 },
    { id: 'bdcIntake', angle: -180 },
    { id: 'intakeOpens', angle: wrapCycle(360 - iv.open) },
    { id: 'intakeCloses', angle: wrapCycle(540 + iv.close) },
    { id: 'exhaustOpens', angle: wrapCycle(180 - ev.open) },
    { id: 'exhaustCloses', angle: wrapCycle(360 + ev.close) },
    { id: 'pMax', angle: r.pMaxAngle },
  ];
  if (r.diesel) {
    if (r.diesel.pilot) list.push({ id: 'pilotStart', angle: r.diesel.pilot.injectionStart });
    list.push({ id: 'injectionStart', angle: r.diesel.injectionStart }, { id: 'injectionEnd', angle: r.diesel.injectionEnd });
    if (r.diesel.ignitionAngle !== undefined) list.push({ id: 'ignition', angle: r.diesel.ignitionAngle }, { id: 'ca10', angle: r.ca10 }, { id: 'ca50', angle: r.ca50 }, { id: 'ca90', angle: r.ca90 });
  } else if (config.combustion.model === 'wiebe') {
    list.push({ id: 'spark', angle: r.sparkAngle }, { id: 'ca10', angle: r.ca10 }, { id: 'ca50', angle: r.ca50 }, { id: 'ca90', angle: r.ca90 });
  }
  if (r.knock.occurs && r.knock.onsetAngle !== undefined) list.push({ id: 'knock', angle: r.knock.onsetAngle });
  return list.sort((a, b) => a.angle - b.angle);
}

export function EventsTable({ config, result, current, onPick }: { config: EngineConfig; result: CycleResult; current: number; onPick: (deg: number) => void }) {
  const { t } = useTranslation();
  const events = cycleEvents(config, result);
  return (
    <div className="events">
      <h3 className="section-title">{t('events.title')}</h3>
      <ul>
        {events.map((ev) => (
          <li key={ev.id}>
            <button className={`event-row${Math.abs(ev.angle - current) < 1 ? ' current' : ''}`} onClick={() => onPick(ev.angle)}>
              <span className="num">{deg(Math.round(ev.angle))}</span>
              <span>{t(`events.${ev.id}`)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------ diagnostics */

/** Inline icons: rendering of emoji/glyphs varies by OS. */
export function SeverityIcon({ severity }: { severity: Severity | 'ok' }) {
  const p = { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true, className: 'sev-icon' } as const;
  switch (severity) {
    case 'impossible':
      return <svg {...p}><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><line x1="3.5" y1="12.5" x2="12.5" y2="3.5" stroke="currentColor" strokeWidth="1.8" /></svg>;
    case 'stall':
      return <svg {...p}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M5.3 5.3l5.4 5.4M10.7 5.3l-5.4 5.4" stroke="var(--surface-1)" strokeWidth="1.8" strokeLinecap="round" /></svg>;
    case 'damage':
    case 'warning':
      return <svg {...p}><path d="M8 1.5l7 12.5H1z" fill="currentColor" /><path d="M8 6v4" stroke="var(--surface-1)" strokeWidth="1.8" strokeLinecap="round" /><circle cx="8" cy="12" r="1" fill="var(--surface-1)" /></svg>;
    case 'info':
      return <svg {...p}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M8 7.2v4.3" stroke="var(--surface-1)" strokeWidth="1.8" strokeLinecap="round" /><circle cx="8" cy="4.6" r="1" fill="var(--surface-1)" /></svg>;
    default:
      return <svg {...p}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M4.8 8.2l2.2 2.2 4.2-4.6" stroke="var(--surface-1)" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  }
}

/**
 * Fixed-height slot: the most severe diagnostic on one line, the rest behind
 * "+N more", so the layout does not jump while a slider is dragged.
 */
export function DiagnosticsPanel({ items }: { items: Diagnostic[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const fmt = (v: Record<string, number> = {}) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, num(x, Math.abs(x) < 10 ? 2 : 0)]));
  if (!items.length) {
    return (
      <div className="diag-slot ok" role="status">
        <span className="diag-line"><SeverityIcon severity="ok" /> <span>{t('diag.allGood')}</span></span>
      </div>
    );
  }
  const shown = open ? items : items.slice(0, 1);
  return (
    <div className={`diag-slot ${items[0].severity}${open ? ' open' : ''}${items.length === 1 ? ' single' : ''}`} role="status" aria-label={t('diag.title')}>
      <ul>
        {shown.map((d) => (
          <li key={d.id} className={`diag ${d.severity}`}>
            <span className="diag-line">
              <SeverityIcon severity={d.severity} />
              <span className="diag-severity">{t(`diag.severity.${d.severity}`)}</span>
              <span className="diag-text">{t(`diag.items.${d.id}`, fmt(d.values))}</span>
            </span>
            {(open || items.length === 1) && t(`diag.fix.${d.id}`, { defaultValue: '' }) && <Fix id={d.id} />}
          </li>
        ))}
      </ul>
      {items.length > 1 && (
        <button className="link small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? t('diag.less') : t('diag.more', { count: items.length - 1, worst: t(`diag.severity.${items[1].severity}`).toLowerCase() })}
        </button>
      )}
    </div>
  );
}

/** "Try: …" with its explanation one click away. */
export function Fix({ id }: { id: string }) {
  const { t } = useTranslation();
  const [why, setWhy] = useState(false);
  const hasWhy = !!t(`diag.why.${id}`, { defaultValue: '' });
  return (
    <span className="diag-fix">
      {t('diag.tryLabel')} {t(`diag.fix.${id}`)}{' '}
      {hasWhy && (
        <button className="link small" aria-expanded={why} onClick={() => setWhy((w) => !w)}>
          {why ? t('diag.hideWhy') : t('diag.showWhy')}
        </button>
      )}
      {why && <span className="diag-why">{t(`diag.why.${id}`)}</span>}
    </span>
  );
}

/* ------------------------------------------------------------ geometry summary */

export function GeometrySummary({ config }: { config: EngineConfig }) {
  const { t } = useTranslation();
  const c = config.cylinders;
  const perCyl = displacedVolume(config);
  const total = perCyl * c.count;
  const bs = c.bore / c.stroke;
  const kind = bs > 1.05 ? 'oversquare' : bs < 0.95 ? 'undersquare' : 'square';
  const sp = (2 * c.stroke * config.operating.rpm) / 60;
  return (
    <div className="geo-summary">
      <div><b>{num(total * 1e6, 0)} cm³</b> ({num(total * 1000, 2)} L) · {c.count} × {num(perCyl * 1e6, 0)} cm³</div>
      <div>{t('geometry.boreStroke', { value: num(bs, 2) })} · {t(`geometry.${kind}`)}</div>
      <div>{t('geometry.rodRatio', { value: num(c.rodLength / (c.stroke / 2), 2) })} · {t('geometry.pistonSpeed', { value: num(sp, 1) })}</div>
    </div>
  );
}
