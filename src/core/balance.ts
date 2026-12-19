/**
 * Engine balance: the free forces and moments the moving parts put on the block, and how
 * unevenly the crank turns.
 *
 * Shaking. Each piston (with its pin, rings and the small end of the rod) is accelerated along
 * its cylinder axis, x'' ≈ r ω² (cos φ + λ cos 2φ), λ = r / l, φ the crank angle from its TDC:
 * a first-order part at crank speed and a second-order one at twice it. The rotating parts
 * (crank pin, big end) are taken as fully counterweighted. Summed over the cylinders, in the
 * plane square to the crank, each order is two vectors turning opposite ways: the one turning
 * with the crank (at crank speed) can be cancelled by crank counterweights; the one turning
 * against it, and all of the second order, need balance shafts (one turning backwards at crank
 * speed, or a Lanchester pair at twice crank speed). The same for the moments of those forces
 * about the middle of the engine (rocking couples), from where each cylinder sits along it.
 *
 * Irregularity. The torque each cylinder puts on the crank is its gas pressure on the piston
 * times the lever, (p − p_crankcase) dV/dθ, plus the inertia torque of its reciprocating mass,
 * −m x'' dx/dθ. With every cylinder doing what cylinder 1 did a firing offset later, the
 * swing of the energy above the mean over a cycle, ΔE, sets the speed swing:
 * δ = (ω_max − ω_min) / ω = ΔE / (J ω²), J the inertia turning with the crank.
 */
import { EngineConfig } from './config';
import { FUELS } from './thermo/fuels';
import { bankAngle, cylinderBanks, firingOffsets, hasBanks } from './layout';

/**
 * Reciprocating mass per cylinder, kg: piston, pin, rings and a third of the rod. About 0.5 kg
 * at 86 × 86 mm in a road petrol engine, scaled as bore^2.5 · stroke^0.5: a short-stroke piston
 * is a short one, with a short rod (about 0.45 kg for a 98 × 40 mm F1 V8). Diesel pistons
 * (thick crowns, the bowl, a bigger pin) are about 1.6 times heavier.
 */
export const RECIPROCATING_DENSITY = 790;
export const DIESEL_PISTON_FACTOR = 1.6;
/** Cylinder spacing along the crank, times the bore. */
export const BORE_PITCH = 1.25;
/** How far bank B sits along the crank from bank A, times the bore: two rods side by side on a V's pin. */
export const V_BANK_STAGGER = 0.3;

export function reciprocatingMass(e: EngineConfig): number {
  const diesel = !!FUELS[e.fuel.id]?.compressionIgnition;
  return RECIPROCATING_DENSITY * e.cylinders.bore ** 2.5 * Math.sqrt(e.cylinders.stroke) * (diesel ? DIESEL_PISTON_FACTOR : 1);
}

/** Where each cylinder is: its axis angle from vertical (rad), its TDC crank angle (deg, 0-360) and its place along the crank (m). */
export interface CylinderPlace {
  axis: number;
  tdc: number;
  z: number;
}

export function cylinderPlaces(e: EngineConfig): CylinderPlace[] {
  const n = e.cylinders.count;
  const B = e.cylinders.bore;
  const pitch = BORE_PITCH * B;
  const offsets = firingOffsets(e);
  const banks = cylinderBanks(e);
  const banked = hasBanks(e);
  const alpha = (bankAngle(e) * Math.PI) / 180;
  const boxer = e.cylinders.layout?.kind === 'boxer';
  const perBank = banked ? n / 2 : n;
  const stagger = boxer ? pitch / 2 : V_BANK_STAGGER * B;
  return offsets.map((o, i) => {
    const k = banked ? i % perBank : i;
    const b = banks[i];
    return {
      axis: banked ? (b === 0 ? -alpha / 2 : alpha / 2) : 0,
      tdc: o % 360,
      z: (k - (perBank - 1) / 2) * pitch + (banked ? (b === 0 ? -stagger / 2 : stagger / 2) : 0),
    };
  });
}

/** One order: the vector turning with the crank and the one turning against it (amplitudes). */
export interface OrderAmplitude {
  withCrank: number;
  againstCrank: number;
}
export interface BalanceResult {
  /** Reciprocating mass per cylinder used, kg. */
  mass: number;
  /** Free forces, N, at the given speed. */
  force: [OrderAmplitude, OrderAmplitude];
  /** Free moments, N·m. */
  moment: [OrderAmplitude, OrderAmplitude];
  /** First-order force and moment turning with the crank (what counterweights cancel), complex x + i y. */
  withCrank1: { force: [number, number]; moment: [number, number] };
}

