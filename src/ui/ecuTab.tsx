import { useEffect, useMemo, useRef, useState } from 'react';
import { CalibrationBox, useCalibration } from './calibrateBox';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { defaultEgrMap, EcuConfig, type EcuMapId, flatCamMap, inMapRange, Map1D, Map2D } from '../core/ecu';
import { FUELS } from '../core/thermo/fuels';
import { CycleResult } from '../core/simulator';
import { num } from './format';
import { Intro } from './intro';
import { moveSelection, type Selection } from './mapEdit';
import { NumField } from './numField';
import { originalEcu, UiState } from './params';
import { typedNumber } from './typing';

interface MapSpec {
  /** Shown value = stored × scale. */
  scale: number;
  step: number;
  digits: number;
  /** What the rows are: charge (air per cycle) or pedal. */
  rows?: 'charge' | 'pedal';
}

const SPECS: Record<EcuMapId, MapSpec> = {
  spark: { scale: 1, step: 1, digits: 1, rows: 'charge' },
  lambda: { scale: 1, step: 0.01, digits: 2, rows: 'charge' },
  enrich: { scale: 1, step: 0.01, digits: 2 },
  boost: { scale: 1e-5, step: 0.05, digits: 2 },
  injection: { scale: 1, step: 0.5, digits: 1, rows: 'pedal' },
  smoke: { scale: 1, step: 0.05, digits: 2 },
  egr: { scale: 100, step: 5, digits: 0, rows: 'pedal' },
  camIntake: { scale: 1, step: 2, digits: 0, rows: 'pedal' },
  camExhaust: { scale: 1, step: 2, digits: 0, rows: 'pedal' },
};

export function availableMaps(ecu: EcuConfig | undefined): EcuMapId[] {
  return (['spark', 'lambda', 'enrich', 'boost', 'injection', 'smoke', 'egr', 'camIntake', 'camExhaust'] as EcuMapId[]).filter((m) => ecu?.[m]);
}

/** Every map as a grid of rows (1D maps: one row). */
function asGrid(m: Map1D | Map2D): { x: number[]; y: number[]; z: number[][] } {
  return 'y' in m ? m : { x: m.x, y: [0], z: [m.z] };
}
function fromGrid(orig: Map1D | Map2D, z: number[][]): Map1D | Map2D {
  return 'y' in orig ? { ...orig, z } : { ...orig, z: z[0] };
}

/** Index of the axis point closest to v (for the operating-point marker). */
function nearest(axis: number[], v: number): number {
  let best = 0;
  for (let i = 1; i < axis.length; i++) if (Math.abs(axis[i] - v) < Math.abs(axis[best] - v)) best = i;
  return best;
}

const inSel = (s: Selection | null, i: number, j: number) =>
  !!s && i >= Math.min(s.i0, s.i1) && i <= Math.max(s.i0, s.i1) && j >= Math.min(s.j0, s.j1) && j <= Math.max(s.j0, s.j1);

