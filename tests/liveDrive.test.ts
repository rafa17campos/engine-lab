import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { defaultVehicle, DRIVE, roadForce, Vehicle } from '../src/core/drive';
import { EngineMap, immediatePedal, lookup, mapKey, motoringTorque, pedalFor, torqueAt } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { advanceLive, askGear, kineticEnergy, LIVE, LiveInput, LiveModel, liveModel, LiveState, rpmInGear, startLive, stepLive } from '../src/core/liveDrive';
import { performanceSheet } from '../src/core/performance';
import { mapHash } from '../src/ui/mapCache';

/** The map shipped with a preset. */
function shipped(id: string): { e: EngineConfig; map: EngineMap; v: Vehicle } {
  const e = cloneConfig(PRESETS[id]);
  const map = JSON.parse(new TextDecoder().decode(readFileSync(`public/maps/${mapHash(mapKey(e))}.json`))) as EngineMap;
  return { e, map, v: defaultVehicle(id) };
}
const made = (id: string, change: Partial<Vehicle> = {}) => { const { e, map, v } = shipped(id); return liveModel(e, map, { ...v, ...change }); };

const FLOOR: LiveInput = { pedal: 1, brake: 0 }, OFF: LiveInput = { pedal: 0, brake: 0 }, STOP: LiveInput = { pedal: 0, brake: 1 };
function run(m: LiveModel, s: LiveState, input: LiveInput, seconds: number, each?: (s: LiveState) => void): LiveState {
  for (let i = 0; i < Math.round(seconds / LIVE.dt); i++) { s = stepLive(m, s, input); each?.(s); }
  return s;
}
const manual = (s: LiveState): LiveState => ({ ...s, automatic: false });

