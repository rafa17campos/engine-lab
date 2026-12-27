import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

/** From this width the page has two columns beside the controls (see .top in styles.css). */
const WIDE = '(min-width: 1001px)';
import { piston, reciprocatingMass } from '../core/balance';
import { DIRECT_INJECTION_ANGLE, EngineConfig } from '../core/config';
import { EcuCommand } from '../core/ecu';
import { wrapCycle } from '../core/geometry';
import { firingOffsets } from '../core/layout';
import { CycleResult, CycleTrace, DieselResult } from '../core/simulator';
import { deg, num, tempBoth } from './format';
import { BlockView } from './blockView';
import { along, glow, hash, heatRgb, mix, prepare, Pt, RGB, rgb, scaleGradient, smooth, STAGE, steel, trace as tracePath } from './stage';

export { heatColor, heatRgb } from './stage';

interface Props {
  config: EngineConfig;
  trace: CycleTrace;
  index: number;
  sparkAngle: number;
  /** Diesel: injection window and ignition, drawn instead of the spark plug. */
  diesel?: DieselResult;
  /** Knock of this cycle: the end gas lights by itself at its onset. */
  knock?: CycleResult['knock'];
  /** It knocks, but just at the limit knock control holds it at: said so, not as plain knock. */
  knockEdge?: boolean;
  /** ECU command: cam phaser positions, drawn on the camshafts. */
  ecu?: EcuCommand;
  /** A crank angle picked on the firing diagram. */
  onPickAngle?: (deg: number) => void;
  /** Engine speed, for the inertia of the piston in the forces. */
  rpm: number;
  /** Filling the screen: the drawing as tall as the window allows. */
  expanded?: boolean;
  /** Where to show the whole-engine drawing on a wide window, instead of under the cutaway. */
  blockSlot?: HTMLElement | null;
  /** Only the cutaway, without its readings and the whole engine under it (the simple mode). */
  drawingOnly?: boolean;
}

/**
 * The forces of one cylinder over the cycle: what the piston puts on the rod along the bore (the
 * gas above it less the crankcase below, and its own inertia: down when it pushes the rod, up when
 * the rod has to pull it), what that presses it against the liner with through the leaning rod, and
 * the torque it leaves on the crank. N and N·m, with their peaks to scale the arrows.
 */
function cycleForces(config: EngineConfig, trace: CycleTrace, rpm: number) {
  const c = config.cylinders;
  const r = c.stroke / 2, l = c.rodLength;
  const area = (Math.PI / 4) * c.bore ** 2;
  const w = (rpm * Math.PI) / 30;
  const mass = reciprocatingMass(config);
  const n = trace.theta.length;
  const along = new Float64Array(n), side = new Float64Array(n), torque = new Float64Array(n), gas = new Float64Array(n), inertia = new Float64Array(n);
  let alongMax = 1, sideMax = 1, torqueMax = 1;
  for (let i = 0; i < n; i++) {
    const phi = (trace.theta[i] * Math.PI) / 180;
    const k = piston(phi, r, l);
    gas[i] = (trace.pressure[i] - config.ambient.pressure) * area;
    inertia[i] = -mass * w * w * k.ddx;
    along[i] = gas[i] + inertia[i];
    const lean = (r * Math.sin(phi)) / l;
    side[i] = (along[i] * lean) / Math.sqrt(1 - lean * lean);
    torque[i] = along[i] * k.dx;
    alongMax = Math.max(alongMax, Math.abs(along[i]));
    sideMax = Math.max(sideMax, Math.abs(side[i]));
    torqueMax = Math.max(torqueMax, Math.abs(torque[i]));
  }
  return { along, side, torque, gas, inertia, alongMax, sideMax, torqueMax };
}

const FORCE = { along: '#ffd166', side: '#7fe0ff', drive: '#5be37d', brake: '#ff6b6b' };

export function strokeOf(theta: number): 'compression' | 'power' | 'exhaust' | 'intake' {
  if (theta < 0) return 'compression';
  if (theta < 180) return 'power';
  if (theta < 360) return 'exhaust';
  return 'intake';
}

/**
 * What the drawing needs from the whole cycle: how much gas has gone through each valve
 * since the start (so the particles move with the real flow, backwards when it reverses),
 * the angle of peak lift of each valve (to turn the cam lobes), the temperature of the gas
 * that leaves (the exhaust port's colour) and the swing of the pressure in each port (the
 * waves in the runners, shown as the port's brightness).
 */
function flowSummary(trace: CycleTrace) {
  const n = trace.theta.length;
  const cumIn = new Float64Array(n), cumEx = new Float64Array(n);
  let maxIn = 0, maxEx = 0, totIn = 0, totEx = 0, heatOut = 0;
  for (let i = 1; i < n; i++) {
    const d = trace.theta[i] - trace.theta[i - 1];
    cumIn[i] = cumIn[i - 1] + trace.flowIntake[i] * d;
    cumEx[i] = cumEx[i - 1] + trace.flowExhaust[i] * d;
    maxIn = Math.max(maxIn, Math.abs(trace.flowIntake[i]));
    maxEx = Math.max(maxEx, Math.abs(trace.flowExhaust[i]));
    totIn += Math.max(trace.flowIntake[i], 0) * d;
    const out = Math.max(trace.flowExhaust[i], 0) * d;
    totEx += out;
    heatOut += out * trace.temperature[i];
  }
  const peak = (lift: number[]) => {
    let k = 0;
    for (let i = 1; i < n; i++) if (lift[i] > lift[k]) k = i;
    return trace.theta[k];
  };
  const swing = (p: number[]) => {
    let lo = Infinity, hi = -Infinity;
    for (const v of p) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    return { lo, span: Math.max(hi - lo, 1) };
  };
  return {
    cumIn, cumEx, maxIn, maxEx, totIn, totEx,
    peakIn: peak(trace.liftIntake), peakEx: peak(trace.liftExhaust),
    exhaustT: totEx > 0 ? heatOut / totEx : 900,
    waveIn: swing(trace.intakePortPressure), waveEx: swing(trace.exhaustPortPressure),
  };
}

