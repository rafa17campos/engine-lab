import { describe, expect, it } from 'vitest';
import { cloneConfig, setCylinderCount } from '../src/core/config';
import { REFERENCE_ENGINES } from '../src/core/engines/presets';
import { BORE_PITCH, inertiaContributions, mountLoads, shakingForces, torqueIrregularity } from '../src/core/balance';
import { Layout, setLayout } from '../src/core/layout';
import { simulate } from '../src/core/simulator';

const engine = (n: number, layout?: Layout) => {
  const e = cloneConfig(REFERENCE_ENGINES.inline4_2l);
  setCylinderCount(e, n);
  setLayout(e, layout);
  return e;
};

// The textbook results, in units of one cylinder's m r ω² (forces) and that times the bore pitch (moments).
describe('engine balance', () => {
  const rpm = 6000;
  const e1 = engine(1);
  const r = e1.cylinders.stroke / 2, lambda = r / e1.cylinders.rodLength, w = (rpm * Math.PI) / 30;
  const u = shakingForces(e1, rpm).mass * r * w * w;
  const pitch = BORE_PITCH * e1.cylinders.bore;
  const total = (o: { withCrank: number; againstCrank: number }) => o.withCrank + o.againstCrank;
  const at = (n: number, layout?: Layout) => shakingForces(engine(n, layout), rpm);

  it('splits a single cylinder evenly between the two turning vectors', () => {
    const b = at(1);
    expect(b.force[0].withCrank / u).toBeCloseTo(0.5, 6);
    expect(b.force[0].againstCrank / u).toBeCloseTo(0.5, 6);
    expect(total(b.force[1]) / (u * lambda)).toBeCloseTo(1, 6);
  });

  it('leaves an inline four its second-order force and an inline six nothing', () => {
    expect(total(at(4).force[1]) / (u * lambda)).toBeCloseTo(4, 6);
    expect(total(at(4).force[0]) / u).toBeCloseTo(0, 6);
    const six = at(6);
    for (const k of [0, 1]) expect(total(six.force[k]) + total(six.moment[k]) / pitch).toBeLessThan(1e-6 * u);
  });

  it('gives an inline three its rocking couple, √3 in both orders', () => {
    expect(total(at(3).moment[0]) / (u * pitch)).toBeCloseTo(Math.sqrt(3), 6);
    expect(total(at(3).moment[1]) / (u * lambda * pitch)).toBeCloseTo(Math.sqrt(3), 6);
  });

  it('balances a 90° V-twin first order with counterweights and leaves √2 λ of second order', () => {
    const b = at(2, { kind: 'v', bankAngle: 90, crank: 'shared' });
    expect(b.force[0].withCrank / u).toBeCloseTo(1, 6);
    expect(b.force[0].againstCrank / u).toBeCloseTo(0, 6);
    expect(total(b.force[1]) / (u * lambda)).toBeCloseTo(Math.SQRT2, 6);
  });

  it('gives a cross-plane V8 a first-order couple counterweights cancel, a flat-plane one a second-order force', () => {
    const cross = at(8, { kind: 'v', bankAngle: 90, crank: 'cross' });
    expect(cross.moment[0].againstCrank / (u * pitch)).toBeCloseTo(0, 6);
    expect(cross.moment[0].withCrank / (u * pitch)).toBeCloseTo(Math.sqrt(10), 1);
    expect(total(cross.force[1])).toBeLessThan(1e-6 * u);
    const flat = at(8, { kind: 'v', bankAngle: 90, crank: 'shared' });
    expect(total(flat.force[1]) / (u * lambda)).toBeCloseTo(4 * Math.SQRT2, 6);
    expect(total(flat.moment[0])).toBeLessThan(1e-6 * u * pitch);
  });

  it('balances a 60° V12 completely', () => {
    const b = at(12, { kind: 'v', bankAngle: 60, crank: 'shared' });
    for (const k of [0, 1]) expect(total(b.force[k]) + total(b.moment[k]) / pitch).toBeLessThan(1e-6 * u);
  });

  it('swings the crank speed less with more cylinders and more inertia', () => {
    const swing = (n: number, J: number) => {
      const e = engine(n);
      e.operating.rpm = 3000;
      e.operating.throttle = 1;
      const res = simulate(e, { trace: true });
      return torqueIrregularity(e, res.trace!, 3000, J).delta;
    };
    const one = swing(1, 0.15), four = swing(4, 0.15);
    expect(four).toBeLessThan(one);
    expect(swing(4, 0.3)).toBeCloseTo(four / 2, 6);
  });
});

describe('engine mounts', () => {
  const at = (n: number) => {
    const e = cloneConfig(REFERENCE_ENGINES.inline4_2l);
    setCylinderCount(e, n);
    return mountLoads(e, 6000);
  };
  it('pushes both mounts together on an inline four and one against the other on an inline three', () => {
    const four = at(4), three = at(3);
    four.upFront.forEach((v, k) => expect(v).toBeCloseTo(four.upBack[k], 6));
    three.upFront.forEach((v, k) => expect(v).toBeCloseTo(-three.upBack[k], 6));
    expect(Math.max(...three.upFront.map(Math.abs))).toBeGreaterThan(100);
  });
});

describe('inertia forces cylinder by cylinder', () => {
  const of = (n: number) => {
    const e = cloneConfig(REFERENCE_ENGINES.inline4_2l);
    setCylinderCount(e, n);
    return inertiaContributions(e);
  };
  const peak = (a: number[]) => Math.max(...a.map(Math.abs));
  it('draws an inline four as the textbook: 1-4 against 2-3 in first order, 4λ of second order left', () => {
    const c = of(4);
    expect(c.groups.map((g) => g.cylinders)).toEqual([[1, 4], [2, 3]]);
    expect(peak(c.groups[0].force)).toBeCloseTo(2, 6);
    expect(peak(c.total)).toBeCloseTo(4 * c.lambda, 6);
    expect(peak(c.totalMoment)).toBe(0);
  });
  it('shows an inline three with no total force but a rocking moment', () => {
    const c = of(3);
    expect(peak(c.total)).toBe(0);
    expect(peak(c.totalMoment)).toBeGreaterThan(1.7);
  });
});