describe('driving live on the map', () => {
  it('settles where the map says, turbo included, at any speed and pedal', () => {
    for (const id of ['vw_15etsi', 'honda_cbr600rr', 'psa_dw10cted4']) {
      // A car too heavy to change speed: the engine is on a dyno.
      const m = made(id, { mass: 1e12, rollingResistance: 0, dragArea: 0 });
      for (const rpm of [0.35, 0.55, 0.8].map((x) => x * m.revLimit)) for (const pedal of [0.12, 0.4, 0.7, 1]) {
        const s = run(m, manual(startLive(m, { gear: 2, rpm, pedal: 0 })), { pedal, brake: 0 }, 14);
        const p = lookup(m.map, s.rpm, pedal);
        const peak = Math.max(...m.map.points.map((r) => r[r.length - 1].torque));
        expect(Math.abs(s.torque - p.torque)).toBeLessThan(0.002 * peak);
        expect(Math.abs(s.fuelRate - p.fuel)).toBeLessThan(0.004 * p.fuel + 1e-7);
        expect(Math.abs(s.boost - Math.max(p.boost, 0))).toBeLessThan(300);
      }
    }
  });

  it('holds the speed where the pull meets the road', () => {
    const m = made('mazda_skyactiv_20');
    const s = run(m, manual(startLive(m, { gear: 3, rpm: 3000, pedal: 0.12 })), { pedal: 0.12, brake: 0 }, 300);
    expect(Math.abs(s.accel)).toBeLessThan(0.002);
    const v = m.vehicle;
    expect((s.torque * v.gears[3] * v.drivelineEfficiency) / v.wheelRadius).toBeCloseTo(roadForce(v, s.speed, m.rhoAir), -1);
  });

  it('every joule of the engine is accounted for: car, clutch, driveline, road, brakes', () => {
    for (const id of ['vw_15etsi', 'yamaha_sr500', 'cosworth_ca2006', 'psa_dw10cted4']) {
      const m = made(id);
      let s = startLive(m);
      const start = kineticEnergy(m, s);
      const balance = () => s.energy.engine - (kineticEnergy(m, s) - start) - s.energy.clutch - s.energy.driveline - s.energy.road - s.energy.brake;
      const scale = () => 1 + Math.abs(s.energy.engine) + s.energy.brake;
      s = run(m, s, FLOOR, 7);
      expect(s.gear).toBeGreaterThan(0);
      expect(s.energy.clutch).toBeGreaterThan(0);
      expect(Math.abs(balance()) / scale()).toBeLessThan(1e-9);
      s = run(m, s, { pedal: 0.3, brake: 0 }, 2);
      s = run(m, s, OFF, 2);
      s = run(m, s, STOP, 10);
      expect(s.speed).toBe(0);
      expect(Math.abs(balance()) / scale()).toBeLessThan(1e-9);
      s = run(m, s, { pedal: 0.6, brake: 0 }, 2);
      for (const x of [s.energy.clutch, s.energy.road, s.energy.brake, s.energy.driveline]) expect(x).toBeGreaterThan(0);
      expect(Math.abs(balance()) / scale()).toBeLessThan(1e-9);
    }
  });

  it('coasting in neutral only the road slows the car (momentum)', () => {
    const m = made('toyota_1kr');
    let s = askGear(m, startLive(m, { gear: 2, rpm: 3000, pedal: 0 }), 'neutral');
    const v0 = s.speed;
    let impulse = 0;
    s = run(m, s, OFF, 5, (x) => { impulse += roadForce(m.vehicle, x.speed, m.rhoAir) * LIVE.dt; });
    expect(m.mass * (v0 - s.speed)).toBeCloseTo(impulse, -1);
    expect(s.rpm).toBeCloseTo(m.idle, -1);
  });

  it('pulls away from rest with the clutch slipping, never stalls, and does the sheet\'s 0-100', () => {
    for (const id of Object.keys(PRESETS)) {
      const { e, map, v } = shipped(id);
      const m = liveModel(e, map, v);
      let s = startLive(m);
      let last = 0, low = Infinity, slipped = 0;
      s = run(m, s, FLOOR, 1.5, (x) => {
        expect(x.speed).toBeGreaterThanOrEqual(last - 0.12);
        last = x.speed;
        low = Math.min(low, x.rpm);
        if (x.phase === 'launch') slipped += LIVE.dt;
      });
      expect(s.speed).toBeGreaterThan(2);
      expect(slipped).toBeGreaterThan(0.1);
      expect(low).toBeGreaterThan(m.idle - 100);
      s = run(m, s, FLOOR, 25);
      const sheet = performanceSheet(e, map, v).zeroTo100!;
      if (m.box === 'manual') expect(Math.abs(s.to100! / sheet - 1), `${id} ${s.to100} s, sheet ${sheet} s`).toBeLessThan(0.12);
    }
  });

  it('a light foot pulls away at low revs, and stays put without the pedal', () => {
    const m = made('mazda_skyactiv_20');
    let top = 0;
    const s = run(m, startLive(m), { pedal: 0.05, brake: 0 }, 1, (x) => { if (x.phase === 'launch') top = Math.max(top, x.rpm); });
    expect(s.speed).toBeGreaterThan(0.5);
    expect(top).toBeLessThan(m.launchRpm - 500);
    const still = run(m, startLive(m), OFF, 5);
    expect(still.speed).toBe(0);
    expect(still.rpm).toBeCloseTo(m.idle, 0);
  });

  it('idles at its idle speed after a blip, every engine', () => {
    for (const id of Object.keys(PRESETS)) {
      const m = made(id);
      let s = askGear(m, startLive(m), 'neutral');
      s = run(m, s, FLOOR, 0.3);
      expect(s.rpm).toBeGreaterThan(m.idle + 300);
      let low = Infinity;
      s = run(m, s, OFF, 12, (x) => { low = Math.min(low, x.rpm); });
      expect(Math.abs(s.rpm - m.idle), id).toBeLessThan(15);
      // It dips a little: the governor's work comes out a turn late too.
      expect(low, id).toBeGreaterThan(0.9 * m.idle);
    }
  });

  it('the limiter holds the engine free and in gear', () => {
    for (const id of ['yamaha_sr500', 'cosworth_tj2005', 'psa_dw10cted4']) {
      const m = made(id);
      let s = run(m, askGear(m, startLive(m), 'neutral'), FLOOR, 4);
      const from = s.cutTime;
      let hi = 0, lo = Infinity;
      s = run(m, s, FLOOR, 1, (x) => { hi = Math.max(hi, x.rpm); lo = Math.min(lo, x.rpm); });
      // The charges already taken in when the fuel is cut still burn: a light, powerful engine goes past.
      expect(hi).toBeLessThan(1.025 * m.revLimit);
      expect(lo).toBeGreaterThan(0.95 * m.revLimit);
      expect(s.cutTime - from).toBeGreaterThan(0.1);
      expect(s.cutTime - from).toBeLessThan(0.99);
      const g = run(m, manual(startLive(m, { gear: 0, rpm: 0.8 * m.revLimit, pedal: 1 })), FLOOR, 4);
      expect(Math.abs(g.rpm - m.revLimit)).toBeLessThan(0.05 * m.revLimit);
      expect(g.gear).toBe(0);
    }
  });

  it('refuses the lower gear that would over-rev, and takes it once slow enough', () => {
    const m = made('vw_15etsi');
    const rpm = 0.8 * m.revLimit;
    let s = manual(startLive(m, { gear: 2, rpm, pedal: 0 }));
    expect(rpmInGear(m, s.speed, 1)).toBeGreaterThan(m.revLimit);
    s = askGear(m, s, 'down');
    expect(s.refused).toEqual({ gear: 1, t: 0 });
    expect(s.phase).toBe('locked');
    let top = 0;
    s = run(m, s, { pedal: 0, brake: 0.5 }, 2.5);
    s = run(m, askGear(m, s, 'down'), OFF, 1.5, (x) => { top = Math.max(top, x.rpm); });
    expect(s.gear).toBe(1);
    expect(s.phase).toBe('locked');
    expect(top).toBeLessThanOrEqual(m.revLimit + 60);
    // Two at once: the second is judged on the gear it would end in.
    const two = askGear(m, askGear(m, manual(startLive(m, { gear: 3, rpm: 0.7 * m.revLimit, pedal: 0 })), 'down'), 'down');
    expect(two.next).toBe(2);
    expect(two.refused?.gear).toBe(1);
  });

  it('changes gear with the drive open for the change time, blipping on the way down', () => {
    const m = made('mazda_skyactiv_20');
    let s = askGear(m, manual(startLive(m, { gear: 1, rpm: 5000, pedal: 1 })), 'up');
    let open = 0;
    s = run(m, s, FLOOR, 1.2, (x) => { if (x.phase === 'open') { open += LIVE.dt; expect(x.throttle).toBe(0); } });
    expect(open).toBeCloseTo(m.shiftTime, 2);
    expect(s.gear).toBe(2);
    expect(s.phase).toBe('locked');
    let rose = 0;
    const from = rpmInGear(m, s.speed, 2);
    s = run(m, askGear(m, s, 'down'), OFF, 0.3, (x) => { if (x.phase === 'open') rose = Math.max(rose, x.rpm); });
    expect(rose).toBeGreaterThan(from + 500);
  });

  it('braking to a stop leaves the engine idling in first, even from top gear in manual', () => {
    const m = made('vw_15etsi');
    let low = Infinity;
    let s = run(m, manual(startLive(m, { gear: 5, rpm: 2500, pedal: 0 })), STOP, 8, (x) => {
      low = Math.min(low, x.rpm);
      expect(x.speed).toBeGreaterThanOrEqual(0);
      // No more than the tyres hold (and the road's drag on top).
      expect(-x.accel * m.mass).toBeLessThan(m.grip * m.vehicle.mass * DRIVE.gravity + roadForce(m.vehicle, 40, m.rhoAir) + 1);
    });
    expect(s.speed).toBe(0);
    expect(s.gear).toBe(0);
    expect(low).toBeGreaterThan(m.idle - 100);
    s = run(m, s, { pedal: 0.4, brake: 0 }, 3);
    expect(s.speed).toBeGreaterThan(3);
  });

  it('the automatic box: later the harder the pedal, kicks down, and does not hunt', () => {
    const m = made('vw_15etsi');
    const firstUp = (pedal: number) => {
      let at = 0;
      run(m, startLive(m), { pedal, brake: 0 }, 20, (x) => { if (!at && x.phase === 'open') at = x.rpm; });
      return at;
    };
    const light = firstUp(0.15), half = firstUp(0.5), full = firstUp(1);
    expect(light).toBeGreaterThan(1500);
    expect(half).toBeGreaterThan(light + 300);
    expect(full).toBeGreaterThan(half + 300);
    let s = run(m, startLive(m), { pedal: 0.25, brake: 0 }, 25);
    const gear = s.gear;
    expect(gear).toBeGreaterThan(2);
    let changes = 0, was = s.gear;
    s = run(m, s, { pedal: 0.25, brake: 0 }, 30, (x) => { if (x.gear !== was) { changes++; was = x.gear; } });
    expect(changes).toBeLessThanOrEqual(3);
    s = run(m, s, FLOOR, 1);
    expect(s.gear).toBeLessThan(was);
    expect(s.rpm).toBeLessThan(m.revLimit);
  });

  it('does not depend on the frame rate', () => {
    const m = made('vw_15etsi');
    const at = (hz: number) => {
      let s = startLive(m);
      // The pedals move on times all the rates share.
      for (let k = 0; k < 30 * 9; k++) {
        const t = k / 30;
        const input = { pedal: t < 5 ? 1 : t < 6 ? 0.2 : 0, brake: t > 7 ? 0.6 : 0 };
        if (k === 100) s = askGear(m, s, 'up');
        for (let i = 0; i < hz / 30; i++) s = advanceLive(m, s, input, 1 / hz);
      }
      return s;
    };
    const a = at(60);
    for (const hz of [30, 120, 240]) {
      const b = at(hz);
      expect(b.rpm).toBe(a.rpm);
      expect(b.speed).toBe(a.speed);
      expect(b.fuel).toBe(a.fuel);
      expect(b.gear).toBe(a.gear);
    }
    // A finer step moves it little: the step is small enough.
    const fine = (dt: number) => { let s = startLive(m); for (let i = 0; i < Math.round(6 / dt); i++) s = stepLive(m, s, FLOOR, dt); return s.speed; };
    expect(Math.abs(fine(LIVE.dt) / fine(LIVE.dt / 4) - 1)).toBeLessThan(0.005);
  });

  it('the turbo answers with what it gives at once and the rest with its time constant', () => {
    const m = made('vw_15etsi', { mass: 1e12, rollingResistance: 0, dragArea: 0 });
    const lag = m.map.turbo[1];
    const s0 = manual(startLive(m, { gear: 2, rpm: lag.rpm, pedal: 0.2 }));
    const first = stepLive(m, s0, FLOOR);
    expect(first.throttle).toBeCloseTo(immediatePedal(m.map, lag.rpm).pedal, 2);
    // Two turns later the work of that charge is coming out, long before the turbo has answered.
    const soon = run(m, first, FLOOR, 120 / lag.rpm);
    expect(soon.torque / torqueAt(m.map, lag.rpm, soon.throttle)).toBeGreaterThan(0.93);
    expect(soon.throttle).toBeLessThan(lag.immediate + 0.3 * (1 - lag.immediate));
    let at = 0;
    const share = lag.immediate + (1 - 1 / Math.E) * (1 - lag.immediate);
    run(m, first, FLOOR, 4, (x) => { if (!at && x.throttle >= share) at = x.t; });
    expect(at).toBeCloseTo(lag.tau, 1);
    // An engine without a turbo has nothing to wait for.
    const na = made('mazda_skyactiv_20', { mass: 1e12, rollingResistance: 0, dragArea: 0 });
    const n = run(na, manual(startLive(na, { gear: 2, rpm: 3000, pedal: 0.1 })), FLOOR, 0.2);
    expect(n.torque).toBeCloseTo(torqueAt(na.map, 3000, 1), 1);
  });

  it('the work comes out one turn after its charge was decided, a quarter in a diesel', () => {
    for (const [id, turns] of [['mazda_skyactiv_20', 1], ['honda_ra121e', 1], ['psa_dw10cted4', 0.25]] as const) {
      const m = made(id, { mass: 1e12, rollingResistance: 0, dragArea: 0 });
      const rpm = 0.5 * m.revLimit;
      const s0 = manual(startLive(m, { gear: 2, rpm, pedal: 0.4 }));
      const from = torqueAt(m.map, rpm, 0.4), to = motoringTorque(m.map, rpm);
      let late = 0;
      run(m, s0, OFF, 0.5, (x) => { late += ((x.torque - to) / (from - to)) * LIVE.dt; });
      expect(late / (60 / rpm), id).toBeCloseTo(turns, 2);
    }
  });

  it('off the pedal the fuel is cut and the engine brakes the car', () => {
    const m = made('mazda_skyactiv_20');
    const s = run(m, manual(startLive(m, { gear: 2, rpm: 4000, pedal: 0.5 })), OFF, 0.1);
    expect(s.cut).toBe('overrun');
    expect(s.fuelRate).toBe(0);
    expect(s.torque).toBeCloseTo(motoringTorque(m.map, s.rpm), 0);
    expect(s.accel).toBeLessThan(0);
    expect(pedalFor(m.map, 4000, 0)).toBeGreaterThan(m.map.pedals[0]);
  });

  it('survives any driving: no NaN, no reversing, no stall, no over-rev', () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const id of Object.keys(PRESETS)) {
      const m = made(id);
      let s = startLive(m);
      for (let k = 0; k < 400; k++) {
        const x = random();
        if (x < 0.1) s = askGear(m, s, 'neutral');
        else if (x < 0.35) s = askGear(m, s, random() < 0.5 ? 'up' : 'down');
        else if (x < 0.4) s = { ...s, automatic: !s.automatic };
        const input = { pedal: random() < 0.4 ? 1 : random() < 0.5 ? 0 : random(), brake: random() < 0.75 ? 0 : random() };
        s = run(m, s, input, 0.02 + 0.6 * random(), (q) => {
          if (!(q.rpm > m.idle * 0.7 && q.rpm < m.revLimit * 1.06 && q.speed >= 0 && Number.isFinite(q.torque + q.fuel + q.spool + q.accel))) throw new Error(`${id} ${JSON.stringify(q)}`);
        });
      }
    }
  });
});
