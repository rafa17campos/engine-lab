import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BORE_PITCH, cylinderPlaces } from '../core/balance';
import { EngineConfig } from '../core/config';
import { num } from './format';
import { prepare, STAGE } from './stage';

const KINDS = ['force1', 'force2', 'moment1', 'moment2'] as const;
type Kind = (typeof KINDS)[number];

/** One colour per cylinder, told apart on the dark stage. */
const CYLINDER = ['#4da3ff', '#ff8a3d', '#5be37d', '#f2c14e', '#c58bff', '#ff6b8b', '#4fd8d0', '#b8c2cc', '#8fa8ff', '#ffb38a', '#9be7a8', '#ffe08a'];

type V = [number, number];

/**
 * Why the engine shakes or not, as the textbook's vector stars, turning with the crank.
 * A piston's inertia force along its bore, cos φ (first order) or λ·cos 2φ (second), is two
 * half vectors turning opposite ways: one with the crank, one against it. Each panel lays the
 * cylinders' "with the crank" halves head to tail (the star of the crankpins itself in the first
 * order), does the same with the "against" halves, and adds both: what shakes the block right
 * now, and the path that takes over a turn. A polygon that closes is a component that cancels;
 * in the moment panels each cylinder counts by its distance from the middle of the engine.
 */
