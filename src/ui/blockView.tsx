import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cylinderPlaces } from '../core/balance';
import { EngineConfig } from '../core/config';
import { wrapCycle } from '../core/geometry';
import { cylinderBanks, firingIntervals, firingOffsets, firingOrderOf, hasBanks } from '../core/layout';
import { CycleTrace } from '../core/simulator';
import { glow, heatColor, heatRgb, prepare, rgb, STAGE, steel } from './stage';

/**
 * One cycle of cylinder 1 as an image 720 pixels wide: the gas temperature (row 0) and which
 * valve is open (row 1). Every other cylinder is the same strip, shifted by its firing offset.
 */
function cycleStrip(trace: CycleTrace): HTMLCanvasElement {
  const strip = document.createElement('canvas');
  strip.width = 720;
  strip.height = 2;
  const ctx = strip.getContext('2d')!;
  const last = trace.theta.length - 1;
  const liftIn = Math.max(...trace.liftIntake), liftEx = Math.max(...trace.liftExhaust);
  for (let j = 0; j < 720; j++) {
    const i = Math.round((j * last) / 720);
    ctx.fillStyle = heatColor(trace.temperature[i]);
    ctx.fillRect(j, 0, 1, 1);
    const intake = trace.liftIntake[i] > 0.03 * liftIn, exhaust = trace.liftExhaust[i] > 0.03 * liftEx;
    if (intake || exhaust) {
      ctx.fillStyle = intake && exhaust ? '#ffffff' : intake ? STAGE.intake : STAGE.exhaust;
      ctx.fillRect(j, 1, 1, 1);
    }
  }
  return strip;
}

/**
 * The whole engine at the current crank angle, every cylinder doing what cylinder 1 does a
 * firing offset later.
 * Front view (along the crank): the banks at their real angle, the front cylinder of each with
 * its piston and rod. Next to it the crank seen from the end: every crankpin with the cylinders
 * on it (the "star" that sets the firing and the balance).
 * Firing diagram: a row per cylinder over the 720° of the cycle, coloured by its gas temperature,
 * with its open valves under it and a cursor at the current angle: the firing order and its gaps
 * at a glance.
 * All cylinders laid flat: gas and piston of each, its crankpin turning, and the exhaust, a
 * collector per bank joined in a Y, lit as each exhaust valve opens.
 */
interface Props {
  config: EngineConfig;
  trace: CycleTrace;
  /** Crank angle of cylinder 1's cycle. */
  theta: number;
  /** The cylinder shown in the big drawing (0-based), and a click on another one. */
  selected: number;
  onSelect: (cylinder: number) => void;
  /** Dragging along the firing diagram moves the crank. */
  onPickAngle?: (deg: number) => void;
  /** Changes when the drawing's box may have changed size. */
  redraw?: number;
}

/** Where to click, from the last drawing: the firing diagram's rows and each cylinder's cell. */
interface Hits {
  fire: { x0: number; w: number; top: number; row: number; n: number };
  cells: { x: number; y: number; w: number; h: number; cylinder: number }[];
}