const SAMPLES = 360;

/**
 * Free forces and moments at `rpm`, first and second order, split into the parts turning with
 * and against the crank.
 */
export function shakingForces(e: EngineConfig, rpm: number, mass = reciprocatingMass(e)): BalanceResult {
  const r = e.cylinders.stroke / 2;
  const lambda = r / e.cylinders.rodLength;
  const w = (rpm * 2 * Math.PI) / 60;
  const places = cylinderPlaces(e);
  const amp = mass * r * w * w;
  const order = (k: 1 | 2) => {
    // Complex plane square to the crank: x sideways, y up; a unit vector at angle a from
    // vertical is (sin a, cos a). The crank pin turns as e^{-iθ} there.
    let fPr = 0, fPi = 0, fQr = 0, fQi = 0, mPr = 0, mPi = 0, mQr = 0, mQi = 0;
    for (let s = 0; s < SAMPLES; s++) {
      const th = (s / SAMPLES) * 2 * Math.PI;
      let fx = 0, fy = 0, mx = 0, my = 0;
      for (const c of places) {
        const phi = th - (c.tdc * Math.PI) / 180;
        const a = amp * (k === 1 ? Math.cos(phi) : lambda * Math.cos(2 * phi));
        const ux = Math.sin(c.axis), uy = Math.cos(c.axis);
        fx += a * ux;
        fy += a * uy;
        // Moment about the engine's middle: the lever is along the crank (z).
        mx += c.z * a * ux;
        my += c.z * a * uy;
      }
      const cr = Math.cos(k * th), ci = Math.sin(k * th);
      // P: coefficient of e^{+ikθ} (against the crank), Q: of e^{-ikθ} (with it).
      fPr += fx * cr + fy * ci; fPi += fy * cr - fx * ci;
      fQr += fx * cr - fy * ci; fQi += fy * cr + fx * ci;
      mPr += mx * cr + my * ci; mPi += my * cr - mx * ci;
      mQr += mx * cr - my * ci; mQi += my * cr + mx * ci;
    }
    const n = SAMPLES;
    const h = (a: number, b: number) => Math.hypot(a, b) / n;
    return {
      force: { withCrank: h(fQr, fQi), againstCrank: h(fPr, fPi) },
      moment: { withCrank: h(mQr, mQi), againstCrank: h(mPr, mPi) },
      // The first-order vectors turning with the crank, as complex coefficients (x + i y).
      forceWith: [fQr / n, fQi / n] as [number, number],
      momentWith: [mQr / n, mQi / n] as [number, number],
    };
  };
  const o1 = order(1), o2 = order(2);
  return { mass, force: [o1.force, o2.force], moment: [o1.moment, o2.moment], withCrank1: { force: o1.forceWith, moment: o1.momentWith } };
}

/** What the two engine mounts feel over one turn, N, up-down and side to side. */
export interface MountLoads {
  /** Crank angle, deg, 0-360 (cylinder 1 at TDC at 0). */
  theta: number[];
  /** Mount at cylinder 1's end and at the far end. */
  upFront: number[];
  upBack: number[];
  sideFront: number[];
  sideBack: number[];
  /** Distance between the two mounts, m (the length of a bank). */
  span: number;
}

/**
 * The free forces and moments over one turn as the loads on two mounts, one at each end of
 * the block: a free force pushes both the same way, a free moment one up and the other down
 * (end-to-end rocking). The crank counterweights take the first-order part turning with the
 * crank (as engines are built); what is left is what the engine shakes its mounts with.
 */