export function EcuTab({ config, computed, ui, result, onChange, onEnable, calibration }: {
  /** The engine as set now: its maps are the ones shown, edited and calibrated. */
  config: EngineConfig;
  /** The one the result is of: another, while the last change is being computed. */
  computed: EngineConfig;
  calibration: ReturnType<typeof useCalibration>;
  /** The engine as edited: its original calibration is what "reset" goes back to. */
  ui: UiState;
  result: CycleResult;
  onChange: (ecu: EcuConfig) => void;
  onEnable: () => void;
}) {
  const { t } = useTranslation();
  const ecu = config.ecu;
  const original = useMemo(() => originalEcu(ui), [ui]);
  const maps = availableMaps(ecu);
  const [mapId, setMapId] = useState<EcuMapId>('spark');
  const id = maps.includes(mapId) ? mapId : maps[0];
  if (!ecu?.enabled || !id) {
    return (
      <div className="tab-body">
        <p className="note">{t('ecu.off')}</p>
        <button className="primary" onClick={onEnable}>{t('ecu.enable')}</button>
      </div>
    );
  }
  const diesel = !!FUELS[config.fuel.id].compressionIgnition;
  return (
    <div className="tab-body ecu-tab">
      <Intro text={t(diesel ? 'ecu.introDiesel' : 'ecu.intro')} />
      <details className="ecu-base">
        <summary>{t('ecu.base.title')}</summary>
        <p>{t(diesel ? 'ecu.base.diesel' : 'ecu.base.petrol')}</p>
        <p>{t('ecu.base.limits')}</p>
      </details>
      <LivePanel result={result} config={computed} />
      <div className="ecu-settings">
        {!diesel && (
          <label className="check">
            <input type="checkbox" checked={ecu.knockControl} onChange={(e) => onChange({ ...ecu, knockControl: e.target.checked })} />
            {t('ecu.knockControl')}
          </label>
        )}
        <NumField label={t('ecu.revLimit')} value={ecu.revLimit} min={1000} max={25000} step={100} unit="rpm" onChange={(v) => onChange({ ...ecu, revLimit: v })} />
        {original && JSON.stringify(original) !== JSON.stringify(ecu) && (
          <button className="link" onClick={() => onChange(original)}>↺ {t('ecu.resetAll')}</button>
        )}
      </div>
      <div className="seg map-picker" role="group" aria-label={t('ecu.mapPicker')}>
        {maps.map((m) => (
          <button key={m} className={m === id ? 'active' : ''} aria-pressed={m === id} onClick={() => setMapId(m)}>{t(`ecu.maps.${m}.name`)}</button>
        ))}
        {((!!config.vvt?.intake && !ecu.camIntake) || (!!config.vvt?.exhaust && !ecu.camExhaust)) && (ecu.spark ?? ecu.injection) && (
          <button className="link" onClick={() => {
            const x = (ecu.spark ?? ecu.injection)!.x;
            onChange({ ...ecu, camIntake: ecu.camIntake ?? (config.vvt?.intake ? flatCamMap(x) : undefined), camExhaust: ecu.camExhaust ?? (config.vvt?.exhaust ? flatCamMap(x) : undefined) });
            setMapId(config.vvt?.intake ? 'camIntake' : 'camExhaust');
          }}>+ {t('ecu.addCams')}</button>
        )}
        {!!config.egr?.opening && !ecu.egr && (ecu.spark ?? ecu.injection) && (
          <button className="link" onClick={() => { onChange({ ...ecu, egr: defaultEgrMap((ecu.spark ?? ecu.injection)!.x, diesel) }); setMapId('egr'); }}>+ {t('ecu.addEgr')}</button>
        )}
        {!diesel && !ecu.enrich && ecu.lambda && (
          <button className="link" onClick={() => { onChange({ ...ecu, enrich: topRow(ecu.lambda!) }); setMapId('enrich'); }}>+ {t('ecu.addEnrich')}</button>
        )}
      </div>
      <p className="hint">{t(`ecu.maps.${id}.help`)}</p>
      <MapEditor
        key={id}
        id={id}
        map={ecu[id]!}
        original={original?.[id]}
        at={{ rpm: result.rpm, row: SPECS[id].rows === 'pedal' ? computed.operating.throttle : result.ecu?.charge ?? 0 }}
        onChange={(m) => onChange({ ...ecu, [id]: m })}
        onRemove={(id === 'enrich' || id === 'egr' || id === 'camIntake' || id === 'camExhaust') && !original?.[id] ? () => onChange({ ...ecu, [id]: undefined }) : undefined}
      />
      <CalibrationBox cal={calibration} config={config} onApply={onChange} />
    </div>
  );
}