export function BlockView({ config, trace, theta, selected, onSelect, onPickAngle, redraw }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLCanvasElement>(null);
  const hits = useRef<Hits | null>(null);
  const dragging = useRef(false);
  const offsets = useMemo(() => firingOffsets(config), [config]);
  const order = firingOrderOf(offsets);
  const gaps = [...new Set(firingIntervals(offsets).map((g) => Math.round(g)))].sort((a, b) => a - b);
  const strip = useMemo(() => cycleStrip(trace), [trace]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const c = config.cylinders;
    const n = c.count;
    const banked = hasBanks(config);
    const title = 14;
    const frontH = 156;
    const fireRow = n <= 6 ? 16 : n <= 8 ? 14 : 12;
    const fireH = title + 4 + n * fireRow + 16;
    const cellH = banked ? 50 : 56, gap = 18;
    const flatH = banked ? title + 2 * (14 + cellH + gap) + 6 : title + 14 + cellH + gap + 20;
    const fireY = frontH + 10, flatY = fireY + fireH + 10;
    const { ctx, W } = prepare(canvas, flatY + flatH + 4);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';

    const r = c.stroke / 2, l = c.rodLength, B = c.bore;
    const clearance = c.stroke / (c.compressionRatio - 1);
    const crownH = 0.3 * B, skirt = 0.55 * B, headT = 0.45 * B;
    const deck = l + r + crownH + clearance;
    const places = cylinderPlaces(config);
    const banks = cylinderBanks(config);
    const vMax = Math.max(...trace.volume);
    const liftMax = Math.max(...trace.liftExhaust);
    // Cylinder k's own cycle angle now, and its trace sample.
    const local = offsets.map((o) => wrapCycle(theta - o));
    const last = trace.theta.length - 1;
    const sample = local.map((a) => Math.min(Math.max(Math.round(((a + 180) * last) / 720), 0), last));
    const firing = local.map((a) => a >= 0 && a < 35);
    const rad = (d: number) => (d * Math.PI) / 180;
    // Crankpin direction from vertical (clockwise) of each cylinder: at its TDC it points up its own axis.
    const pinAngle = places.map((p) => rad(theta - p.tdc) + p.axis);
    const axes = [...new Set(places.map((p) => p.axis))];
    const sectionTitle = (text: string, x: number, y: number) => {
      ctx.fillStyle = STAGE.text2;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(text, x, y + 11);
    };
    const cells: Hits['cells'] = [];
    const tag = (text: string, x: number, y: number, lit = false) => {
      ctx.font = '600 10px system-ui, sans-serif';
      const w = Math.max(ctx.measureText(text).width + 7, 15);
      ctx.fillStyle = lit ? STAGE.fire : 'rgba(8, 11, 15, 0.78)';
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - 7, w, 13, 4);
      ctx.fill();
      ctx.fillStyle = lit ? '#1a1205' : STAGE.text;
      ctx.textAlign = 'center';
      ctx.fillText(text, x, y + 3.5);
      ctx.textAlign = 'left';
    };

    // ------------------------------------------------------------------ front view
    const dialW = Math.min(132, W * 0.42);
    const fw = Math.min(W - dialW - 6, 380);
    sectionTitle(t('anim.blockFront'), 6, 2);
    {
      // Fit the banks and the crank's sweep in the panel.
      const pts: [number, number][] = [[-1.4 * r, -1.4 * r], [1.4 * r, 1.4 * r]];
      for (const ax of axes) {
        const ux = Math.sin(ax), uy = -Math.cos(ax);
        for (const s of [l - r - skirt, deck + headT]) for (const w of [-0.65 * B, 0.65 * B]) pts.push([ux * s - uy * w, uy * s + ux * w]);
      }
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const pad = 10, top = title + 22;
      const k = Math.min((fw - 2 * pad) / (x1 - x0), (frontH - top - pad) / (y1 - y0));
      const ox = (fw - (x1 + x0) * k) / 2, oy = top + (frontH - top - pad - (y1 + y0) * k) / 2;
      const P = (x: number, y: number) => [ox + x * k, oy + y * k] as const;
      const [cx, cy] = P(0, 0);
      // Each bank through its front cylinder (the one nearest the viewer).
      const bankOf = (ax: number) => {
        const i = places.findIndex((p) => p.axis === ax);
        const ux = Math.sin(ax), uy = -Math.cos(ax);
        const at = (s: number, w: number) => P(ux * s - uy * w, uy * s + ux * w);
        const quad = (s0: number, s1: number, w: number) => {
          const a = at(s0, -w), b = at(s0, w), cc = at(s1, w), d = at(s1, -w);
          ctx.beginPath();
          ctx.moveTo(...a);
          ctx.lineTo(...b);
          ctx.lineTo(...cc);
          ctx.lineTo(...d);
          ctx.closePath();
        };
        return { i, at, quad };
      };
      // The castings first, then what is hollow in them, so one bank never covers the other.
      ctx.fillStyle = steel(ctx, cx - 2 * r * k, cy - 2 * r * k, cx + 2 * r * k, cy + 2 * r * k, 1);
      ctx.beginPath();
      ctx.arc(cx, cy, 1.4 * r * k + 3, 0, Math.PI * 2);
      ctx.fill();
      for (const ax of axes) {
        const { at, quad } = bankOf(ax);
        const [bx0, by0] = at(l - r, -0.65 * B), [bx1, by1] = at(deck + headT, 0.65 * B);
        ctx.fillStyle = steel(ctx, bx0, by0, bx1, by1, 1);
        quad(l - r - skirt * 0.6, deck, 0.65 * B);
        ctx.fill();
        ctx.fillStyle = steel(ctx, bx0, by0, bx1, by1);
        quad(deck, deck + headT, 0.65 * B);
        ctx.fill();
      }
      ctx.fillStyle = STAGE.hollow;
      ctx.beginPath();
      ctx.arc(cx, cy, 1.4 * r * k, 0, Math.PI * 2);
      ctx.fill();
      for (const ax of axes) {
        const { quad } = bankOf(ax);
        ctx.fillStyle = STAGE.hollow;
        quad(l - r - skirt, deck, B / 2);
        ctx.fill();
      }
      for (const ax of axes) {
        const { i, at, quad } = bankOf(ax);
        const phi = rad(local[i]);
        const s = r * Math.cos(phi) + Math.sqrt(l * l - (r * Math.sin(phi)) ** 2);
        // Gas between crown and deck.
        ctx.fillStyle = heatColor(trace.temperature[sample[i]]);
        quad(s + crownH, deck, B / 2);
        ctx.fill();
        // Piston.
        ctx.fillStyle = steel(ctx, ...at(s + crownH, -B / 2), ...at(s + crownH - skirt, B / 2));
        quad(s + crownH - skirt, s + crownH, B / 2 - 0.02 * B);
        ctx.fill();
        // Rod from the wrist pin to the crankpin.
        const pin = P(r * Math.sin(pinAngle[i]), -r * Math.cos(pinAngle[i]));
        const wrist = at(s, 0);
        ctx.strokeStyle = STAGE.steel;
        ctx.lineWidth = Math.max(3.5, 0.12 * B * k);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(...wrist);
        ctx.lineTo(...pin);
        ctx.stroke();
        ctx.lineCap = 'butt';
        if (firing[i]) glow(ctx, ...at((s + crownH + deck) / 2, 0), B * k * 1.1, [255, 190, 90], 0.55 * (1 - local[i] / 35));
        // Bank label at the head.
        if (banked) {
          ctx.font = '10px system-ui, sans-serif';
          const label = t('anim.bank', { bank: banks[i] === 0 ? 'A' : 'B', n: i + 1 });
          const half = ctx.measureText(label).width / 2 + 2;
          // In a row under the title, over its head.
          const [tx] = at(deck + headT, 0);
          ctx.fillStyle = STAGE.text2;
          ctx.textAlign = 'center';
          ctx.fillText(label, Math.min(Math.max(tx, half + 4), fw - half), title + 16);
          ctx.textAlign = 'left';
        }
      }
      // The crank: web and pin of the front cylinders.
      const front = axes.map((ax) => places.findIndex((p) => p.axis === ax));
      for (const i of front) {
        const [px, py] = P(r * Math.sin(pinAngle[i]), -r * Math.cos(pinAngle[i]));
        ctx.strokeStyle = STAGE.steelLo;
        ctx.lineWidth = Math.max(4, 0.16 * B * k);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.fillStyle = STAGE.steelHi;
        ctx.beginPath();
        ctx.arc(px, py, Math.max(3, 0.09 * B * k), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = STAGE.steelHi;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(3, 0.1 * B * k), 0, Math.PI * 2);
      ctx.fill();
    }

    // ------------------------------------------------------------------ the crank from its end
    {
      const dx = fw + 6 + (W - fw - 6) / 2, dy = title + 16 + (frontH - title - 16) / 2 - 2;
      const R = Math.min((W - fw - 6) / 2 - 34, (frontH - title - 16) / 2 - 20, 44);
      ctx.fillStyle = STAGE.text2;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(t('anim.pins'), dx, 13);
      ctx.textAlign = 'left';
      ctx.strokeStyle = STAGE.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(dx, dy, R, 0, Math.PI * 2);
      ctx.stroke();
      // Each bank's axis: where a crankpin points when its cylinder is at top dead centre.
      for (const ax of axes) {
        ctx.strokeStyle = STAGE.line;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(dx, dy);
        ctx.lineTo(dx + Math.sin(ax) * (R + 5), dy - Math.cos(ax) * (R + 5));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // Cylinders on one journal, together: the same crankpin, or the two halves of a split
      // one (a V whose bank angle is not its firing gap offsets each pair's pins by the difference).
      const turn = (a: number) => (((a * 180) / Math.PI) % 360 + 360) % 360;
      const sorted = pinAngle.map((a, i) => ({ i, a: turn(a) })).sort((p, q) => p.a - q.a);
      const groups: { i: number; a: number }[][] = [];
      for (const p of sorted) {
        const lastGroup = groups[groups.length - 1];
        if (lastGroup && p.a - lastGroup[lastGroup.length - 1].a < 30) lastGroup.push(p);
        else groups.push([p]);
      }
      // Across 0°: the last group may be the start of the first.
      if (groups.length > 1 && groups[0][0].a + 360 - groups[groups.length - 1].slice(-1)[0].a < 30) groups[0] = [...groups.pop()!.map((p) => ({ ...p, a: p.a - 360 })), ...groups[0]];
      let split = 0;
      for (const members of groups) {
        const lit = members.some((p) => firing[p.i]);
        const from = rad(members[0].a), to = rad(members[members.length - 1].a);
        const mid = (from + to) / 2;
        split = Math.max(split, members[members.length - 1].a - members[0].a);
        // A split journal: its two pins joined.
        if (to - from > 0.01) {
          ctx.strokeStyle = lit ? STAGE.fire : STAGE.steelLo;
          ctx.lineWidth = 9;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(dx, dy, R * 0.8, from - Math.PI / 2, to - Math.PI / 2);
          ctx.stroke();
          ctx.lineCap = 'butt';
        }
        for (const a of new Set([from, to])) {
          const px = dx + Math.sin(a) * R * 0.8, py = dy - Math.cos(a) * R * 0.8;
          ctx.strokeStyle = lit ? STAGE.fire : STAGE.steel;
          ctx.lineWidth = to - from > 0.01 ? 3 : 5;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(dx, dy);
          ctx.lineTo(px, py);
          ctx.stroke();
          ctx.lineCap = 'butt';
          ctx.fillStyle = lit ? STAGE.fire : STAGE.steelHi;
          ctx.beginPath();
          ctx.arc(px, py, to - from > 0.01 ? 3.5 : 5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (lit) glow(ctx, dx + Math.sin(mid) * R * 0.8, dy - Math.cos(mid) * R * 0.8, 22, [255, 190, 90], 0.6);
        // One tag for the journal, outside the circle, kept inside the panel.
        const text = members.map((p) => p.i + 1).sort((p, q) => p - q).join('·');
        ctx.font = '600 10px system-ui, sans-serif';
        const half = Math.max(ctx.measureText(text).width + 7, 15) / 2;
        const tx = dx + Math.sin(mid) * (R + 8 + half), ty = dy - Math.cos(mid) * (R + 11);
        tag(text, Math.min(Math.max(tx, fw + 8 + half), W - 3 - half), ty, lit);
      }
      if (split > 0.5) {
        ctx.fillStyle = STAGE.text2;
        ctx.font = '10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(t('anim.splitPins', { deg: Math.round(split) }), dx, frontH - 1);
        ctx.textAlign = 'left';
      }
      ctx.fillStyle = STAGE.steelDark;
      ctx.beginPath();
      ctx.arc(dx, dy, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = STAGE.steelHi;
      ctx.beginPath();
      ctx.arc(dx, dy, 2, 0, Math.PI * 2);
      ctx.fill();
    }

    // ------------------------------------------------------------------ firing diagram
    {
      sectionTitle(t('anim.firing'), 6, fireY);
      const x0 = 22, x1 = W - 8, w = x1 - x0;
      const top = fireY + title + 4;
      const stripH = fireRow - 7;
      const xOf = (angle: number) => x0 + ((angle + 180) / 720) * w;
      cells.length = 0;
      hits.current = { fire: { x0, w, top, row: fireRow, n }, cells };
      for (let k = 0; k < n; k++) {
        const y = top + k * fireRow;
        if (k === selected) {
          // The cylinder in the big drawing.
          ctx.fillStyle = 'rgba(61, 155, 255, 0.22)';
          ctx.beginPath();
          ctx.roundRect(2, y - 2.5, W - 4, fireRow - 1, 3);
          ctx.fill();
        }
        ctx.fillStyle = firing[k] ? STAGE.fire : k === selected ? STAGE.text : STAGE.text2;
        ctx.font = `${firing[k] || k === selected ? '700' : '500'} 10px system-ui, sans-serif`;
        ctx.textAlign = 'right';
        ctx.fillText(String(k + 1), x0 - 5, y + stripH - 0.5);
        ctx.textAlign = 'left';
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x0, y, w, stripH + 4, 2);
        ctx.clip();
        ctx.imageSmoothingEnabled = false;
        // The same cycle as cylinder 1, a firing offset later.
        const shift = (offsets[k] / 720) * w;
        for (const x of [x0 + shift, x0 + shift - w]) {
          ctx.drawImage(strip, 0, 0, 720, 1, x, y, w, stripH);
          ctx.drawImage(strip, 0, 1, 720, 1, x, y + stripH + 1, w, 3);
        }
        ctx.restore();
        // Its spark (or the start of its burn): top dead centre of its power stroke.
        const fx = xOf(wrapCycle(offsets[k]));
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(fx, y + stripH * 0.55);
        ctx.lineTo(fx - 3, y - 2);
        ctx.lineTo(fx + 3, y - 2);
        ctx.closePath();
        ctx.fill();
      }
      // Crank angle axis and the cursor at this instant.
      const bottom = top + n * fireRow;
      ctx.font = '9px system-ui, sans-serif';
      ctx.fillStyle = STAGE.text2;
      ctx.textAlign = 'center';
      for (const a of [-180, 0, 180, 360, 540]) {
        ctx.fillStyle = STAGE.line;
        ctx.fillRect(xOf(a) - 0.5, top - 2, 1, bottom - top + 2);
        ctx.fillStyle = STAGE.text2;
        ctx.fillText(`${a === -180 ? '−180' : a}°`, Math.min(Math.max(xOf(a), x0 + 12), x1 - 10), bottom + 11);
      }
      ctx.textAlign = 'left';
      const xc = xOf(wrapCycle(theta));
      ctx.shadowColor = '#ffffff';
      ctx.shadowBlur = 6;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(xc - 0.75, top - 3, 1.5, bottom - top + 3);
      ctx.shadowBlur = 0;
    }

    // ------------------------------------------------------------------ all cylinders laid flat
    {
      sectionTitle(t(banked ? 'anim.blockTop' : 'anim.blockRow'), 6, flatY);
      const zs = places.map((p) => p.z);
      const zMin = Math.min(...zs) - 0.65 * B, zMax = Math.max(...zs) + 0.65 * B;
      const outW = 40; // room on the right for the downpipe
      const k = Math.min((W - outW - 30) / (zMax - zMin), 60 / B);
      const used = (zMax - zMin) * k + outW + 30;
      const xOf = (z: number) => (W - used) / 2 + 22 + (z - zMin) * k;
      const crankY = flatY + title + 14 + cellH + gap;
      const cellW = Math.max(10, 0.85 * B * k);
      const end = xOf(zMax) + 6;
      const exhaustY: number[] = [];
      // Crank side of each piston, where its rod is drawn to, and the side of the crank it is on.
      const rodTo: { y: number; sign: number }[] = [];
      for (let b = 0; b < (banked ? 2 : 1); b++) {
        const sign = b === 0 ? -1 : 1; // bank A above the crank, B below; heads outwards
        const inner = crankY + sign * gap, outer = inner + sign * cellH;
        exhaustY.push(outer + sign * 9);
        if (banked) {
          ctx.fillStyle = STAGE.text2;
          ctx.font = '600 10px system-ui, sans-serif';
          ctx.fillText(t('anim.bankShort', { bank: b === 0 ? 'A' : 'B' }), (W - used) / 2 + 4, (inner + outer) / 2 + 4);
        }
        // The bank's collector, out to the Y.
        const xs = places.filter((_, i) => banks[i] === b).map((p) => xOf(p.z));
        ctx.strokeStyle = STAGE.exhaust;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 3.5;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(Math.min(...xs), exhaustY[b]);
        ctx.lineTo(end, exhaustY[b]);
        ctx.lineTo(end + 14, crankY);
        ctx.stroke();
        ctx.globalAlpha = 1;
        places.forEach((p, i) => {
          if (banks[i] !== b) return;
          const x = xOf(p.z) - cellW / 2;
          const j = sample[i];
          const fill = trace.volume[j] / vMax;
          const top = Math.min(inner, outer);
          // Exhaust stub to the collector, lit while the exhaust valve is open.
          const open = liftMax > 0 ? trace.liftExhaust[j] / liftMax : 0;
          ctx.strokeStyle = open > 0.05 ? rgb(heatRgb(Math.max(trace.temperature[j], 1000))) : STAGE.exhaust;
          ctx.globalAlpha = 0.25 + 0.75 * open;
          ctx.lineWidth = 2 + 2.5 * open;
          ctx.beginPath();
          ctx.moveTo(x + cellW / 2, outer);
          ctx.lineTo(x + cellW / 2, exhaustY[b]);
          ctx.stroke();
          ctx.globalAlpha = 1;
          if (open > 0.3) glow(ctx, x + cellW / 2, exhaustY[b], 14, [255, 140, 60], 0.45 * open);
          // Liner, gas from the head down to the crown, piston below it.
          ctx.fillStyle = STAGE.hollow;
          ctx.fillRect(x, top, cellW, cellH);
          const gasH = 0.78 * cellH * fill;
          const pistonH = 0.2 * cellH;
          ctx.fillStyle = heatColor(trace.temperature[j]);
          ctx.fillRect(x, sign < 0 ? outer : outer - gasH, cellW, gasH);
          const py = sign < 0 ? outer + gasH : outer - gasH - pistonH;
          ctx.fillStyle = steel(ctx, x, py, x + cellW, py + pistonH);
          ctx.fillRect(x + 1, py, cellW - 2, pistonH);
          rodTo[i] = { y: sign < 0 ? py + pistonH : py, sign };
          ctx.strokeStyle = firing[i] ? STAGE.fire : i === selected ? STAGE.intake : STAGE.steelLo;
          ctx.lineWidth = firing[i] || i === selected ? 2.5 : 1;
          ctx.strokeRect(x, top, cellW, cellH);
          cells.push({ x, y: top, w: cellW, h: cellH, cylinder: i });
          if (firing[i]) glow(ctx, x + cellW / 2, sign < 0 ? outer + gasH / 2 : outer - gasH / 2, cellW * 1.3, [255, 190, 90], 0.6 * (1 - local[i] / 35));
          // Number at the head end.
          tag(String(i + 1), x + cellW / 2, sign < 0 ? outer + 9 : outer - 8, firing[i]);
        });
      }
      // Downpipe from the Y (or the single collector's end).
      const tipX = Math.min(end + 34, W - 4);
      ctx.strokeStyle = STAGE.exhaust;
      ctx.lineWidth = 4;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.moveTo(end + 14, crankY);
      ctx.lineTo(tipX - 6, crankY);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = STAGE.exhaust;
      ctx.beginPath();
      ctx.moveTo(tipX, crankY);
      ctx.lineTo(tipX - 7, crankY - 5);
      ctx.lineTo(tipX - 7, crankY + 5);
      ctx.closePath();
      ctx.fill();
      // The crank along the middle. Each cylinder's crank throw turns with its own cycle (towards
      // its cylinder at top centre, as the banks are laid flat) and a rod joins it to its piston,
      // so it reads as what moves the piston and not as something turning on its own.
      const x0 = xOf(Math.min(...zs)) - cellW * 0.7;
      ctx.strokeStyle = STAGE.steelLo;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x0, crankY);
      ctx.lineTo(xOf(Math.max(...zs)) + cellW * 0.7, crankY);
      ctx.stroke();
      const hand = Math.min(gap - 7, cellW * 0.4);
      places.forEach((p, i) => {
        const to = rodTo[i];
        if (!to) return;
        const x = xOf(p.z) + (banked ? to.sign * cellW * 0.12 : 0), a = rad(local[i]);
        const hx = x + hand * Math.sin(a), hy = crankY + to.sign * hand * Math.cos(a);
        // Rod, pin to piston.
        ctx.strokeStyle = firing[i] ? STAGE.fire : STAGE.steelHi;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(x, to.y);
        ctx.stroke();
        ctx.globalAlpha = 1;
        // Crank throw and its pin.
        ctx.strokeStyle = STAGE.steel;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.moveTo(x, crankY);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.fillStyle = firing[i] ? STAGE.fire : STAGE.steelHi;
        ctx.beginPath();
        ctx.arc(hx, hy, 3, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.fillStyle = STAGE.text2;
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(t('anim.crank'), x0 - 5, crankY + 3.5);
      ctx.textAlign = 'left';
    }
  }, [config, trace, theta, offsets, strip, selected, redraw, t]);

  // What is under the pointer: a cylinder to show in the big drawing, or the firing diagram's angle.
  const under = (e: React.PointerEvent): { cylinder?: number; angle?: number } => {
    const h = hits.current;
    if (!h) return {};
    const box = ref.current!.getBoundingClientRect();
    const x = e.clientX - box.left, y = e.clientY - box.top;
    const row = Math.floor((y - h.fire.top + 2.5) / h.fire.row);
    if (row >= 0 && row < h.fire.n) {
      if (x < h.fire.x0 - 2) return { cylinder: row };
      const f = Math.min(Math.max((x - h.fire.x0) / h.fire.w, 0), 0.9999);
      return { angle: wrapCycle(Math.round(-180 + f * 720)) };
    }
    const cell = h.cells.find((c) => x >= c.x - 2 && x <= c.x + c.w + 2 && y >= c.y - 2 && y <= c.y + c.h + 2);
    return cell ? { cylinder: cell.cylinder } : {};
  };

  return (
    <div className="cyl-row">
      <canvas
        ref={ref}
        className="block-view stage"
        role="img"
        aria-label={t('anim.blockAria', { count: config.cylinders.count, order: order.join('-'), gaps: gaps.join(' / ') })}
        onPointerDown={(e) => {
          const hit = under(e);
          if (hit.cylinder !== undefined) onSelect(hit.cylinder);
          else if (hit.angle !== undefined && onPickAngle) {
            dragging.current = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            onPickAngle(hit.angle);
          }
        }}
        onPointerMove={(e) => {
          const hit = under(e);
          if (dragging.current) {
            if (hit.angle !== undefined) onPickAngle?.(hit.angle);
            return;
          }
          e.currentTarget.style.cursor = hit.cylinder !== undefined ? 'pointer' : hit.angle !== undefined && onPickAngle ? 'ew-resize' : '';
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
      />
      {/* The same choice without a pointer. */}
      <div className="cyl-pick" role="group" aria-label={t('anim.pick')}>
        {offsets.map((_, k) => (
          <button key={k} className={k === selected ? 'active' : ''} aria-pressed={k === selected} onClick={() => onSelect(k)}>{k + 1}</button>
        ))}
      </div>
      <div className="hint">{t('anim.cylRow', { n: selected + 1, count: config.cylinders.count, order: order.join('-'), gaps: gaps.join(' / ') })}</div>
      <details className="hint-details">
        <summary>{t('anim.rowsTitle')}</summary>
        <p className="hint">{t('anim.rowsRead')}</p>
      </details>
    </div>
  );
}
