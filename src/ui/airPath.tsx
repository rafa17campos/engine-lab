import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig, TURBO_DATA } from '../core/config';
import { FUELS } from '../core/thermo/fuels';
import { CycleResult } from '../core/simulator';
import { firingOffsets, hasBanks } from '../core/layout';
import { wrapCycle } from '../core/geometry';
import { glow, heatColor, heatRgb, prepare, scaleGradient, STAGE, steel } from './stage';
import { num } from './format';
import { surgeMargin } from '../core/diagnostics';
import type { Group } from './params';

interface Props {
  config: EngineConfig;
  result: CycleResult;
  index: number;
  /** A click on a part: show the settings that govern it. */
  onOpenGroup?: (group: Group) => void;
}

type SpotId = Part | 'egr' | 'engine';
/** A part under the pointer: where it is, what to tell about it and whose settings it has. */
interface Spot {
  id: SpotId;
  x: number;
  y: number;
  halfW: number;
  halfH: number;
  title: string;
  lines: [string, string][];
  group?: Group;
}

type Part = 'air' | 'compressor' | 'intercooler' | 'throttle' | 'plenum' | 'manifold' | 'turbine' | 'catalyst' | 'filter' | 'tailpipe';
interface Stop {
  id: Part;
  /** Gas temperature leaving this part, K (colours the pipe after it). */
  T: number;
  /** Gas pressure leaving this part, Pa (sets the width of the pipe after it). */
  p: number;
  /** Short value under the part. */
  value: string;
  /** State of the gas in the pipe after this part, written on the pipe. */
  after?: string;
}

/** Plate opening the pedal gives (as the simulator: diesel wide open, turbo petrol opens in the first half). */
function plateOpening(e: EngineConfig, pedal: number): number {
  if (FUELS[e.fuel.id].compressionIgnition) return 1;
  return e.turbo?.enabled ? Math.min(1, pedal / TURBO_DATA.pedalSplit) : pedal;
}

/**
 * The way the gas goes round the engine at this point: air filter, compressor and
 * intercooler, throttle, intake box, the cylinders, exhaust manifold, turbine (with its
 * wastegate or vanes), catalyst and filter, tailpipe; the EGR loop back to the intake.
 * Pipes coloured by the mean gas temperature and as wide as their pressure is high; particles
 * move with the flow (the exhaust ones with the tailpipe flow of each crank angle); the boxes'
 * pressures follow the crank angle; each cylinder in the block shows its own gas temperature.
 */