function LivePanel({ result, config }: { result: CycleResult; config: EngineConfig }) {
  const { t } = useTranslation();
  const c = result.ecu;
  if (!c) return null;
  const rows: [string, string][] = [[t('ecu.live.charge'), `${num(c.charge * 100, 0)} %`]];
  if (c.spark !== undefined) {
    rows.push([t('ecu.live.sparkMap'), `${num(c.sparkMap ?? c.spark, 1)}°`]);
    rows.push([t('ecu.live.knockRetard'), `${num(c.knockRetard, 1)}°`]);
    rows.push([t('ecu.live.spark'), `${num(c.spark, 1)}°`]);
  }
  if (c.injectionStart !== undefined) rows.push([t('ecu.live.injection'), `${num(c.injectionStart, 1)}°`]);
  rows.push([t(c.injectionStart !== undefined ? 'ecu.live.smoke' : 'ecu.live.lambda'), num(1 / c.phi, 2)]);
  if (c.camIntake !== undefined) rows.push([t('ecu.live.camIntake'), `${num(c.camIntake, 0)}°`]);
  if (c.camExhaust !== undefined) rows.push([t('ecu.live.camExhaust'), `${num(c.camExhaust, 0)}°`]);
  if (c.egr !== undefined) rows.push([t('ecu.live.egr'), `${num(c.egr * 100, 0)} % / ${num((c.egrValve ?? 0) * 100, 0)} %`]);
  if (c.egrThrottle) rows.push([t('ecu.live.egrThrottle'), `${num(c.egrThrottle * 100, 0)} %`]);
  if (c.boost !== undefined) rows.push([t('ecu.live.boost'), `${num((result.turbo?.target ?? c.boost) / 1e5, 2)} bar`]);
  // Which limit is acting right now.
  const limits: string[] = [];
  if (c.fuelCut) limits.push(t('ecu.limits.revLimit'));
  if (c.knockRetard > 0) limits.push(t('ecu.limits.knock', { deg: num(c.knockRetard, 1) }));
  if (result.knock.occurs && c.knockRetard >= 29.9) limits.push(t('ecu.limits.knockMax'));
  if (result.turbo && result.turbo.target > 0.1e5 && result.turbo.boost < 0.9 * result.turbo.target) limits.push(t('ecu.limits.turbo'));
  if (c.injectionStart !== undefined && result.diesel && result.emissions.lambda <= 1 / c.phi + 0.02) limits.push(t('ecu.limits.smoke'));
  return (
    <div className="ecu-live card">
      <div className="ecu-live-title">{t('ecu.live.title', { rpm: num(result.rpm, 0), pedal: num(config.operating.throttle * 100, 0) })}</div>
      <dl>
        {rows.map(([k, v]) => <div key={k} className="row"><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <div className={`ecu-limits ${limits.length ? 'on' : ''}`}>
        <b>{t('ecu.limits.title')}</b> {limits.length ? limits.join(' · ') : t('ecu.limits.none')}
      </div>
    </div>
  );
}

/** A full-pedal enrichment map to start from: the lambda map's highest charge row. */
function topRow(m: Map2D): Map1D {
  return { x: [...m.x], z: [...m.z[m.z.length - 1]] };
}

function MapEditor({ id, map, original, at, onChange, onRemove }: {
  id: EcuMapId;
  map: Map1D | Map2D;
  original?: Map1D | Map2D;
  at: { rpm: number; row: number };
  onChange: (m: Map1D | Map2D) => void;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const spec = SPECS[id];
  const g = asGrid(map);
  const [sel, setSel] = useState<Selection | null>(null);
  const dragging = useRef(false);
  const table = useRef<HTMLTableElement>(null);
  const [value, setValue] = useState('');
  useEffect(() => {
    const up = () => (dragging.current = false);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  const shown = (v: number) => v * spec.scale;
  const [lo, hi] = useMemo(() => {
    const all = g.z.flat().map(shown);
    return [Math.min(...all), Math.max(...all)];
  }, [g.z]); // eslint-disable-line react-hooks/exhaustive-deps
  const mi = nearest(g.x, at.rpm);
  const mj = spec.rows ? nearest(g.y, at.row) : 0;
  const changedFromOriginal = !!original && JSON.stringify(original) !== JSON.stringify(map);

  const apply = (f: (v: number) => number) => {
    if (!sel) return;
    const z = g.z.map((row, j) => row.map((v, i) => (inSel(sel, i, j) ? inMapRange(id, f(shown(v)) / spec.scale) : v)));
    onChange(fromGrid(map, z));
  };
  const round = (v: number) => Math.round(v / spec.step) * spec.step;
  const nudge = (k: number) => apply((v) => round(v + k * spec.step));
  const setAll = () => {
    const v = typedNumber(value);
    if (v !== undefined) apply(() => v);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); nudge(1); }
    if (e.key === '-') { e.preventDefault(); nudge(-1); }
    const moved = e.target === table.current && moveSelection(sel, e.key, e.shiftKey, { i: mi, j: mj }, g.x.length, g.y.length);
    if (moved) {
      e.preventDefault();
      setSel(moved);
      table.current!.tBodies[0].rows[g.y.length - 1 - moved.j1].cells[moved.i1 + 1].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };
  // Rows: highest charge/pedal at the top, like a map drawn with load going up.
  const rowOrder = g.y.map((_, j) => j).reverse();
  const heat = (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
  const rowLabel = (y: number) => (spec.rows === 'charge' || spec.rows === 'pedal' ? `${num(y * 100, 0)} %` : '');
  const place = (i: number, j: number) => `${num(g.x[i], 0)} rpm${spec.rows ? ` · ${rowLabel(g.y[j])}` : ''}`;
  const count = sel ? (Math.abs(sel.i1 - sel.i0) + 1) * (Math.abs(sel.j1 - sel.j0) + 1) : 0;

  return (
    <div className="map-editor" onKeyDown={onKey}>
      <div className="map-tools">
        <span className="hint" role="status">{!sel ? t('ecu.selectHint') : count > 1 ? t('ecu.selected', { count }) : `${place(sel.i1, sel.j1)}: ${num(shown(g.z[sel.j1]?.[sel.i1]), spec.digits)}`}</span>
        <button onClick={() => nudge(-1)} disabled={!sel} aria-label={t('ecu.minus')}>− {num(spec.step, spec.digits)}</button>
        <button onClick={() => nudge(1)} disabled={!sel} aria-label={t('ecu.plus')}>+ {num(spec.step, spec.digits)}</button>
        <input className="num-input" value={value} placeholder={t('ecu.value')} aria-label={t('ecu.value')} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setAll()} />
        <button onClick={setAll} disabled={!sel || typedNumber(value) === undefined}>{t('ecu.set')}</button>
        {changedFromOriginal && <button className="link" onClick={() => original && onChange(original)}>↺ {t('ecu.reset')}</button>}
        {onRemove && <button className="link" onClick={onRemove}>✕ {t('ecu.removeMap')}</button>}
      </div>
      <div className="map-scroll">
        <table ref={table} className="map-table" tabIndex={0} aria-label={t(`ecu.maps.${id}.name`)}>
          <thead>
            <tr>
              <th className="corner">{spec.rows ? t(`ecu.rows.${spec.rows}`) : ''} \ rpm</th>
              {g.x.map((x, i) => <th key={i} className={i === mi ? 'at' : ''}>{num(x, 0)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rowOrder.map((j) => (
              <tr key={j}>
                <th className={spec.rows && j === mj ? 'at' : ''}>{spec.rows ? rowLabel(g.y[j]) : t(`ecu.maps.${id}.unit`)}</th>
                {g.z[j].map((v, i) => {
                  const s = shown(v);
                  const cls = [inSel(sel, i, j) ? 'sel' : '', i === mi && j === mj ? 'here' : ''].join(' ');
                  return (
                    <td
                      key={i}
                      className={cls}
                      style={{ '--heat': `${Math.round(heat(s) * 55)}%` } as React.CSSProperties}
                      onMouseDown={(e) => {
                        dragging.current = true;
                        setSel(e.shiftKey && sel ? { ...sel, i1: i, j1: j } : { i0: i, j0: j, i1: i, j1: j });
                      }}
                      onMouseEnter={() => dragging.current && setSel((p) => (p ? { ...p, i1: i, j1: j } : p))}
                      title={place(i, j)}
                    >
                      {num(s, spec.digits)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">{t('ecu.marker')}</p>
    </div>
  );
}
