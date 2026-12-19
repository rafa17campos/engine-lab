import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/engines/presets';
import { defaultVehicle, drive, pedalAt, shiftPlanFrom } from '../src/core/drive';

describe('transient test', () => {
  it('interpolates the pedal and holds it after the last point', () => {
    const seq = [{ t: 0, pedal: 0 }, { t: 1, pedal: 1 }];
    expect(pedalAt(seq, 0.5)).toBeCloseTo(0.5);
    expect(pedalAt(seq, 3)).toBe(1);
  });

  it('revs up in neutral, cuts fuel on the overrun and stops at the limiter', () => {
    const e = structuredClone(PRESETS.yamaha_sr500);
    e.ecu!.revLimit = 4000;
    const v = { ...defaultVehicle('yamaha_sr500'), mode: 'neutral' as const };
    const res = drive(e, { vehicle: v, startRpm: 900, duration: 2.2, pedal: [{ t: 0, pedal: 0 }, { t: 0.3, pedal: 0 }, { t: 0.35, pedal: 1 }, { t: 1.4, pedal: 1 }, { t: 1.45, pedal: 0 }] });
    const s = res.samples;
    expect(res.stalled).toBe(false);
    const peak = Math.max(...s.map((x) => x.rpm));
    expect(peak).toBeGreaterThan(3800);
    expect(peak).toBeLessThan(4400);
    expect(s.some((x) => x.cut === 'limiter')).toBe(true);
    expect(s.some((x) => x.cut === 'overrun')).toBe(true);
    // Lifting off, the engine slows down.
    expect(s[s.length - 1].rpm).toBeLessThan(peak - 300);
  }, 120000);

  it('changes up at the set rpm: clutch out, slip, lock, the car keeps going', () => {
    const e = structuredClone(PRESETS.yamaha_sr500);
    const v = { ...defaultVehicle('yamaha_sr500'), gear: 0 };
    const res = drive(e, { vehicle: v, startRpm: 2500, duration: 4, pedal: [{ t: 0, pedal: 1 }], shift: { box: 'manual', mode: 'rpm', rpm: 4500, time: 0.2 } });
    const s = res.samples;
    expect(res.stalled).toBe(false);
    expect(s[s.length - 1].gear).toBeGreaterThanOrEqual(3);
    // Every change goes out, slips and locks again, at about the rpm asked for.
    const outs = s.filter((x, i) => x.clutch === 'open' && s[i - 1]?.clutch === 'locked');
    expect(outs.length).toBeGreaterThanOrEqual(2);
    for (const x of outs) expect(x.rpm).toBeGreaterThan(4500);
    expect(s.some((x) => x.clutch === 'slipping')).toBe(true);
    expect(s[s.length - 1].clutch).toBe('locked');
    // Lifted while the clutch is out, and the engine drops in the higher gear.
    for (const x of outs) expect(x.pedal).toBe(0);
    // Speed only dips a little while changing (the car coasts), and rises overall.
    expect(s[s.length - 1].speed).toBeGreaterThan(s[0].speed * 1.5);
    for (let i = 1; i < s.length; i++) expect(s[i].speed).toBeGreaterThan(s[i - 1].speed - 0.5);
  });

  it('optimal change points: where the next gear pulls harder, else short of the limiter', () => {
    const e = structuredClone(PRESETS.yamaha_sr500);
    const v = { ...defaultVehicle('yamaha_sr500'), gears: [10, 5] };
    const top = e.ecu!.revLimit;
    // Flat torque: the lower gear always pulls harder, so change at the limiter.
    const flat = [{ rpm: 1000, torque: 40 }, { rpm: top, torque: 40 }];
    expect(shiftPlanFrom(e, v, flat).up[0]).toBe(top - 100);
    // Torque falling to nothing at the top: change where 10 T(n) = 5 T(n/2).
    const fall = [{ rpm: 1000, torque: 40 }, { rpm: 3000, torque: 40 }, { rpm: top, torque: 0 }];
    const n = shiftPlanFrom(e, v, fall).up[0];
    const T = (r: number) => (r <= 3000 ? 40 : (40 * (top - r)) / (top - 3000));
    expect(Math.abs(10 * T(n) - 5 * T(n / 2))).toBeLessThan(10);
  });

  it('gearboxes: dual clutch and seamless keep driving, the racing box cuts, the CVT holds the power peak', () => {
    const e = structuredClone(PRESETS.yamaha_sr500);
    const v = { ...defaultVehicle('yamaha_sr500'), gear: 0 };
    const fullLoad = [{ rpm: 1500, torque: 30 }, { rpm: 4000, torque: 38 }, { rpm: 5500, torque: 34 }, { rpm: e.ecu!.revLimit, torque: 26 }];
    const run = (box: 'dct' | 'seamless' | 'dog' | 'cvt', time: number) =>
      drive(e, { vehicle: v, startRpm: 3000, duration: 2.5, pedal: [{ t: 0, pedal: 1 }], shift: { box, mode: 'rpm', rpm: 4200, time, fullLoad } }).samples;
    const dct = run('dct', 0.1);
    expect(dct.some((x) => x.gear >= 2)).toBe(true);
    expect(dct.every((x) => x.clutch !== 'open' && x.pedal === 1)).toBe(true);
    expect(dct.some((x) => x.clutch === 'slipping')).toBe(true);
    expect(dct[dct.length - 1].changeLoss).toBeGreaterThan(0);
    const seamless = run('seamless', 0);
    expect(seamless.every((x) => x.clutch === 'locked')).toBe(true);
    expect(seamless[seamless.length - 1].gear).toBeGreaterThanOrEqual(2);
    expect(seamless[seamless.length - 1].changeLoss).toBeGreaterThan(0);
    const dog = run('dog', 0.05);
    const cuts = dog.filter((x) => x.cut === 'shift');
    expect(cuts.length).toBeGreaterThan(0);
    for (const x of cuts) expect(x.pedal).toBe(1);
    expect(dog.some((x) => x.clutch === 'slipping')).toBe(false);
    const cvt = run('cvt', 0);
    // Full pedal: the ratio falls as the car speeds up, the engine near its power peak (here 5500).
    const late = cvt.filter((x) => x.t > 1.2);
    expect(late[late.length - 1].ratio).toBeLessThan(cvt[0].ratio);
    for (const x of late) expect(Math.abs(x.rpm - 5500)).toBeLessThan(700);
  });

  it('torque intervention shortens a dual-clutch change up; the blip brings the engine up changing down', () => {
    const e = structuredClone(PRESETS.yamaha_sr500);
    const fullLoad = [{ rpm: 1500, torque: 30 }, { rpm: 4000, torque: 38 }, { rpm: 5500, torque: 34 }, { rpm: e.ecu!.revLimit, torque: 26 }];
    const up = (torqueCut: boolean) => drive(e, { vehicle: { ...defaultVehicle('yamaha_sr500'), gear: 0 }, startRpm: 3000, duration: 1.5, pedal: [{ t: 0, pedal: 1 }],
      shift: { box: 'dct', mode: 'rpm', rpm: 4200, time: 0.1, fullLoad, torqueCut } }).samples;
    const off = up(false), on = up(true);
    const cut = on.filter((x) => x.assist === 'cut');
    expect(off.some((x) => x.assist)).toBe(false);
    expect(cut.length).toBeGreaterThan(0);
    for (const x of cut) expect(x.clutch).toBe('slipping');
    const loss = (ss: typeof on) => ss[ss.findIndex((x) => x.gear === 2 && x.clutch === 'locked')].changeLoss;
    expect(loss(on)).toBeLessThan(loss(off));
    // Coasting in third near idle: down to second; without the blip the clutch drags the engine up.
    const down = (box: 'dct' | 'manual', blip: boolean) => drive(e, { vehicle: { ...defaultVehicle('yamaha_sr500'), gear: 2 }, startRpm: 1250, duration: 0.8, pedal: [{ t: 0, pedal: 0 }],
      shift: { box, mode: 'rpm', rpm: 4200, time: box === 'dct' ? 0.1 : 0.3, fullLoad, blip } }).samples;
    for (const box of ['dct', 'manual'] as const) {
      const [b, n] = [down(box, true), down(box, false)];
      expect(b.some((x) => x.assist === 'blip' && x.throttle > 0.05)).toBe(true);
      expect(n.some((x) => x.assist)).toBe(false);
      expect(b[b.length - 1].gear).toBe(2);
      expect(b[b.length - 1].changeLoss).toBeLessThan(n[n.length - 1].changeLoss);
    }
  }, 180000);

  it('kickdown: an automatic box changes down at full pedal, a manual one holds its gear', () => {
    const e = structuredClone(PRESETS.yamaha_sr500);
    const fullLoad = [{ rpm: 1500, torque: 30 }, { rpm: 4000, torque: 38 }, { rpm: 5500, torque: 34 }, { rpm: e.ecu!.revLimit, torque: 26 }];
    const run = (box: 'dct' | 'manual', pedal: number) => drive(e, { vehicle: { ...defaultVehicle('yamaha_sr500'), gear: 3 }, startRpm: 1800, duration: 0.6, pedal: [{ t: 0, pedal }],
      shift: { box, mode: 'rpm', rpm: 4200, time: box === 'dct' ? 0.1 : 0.3, fullLoad } }).samples;
    const dct = run('dct', 1);
    expect(dct[0].gear).toBe(4);
    expect(Math.min(...dct.map((x) => x.gear))).toBeLessThan(4);
    // Every gear it lands in stays under its change-up point.
    for (const x of dct) if (x.clutch === 'locked') expect(x.rpm).toBeLessThan(4200);
    expect(run('manual', 1).every((x) => x.gear === 4)).toBe(true);
    expect(run('dct', 0.5).every((x) => x.gear === 4)).toBe(true);
  }, 120000);

  it('optimal points pass over a low hump in the torque curve', () => {
    const e = structuredClone(PRESETS.yamaha_sr500);
    const v = { ...defaultVehicle('yamaha_sr500'), gears: [10, 8] };
    const top = e.ecu!.revLimit;
    // A hump at 2500 and a dip at 3500: the next gear only looks better around the dip.
    const hump = [{ rpm: 1500, torque: 30 }, { rpm: 2500, torque: 45 }, { rpm: 3500, torque: 25 }, { rpm: 5000, torque: 42 }, { rpm: top, torque: 40 }];
    expect(shiftPlanFrom(e, v, hump).up[0]).toBe(top - 100);
  });
});