export function mountLoads(e: EngineConfig, rpm: number, mass = reciprocatingMass(e), counterweighted = true): MountLoads {
  const r = e.cylinders.stroke / 2;
  const lambda = r / e.cylinders.rodLength;
  const w = (rpm * 2 * Math.PI) / 60;
  const amp = mass * r * w * w;
  const places = cylinderPlaces(e);
  const perBank = hasBanks(e) ? e.cylinders.count / 2 : e.cylinders.count;
  const span = perBank * BORE_PITCH * e.cylinders.bore;
  const cw = counterweighted ? shakingForces(e, rpm, mass).withCrank1 : undefined;
  const out: MountLoads = { theta: [], upFront: [], upBack: [], sideFront: [], sideBack: [], span };
  for (let deg = 0; deg <= 360; deg += 2) {
    const th = (deg * Math.PI) / 180;
    let fx = 0, fy = 0, mx = 0, my = 0;
    for (const c of places) {
      const phi = th - (c.tdc * Math.PI) / 180;
      const a = amp * (Math.cos(phi) + lambda * Math.cos(2 * phi));
      const ux = Math.sin(c.axis), uy = Math.cos(c.axis);
      fx += a * ux;
      fy += a * uy;
      mx += c.z * a * ux;
      my += c.z * a * uy;
    }
    if (cw) {
      // Take away Q e^{-iθ}: the counterweights' share.
      const cr = Math.cos(th), si = Math.sin(th);
      fx -= cw.force[0] * cr + cw.force[1] * si;
      fy -= cw.force[1] * cr - cw.force[0] * si;
      mx -= cw.moment[0] * cr + cw.moment[1] * si;
      my -= cw.moment[1] * cr - cw.moment[0] * si;
    }
    // Two mounts at ∓span/2 (cylinder 1's end at −): F1 + F2 = F, (F2 − F1) span/2 = M.
    out.theta.push(deg);
    out.upFront.push(fy / 2 - my / span);
    out.upBack.push(fy / 2 + my / span);
    out.sideFront.push(fx / 2 - mx / span);
    out.sideBack.push(fx / 2 + mx / span);
  }
  return out;
}

/** Piston position from TDC, m, and its first two derivatives in crank angle (rad). */
export function piston(phi: number, r: number, l: number) {
  const s = Math.sin(phi), c = Math.cos(phi);
  const root = Math.sqrt(l * l - r * r * s * s);
  const x = r + l - (r * c + root);
  const dx = r * s + (r * r * s * c) / root;
  const ddx = r * c + (r * r * (c * c - s * s)) / root + (r ** 4 * s * s * c * c) / root ** 3;
  return { x, dx, ddx };
}

export interface Irregularity {
  /** Crank angle, deg, 0-720. */
  theta: number[];
  /** Torque on the crank from the gas, from the reciprocating masses and both, N·m. */
  gas: number[];
  inertia: number[];
  total: number[];
  mean: number;
  /** Energy swing above the mean over the cycle, J. */
  energy: number;
  /** (ω_max − ω_min) / ω. */
  delta: number;
}

/**
 * Crank torque over a cycle and the speed swing it gives, from cylinder 1's pressure over the
 * cycle (theta in deg, pressure in Pa, as the simulator's trace) shifted to each cylinder.
 * `inertia` is what turns with the crank, kg·m² (flywheel, crank, clutch).
 */
export function torqueIrregularity(e: EngineConfig, trace: { theta: number[]; pressure: number[] }, rpm: number, inertia: number, mass = reciprocatingMass(e), crankcase = e.ambient.pressure): Irregularity {
  const r = e.cylinders.stroke / 2, l = e.cylinders.rodLength;
  const area = (Math.PI / 4) * e.cylinders.bore ** 2;
  const w = (rpm * 2 * Math.PI) / 60;
  const offsets = firingOffsets(e);
  const N = 720;
  // Cylinder 1's pressure on a 1° grid (the trace is in local crank angle, firing TDC at 0 or 360).
  const th = trace.theta.map((t) => ((t % 720) + 720) % 720);
  const order = th.map((_, i) => i).sort((a, b) => th[a] - th[b]);
  const ts = order.map((i) => th[i]), ps = order.map((i) => trace.pressure[i]);
  const pAt = (deg: number) => {
    const x = ((deg % 720) + 720) % 720;
    let j = ts.findIndex((t) => t > x);
    if (j < 0) j = ts.length;
    const a = (j - 1 + ts.length) % ts.length, b = j % ts.length;
    const ta = ts[a], tb = ts[b] + (b <= a ? 720 : 0);
    const xx = x < ta ? x + 720 : x;
    const f = tb > ta ? (xx - ta) / (tb - ta) : 0;
    return ps[a] + f * (ps[b] - ps[a]);
  };
  const theta: number[] = [], gas: number[] = [], inert: number[] = [], total: number[] = [];
  for (let s = 0; s < N; s++) {
    let g = 0, m = 0;
    for (const o of offsets) {
      const local = s - o;
      const k = piston((local * Math.PI) / 180, r, l);
      g += (pAt(local) - crankcase) * area * k.dx;
      m -= mass * w * w * k.ddx * k.dx;
    }
    theta.push(s);
    gas.push(g);
    inert.push(m);
    total.push(g + m);
  }
  const mean = total.reduce((a, b) => a + b, 0) / N;
  let E = 0, lo = 0, hi = 0;
  const step = Math.PI / 180;
  for (const T of total) {
    E += (T - mean) * step;
    lo = Math.min(lo, E);
    hi = Math.max(hi, E);
  }
  const energy = hi - lo;
  return { theta, gas, inertia: inert, total, mean, energy, delta: energy / (inertia * w * w) };
}