/** Drawing proportions, in bores. */
const HEAD = 0.98, PIN = 0.3, PISTON = 0.58;

export function EngineView({ config, trace, index: crankIndex, sparkAngle, diesel, knock, knockEdge, ecu, onPickAngle, rpm, expanded, blockSlot, drawingOnly }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLCanvasElement>(null);
  // The cylinder in the big drawing: any of them, each a firing offset after cylinder 1.
  const [picked, setPicked] = useState(0);
  const n = config.cylinders.count;
  const shown = picked < n ? picked : 0;
  const offsets = useMemo(() => firingOffsets(config), [config]);
  const last = trace.theta.length - 1;
  const crankTheta = trace.theta[Math.min(crankIndex, last)];
  const index = shown === 0 ? crankIndex : Math.min(Math.max(Math.round(wrapCycle(crankTheta - offsets[shown])) + 180, 0), last);
  const flow = useMemo(() => flowSummary(trace), [trace]);
  const forces = useMemo(() => cycleForces(config, trace, rpm), [config, trace, rpm]);
  // The force arrows: off in the small drawing, on in the enlarged one, each until the user says otherwise.
  const [forcesChoice, setForcesChoice] = useState<{ small: boolean; large: boolean }>({ small: false, large: true });
  const showForces = expanded ? forcesChoice.large : forcesChoice.small;
  // The drawings follow the size of their box: drawn again when the window changes.
  const [size, setSize] = useState(0);
  // On a wide window the whole-engine drawing is shown in the slot the page gives, beside this card.
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const onChange = () => setWide(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  useEffect(() => {
    const onResize = () => setSize((s) => s + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const injection = diesel ? 'diesel' : (config.fuel.injection ?? 'vapour');

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const c = config.cylinders;
    const a = c.stroke / 2;
    const clearanceH = c.stroke / (c.compressionRatio - 1);
    // Height in bores: head, then deck to the bottom of the counterweight's sweep.
    const units = HEAD + PIN + (clearanceH + c.rodLength + 2.25 * a) / c.bore;
    const pad = 32;
    const width = canvas.clientWidth;
    const tallest = expanded ? Math.max(360, window.innerHeight - 290) : width < 420 ? 440 : 520;
    const boreW = Math.min(width * 0.38, (tallest - pad) / units);
    const { ctx, W } = prepare(canvas, Math.round(units * boreW + pad));
    const scale = boreW / c.bore;

    const i = Math.min(index, trace.theta.length - 1);
    const theta = trace.theta[i];
    const T = trace.temperature[i];
    const xb = trace.burned[i];
    const burnedGas = trace.burnedGas[i];
    const cx = W / 2;
    const left = cx - boreW / 2, right = cx + boreW / 2;
    const headY = 8 + HEAD * boreW; // fire deck: top of the cylinder
    const wallT = Math.max(11, boreW * 0.13);
    const th = (theta * Math.PI) / 180;
    const travel = a + c.rodLength - (a * Math.cos(th) + Math.sqrt(c.rodLength ** 2 - (a * Math.sin(th)) ** 2));
    const pistonY = headY + (clearanceH + travel) * scale;
    const pistonH = PISTON * boreW;
    const wristY = pistonY + PIN * boreW;
    const crankY = headY + (clearanceH + a + c.rodLength) * scale + PIN * boreW;
    const cr = a * scale;
    const pinX = cx + cr * Math.sin(th), pinY = crankY - cr * Math.cos(th);
    const caseR = 1.25 * cr + 9;
    const castTop = headY - 0.56 * boreW;

    // A pent roof with inclined valves for a multi-valve spark engine; a flat head (and the
    // chamber in the piston) for a diesel or two valves.
    const pent = !diesel && config.intakeValve.count >= 2;
    const roofH = pent ? 0.17 * boreW : 0;
    const flat = 0.07 * boreW;
    const roofY = (x: number) => {
      const d = Math.abs(x - cx);
      return d <= flat ? headY - roofH : headY - roofH * (1 - (d - flat) / (boreW / 2 - flat));
    };
    const tilt = pent ? Math.atan2(roofH, boreW / 2 - flat) : 0;
    const seatOff = pent ? 0.285 * boreW : 0.25 * boreW;
    const seatIn: Pt = { x: cx - seatOff, y: roofY(cx - seatOff) }, seatEx: Pt = { x: cx + seatOff, y: roofY(cx + seatOff) };
    const bowl = diesel ? { rx: boreW * 0.3, ry: boreW * 0.13 } : undefined;
    const chamber = () => {
      ctx.beginPath();
      ctx.moveTo(left, pistonY);
      ctx.lineTo(left, headY);
      if (pent) {
        ctx.lineTo(cx - flat, headY - roofH);
        ctx.lineTo(cx + flat, headY - roofH);
      }
      ctx.lineTo(right, headY);
      ctx.lineTo(right, pistonY);
      if (bowl) {
        ctx.lineTo(cx + bowl.rx, pistonY);
        ctx.ellipse(cx, pistonY, bowl.rx, bowl.ry, 0, 0, Math.PI);
      }
      ctx.closePath();
    };
    const floorY = (x: number) => {
      if (!bowl) return pistonY;
      const u = (x - cx) / bowl.rx;
      return Math.abs(u) < 1 ? pistonY + bowl.ry * Math.sqrt(1 - u * u) : pistonY;
    };
    const plug: Pt = { x: cx, y: headY - roofH + 2 };

    // Ports: from the side of the head down to the back of the valve.
    const portW = Math.max(8, boreW * 0.15);
    const portY = headY - 0.35 * boreW;
    const portPath = (seat: Pt, side: number): Pt[] => smooth([
      { x: side < 0 ? 0 : W, y: portY },
      { x: cx + side * (boreW / 2 + wallT + 3), y: portY },
      { x: seat.x + side * 0.13 * boreW, y: seat.y - 0.2 * boreW },
      { x: seat.x + side * 0.02 * boreW, y: seat.y - 1 },
    ], 8);
    const inPort = portPath(seatIn, -1), exPort = portPath(seatEx, 1);
    // The particles' way, on into the cylinder (intake) or from it (exhaust).
    const inPath: Pt[] = [...inPort, { x: seatIn.x + 0.04 * boreW, y: headY + 0.12 * boreW }, { x: seatIn.x + 0.1 * boreW, y: headY + 0.36 * boreW }];
    const exPath: Pt[] = [{ x: seatEx.x - 0.1 * boreW, y: headY + 0.36 * boreW }, { x: seatEx.x - 0.04 * boreW, y: headY + 0.12 * boreW }, ...[...exPort].reverse()];

    // ---------------------------------------------------------------- block and crankcase
    const blockL = left - wallT, blockR = right + wallT;
    ctx.fillStyle = steel(ctx, blockL, headY, blockR, crankY + caseR, 1);
    ctx.beginPath();
    ctx.rect(blockL, headY, blockR - blockL, crankY - headY);
    ctx.arc(cx, crankY, caseR + 6, 0, Math.PI * 2);
    ctx.fill();
    // Hollow: the bore and the crank's room.
    ctx.fillStyle = STAGE.hollow;
    ctx.beginPath();
    ctx.rect(left, headY - 1, boreW, crankY - headY);
    ctx.arc(cx, crankY, caseR, 0, Math.PI * 2);
    ctx.fill();
    // Oil in the sump.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, crankY, caseR, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = STAGE.oil;
    ctx.globalAlpha = 0.75;
    ctx.fillRect(cx - caseR, crankY + 1.25 * cr + 3, caseR * 2, caseR);
    ctx.restore();
    // Water jacket round the upper liner.
    const jacketH = Math.min((clearanceH + c.stroke) * scale * 0.7, crankY - headY - 10);
    ctx.fillStyle = STAGE.coolant;
    for (const x of [blockL + 3, right + 3]) {
      ctx.beginPath();
      ctx.roundRect(x, headY + 5, wallT - 6, jacketH, 2);
      ctx.fill();
    }

    // ---------------------------------------------------------------- head casting, ports carved in it
    // Runners outside the head.
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const path of [inPort, exPort]) {
      tracePath(ctx, path.slice(0, 10));
      ctx.strokeStyle = STAGE.steelLo;
      ctx.lineWidth = portW + 6;
      ctx.stroke();
    }
    ctx.fillStyle = steel(ctx, blockL, castTop, blockR, headY);
    ctx.beginPath();
    ctx.roundRect(blockL - 3, castTop, blockR - blockL + 6, headY - castTop, [5, 5, 0, 0]);
    ctx.fill();
    // Cam cover: a shell over the valve gear, open to see the cams.
    ctx.fillStyle = 'rgba(141, 152, 165, 0.09)';
    ctx.strokeStyle = STAGE.steelLo;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(blockL - 1, 5, blockR - blockL + 2, castTop - 5, [10, 10, 0, 0]);
    ctx.fill();
    ctx.stroke();
    // Head gasket.
    ctx.fillStyle = STAGE.edge;
    ctx.fillRect(blockL - 3, headY - 1, wallT + 3, 2);
    ctx.fillRect(right, headY - 1, wallT + 3, 2);
    // Coolant in the head, between the ports and the deck.
    ctx.fillStyle = STAGE.coolant;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.roundRect(cx + side * (boreW / 2 + wallT * 0.45) - wallT * 0.3, headY - 0.17 * boreW, wallT * 0.6, 0.11 * boreW, 2);
      ctx.fill();
    }
    // The ports and the throat behind each valve, cut out.
    const wave = (p: number, w: { lo: number; span: number }) => (p - w.lo) / w.span;
    const portGas = (path: Pt[], seat: Pt, rot: number, vw: number, colour: RGB, bright: number) => {
      const throat = () => {
        ctx.save();
        ctx.translate(seat.x, seat.y);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.moveTo(-vw / 2 + 1, 0.5);
        ctx.lineTo(vw / 2 - 1, 0.5);
        ctx.lineTo(portW * 0.45, -0.13 * boreW);
        ctx.lineTo(-portW * 0.45, -0.13 * boreW);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };
      tracePath(ctx, path);
      ctx.strokeStyle = STAGE.hollow;
      ctx.lineWidth = portW + 2;
      ctx.stroke();
      ctx.fillStyle = STAGE.hollow;
      throat();
      // The gas in it: brighter as the pressure wave in the runner passes.
      tracePath(ctx, path);
      ctx.strokeStyle = rgb(colour, 0.5 + 0.4 * bright);
      ctx.lineWidth = portW - 1;
      ctx.stroke();
      ctx.fillStyle = rgb(colour, 0.5 + 0.4 * bright);
      throat();
    };
    const valveW = (dia: number) => Math.min(dia * scale, (pent ? 0.36 : 0.38) * boreW);
    const exhaustRgb = heatRgb(Math.max(flow.exhaustT, 800));
    portGas(inPort, seatIn, -tilt, valveW(config.intakeValve.diameter), STAGE.fresh, wave(trace.intakePortPressure[i], flow.waveIn));
    portGas(exPort, seatEx, tilt, valveW(config.exhaustValve.diameter), exhaustRgb, wave(trace.exhaustPortPressure[i], flow.waveEx));

    // ---------------------------------------------------------------- gas in the cylinder
    const hot = Math.min(Math.max((T - 1100) / 1500, 0), 1);
    chamber();
    const body = ctx.createLinearGradient(0, headY - roofH, 0, pistonY + (bowl?.ry ?? 0));
    body.addColorStop(0, rgb(mix(heatRgb(T), [255, 255, 255], 0.12)));
    body.addColorStop(1, rgb(mix(heatRgb(T), [0, 0, 0], 0.18)));
    ctx.fillStyle = body;
    ctx.fill();
    ctx.save();
    chamber();
    ctx.clip();

    // Spark flame: from the plug, its wrinkled front sweeping the chamber.
    const flame = !diesel && xb > 0.002 && xb < 0.998;
    const reach = Math.hypot(boreW / 2, pistonY - plug.y);
    const front = flame ? Math.max(Math.cbrt(xb) * reach * 1.05, 4) : 0;
    const frontAt = (ang: number) => front * (1 + 0.07 * Math.sin(ang * 7 + theta * 0.9) + 0.04 * Math.sin(ang * 13 - theta * 1.7));
    if (flame) {
      const g = ctx.createRadialGradient(plug.x, plug.y, 0, plug.x, plug.y, front);
      g.addColorStop(0, 'rgba(255, 150, 50, 0.55)');
      g.addColorStop(0.7, 'rgba(255, 190, 80, 0.75)');
      g.addColorStop(1, 'rgba(255, 244, 200, 0.95)');
      ctx.beginPath();
      for (let k = 0; k <= 48; k++) {
        const ang = (k / 48) * Math.PI * 2;
        const r = frontAt(ang);
        if (k === 0) ctx.moveTo(plug.x + Math.cos(ang) * r, plug.y + Math.sin(ang) * r);
        else ctx.lineTo(plug.x + Math.cos(ang) * r, plug.y + Math.sin(ang) * r);
      }
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
      ctx.shadowColor = '#ffd27a';
      ctx.shadowBlur = 14;
      ctx.strokeStyle = 'rgba(255, 250, 225, 0.95)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // What the gas is made of: fresh charge and burned gas (residuals, EGR, this cycle's burn),
    // as specks the piston squeezes. Behind the flame front every one is burned.
    const specks = 110;
    for (let k = 0; k < specks; k++) {
      const x = left + 3 + hash(k * 3.1) * (boreW - 6);
      const top = roofY(x) + 2, bottom = floorY(x) - 2;
      if (bottom <= top) continue;
      const y = top + hash(k * 7.3) * (bottom - top);
      const burnt = hash(k + 0.5) < burnedGas || (flame && Math.hypot(x - plug.x, y - plug.y) < front);
      ctx.fillStyle = burnt ? rgb(mix(STAGE.burned, [255, 170, 70], hot * 0.75), 0.8) : rgb(mix(STAGE.fresh, [255, 255, 255], 0.25), 0.85);
      ctx.beginPath();
      ctx.arc(x, y, burnt ? 1.5 : 1.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Knock: the end gas, ahead of the front near the liner, lights by itself.
    if (!diesel && knock?.occurs && knock.onsetAngle !== undefined && theta >= knock.onsetAngle && theta < knock.onsetAngle + 6) {
      const f = 1 - (theta - knock.onsetAngle) / 6;
      for (const side of [-1, 1]) {
        const kx = cx + side * boreW * 0.4, ky = headY + Math.min(6, (pistonY - headY) * 0.4);
        ctx.fillStyle = `rgba(255, 255, 255, ${0.9 * f})`;
        ctx.beginPath();
        for (let k = 0; k < 10; k++) {
          const ang = (k / 10) * Math.PI * 2;
          const rr = (k % 2 ? 4 : 10) * (0.6 + 0.4 * f);
          const px = kx + Math.cos(ang) * rr, py = ky + Math.sin(ang) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        // Pressure wave ringing across the chamber.
        ctx.strokeStyle = `rgba(255, 90, 60, ${0.8 * f})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(kx, ky, 6 + (1 - f) * boreW * 0.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Diesel: sprays from the nozzle towards the bowl wall, growing from the start of
    // injection and fading a few degrees after it ends while the last fuel evaporates; they
    // light by themselves where they have mixed with hot air, then burn as they keep mixing.
    if (diesel && bowl) {
      const tip = { x: cx, y: headY + 3 };
      const targets = [-1, 1].flatMap((side) => [
        { x: cx + side * bowl.rx * 0.95, y: pistonY + bowl.ry * 0.35 },
        { x: cx + side * bowl.rx * 0.55, y: pistonY + bowl.ry * 0.85 },
      ]);
      const grow = (angle: number) => Math.min(1, Math.max(0, (angle - diesel.injectionStart) / 5));
      const injecting = theta >= diesel.injectionStart && theta <= diesel.injectionEnd;
      const fading = theta > diesel.injectionEnd && theta < diesel.injectionEnd + 4;
      if (injecting || fading) {
        const f = grow(theta);
        ctx.lineCap = 'round';
        for (const p of targets) {
          const end = { x: tip.x + (p.x - tip.x) * f, y: tip.y + (p.y - tip.y) * f };
          const g = ctx.createLinearGradient(tip.x, tip.y, end.x, end.y);
          g.addColorStop(0, rgb(STAGE.fuel, fading ? 0.35 : 0.95));
          g.addColorStop(1, rgb(STAGE.fuel, fading ? 0.1 : 0.45));
          ctx.strokeStyle = g;
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(tip.x, tip.y);
          ctx.lineTo(end.x, end.y);
          ctx.stroke();
        }
        ctx.lineCap = 'butt';
      }
      if (diesel.ignitionAngle !== undefined && theta >= diesel.ignitionAngle && xb < 0.995) {
        const f = 0.8 * grow(Math.min(theta, diesel.injectionEnd));
        const strength = theta < diesel.ignitionAngle + 4 ? 0.95 : 0.3 + 0.55 * (1 - xb);
        for (const p of targets) {
          const fx = tip.x + (p.x - tip.x) * f, fy = tip.y + (p.y - tip.y) * f;
          const r = 5 + 8 * Math.sqrt(xb);
          const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, r);
          g.addColorStop(0, `rgba(255, 246, 210, ${strength})`);
          g.addColorStop(0.5, `rgba(255, 170, 60, ${strength * 0.8})`);
          g.addColorStop(1, 'rgba(255, 110, 30, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(fx, fy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Petrol direct injection: a side injector under the intake port sprays during the intake stroke.
    const sinceDirect = theta - DIRECT_INJECTION_ANGLE;
    if (injection === 'direct' && sinceDirect >= 0 && sinceDirect < 25) {
      const f = Math.min(sinceDirect / 8, 1), fade = sinceDirect > 15 ? 1 - (sinceDirect - 15) / 10 : 1;
      ctx.strokeStyle = rgb(STAGE.fuel, 0.9 * fade);
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      for (const ang of [0.35, 0.6, 0.85]) {
        const len = f * boreW * 0.7;
        ctx.beginPath();
        ctx.moveTo(left + 3, headY + 3);
        ctx.lineTo(left + 3 + Math.cos(ang) * len, headY + 3 + Math.sin(ang) * len);
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
    ctx.restore();

    // Liner: a thin bright edge down each side of the bore.
    const linerEnd = Math.min(crankY - cr * 0.6, headY + (clearanceH + c.stroke) * scale + pistonH);
    ctx.strokeStyle = 'rgba(210, 222, 235, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left - 0.5, headY);
    ctx.lineTo(left - 0.5, linerEnd);
    ctx.moveTo(right + 0.5, headY);
    ctx.lineTo(right + 0.5, linerEnd);
    ctx.stroke();

    // ---------------------------------------------------------------- valves, springs and cams
    const stem = 0.5 * boreW;
    const camR = Math.max(5, boreW * 0.075);
    const valve = (seat: Pt, rot: number, lift: number, dia: number, peak: number, phase: number | undefined, col: string) => {
      const vw = valveW(dia);
      const drop = lift * scale;
      const top = -stem + drop; // retainer, moving with the valve
      ctx.save();
      ctx.translate(seat.x, seat.y);
      ctx.rotate(rot);
      // Spring between its seat in the head and the retainer.
      const springW = boreW * 0.055, base = -stem * 0.5;
      ctx.strokeStyle = STAGE.steel;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (let k = 0; k <= 10; k++) {
        const y = base + ((top + 4 - base) * k) / 10;
        if (k === 0) ctx.moveTo(-springW, y);
        else ctx.lineTo(k % 2 ? springW : -springW, y);
      }
      ctx.stroke();
      // Stem and head.
      ctx.fillStyle = steel(ctx, -vw / 2, 0, vw / 2, 0);
      ctx.fillRect(-1.7, top, 3.4, drop - 8 - top);
      ctx.beginPath();
      ctx.moveTo(-vw / 2, drop);
      ctx.lineTo(vw / 2, drop);
      ctx.lineTo(vw / 2, drop - 1.6);
      ctx.quadraticCurveTo(3, drop - 3.5, 1.7, drop - 10);
      ctx.lineTo(-1.7, drop - 10);
      ctx.quadraticCurveTo(-3, drop - 3.5, -vw / 2, drop - 1.6);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = STAGE.edge;
      ctx.lineWidth = 0.8;
      ctx.stroke();
      // Bucket under the cam.
      ctx.fillStyle = STAGE.steelHi;
      ctx.beginPath();
      ctx.roundRect(-springW - 2, top - 1, springW * 2 + 4, 4.5, 1.5);
      ctx.fill();
      // Cam: base circle and a lobe that points at the valve at peak lift, turning at half crank speed.
      const cy = -stem - camR - 1;
      const ang = Math.PI / 2 + (((theta - peak) / 2) * Math.PI) / 180;
      ctx.fillStyle = steel(ctx, -camR, cy - camR, camR, cy + camR, 1);
      ctx.beginPath();
      ctx.arc(0, cy, camR, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(Math.cos(ang) * camR * 0.5, cy + Math.sin(ang) * camR * 0.5, camR * 1.05, camR * 0.62, ang, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, cy, camR * 0.42, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      // Phaser moved: how far, next to the cam.
      if (phase !== undefined && phase > 0.5 && !drawingOnly) {
        ctx.fillStyle = col;
        ctx.font = '600 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${Math.round(phase)}°`, seat.x - Math.sin(rot) * cy, seat.y + Math.cos(rot) * cy - camR * 1.7 - 3);
      }
    };
    valve(seatIn, -tilt, trace.liftIntake[i], config.intakeValve.diameter, flow.peakIn, config.vvt?.intake ? (ecu?.camIntake ?? 0) : undefined, STAGE.intake);
    valve(seatEx, tilt, trace.liftExhaust[i], config.exhaustValve.diameter, flow.peakEx, config.vvt?.exhaust ? (ecu?.camExhaust ?? 0) : undefined, STAGE.exhaust);

    // Gas through the valves: streaks that move with the real flow (backwards when it reverses).
    const particles = (path: Pt[], cum: Float64Array, q: number, qMax: number, tot: number, outward: boolean, colFwd: RGB, colBack: RGB) => {
      const share = qMax > 0 ? Math.abs(q) / qMax : 0;
      if (share < 0.03) return;
      const n = 14;
      const phase = tot > 0 ? (cum[i] / tot) * 3 : 0;
      ctx.strokeStyle = rgb(q >= 0 ? colFwd : colBack, Math.min(1, 0.4 + share));
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      for (let k = 0; k < n; k++) {
        let f = (k / n + phase) % 1;
        if (f < 0) f += 1;
        // The intake path ends past the seat, the exhaust one starts there: fan out in the cylinder.
        const inside = outward ? 1 - f / 0.25 : (f - 0.75) / 0.25;
        const spread = inside > 0 ? (hash(k * 5.7) - 0.5) * boreW * 0.4 * inside : 0;
        const p = along(path, f), p2 = along(path, f + (0.012 + 0.03 * share) * Math.sign(q || 1));
        if (Math.max(p.y, p2.y) > pistonY - 2) continue;
        ctx.beginPath();
        ctx.moveTo(p.x + spread, p.y);
        ctx.lineTo(p2.x + spread, p2.y);
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    };
    const cylinderRgb = mix(heatRgb(Math.max(T, 1300)), [255, 255, 255], 0.45);
    particles(inPath, flow.cumIn, trace.flowIntake[i], flow.maxIn, flow.totIn, false, mix(STAGE.fresh, [255, 255, 255], 0.4), mix(STAGE.fresh, STAGE.burned, burnedGas));
    particles(exPath, flow.cumEx, trace.flowExhaust[i], flow.maxEx, flow.totEx, true, cylinderRgb, mix(STAGE.burned, [255, 255, 255], 0.3));

    // ---------------------------------------------------------------- fuel and ignition
    if (injection === 'port') {
      // Port injector: a spray into the port, carried in with the air; from the air box, at its far end.
      const tip = along(inPort, config.fuel.airShare === undefined ? 0.6 : 0.08);
      ctx.fillStyle = STAGE.steelHi;
      ctx.beginPath();
      ctx.roundRect(tip.x - 3, tip.y - portW / 2 - 12, 6, 12, 1.5);
      ctx.fill();
      if (trace.flowIntake[i] > 0.03 * flow.maxIn) {
        ctx.fillStyle = rgb(STAGE.fuel, 0.9);
        for (let k = 0; k < 9; k++) {
          const f = hash(k * 2.3 + theta * 0.01);
          ctx.beginPath();
          ctx.arc(tip.x + (f - 0.2) * portW * 2, tip.y - portW * 0.35 + hash(k * 4.1) * portW * 0.7, 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    if (injection === 'direct') {
      ctx.fillStyle = STAGE.steelHi;
      ctx.beginPath();
      ctx.moveTo(blockL - 2, headY - 10);
      ctx.lineTo(left + 4, headY + 1);
      ctx.lineTo(left + 1, headY + 5);
      ctx.lineTo(blockL - 2, headY - 3);
      ctx.closePath();
      ctx.fill();
    }
    if (diesel) {
      // Injector: body through the head and a nozzle tip poking into the chamber.
      ctx.fillStyle = steel(ctx, cx - 5, 0, cx + 5, 0);
      ctx.beginPath();
      ctx.roundRect(cx - 4.5, castTop - 0.2 * boreW, 9, headY - 4 - (castTop - 0.2 * boreW), 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - 4, headY - 4);
      ctx.lineTo(cx + 4, headY - 4);
      ctx.lineTo(cx + 1.5, headY + 3);
      ctx.lineTo(cx - 1.5, headY + 3);
      ctx.closePath();
      ctx.fill();
    } else {
      // Spark plug: insulator, hex, threaded body and electrode.
      const top = castTop - 0.2 * boreW, mid = castTop + 0.06 * boreW;
      ctx.fillStyle = '#f3f1ea';
      ctx.beginPath();
      ctx.roundRect(cx - 3, top, 6, mid - top, 2);
      ctx.fill();
      ctx.fillStyle = STAGE.steelHi;
      ctx.fillRect(cx - 5.5, mid, 11, 5);
      ctx.fillStyle = STAGE.steelLo;
      ctx.fillRect(cx - 4, mid + 5, 8, plug.y - 3 - (mid + 5));
      ctx.strokeStyle = STAGE.edge;
      ctx.lineWidth = 0.8;
      for (let y = mid + 8; y < plug.y - 4; y += 3) {
        ctx.beginPath();
        ctx.moveTo(cx - 4, y);
        ctx.lineTo(cx + 4, y + 1.2);
        ctx.stroke();
      }
      ctx.fillStyle = STAGE.steelHi;
      ctx.fillRect(cx - 1, plug.y - 3, 2, 5);
    }
    const sparking = !diesel && theta >= sparkAngle && theta < sparkAngle + 5;
    if (sparking) {
      ctx.strokeStyle = '#ffffff';
      ctx.shadowColor = '#9fd0ff';
      ctx.shadowBlur = 10;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let k = 0; k < 7; k++) {
        const ang = (k / 7) * Math.PI * 2 + theta;
        ctx.moveTo(plug.x, plug.y + 2);
        ctx.lineTo(plug.x + Math.cos(ang) * 10, plug.y + 2 + Math.sin(ang) * 10);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // ---------------------------------------------------------------- piston
    ctx.fillStyle = steel(ctx, left, pistonY, right, pistonY + pistonH);
    ctx.beginPath();
    ctx.moveTo(left + 1, pistonY);
    if (bowl) {
      ctx.lineTo(cx - bowl.rx, pistonY);
      ctx.ellipse(cx, pistonY, bowl.rx, bowl.ry, 0, Math.PI, 0, true);
    }
    ctx.lineTo(right - 1, pistonY);
    ctx.lineTo(right - 1, pistonY + pistonH);
    // Skirt cut away under the pin.
    ctx.lineTo(cx + boreW * 0.3, pistonY + pistonH);
    ctx.quadraticCurveTo(cx + boreW * 0.26, pistonY + pistonH * 0.68, cx, pistonY + pistonH * 0.68);
    ctx.quadraticCurveTo(cx - boreW * 0.26, pistonY + pistonH * 0.68, cx - boreW * 0.3, pistonY + pistonH);
    ctx.lineTo(left + 1, pistonY + pistonH);
    ctx.closePath();
    ctx.fill();
    // Rings.
    for (let k = 0; k < 3; k++) {
      const y = pistonY + (bowl ? bowl.ry * 0.35 : 0) + (k + 1) * Math.max(4, boreW * 0.05);
      ctx.fillStyle = STAGE.edge;
      ctx.fillRect(left + 0.5, y, boreW - 1, 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(left + 0.5, y + 2, boreW - 1, 0.8);
    }

    // ---------------------------------------------------------------- crank and rod
    // Counterweight opposite the crankpin, then the web.
    ctx.fillStyle = steel(ctx, cx - caseR, crankY - caseR, cx + caseR, crankY + caseR, 1);
    ctx.beginPath();
    ctx.moveTo(cx, crankY);
    ctx.arc(cx, crankY, cr * 1.25, th + Math.PI / 2 - 1.05, th + Math.PI / 2 + 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = STAGE.steelLo;
    ctx.lineWidth = Math.max(10, cr * 0.62);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, crankY);
    ctx.lineTo(pinX, pinY);
    ctx.stroke();
    ctx.lineCap = 'butt';
    // Rod: I-beam tapering from the big end to the small end.
    const rodW = Math.max(7, boreW * 0.11);
    const ang = Math.atan2(pinY - wristY, pinX - cx);
    const nx = -Math.sin(ang), ny = Math.cos(ang);
    ctx.fillStyle = steel(ctx, cx - rodW, wristY, cx + rodW, pinY);
    ctx.beginPath();
    ctx.moveTo(cx + nx * rodW * 0.42, wristY + ny * rodW * 0.42);
    ctx.lineTo(pinX + nx * rodW * 0.68, pinY + ny * rodW * 0.68);
    ctx.lineTo(pinX - nx * rodW * 0.68, pinY - ny * rodW * 0.68);
    ctx.lineTo(cx - nx * rodW * 0.42, wristY - ny * rodW * 0.42);
    ctx.closePath();
    ctx.fill();
    // The beam's web: a darker groove down its middle.
    ctx.strokeStyle = 'rgba(20, 26, 34, 0.35)';
    ctx.lineWidth = rodW * 0.3;
    ctx.beginPath();
    ctx.moveTo(cx + (pinX - cx) * 0.14, wristY + (pinY - wristY) * 0.14);
    ctx.lineTo(cx + (pinX - cx) * 0.8, wristY + (pinY - wristY) * 0.8);
    ctx.stroke();
    ctx.fillStyle = STAGE.steelHi;
    ctx.beginPath();
    ctx.arc(pinX, pinY, rodW * 1.0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, wristY, rodW * 0.66, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = STAGE.steelDark;
    for (const [x, y, r] of [[cx, wristY, rodW * 0.34], [pinX, pinY, rodW * 0.52], [cx, crankY, Math.max(5, cr * 0.3)]] as const) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = STAGE.steelHi;
    ctx.beginPath();
    ctx.arc(cx, crankY, 1.8, 0, Math.PI * 2);
    ctx.fill();

    // ---------------------------------------------------------------- forces
    if (showForces) {
      const arrow = (x0: number, y0: number, x1: number, y1: number, colour: string) => {
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (len < 3) return;
        const ux = (x1 - x0) / len, uy = (y1 - y0) / len, head = Math.min(7, len * 0.6);
        for (const [stroke, w] of [['rgba(8, 11, 15, 0.85)', 6], [colour, 3]] as const) {
          ctx.strokeStyle = stroke;
          ctx.fillStyle = stroke;
          ctx.lineWidth = w;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1 - ux * head, y1 - uy * head);
          ctx.stroke();
          const grow = w > 3 ? 1.5 : 0;
          ctx.beginPath();
          ctx.moveTo(x1 + ux * grow, y1 + uy * grow);
          ctx.lineTo(x1 - ux * head - uy * (head * 0.7 + grow), y1 - uy * head + ux * (head * 0.7 + grow));
          ctx.lineTo(x1 - ux * head + uy * (head * 0.7 + grow), y1 - uy * head - ux * (head * 0.7 + grow));
          ctx.closePath();
          ctx.fill();
        }
        ctx.lineCap = 'butt';
      };
      // Along the bore: down when the gas wins, up when the piston's own inertia or the vacuum does.
      const fa = forces.along[i] / forces.alongMax;
      const ax = cx - boreW * 0.32, aLen = fa * boreW * 0.42;
      const a0 = pistonY + pistonH * 0.5 - aLen / 2;
      arrow(ax, a0, ax, a0 + aLen, FORCE.along);
      // Against the liner, on the side away from the crankpin when the piston pushes down.
      const fs = forces.side[i] / forces.sideMax;
      const dir = -Math.sign(fs || 1) * 1, sy = pistonY + pistonH * 0.5;
      const sLen = Math.abs(fs) * boreW * 0.26;
      arrow(cx + dir * (boreW / 2 - 3 - sLen), sy, cx + dir * (boreW / 2 - 3), sy, FORCE.side);
      // Torque on the crank, where it is made: at the crankpin, along the way the pin travels when
      // this cylinder is driving the crank, against it when the crank is dragging the piston.
      const ft = forces.torque[i] / forces.torqueMax;
      if (Math.abs(ft) > 0.02) {
        const way = Math.sign(ft), reach = rodW + 3, len = Math.abs(ft) * boreW * 0.38 + 6;
        const tx = Math.cos(th) * way, ty = Math.sin(th) * way;
        arrow(pinX + tx * reach, pinY + ty * reach, pinX + tx * (reach + len), pinY + ty * (reach + len), ft > 0 ? FORCE.drive : FORCE.brake);
      }
    }

    // ---------------------------------------------------------------- light
    // The burning gas lights the head, the liner and the piston; the spark flashes.
    const mid = { x: cx, y: (headY - roofH + pistonY) / 2 };
    glow(ctx, mid.x, mid.y, boreW * 1.5, mix([255, 130, 40], [255, 220, 150], hot), 0.42 * hot);
    if (sparking) glow(ctx, plug.x, plug.y, boreW * 0.9, [190, 220, 255], 0.6);
    // Hot gas rushing out warms the exhaust port.
    const blow = flow.maxEx > 0 ? Math.max(trace.flowExhaust[i], 0) / flow.maxEx : 0;
    glow(ctx, seatEx.x + 0.2 * boreW, portY, boreW * 0.7, exhaustRgb, 0.3 * blow);
  }, [config, trace, index, sparkAngle, diesel, knock, ecu, flow, injection, forces, showForces, expanded, size, drawingOnly]);

  const i = Math.min(index, last);
  const theta = trace.theta[i];
  const stroke = t(`strokes.${strokeOf(theta)}`);
  const drawing = <canvas ref={ref} className="stage" role="img" aria-label={t('anim.canvas', { stroke: t(`strokes.${strokeOf(theta)}`), angle: deg(theta) })} />;
  if (drawingOnly) return <div className="engine-view">{drawing}</div>;
  return (
    <div className="engine-view">
      {drawing}
      <div className="engine-readout">
        <span className="stroke-name">{n > 1 ? `${t('anim.cylinderShort', { n: shown + 1 })} · ${stroke}` : stroke}</span>
        <span>{deg(theta)}</span>
        <span>{num(trace.pressure[i] / 1e5, 1)} bar</span>
        <span>{tempBoth(trace.temperature[i])}</span>
      </div>
      <div className="temp-scale" aria-hidden>
        <span>{t('anim.gasCold')}</span>
        <span className="temp-bar" style={{ background: scaleGradient }} />
        <span>{t('anim.gasHot')}</span>
      </div>
      <div className="anim-legend" aria-hidden>
        <span><i style={{ background: rgb(STAGE.fresh) }} />{t('anim.fresh')}</span>
        <span><i style={{ background: rgb(STAGE.burned) }} />{t('anim.burnedGas', { pct: num(trace.burnedGas[i] * 100, 0) })}</span>
        {!diesel && knock?.occurs && <span className={knockEdge ? 'knock edge' : 'knock'}>{t(knockEdge ? 'anim.knockEdge' : 'anim.knock', { angle: deg(knock.onsetAngle ?? 0) })}</span>}
      </div>
      <div className={`force-readout${showForces ? ' on' : ''}`}>
        <button className={showForces ? 'active' : ''} aria-pressed={showForces} onClick={() => setForcesChoice((c) => (expanded ? { ...c, large: !c.large } : { ...c, small: !c.small }))}>{t('anim.forces')}</button>
        {showForces && (
          <>
            <span><i style={{ background: FORCE.along }} />{t(forces.along[i] >= 0 ? 'anim.forcePush' : 'anim.forcePull')} <b>{num(Math.abs(forces.along[i]) / 1000, 1)} kN</b></span>
            <span className="force-parts">{t('anim.forceParts', { gas: num(forces.gas[i] / 1000, 1), inertia: num(forces.inertia[i] / 1000, 1) })}</span>
            <span><i style={{ background: FORCE.side }} />{t('anim.forceSide')} <b>{num(Math.abs(forces.side[i]) / 1000, 1)} kN</b></span>
            <span><i style={{ background: forces.torque[i] >= 0 ? FORCE.drive : FORCE.brake }} />{t(forces.torque[i] >= 0 ? 'anim.forceDrive' : 'anim.forceBrake')} <b>{num(Math.abs(forces.torque[i]), 0)} N·m</b></span>
          </>
        )}
      </div>
      {n > 1 && (blockSlot && wide ? createPortal(<BlockView config={config} trace={trace} theta={crankTheta} selected={shown} onSelect={setPicked} onPickAngle={onPickAngle} redraw={size + (expanded ? 0.5 : 0)} />, blockSlot) : <BlockView config={config} trace={trace} theta={crankTheta} selected={shown} onSelect={setPicked} onPickAngle={onPickAngle} redraw={size + (expanded ? 0.5 : 0)} />)}
    </div>
  );
}