export function AirPathView({ config, result: r, index, onOpenGroup }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLCanvasElement>(null);
  const spots = useRef<Spot[]>([]);
  const [hover, setHover] = useState<SpotId | null>(null);
  // On a touch screen the first tap shows the card and the second one goes to the settings.
  const [touch, setTouch] = useState(false);
  const trace = r.trace!;
  const e = config;
  const diesel = FUELS[e.fuel.id].compressionIgnition;
  const amb = e.ambient;
  const tb = r.turbo;
  const at = e.aftertreatment;
  const egrOn = !!e.egr && e.egr.opening > 0;

  // Exhaust particles: cumulative tailpipe flow, so they surge with each exhaust pulse.
  const tail = useMemo(() => {
    const n = trace.theta.length;
    const cum = new Float64Array(n);
    let tot = 0;
    for (let i = 1; i < n; i++) {
      const q = Math.max(trace.tailpipeFlow[i], 0) * (trace.theta[i] - trace.theta[i - 1]);
      cum[i] = cum[i - 1] + q;
      tot += q;
    }
    return { cum, tot };
  }, [trace]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx0 = canvas.getContext('2d')!;

    const i = Math.min(index, trace.theta.length - 1);
    const theta = trace.theta[i];
    const bar = (p: number) => `${num(p / 1e5, 2)} bar`;
    const degC = (T: number) => `${num(T - 273.15, 0)} °C`;
    const share = (v: number) => `${num(v * 100, 0)} %`;
    const perSecond = (perCycle: number) => `${num(perCycle * (r.rpm / 120) * 1000, perCycle * (r.rpm / 120) * 1000 < 10 ? 1 : 0)} g/s`;

    // On a phone the whole loop still fits: short figures on the drawing, the rest in each part's card.
    const compact = canvas.clientWidth < 560;
    // Labels a size up when the drawing has the width for them.
    const fs = canvas.clientWidth >= 680 ? 11.5 : 10;
    const both = (a: string, b: string) => (compact ? a : `${a} · ${b}`);

    // ---------------------------------------------------------------- the parts, in order
    const pIn = trace.intakePressure[i], pEx = trace.exhaustPressure[i];
    const intake: Stop[] = [{ id: 'air', T: amb.temperature, p: amb.pressure, value: both(degC(amb.temperature), perSecond(r.airPerCycle)) }];
    if (tb) {
      const pBoost = amb.pressure + tb.boost;
      // Straight out of the compressor the air is at its hottest: what the intercooler is for.
      intake.push({ id: 'compressor', T: tb.compressorOutletT, p: pBoost, value: both(`${num(tb.speed / 1000, 0)}k rpm`, `η ${share(tb.compressorEfficiency)}`), after: compact ? undefined : `${bar(pBoost)} · ${degC(tb.compressorOutletT)}` });
      if (e.turbo?.intercooler) intake.push({ id: 'intercooler', T: tb.chargeT, p: pBoost, value: compact ? degC(tb.chargeT) : `${degC(tb.chargeT)} (−${num(Math.max(tb.compressorOutletT - tb.chargeT, 0), 0)} °C)` });
    }
    const plate = plateOpening(e, r.throttle);
    intake.push({ id: 'throttle', T: intake[intake.length - 1].T, p: pIn, value: share(plate) });
    intake.push({ id: 'plenum', T: r.meanIntakeTemperature, p: pIn, value: both(bar(pIn), degC(r.meanIntakeTemperature)) });
    const drop = r.emissions.pressureDrop;
    const pCat = amb.pressure + (at?.catalyst ? drop.catalyst : 0) + (at?.filter ? drop.filter : 0);
    const pFilter = amb.pressure + (at?.filter ? drop.filter : 0);
    const exhaust: Stop[] = [{ id: 'manifold', T: r.meanExhaustTemperature, p: pEx, value: both(bar(pEx), degC(r.meanExhaustTemperature)) }];
    // After the turbine the gas has given up its work: about the temperature drop of the power taken.
    const afterTurbine = tb ? Math.max(r.meanExhaustTemperature - tb.turbinePower / Math.max((r.airPerCycle + r.fuelPerCycle) * (r.rpm / 120) * 1150, 1e-9), amb.temperature) : r.meanExhaustTemperature;
    if (tb) exhaust.push({ id: 'turbine', T: afterTurbine, p: pCat, value: compact ? share(tb.vanes ?? tb.wastegate) : tb.vanes !== undefined ? `${t('air.vanes')} ${share(tb.vanes)}` : `${t('air.wastegate')} ${share(tb.wastegate)}`, after: !compact && (at?.catalyst || at?.filter) ? `${bar(pCat)} · ${degC(afterTurbine)}` : undefined });
    if (at?.catalyst) exhaust.push({ id: 'catalyst', T: afterTurbine, p: pFilter, value: compact ? '' : `Δp ${num(drop.catalyst / 100, 0)} mbar` });
    if (at?.filter) exhaust.push({ id: 'filter', T: afterTurbine, p: amb.pressure, value: compact ? '' : `Δp ${num(drop.filter / 100, 0)} mbar` });
    exhaust.push({ id: 'tailpipe', T: afterTurbine, p: amb.pressure, value: degC(afterTurbine) });

    // The same in words, for screen readers.
    canvas.setAttribute('aria-label', `${t('air.aria')}: ${[...intake, ...exhaust].map((s) => `${t(`air.${s.id}`)} ${s.value}${s.after ? ` (${s.after})` : ''}`).join('; ')}; ${t('air.fuel')} ${perSecond(r.fuelPerCycle)}`);

    // ---------------------------------------------------------------- layout
    const W0 = canvas.clientWidth;
    const engW = W0 < 480 ? 62 : 84;
    const engL = W0 - engW - 10, engR = W0 - 10;
    // Parts spread between two ends; a stretch of pipe with its gas written on it gets more room.
    const xs = (row: Stop[], from: number, to: number) => {
      const room = row.slice(0, -1).map((s) => (s.after ? 1.8 : 1));
      const total = room.reduce((a, b) => a + b, 0) || 1;
      let done = 0;
      return row.map((_, k) => {
        const x = from + ((to - from) * done) / total;
        done += room[k] ?? 0;
        return x;
      });
    };
    // The turbo's two wheels share a column (compressor above the turbine, on one shaft); the
    // parts upstream of it spread to the left, those after it between it and the engine.
    const left = compact ? 20 : 30, right = engL - (compact ? 26 : 34), shaftX = left + (right - left) * 0.42;
    const place = (row: Stop[], pivot: Part | undefined, reversed: boolean) => {
      const k = pivot ? row.findIndex((s) => s.id === pivot) : -1;
      if (k < 0) return xs(row, reversed ? right : left, reversed ? left : right);
      const a = xs(row.slice(0, k + 1), reversed ? right : left, shaftX);
      const b = xs(row.slice(k), shaftX, reversed ? left : right);
      return [...a, ...b.slice(1)];
    };
    const topX = place(intake, 'compressor', false);
    const botX = place(exhaust, 'turbine', true);
    const posOf = (row: Stop[], xsRow: number[], y: number, id: Part) => {
      const k = row.findIndex((s) => s.id === id);
      return k >= 0 ? { x: xsRow[k], y } : undefined;
    };
    // When neighbouring labels would touch, every other one drops a line.
    ctx0.font = `${fs}px system-ui, sans-serif`;
    const textW = (s: Stop) => Math.max(ctx0.measureText(s.value).width, ctx0.measureText(t(`air.${s.id}`)).width + 8);
    const crowded = compact || ([[intake, topX], [exhaust, botX]] as const).some(([row, xsRow]) =>
      row.slice(1).some((s, k) => Math.abs(xsRow[k + 1] - xsRow[k]) < (textW(s) + textW(row[k])) / 2 + 10));
    // Height to what is drawn: room between the rows for the turbo shaft and the EGR loop only
    // when there is one; room for a second line of labels only when they are staggered.
    const between = tb || egrOn ? 96 : 66;
    const labels = crowded ? 68 : 44;
    const yTop = labels + 4, yBot = yTop + between;
    const H = yBot + labels + 2;
    const { ctx, W } = prepare(canvas, H);

    // ---------------------------------------------------------------- pipes: colour is temperature, width is pressure
    const widthOf = (p: number) => Math.min(Math.max(5.5 + 3 * Math.log2(Math.max(p, 1) / amb.pressure), 3.5), 10.5);
    const pipe = (x0: number, y0: number, x1: number, y1: number, T: number, w: number) => {
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#2b333e';
      ctx.lineWidth = w + 3;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      // Hot gas makes its pipe glow.
      if (T > 600) {
        ctx.shadowColor = heatColor(T);
        ctx.shadowBlur = Math.min((T - 600) / 40, 12);
      }
      ctx.strokeStyle = heatColor(T);
      ctx.lineWidth = w;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.lineCap = 'butt';
    };
    const banked = hasBanks(e);
    for (let k = 0; k + 1 < intake.length; k++) pipe(topX[k], yTop, topX[k + 1], yTop, intake[k].T, widthOf(intake[k].p));
    pipe(topX[topX.length - 1], yTop, engL, yTop, intake[intake.length - 1].T, widthOf(pIn));
    if (banked) {
      // A collector per bank, joined before the rest of the exhaust.
      for (const dy of [-9, 9]) pipe(engL, yBot + dy, botX[0] + 8, yBot + dy * 0.2, exhaust[0].T, widthOf(pEx) * 0.75);
    } else {
      pipe(engL, yBot, botX[0], yBot, exhaust[0].T, widthOf(pEx));
    }
    for (let k = 0; k + 1 < exhaust.length; k++) pipe(botX[k], yBot, botX[k + 1], yBot, exhaust[k].T, widthOf(exhaust[k].p));
    pipe(botX[botX.length - 1], yBot, 5, yBot, exhaust[exhaust.length - 1].T, widthOf(amb.pressure));

    // EGR: from the manifold back up to the intake box, through its cooler and valve.
    const man = posOf(exhaust, botX, yBot, 'manifold')!, plen = posOf(intake, topX, yTop, 'plenum')!;
    const egrX = Math.min(man.x, plen.x) - (compact ? 24 : 34);
    const midY = (yTop + yBot) / 2;
    if (egrOn) {
      const egrT = e.egr!.cooled ? 363 : r.meanExhaustTemperature;
      const flowing = r.egrRate > 0.002;
      ctx.globalAlpha = flowing ? 1 : 0.4;
      pipe(man.x - 8, yBot - 4, egrX, yBot - 22, r.meanExhaustTemperature, 4);
      pipe(egrX, yBot - 22, egrX, yTop + 22, egrT, 4);
      pipe(egrX, yTop + 22, plen.x - 8, yTop + 4, egrT, 4);
      ctx.globalAlpha = 1;
      // Cooler and the share of the charge it brings back.
      if (e.egr!.cooled) {
        ctx.fillStyle = steel(ctx, egrX - 8, midY - 10, egrX + 8, midY + 10);
        ctx.beginPath();
        ctx.roundRect(egrX - 8, midY - 10, 16, 20, 3);
        ctx.fill();
        ctx.strokeStyle = STAGE.steelDark;
        ctx.lineWidth = 1;
        for (let k = -5; k <= 5; k += 3.3) {
          ctx.beginPath();
          ctx.moveTo(egrX - 6, midY + k);
          ctx.lineTo(egrX + 6, midY + k);
          ctx.stroke();
        }
      }
      ctx.textAlign = 'right';
      ctx.fillStyle = STAGE.text;
      ctx.font = `600 ${fs}px system-ui, sans-serif`;
      ctx.fillText(`EGR ${share(r.egrRate)}`, egrX - 13, midY - 1);
      ctx.fillStyle = STAGE.text2;
      ctx.font = `${fs}px system-ui, sans-serif`;
      ctx.fillText(flowing ? degC(egrT) : t('air.shut'), egrX - 13, midY + 11);
    }

    // Turbo shaft between the two wheels, with the power it carries.
    const comp = posOf(intake, topX, yTop, 'compressor'), turb = posOf(exhaust, botX, yBot, 'turbine');
    if (comp && turb && tb) {
      const room = !compact;
      ctx.strokeStyle = steel(ctx, comp.x - 3, yTop, comp.x + 3, yTop);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(comp.x, yTop + 14);
      ctx.lineTo(turb.x, yBot - 14);
      ctx.stroke();
      if (room) {
        ctx.textAlign = 'left';
        ctx.fillStyle = STAGE.text;
        ctx.font = `600 ${fs}px system-ui, sans-serif`;
        ctx.fillText(`${num(tb.compressorPower / 1000, tb.compressorPower < 9950 ? 1 : 0)} kW`, comp.x + 8, midY - 1);
        ctx.fillStyle = STAGE.text2;
        ctx.font = `${fs}px system-ui, sans-serif`;
        ctx.fillText(t('air.shaft'), comp.x + 8, midY + 11);
      }
    }

    // ---------------------------------------------------------------- particles
    const dots = (x0: number, x1: number, y: number, phase: number, alpha: number) => {
      const len = Math.abs(x1 - x0), gap = 24, dir = Math.sign(x1 - x0);
      ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      for (let d = ((phase % 1) + 1) % 1 * gap; d < len - 5; d += gap) {
        ctx.beginPath();
        ctx.moveTo(x0 + dir * d, y);
        ctx.lineTo(x0 + dir * (d + 5), y);
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    };
    // Intake: a steady stream (the box upstream of the runners smooths the pulses), speed with the air flow.
    const airShare = Math.min(r.volumetricEfficiency, 2);
    dots(5, engL, yTop, (theta / 720) * 8 * airShare, 0.85);
    const pulse = tail.tot > 0 ? (tail.cum[i] / tail.tot) * 8 : 0;
    dots(banked ? botX[0] : engL, 5, yBot, pulse, 0.8);

    // ---------------------------------------------------------------- parts
    ctx.textAlign = 'center';
    const label = (x: number, y0: number, text: string, value: string, below: boolean, k: number) => {
      const y = crowded && k % 2 === 1 ? y0 + (below ? 24 : -24) : y0;
      ctx.fillStyle = STAGE.text;
      ctx.font = `600 ${fs}px system-ui, sans-serif`;
      // Kept inside the drawing at both ends.
      const half = Math.max(ctx.measureText(text).width, ctx.measureText(value).width) / 2 + 3;
      const lx = Math.min(Math.max(x, half), W - half);
      ctx.fillText(text, lx, below ? y + 28 : y - 20);
      if (value) {
        ctx.fillStyle = STAGE.text2;
        ctx.font = `${fs}px system-ui, sans-serif`;
        ctx.fillText(value, lx, below ? y + 40 : y - 32);
      }
    };
    // The gas between two parts, written on its pipe (inside the loop, away from the parts' labels).
    const state = (text: string, x0: number, x1: number, y: number, inside: number) => {
      ctx.font = `600 ${fs}px system-ui, sans-serif`;
      const w = ctx.measureText(text).width + 10;
      if (Math.abs(x1 - x0) < w + 34) return;
      const x = (x0 + x1) / 2, cy = y + inside * 17;
      ctx.fillStyle = 'rgba(8, 11, 15, 0.82)';
      ctx.strokeStyle = STAGE.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, cy - 8, w, 16, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = STAGE.text;
      ctx.fillText(text, x, cy + 3.5);
    };
    const box = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = steel(ctx, x - w / 2, y - h / 2, x + w / 2, y + h / 2);
      ctx.strokeStyle = STAGE.edge;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, 4);
      ctx.fill();
      ctx.stroke();
    };
    const wheel = (x: number, y: number, spin: number, colour: string) => {
      ctx.fillStyle = steel(ctx, x - 14, y - 14, x + 14, y + 14, 1);
      ctx.beginPath();
      ctx.arc(x, y, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = STAGE.hollow;
      ctx.beginPath();
      ctx.arc(x, y, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = colour;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      for (let k = 0; k < 8; k++) {
        const a = spin + (k * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * 2.5, y + Math.sin(a) * 2.5);
        ctx.quadraticCurveTo(x + Math.cos(a + 0.5) * 7, y + Math.sin(a + 0.5) * 7, x + Math.cos(a + 0.35) * 10, y + Math.sin(a + 0.35) * 10);
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
      ctx.fillStyle = STAGE.steelHi;
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    };
    // The wheels turn at a fixed visible pace (the real speed, tens of thousands of rpm, is in the label).
    const spin = tb ? (theta * Math.PI) / 90 : 0;
    const draw = (s: Stop, x: number, y: number, below: boolean, k: number) => {
      switch (s.id) {
        case 'air':
          box(x, y, 18, 24);
          ctx.strokeStyle = STAGE.steelDark;
          ctx.lineWidth = 1;
          for (let k = -7; k <= 7; k += 3.5) {
            ctx.beginPath();
            ctx.moveTo(x - 6, y + k);
            ctx.lineTo(x + 6, y + k);
            ctx.stroke();
          }
          break;
        case 'compressor':
        case 'turbine':
          if (s.id === 'turbine' && tb && tb.vanes === undefined && tb.wastegate > 0.01) {
            // Wastegate: part of the exhaust bypasses the wheel.
            ctx.strokeStyle = heatColor(r.meanExhaustTemperature);
            ctx.globalAlpha = 0.3 + 0.7 * tb.wastegate;
            ctx.lineWidth = 2 + 3 * tb.wastegate;
            ctx.beginPath();
            ctx.moveTo(x + 22, y);
            ctx.quadraticCurveTo(x, y + 30, x - 22, y);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
          wheel(x, y, s.id === 'turbine' ? -spin : spin, s.id === 'turbine' ? heatColor(Math.max(r.meanExhaustTemperature, 900)) : '#bfe0ff');
          if (s.id === 'turbine') glow(ctx, x, y, 26, heatRgb(r.meanExhaustTemperature), 0.35);
          break;
        case 'intercooler':
          box(x, y, 26, 24);
          ctx.strokeStyle = STAGE.steelDark;
          ctx.lineWidth = 1;
          for (let k = -9; k <= 9; k += 3.6) {
            ctx.beginPath();
            ctx.moveTo(x + k, y - 9);
            ctx.lineTo(x + k, y + 9);
            ctx.stroke();
          }
          break;
        case 'throttle': {
          ctx.fillStyle = STAGE.hollow;
          ctx.strokeStyle = STAGE.steel;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          // Plate: across the pipe when shut, along it when wide open.
          const a = Math.PI / 2 - plate * (Math.PI / 2) * 0.95;
          ctx.strokeStyle = STAGE.steelHi;
          ctx.lineWidth = 3;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x - Math.cos(a) * 8, y - Math.sin(a) * 8);
          ctx.lineTo(x + Math.cos(a) * 8, y + Math.sin(a) * 8);
          ctx.stroke();
          ctx.lineCap = 'butt';
          break;
        }
        case 'plenum':
        case 'manifold':
          box(x, y, 30, 26);
          ctx.fillStyle = heatColor(s.T);
          ctx.beginPath();
          ctx.roundRect(x - 11, y - 9, 22, 18, 2);
          ctx.fill();
          break;
        case 'catalyst':
        case 'filter':
          box(x, y, 28, 20);
          ctx.fillStyle = STAGE.steelDark;
          for (let gx = -9; gx <= 9; gx += 4.5) for (let gy = -5; gy <= 5; gy += 5) ctx.fillRect(x + gx - 1.5, y + gy - 1.5, s.id === 'filter' ? 3.5 : 2.5, s.id === 'filter' ? 3.5 : 2.5);
          break;
        case 'tailpipe':
          break;
      }
      ctx.textAlign = 'center';
      label(x, y, t(`air.${s.id}`), s.value, below, k);
    };
    intake.forEach((s, k) => draw(s, topX[k], yTop, false, k));
    exhaust.forEach((s, k) => draw(s, botX[k], yBot, true, k));

    // ---------------------------------------------------------------- what each part tells under the pointer
    const tip = (k: string) => t(`air.tip.${k}`);
    // Flow over the least the surge line allows at this pressure ratio (below 100 %: surge).
    const surgeLine = (tb: NonNullable<CycleResult['turbo']>): [string, string][] => {
      const m = surgeMargin(e, tb);
      const lines: [string, string][] = m === undefined ? [] : [[tip('surge'), share(1 + m)]];
      if (e.turbo?.restrictor) lines.push([tip('restrictor'), bar(tb.inletPressure)]);
      return lines;
    };
    const kW = (w: number) => `${num(w / 1000, Math.abs(w) < 9950 ? 1 : 0)} kW`;
    const flowAll = perSecond(r.airPerCycle + r.fuelPerCycle);
    const before = (row: Stop[], id: Part) => row[Math.max(row.findIndex((s) => s.id === id) - 1, 0)];
    const about: Record<Part, { lines: [string, string][]; group?: Group }> = {
      air: { group: 'ambient', lines: [[tip('pressure'), bar(amb.pressure)], [tip('temperature'), degC(amb.temperature)], [tip('flow'), perSecond(r.airPerCycle)], [tip('filling'), share(r.volumetricEfficiency)]] },
      compressor: { group: 'turbo', lines: tb ? [[tip('speed'), `${num(tb.speed, 0)} rpm`], [tip('ratio'), num((amb.pressure + tb.boost) / amb.pressure, 2)], [tip('outlet'), `${bar(amb.pressure + tb.boost)} · ${degC(tb.compressorOutletT)}`], [tip('efficiency'), share(tb.compressorEfficiency)], [tip('power'), kW(tb.compressorPower)], [tip('choke'), share(tb.chokeShare)], ...surgeLine(tb)] : [] },
      intercooler: { group: 'turbo', lines: tb ? [[tip('inlet'), degC(tb.compressorOutletT)], [tip('outlet'), degC(tb.chargeT)], [tip('flow'), perSecond(r.airPerCycle)]] : [] },
      throttle: { group: 'drive', lines: [[tip('pedal'), share(r.throttle)], [tip('opening'), share(plate)], [tip('inlet'), bar(before(intake, 'throttle').p)], [tip('outlet'), bar(pIn)]] },
      plenum: { group: 'breathing', lines: [[tip('pressureNow'), bar(pIn)], [tip('pressureMean'), bar(r.meanIntakePressure)], [tip('temperature'), degC(r.meanIntakeTemperature)]] },
      manifold: { group: 'breathing', lines: [[tip('pressureNow'), bar(pEx)], [tip('temperature'), degC(r.meanExhaustTemperature)], [tip('flow'), flowAll], ...(tb ? [[tip('back'), bar(tb.exhaustBackpressure)] as [string, string]] : [])] },
      turbine: { group: 'turbo', lines: tb ? [[tip('inlet'), `${bar(pEx)} · ${degC(r.meanExhaustTemperature)}`], [tip('outlet'), `${bar(pCat)} · ${degC(afterTurbine)}`], [tip('power'), kW(tb.turbinePower)], tb.vanes !== undefined ? [t('air.vanes'), share(tb.vanes)] : [t('air.wastegate'), share(tb.wastegate)]] : [] },
      catalyst: { group: 'aftertreatment', lines: [[tip('drop'), `${num(drop.catalyst / 100, 0)} mbar`], [tip('temperature'), degC(afterTurbine)]] },
      filter: { group: 'aftertreatment', lines: [[tip('drop'), `${num(drop.filter / 100, 0)} mbar`], [tip('temperature'), degC(afterTurbine)]] },
      tailpipe: { group: 'breathing', lines: [[tip('temperature'), degC(afterTurbine)], [tip('flow'), flowAll]] },
    };
    const found: Spot[] = [
      ...intake.map((s, k) => ({ id: s.id as SpotId, x: topX[k], y: yTop, halfW: 20, halfH: 20, title: t(`air.${s.id}`), ...about[s.id] })),
      ...exhaust.map((s, k) => ({ id: s.id as SpotId, x: s.id === 'tailpipe' ? 26 : botX[k], y: yBot, halfW: s.id === 'tailpipe' ? 24 : 20, halfH: 20, title: t(`air.${s.id}`), ...about[s.id] })),
      {
        id: 'engine', x: (engL + engR) / 2, y: (yTop + yBot) / 2, halfW: (engR - engL) / 2, halfH: (yBot - yTop) / 2 + 16, title: t('air.engine'), group: 'block',
        lines: [[tip('torque'), `${num(r.torque, 1)} N·m`], [tip('power'), kW(r.power)], [tip('flow'), perSecond(r.airPerCycle)], [t('air.fuel'), perSecond(r.fuelPerCycle)], [tip('efficiency'), r.brakeEfficiency > 0 ? share(r.brakeEfficiency) : '—']],
      },
    ];
    if (egrOn) found.push({ id: 'egr', x: egrX - 22, y: midY, halfW: 36, halfH: 20, title: 'EGR', group: 'egr', lines: [[tip('egr'), share(r.egrRate)], [tip('temperature'), degC(e.egr!.cooled ? 363 : r.meanExhaustTemperature)], ...(r.ecu?.egrValve !== undefined ? [[tip('opening'), share(r.ecu.egrValve * e.egr!.opening)] as [string, string]] : [])] });
    spots.current = found;
    intake.forEach((s, k) => s.after && state(s.after, topX[k], topX[k + 1] ?? engL, yTop, 1));
    exhaust.forEach((s, k) => s.after && state(s.after, botX[k], botX[k + 1] ?? 5, yBot, -1));

    // ---------------------------------------------------------------- the engine
    const n = e.cylinders.count;
    const top = yTop - 16, bottom = yBot + 16;
    ctx.fillStyle = steel(ctx, engL, top, engR, bottom, 1);
    ctx.strokeStyle = STAGE.edge;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(engL, top, engR - engL, bottom - top, 6);
    ctx.fill();
    ctx.stroke();
    // Every cylinder with its own gas, a firing offset after cylinder 1.
    const offsets = firingOffsets(e);
    const last = trace.theta.length - 1;
    const cols = banked ? n / 2 : Math.min(n, engW < 70 ? 3 : 4), rowsN = Math.ceil(n / cols);
    const cw = (engR - engL - 10) / cols, ch = Math.min(cw, 20, (bottom - top - 44) / rowsN);
    const rad = Math.max(Math.min(cw, ch) * 0.4, 2.5);
    for (let k = 0; k < n; k++) {
      const cx = engL + 5 + (k % cols) * cw + cw / 2, cy = top + 10 + Math.floor(k / cols) * ch + ch / 2;
      const a = wrapCycle(theta - offsets[k]);
      const Tk = trace.temperature[Math.min(Math.max(Math.round(((a + 180) * last) / 720), 0), last)];
      ctx.fillStyle = heatColor(Tk);
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = STAGE.edge;
      ctx.lineWidth = 1;
      ctx.stroke();
      if (a >= 0 && a < 40) glow(ctx, cx, cy, rad * 3, [255, 190, 90], 0.7 * (1 - a / 40));
    }
    const mx = (engL + engR) / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#0c1015';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.fillText(`${num(r.torque, 0)} N·m`, mx, bottom - 20);
    // Fuel going in.
    ctx.font = '600 10px system-ui, sans-serif';
    const fuelText = perSecond(r.fuelPerCycle);
    const fw = ctx.measureText(fuelText).width;
    ctx.fillStyle = '#5a3d00';
    ctx.beginPath();
    ctx.arc(mx - fw / 2 - 5, bottom - 9.5, 3, 0, Math.PI * 2);
    ctx.moveTo(mx - fw / 2 - 8, bottom - 10.5);
    ctx.lineTo(mx - fw / 2 - 5, bottom - 16);
    ctx.lineTo(mx - fw / 2 - 2, bottom - 10.5);
    ctx.fill();
    ctx.fillStyle = '#0c1015';
    ctx.fillText(fuelText, mx + 3, bottom - 6);
    ctx.textAlign = 'left';

    // ---------------------------------------------------------------- the card of the part under the pointer
    const spot = found.find((s) => s.id === hover);
    if (spot) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.roundRect(spot.x - spot.halfW, spot.y - spot.halfH, spot.halfW * 2, spot.halfH * 2, 8);
      ctx.stroke();
      ctx.setLineDash([]);
      const go = spot.group && onOpenGroup ? t(touch ? 'air.tip.goTouch' : 'air.tip.go', { group: t(`groups.${spot.group}`) }) : '';
      ctx.font = '600 11px system-ui, sans-serif';
      let wide = ctx.measureText(spot.title).width;
      ctx.font = '10.5px system-ui, sans-serif';
      for (const [k, v] of spot.lines) wide = Math.max(wide, ctx.measureText(k).width + ctx.measureText(v).width + 18);
      if (go) wide = Math.max(wide, ctx.measureText(go).width);
      const cw = wide + 20, chh = 26 + spot.lines.length * 15 + (go ? 18 : 0);
      // Beside the part, towards the middle of the drawing; inside it always.
      const toRight = spot.x < W / 2;
      const x = Math.min(Math.max(toRight ? spot.x + spot.halfW + 8 : spot.x - spot.halfW - 8 - cw, 4), W - cw - 4);
      const y = Math.min(Math.max(spot.y - chh / 2, 4), H - chh - 4);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
      ctx.shadowBlur = 14;
      ctx.fillStyle = 'rgba(16, 21, 28, 0.96)';
      ctx.beginPath();
      ctx.roundRect(x, y, cw, chh, 8);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(160, 180, 200, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = STAGE.text;
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.fillText(spot.title, x + 10, y + 16);
      ctx.font = '10.5px system-ui, sans-serif';
      spot.lines.forEach(([k, v], j) => {
        const ly = y + 33 + j * 15;
        ctx.textAlign = 'left';
        ctx.fillStyle = STAGE.text2;
        ctx.fillText(k, x + 10, ly);
        ctx.textAlign = 'right';
        ctx.fillStyle = STAGE.text;
        ctx.fillText(v, x + cw - 10, ly);
      });
      ctx.textAlign = 'left';
      if (go) {
        ctx.fillStyle = STAGE.intake;
        ctx.fillText(go, x + 10, y + chh - 9);
      }
    }
  }, [e, r, index, trace, tail, t, diesel, amb, tb, at, egrOn, hover, touch, onOpenGroup]);

  const spotAt = (ev: React.PointerEvent | React.MouseEvent): Spot | undefined => {
    const box = ref.current!.getBoundingClientRect();
    const x = ev.clientX - box.left, y = ev.clientY - box.top;
    return spots.current.find((s) => Math.abs(x - s.x) <= s.halfW && Math.abs(y - s.y) <= s.halfH);
  };

  return (
    <section className="air-path card">
      <div className="air-path-head">
        <div className="air-path-title">{t('air.title')}</div>
        <div className="air-path-legend" aria-hidden>
          <span>{t('air.cold')}</span>
          <span className="temp-bar" style={{ background: scaleGradient }} />
          <span>{t('air.hot')}</span>
          <span className="air-path-width">{t('air.width')}</span>
        </div>
      </div>
      <p className="air-path-touch hint">{t('air.touch')}</p>
      <div className="air-path-scroll">
        <canvas
          ref={ref}
          className="stage"
          role="img"
          onPointerMove={(ev) => {
            if (ev.pointerType !== 'mouse') return;
            const s = spotAt(ev);
            setTouch(false);
            setHover(s?.id ?? null);
            ev.currentTarget.style.cursor = s?.group && onOpenGroup ? 'pointer' : '';
          }}
          onPointerLeave={(ev) => ev.pointerType === 'mouse' && setHover(null)}
          onClick={(ev) => {
            const s = spotAt(ev);
            // A finger has no hover: the first tap shows the card, the second one follows it.
            const first = (ev.nativeEvent as PointerEvent).pointerType !== 'mouse' && s?.id !== hover;
            setTouch((ev.nativeEvent as PointerEvent).pointerType !== 'mouse');
            setHover(s?.id ?? null);
            if (s?.group && onOpenGroup && !first) onOpenGroup(s.group);
          }}
        />
      </div>
    </section>
  );
}