/** One group of cylinders that move in step (same crank phase and axis): their shaking over a turn. */
export interface InertiaGroup {
  /** Cylinder numbers, 1-based. */
  cylinders: number[];
  /** First-order force of the group along the chosen direction, in m·r·ω². */
  force: number[];
  /** Its moment about the middle of the engine, in m·r·ω² times the cylinder spacing. */
  moment: number[];
}
export interface InertiaContributions {
  theta: number[];
  lambda: number;
  /** First-order force and moment, group by group. */
  groups: InertiaGroup[];
  /** Second order, all cylinders together. */
  second: number[];
  secondMoment: number[];
  /** Everything together (before counterweights). */
  total: number[];
  totalMoment: number[];
}

/**
 * The inertia forces cylinder group by cylinder group over one turn, as a textbook draws them
 * (m·r·ω² units, before counterweights): the first-order part of each group of cylinders that
 * move in step, the second order of all of them, and the sum. With a moment beside each force,
 * from where the group sits along the crank: an inline three's first-order forces add to
 * nothing, their moments do not.
 */
export function inertiaContributions(e: EngineConfig, direction: 'up' | 'side' = 'up'): InertiaContributions {
  const r = e.cylinders.stroke / 2;
  const lambda = r / e.cylinders.rodLength;
  const places = cylinderPlaces(e);
  const pitch = BORE_PITCH * e.cylinders.bore;
  const comp = (axis: number) => (direction === 'up' ? Math.cos(axis) : Math.sin(axis));
  const groups: { cyls: number[]; tdc: number; axis: number }[] = [];
  places.forEach((p, i) => {
    const g = groups.find((q) => Math.abs(q.tdc - p.tdc) < 1e-6 && Math.abs(q.axis - p.axis) < 1e-9);
    if (g) g.cyls.push(i + 1);
    else groups.push({ cyls: [i + 1], tdc: p.tdc, axis: p.axis });
  });
  const theta: number[] = [];
  for (let d = 0; d <= 360; d += 5) theta.push(d);
  const rad = (d: number) => (d * Math.PI) / 180;
  const out: InertiaContributions = {
    theta, lambda,
    groups: groups.map((g) => ({
      cylinders: g.cyls,
      force: theta.map((d) => g.cyls.length * comp(g.axis) * Math.cos(rad(d - g.tdc))),
      moment: theta.map((d) => g.cyls.reduce((s, c) => s + places[c - 1].z / pitch, 0) * comp(g.axis) * Math.cos(rad(d - g.tdc))),
    })),
    second: theta.map((d) => places.reduce((s, p) => s + lambda * comp(p.axis) * Math.cos(2 * rad(d - p.tdc)), 0)),
    secondMoment: theta.map((d) => places.reduce((s, p) => s + (p.z / pitch) * lambda * comp(p.axis) * Math.cos(2 * rad(d - p.tdc)), 0)),
    total: [],
    totalMoment: [],
  };
  out.total = theta.map((_, k) => out.groups.reduce((s, g) => s + g.force[k], 0) + out.second[k]);
  out.totalMoment = theta.map((_, k) => out.groups.reduce((s, g) => s + g.moment[k], 0) + out.secondMoment[k]);
  // Rounding leaves 1e-16 where things cancel: zero it, so a chart does not blow it up.
  const clean = (a: number[]) => a.map((v) => (Math.abs(v) < 1e-9 ? 0 : v));
  for (const g of out.groups) {
    g.force = clean(g.force);
    g.moment = clean(g.moment);
  }
  out.second = clean(out.second);
  out.secondMoment = clean(out.secondMoment);
  out.total = clean(out.total);
  out.totalMoment = clean(out.totalMoment);
  return out;
}