export function BalanceStar({ config, theta, unitForce }: { config: EngineConfig; theta: number; unitForce: number }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState(0);
  useEffect(() => {
    const onResize = () => setSize((s) => s + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const lambda = config.cylinders.stroke / 2 / config.cylinders.rodLength;
  const pitch = BORE_PITCH * config.cylinders.bore;

  // The parts of each panel at a crank angle: every cylinder's two half vectors, in units of
  // one cylinder's first-order force (and of that force one bore pitch away, for the moments).
  const parts = (kind: Kind, angle: number) => {
    const order = kind.endsWith('1') ? 1 : 2;
    const moment = kind.startsWith('moment');
    return cylinderPlaces(config).map((p) => {
      const phi = ((angle - p.tdc) * Math.PI) / 180;
      const size = 0.5 * (order === 1 ? 1 : lambda) * (moment ? p.z / pitch : 1);
      const dir = (a: number): V => [Math.sin(a) * size, -Math.cos(a) * size];
      return { withCrank: dir(p.axis + order * phi), against: dir(p.axis - order * phi) };
    });
  };
  const sum = (vs: V[]): V => vs.reduce<V>((a, v) => [a[0] + v[0], a[1] + v[1]], [0, 0]);
  const totalAt = (kind: Kind, angle: number): V => {
    const ps = parts(kind, angle);
    return sum([...ps.map((p) => p.withCrank), ...ps.map((p) => p.against)]);
  };
  const now = KINDS.map((kind) => Math.hypot(...totalAt(kind, theta)));

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const cols = canvas.clientWidth < 560 ? 2 : 4;
    const cell = Math.min(canvas.clientWidth / cols, 230);
    const rowH = cell + 4;
    const { ctx, W } = prepare(canvas, Math.ceil(KINDS.length / cols) * rowH + 4);
    const R = cell / 2 - 22;
    const x0 = (W - cols * cell) / 2;
    const arrow = (a: V, b: V, colour: string, width: number, dashed = false) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1.5) return;
      const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, head = Math.min(5 + width, len * 0.5);
      ctx.strokeStyle = colour;
      ctx.fillStyle = colour;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.setLineDash(dashed ? [3, 3] : []);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0] - ux * head * 0.8, b[1] - uy * head * 0.8);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(b[0], b[1]);
      ctx.lineTo(b[0] - ux * head - uy * head * 0.5, b[1] - uy * head + ux * head * 0.5);
      ctx.lineTo(b[0] - ux * head + uy * head * 0.5, b[1] - uy * head - ux * head * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.lineCap = 'butt';
    };
    KINDS.forEach((kind, k) => {
      const cx = x0 + (k % cols) * cell + cell / 2, cy = Math.floor(k / cols) * rowH + 20 + (cell - 16) / 2;
      ctx.fillStyle = STAGE.text2;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(t(`balance.${kind}`), cx, Math.floor(k / cols) * rowH + 15);
      // Scale: the polygons are rigid (they only turn), so their reach at any angle does.
      const here = parts(kind, theta);
      let reach = 0;
      for (const side of ['withCrank', 'against'] as const) {
        let at: V = [0, 0];
        for (const p of here) {
          at = [at[0] + p[side][0], at[1] + p[side][1]];
          reach = Math.max(reach, Math.hypot(...at));
        }
      }
      const path: V[] = [];
      for (let a = 0; a <= 360; a += 3) {
        const v = totalAt(kind, a);
        path.push(v);
        reach = Math.max(reach, Math.hypot(...v));
      }
      const scale = R / Math.max(reach, 0.25 * (kind.endsWith('1') ? 1 : lambda));
      const P = (v: V): V => [cx + v[0] * scale, cy + v[1] * scale];
      ctx.strokeStyle = STAGE.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.moveTo(cx - R, cy);
      ctx.lineTo(cx + R, cy);
      ctx.moveTo(cx, cy - R);
      ctx.lineTo(cx, cy + R);
      ctx.stroke();
      // The path of what shakes the block over a turn.
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      path.forEach((v, j) => (j ? ctx.lineTo(...P(v)) : ctx.moveTo(...P(v))));
      ctx.stroke();
      // Against the crank: thin and dashed. With the crank: the cylinders head to tail, numbered.
      let at: V = [0, 0];
      here.forEach((p, j) => {
        const next: V = [at[0] + p.against[0], at[1] + p.against[1]];
        ctx.globalAlpha = 0.55;
        arrow(P(at), P(next), CYLINDER[j % CYLINDER.length], 1.5, true);
        ctx.globalAlpha = 1;
        at = next;
      });
      const againstEnd = at;
      at = [0, 0];
      here.forEach((p, j) => {
        const next: V = [at[0] + p.withCrank[0], at[1] + p.withCrank[1]];
        const a = P(at), b = P(next);
        arrow(a, b, CYLINDER[j % CYLINDER.length], 2.5);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 12) {
          ctx.font = '600 9px system-ui, sans-serif';
          ctx.fillStyle = STAGE.text;
          ctx.fillText(String(j + 1), (a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.18 + 0, (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.18 + 3);
        }
        at = next;
      });
      // What is left: both halves added.
      const total: V = [at[0] + againstEnd[0], at[1] + againstEnd[1]];
      if (Math.hypot(...total) * scale > 2) {
        ctx.shadowColor = '#ffffff';
        ctx.shadowBlur = 8;
        arrow([cx, cy], P(total), '#ffffff', 3.5);
        ctx.shadowBlur = 0;
      } else {
        // Nothing left: a quiet dot.
        ctx.fillStyle = '#5be37d';
        ctx.shadowColor = '#5be37d';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(cx, cy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    });
    ctx.textAlign = 'left';
  }, [config, theta, size, lambda, pitch, t]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="balance-star">
      <canvas ref={ref} className="stage" role="img" aria-label={t('balance.starAria')} />
      <div className="balance-star-now">
        {KINDS.map((kind, k) => {
          const value = now[k] * unitForce * (kind.startsWith('moment') ? pitch : 1);
          return <span key={kind}>{t(`balance.${kind}`)}: <b>{value < 1e-3 * unitForce * (kind.startsWith('moment') ? pitch : 1) ? '0' : `${num(value, 0)} ${kind.startsWith('moment') ? 'N·m' : 'N'}`}</b></span>;
        })}
      </div>
      <p className="note">{t('balance.starRead')}</p>
    </div>
  );
}
