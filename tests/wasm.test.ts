import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig, setCylinderCount } from '../src/core/config';
import { railPressureAt } from '../src/core/ecu';
import { Layout, setLayout } from '../src/core/layout';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { EngineSimulator, SimulationOptions, WarmStart } from '../src/core/simulator';
import { initWasmSync, WasmEngineSimulator } from '../src/core/wasmSim';
import { quickOptions } from '../src/core/backend';

initWasmSync(readFileSync(new URL('../src/core/wasm/engine_core.wasm', import.meta.url)));

// The Rust port must give exactly the TypeScript numbers (same operations, JavaScript's Math).
describe('Rust/Wasm simulator', () => {
  for (const id of Object.keys(PRESETS)) {
    it(`matches the TypeScript simulator bit for bit: ${id}`, () => {
      const e = cloneConfig(PRESETS[id]);
      e.operating.throttle = 0.7;
      const opts = { trace: true, transient: true };
      const ts = new EngineSimulator(cloneConfig(e), opts);
      const rs = new WasmEngineSimulator(cloneConfig(e), opts);
      for (let i = 0; i < 3; i++) {
        // A transient: pedal, speed, a torque intervention, then a fuel cut on the last cycle.
        for (const s of [ts, rs]) {
          s.fuelCut = i === 2;
          s.sparkRetard = i === 1 ? 15 : 0;
          s.fuelScale = i === 1 ? 0.6 : 1;
          s.setOperating(e.operating.rpm * (1 + 0.1 * i), i === 1 ? 0.2 : 0.7);
        }
        expect(rs.step(i > 0)).toEqual(ts.step(i > 0));
      }
      expect(rs.stateSnapshot()).toEqual(ts.stateSnapshot());
      rs.free();
    });
  }

  for (const [n, layout] of [
    [2, { kind: 'v', bankAngle: 90, crank: 'shared' }],
    [4, { kind: 'boxer' }],
    [6, { kind: 'v', bankAngle: 90, crank: 'shared' }],
    [8, { kind: 'v', bankAngle: 90, crank: 'cross' }],
  ] as [number, Layout][]) {
    it(`matches the TypeScript simulator with two banks: ${n} ${layout.kind} ${layout.crank ?? ''}`, () => {
      const e = cloneConfig(REFERENCE_ENGINES.inline4_2l);
      setCylinderCount(e, n);
      setLayout(e, layout);
      if (n === 4) e.exhaust.runnerLength = 0;
      const ts = new EngineSimulator(cloneConfig(e), { trace: true });
      const rs = new WasmEngineSimulator(cloneConfig(e), { trace: true });
      expect(rs.step()).toEqual(ts.step());
      rs.free();
    });
  }

  it('starts a part-pedal engine on the mixture the ECU asks for, like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.ecu!.lambda!.z = e.ecu!.lambda!.z.map((r) => r.map(() => 0.9));
    e.operating.throttle = 0.7;
    const opts = { trace: false, transient: true };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    for (let i = 0; i < 2; i++) expect(rs.step(i > 0)).toEqual(ts.step(i > 0));
    rs.free();
  });

  it('takes the diesel\'s rail pressure from the speed and the fuel like the TypeScript one', () => {
    const rails = new Set<number>();
    // The last one, with a maximum of 600 bar, is held at the floor of 250.
    for (const [rpm, pedal, max = 2000e5] of [[800, 1], [1000, 0.12], [1310, 0.5], [2000, 0.25], [2000, 1], [2875, 0.7], [3499, 0.35], [3500, 1], [4200, 0.08], [4200, 1], [4700, 0.6], [2000, 0.25, 600e5]]) {
      const e = cloneConfig(PRESETS.psa_dw10cted4);
      const displaced = (Math.PI / 4) * e.cylinders.bore ** 2 * e.cylinders.stroke;
      e.operating = { rpm, throttle: pedal };
      e.diesel!.railPressure = max;
      const opts = { trace: false, transient: true };
      const ts = new EngineSimulator(cloneConfig(e), opts);
      const rs = new WasmEngineSimulator(cloneConfig(e), opts);
      for (let i = 0; i < 2; i++) {
        const r = ts.step(i > 0);
        expect(rs.step(i > 0)).toEqual(r);
        if (!i) continue;
        expect(r.diesel!.railPressure / railPressureAt(e.diesel!.railPressure, rpm, r.diesel!.fuelPerStroke / displaced)).toBeCloseTo(1, 9);
        rails.add(r.diesel!.railPressure);
      }
      rs.free();
    }
    expect(rails.size).toBeGreaterThan(8);
  });

  it('moves the cam phasers like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.mazda_skyactiv_20);
    e.ecu!.camIntake!.z = e.ecu!.camIntake!.z.map((r, j) => r.map(() => 10 * j));
    e.ecu!.camExhaust!.z = e.ecu!.camExhaust!.z.map((r, j) => r.map(() => 30 - 5 * j));
    e.operating.throttle = 0.3;
    const opts = { trace: true, transient: true };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    for (let i = 0; i < 3; i++) {
      for (const s of [ts, rs]) s.setOperating(e.operating.rpm, i === 1 ? 0.9 : 0.3);
      const r = ts.step(i > 0);
      expect(rs.step(i > 0)).toEqual(r);
    }
    rs.free();
  });

  it('moves the start of injection across TDC, and through a fuel cut, like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.psa_dw10cted4);
    e.ecu = { ...e.ecu!, injection: { x: [1900, 2100], y: [0, 1], z: [[-2, 3], [-2, 3]] } };
    e.operating = { rpm: 1900, throttle: 0.5 };
    const opts = { trace: true, transient: true };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    // At 1980 rpm it is right at TDC.
    [1900, 2100, 1900, 2100, 2100, 1900, 1980].forEach((rpm, i) => {
      for (const s of [ts, rs]) {
        s.fuelCut = i === 2;
        s.setOperating(rpm, 0.5);
      }
      expect(rs.step(i > 0)).toEqual(ts.step(i > 0));
    });
    expect(rs.stateSnapshot()).toEqual(ts.stateSnapshot());
    rs.free();
  });

  it('follows the EGR map like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.toyota_1kr);
    e.operating.throttle = 0.9;
    const opts = { trace: false, transient: true };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    // 90 % pedal: halfway from the default's 10 % rate (80 % pedal) to none (full pedal).
    // The loop moves the valve each cycle, in step on both sides.
    const valves: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = ts.step(i > 0);
      expect(r.ecu!.egr).toBeCloseTo(0.05, 12);
      valves.push(r.ecu!.egrValve!);
      expect(rs.step(i > 0)).toEqual(r);
    }
    expect(new Set(valves).size).toBeGreaterThan(1);
    rs.free();
  });

  it('settles a point on the same EGR whatever the valve did in the run before', () => {
    // Full pedal without a turbo: the pressure drop over the valve is under what reopens a shut one.
    const at = (egr: number) => {
      const e = cloneConfig(PRESETS.toyota_1kr);
      e.operating = { rpm: 1000, throttle: 1 };
      e.ecu = { ...e.ecu!, egr: { x: [1000], y: [1], z: [[egr]] } };
      return e;
    };
    const run = (e: EngineConfig, warmStart?: WarmStart) => {
      const sim = new WasmEngineSimulator(e, { trace: false, warmStart });
      const r = sim.run();
      const state = sim.stateSnapshot();
      sim.free();
      return { r, state };
    };
    const shut = run(at(0));
    expect(shut.state.ecu!.egrValve).toBe(0);
    const cold = run(at(0.1)).r, warm = run(at(0.1), shut.state).r;
    expect(cold.ecu!.egrValve).toBe(1);
    expect(warm.ecu!.egrValve).toBe(1);
    expect(cold.torque).toBeLessThan(0.95 * shut.r.torque);
    expect(Math.abs(warm.torque / cold.torque - 1)).toBeLessThan(0.01);
    // The first cycle of a warm start is the same on both sides.
    const opts = { trace: false, warmStart: shut.state };
    const rs = new WasmEngineSimulator(at(0.1), opts);
    expect(rs.step()).toEqual(new EngineSimulator(at(0.1), opts).step());
    rs.free();
  });

  it('blends the full-pedal mixture map like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.ecu = { ...e.ecu!, enrich: { x: [1000, 7000], z: [0.85, 0.95] } };
    e.operating.throttle = 0.9;
    const opts = { trace: false, transient: true };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    for (let i = 0; i < 2; i++) expect(rs.step(i > 0)).toEqual(ts.step(i > 0));
    rs.free();
  });

  it('takes odd inputs as the TypeScript does: a warm start of another layout, NaN in it, no knockControl', () => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    e.operating.throttle = 0.8;
    delete (e.ecu as Partial<typeof e.ecu>)!.knockControl;
    const other = new EngineSimulator(cloneConfig(PRESETS.yamaha_sr500), { trace: false });
    other.step();
    const ws = other.stateSnapshot();
    ws.turbo = { omega: 9000, actuator: NaN, integral: 0, flow: 0 };
    ws.temperatures[0] = NaN;
    ws.wallT = NaN;
    const opts = { trace: false, transient: true, warmStart: ws };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    const r = ts.step();
    expect(r.turbo!.speed).toBeGreaterThan(1000);
    expect(rs.step()).toEqual(r);
    rs.free();
  });

  it('takes steps short enough for the short intake segments of a racing engine at low rpm', () => {
    const e = cloneConfig(PRESETS.cosworth_ca2006);
    e.operating = { rpm: 1500, throttle: 1 };
    const rs = new WasmEngineSimulator(e, { trace: false });
    expect(rs.h).toBe(new EngineSimulator(cloneConfig(e), { trace: false }).h);
    const r = rs.run();
    expect(r.converged).toBe(true);
    expect(r.torque).toBeGreaterThan(50);
    // The step the 60 us limit alone would allow blows up.
    const long = new WasmEngineSimulator(cloneConfig(e), { trace: false, step: 0.5 }).run();
    expect(long.converged).toBe(false);
    rs.setOperating(12000, 1);
    expect(rs.h).toBe(0.5);
    rs.free();
  });

  it('gives a very short runner fewer segments, and settles at low rpm, like the TypeScript one', () => {
    const at = (intake: number, exhaust: number, opts: SimulationOptions = {}) => {
      const e = cloneConfig(PRESETS.yamaha_sr500);
      e.intake.runnerLength = intake;
      e.exhaust.runnerLength = exhaust;
      e.operating = { rpm: 800, throttle: 1 };
      return { ts: new EngineSimulator(cloneConfig(e), { trace: false, ...opts }), rs: new WasmEngineSimulator(e, { trace: false, ...opts }) };
    };
    for (const [intake, exhaust, opts, segments] of [
      [0.3, 0.8, {}, '8 4'], [0.108, 0.08, {}, '8 4'], [0.1, 0.07, {}, '7 3'], [0.02, 0.01, {}, '1 1'], [0, 0, {}, '0 0'],
      [0.1, 0.8, { intakeSegments: 4 }, '4 4'], [0.03, 0.8, { intakeSegments: 4 }, '2 4'],
    ] as const) {
      const { ts, rs } = at(intake, exhaust, opts);
      expect(ts.stateSnapshot().layout.split(' ').slice(1, 3).join(' ')).toBe(segments);
      expect(rs.stateSnapshot()).toEqual(ts.stateSnapshot());
      expect(rs.h).toBe(ts.h);
      rs.free();
    }
    // With 8 segments of 2.5 mm the filling came out at 26 times the cylinder.
    const { ts, rs } = at(0.02, 0.8), r = rs.run();
    expect(ts.run()).toEqual(r);
    expect(r.converged).toBe(true);
    // 0.776 with a step of 0.0125 deg and all the segments.
    expect(Math.abs(r.volumetricEfficiency / 0.776 - 1)).toBeLessThan(0.01);
    rs.free();
  }, 60000);

  it('ends a run at low rpm on a step short enough for the waves, like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.toyota_1kr);
    e.operating = { rpm: 1500, throttle: 1 };
    const run = (opts: SimulationOptions) => new WasmEngineSimulator(cloneConfig(e), { trace: false, ...opts }).run();
    const r = run({});
    expect(new EngineSimulator(cloneConfig(e), { trace: false }).run()).toEqual(r);
    const exact = run({ step: 0.05 });
    expect(Math.abs(r.volumetricEfficiency / exact.volumetricEfficiency - 1)).toBeLessThan(0.002);
    expect(Math.abs(run({ refine: false }).volumetricEfficiency / exact.volumetricEfficiency - 1)).toBeGreaterThan(0.005);
  }, 120000);

  it('runs to a steady cycle like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    const opts = { trace: false };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    expect(rs.run()).toEqual(ts.run());
    // Warm start from the converged state (it crosses the JSON boundary both ways).
    const state = ts.stateSnapshot();
    expect(rs.stateSnapshot()).toEqual(state);
    const warm = { trace: false, warmStart: state, transient: true };
    expect(new WasmEngineSimulator(cloneConfig(e), warm).step()).toEqual(new EngineSimulator(cloneConfig(e), warm).step());
  });

  it('runs on the quick options, from cold and from a state, like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.operating.throttle = 0.6;
    const opts = { ...quickOptions(e), trace: false };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    expect(rs.run()).toEqual(ts.run());
    const warmStart = ts.stateSnapshot();
    expect(rs.stateSnapshot()).toEqual(warmStart);
    expect(warmStart.gas.length).toBeLessThan(new EngineSimulator(cloneConfig(e)).stateSnapshot().gas.length);
    e.intake.runnerLength! *= 1.2;
    const warm = new WasmEngineSimulator(cloneConfig(e), { ...opts, warmStart });
    expect(warm.run()).toEqual(new EngineSimulator(cloneConfig(e), { ...opts, warmStart }).run());
    for (const s of [rs, warm]) s.free();
  });

  it('takes the accurate step the wave travel asks for like the TypeScript one', () => {
    // A short runner at low speed: 0.5 deg while it settles, then 0.25 with 0.6 and 0.125 with 0.4.
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.operating.rpm = 1500;
    e.intake.runnerLength = 0.14;
    const run = (waveTravel: number) => {
      const opts = { ...quickOptions(e), trace: false, waveTravel };
      const rs = new WasmEngineSimulator(cloneConfig(e), opts);
      const r = rs.run();
      rs.free();
      expect(r).toEqual(new EngineSimulator(cloneConfig(e), opts).run());
      return r.torque;
    };
    expect(run(0.6)).not.toBe(run(0.4));
  }, 120000);

  it('drops what the EGR loop held, and a state of other volumes, like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.psa_dw10cted4);
    e.operating = { rpm: 2500, throttle: 0.35 };
    const opts = { trace: false, maxCycles: 3 };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    ts.run();
    const warmStart = ts.stateSnapshot();
    warmStart.ecu!.egrThrottle = 2;
    warmStart.ecu!.egrValve = 0.4;
    warmStart.ecu!.egrVanes = { cap: 0.3, hope: 0.5, asked: 0.1, boost: 1.5e5, spent: 2 };
    const noMap = cloneConfig(e), shut = cloneConfig(e);
    noMap.ecu!.egr = undefined;
    shut.egr!.opening = 0;
    for (const c of [noMap, shut]) {
      const a = new EngineSimulator(cloneConfig(c), { ...opts, warmStart });
      const b = new WasmEngineSimulator(cloneConfig(c), { ...opts, warmStart });
      expect(b.run()).toEqual(a.run());
      expect(b.stateSnapshot()).toEqual(a.stateSnapshot());
      expect(a.stateSnapshot().ecu!.egrThrottle).toBe(0);
      expect(a.stateSnapshot().ecu!.egrVanes).toEqual({ cap: 2, hope: 1, asked: 0, boost: 0, spent: 0 });
      b.free();
    }
  }, 120000);

  it('asks a diesel for the boost of a map over its own like the TypeScript one, at every pedal', () => {
    const asked: number[] = [];
    for (const pedal of [0.25, 0.5, 0.8, 0.9, 0.97]) {
      const e = cloneConfig(PRESETS.psa_dw10cted4);
      e.ecu!.boost = { x: [1000, 3000], z: [1.5e5, 2.1e5] };
      e.operating = { rpm: 2000, throttle: pedal };
      const opts = { trace: false, transient: true };
      const ts = new EngineSimulator(cloneConfig(e), opts);
      const rs = new WasmEngineSimulator(cloneConfig(e), opts);
      for (let i = 0; i < 2; i++) expect(rs.step(i > 0)).toEqual(ts.step(i > 0));
      // The pedal moves within a run too.
      for (const s of [ts, rs]) s.setOperating(2100, pedal + 0.02);
      const r = ts.step(true);
      expect(rs.step(true)).toEqual(r);
      asked.push(r.turbo!.target / 1e5);
      rs.free();
    }
    // The engine is set up with 1.4 bar, and the map asks for 1.8 at this speed.
    expect(asked[2]).toBeLessThan(1.4);
    expect(asked[4]).toBeGreaterThan(1.75);
  }, 120000);

  it('moves the vanes and the throttle for the EGR of a diesel, and gives up, like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.psa_dw10cted4);
    e.operating = { rpm: 2200, throttle: 0.5 };
    const opts = { trace: false, transient: true };
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    let capped = false, throttled = false;
    // Half pedal, where the EGR flows; then 3/4, where it does not and the loop gives up.
    for (const [pedal, cycles] of [[0.5, 30], [0.75, 45]]) {
      for (const s of [ts, rs]) s.setOperating(2200, pedal);
      for (let i = 0; i < cycles; i++) {
        expect(rs.step()).toEqual(ts.step());
        const { egrVanes, egrThrottle } = ts.stateSnapshot().ecu!;
        capped ||= egrVanes!.cap < 1;
        throttled ||= egrThrottle! > 0.5;
      }
      expect(rs.stateSnapshot()).toEqual(ts.stateSnapshot());
    }
    expect([capped, throttled]).toEqual([true, true]);
    expect(ts.stateSnapshot().ecu).toMatchObject({ egrValve: 0, egrThrottle: 0, egrVanes: { cap: 2, hope: 0 } });
    // What the loop holds goes on in a transient, and a steady run tries again.
    const held = ts.stateSnapshot();
    held.ecu!.egrVanes = { cap: 0.4, hope: 0.3, asked: 0.05, boost: 2e5, spent: 3 };
    for (const transient of [true, false]) {
      const a = new EngineSimulator(cloneConfig(e), { ...opts, transient, warmStart: held });
      const b = new WasmEngineSimulator(cloneConfig(e), { ...opts, transient, warmStart: held });
      expect(a.stateSnapshot().ecu!.egrVanes).toEqual(transient ? held.ecu!.egrVanes : { cap: 0.4, hope: 1, asked: 0, boost: 0, spent: 0 });
      expect(b.stateSnapshot().ecu).toEqual(a.stateSnapshot().ecu);
      expect(b.step()).toEqual(a.step());
      b.free();
    }
    rs.free();
  }, 240000);

  it('moves the EGR of a diesel without variable geometry like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.psa_dw10cted4);
    e.operating = { rpm: 2000, throttle: 0.6 };
    e.turbo!.variableGeometry = false;
    const ts = new EngineSimulator(cloneConfig(e), { trace: false, transient: true });
    const rs = new WasmEngineSimulator(cloneConfig(e), { trace: false, transient: true });
    for (let i = 0; i < 25; i++) expect(rs.step()).toEqual(ts.step());
    expect(rs.stateSnapshot()).toEqual(ts.stateSnapshot());
    expect(ts.stateSnapshot().ecu!.egrVanes).toBeUndefined();
    rs.free();
  }, 120000);

  it('runs a turbo engine on the quick options like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    const opts = { ...quickOptions(e), trace: false, maxCycles: 4 };
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    const r = rs.run();
    expect(r).toEqual(new EngineSimulator(cloneConfig(e), opts).run());
    const heavy = new WasmEngineSimulator(cloneConfig(e), { ...opts, rotorInertia: 1 });
    expect(r.turbo!.speed).not.toBe(heavy.run().turbo!.speed);
    for (const s of [rs, heavy]) s.free();
  });

  it('goes from a settled run into cycles as they come like the TypeScript one', () => {
    const e = cloneConfig(PRESETS.vw_15etsi);
    e.operating.throttle = 0.25;
    const ts = new EngineSimulator(cloneConfig(e), { trace: false });
    const rs = new WasmEngineSimulator(cloneConfig(e), { trace: false });
    expect(rs.run()).toEqual(ts.run());
    for (const s of [ts, rs]) {
      s.beginTransient();
      s.setOperating(e.operating.rpm, 1);
    }
    for (let i = 0; i < 3; i++) expect(rs.step()).toEqual(ts.step());
    rs.free();
  });

  it('runs a few cycles at a time exactly as in one go, and stops where asked', () => {
    const e = cloneConfig(PRESETS.vw_14tsi);
    const opts = { trace: false };
    const whole = new EngineSimulator(cloneConfig(e), opts).run();
    for (const sim of [new EngineSimulator(cloneConfig(e), opts), new WasmEngineSimulator(cloneConfig(e), opts)]) {
      sim.beginRun();
      while (!sim.advanceRun(7));
      expect(sim.finishRun()).toEqual(whole);
    }
    // Stopped early: the same state in both, with the cycles gone through.
    const ts = new EngineSimulator(cloneConfig(e), opts);
    const rs = new WasmEngineSimulator(cloneConfig(e), opts);
    for (const sim of [ts, rs]) {
      sim.beginRun();
      sim.advanceRun(10);
      sim.advanceRun(5);
      expect(sim.runCycles).toBe(15);
    }
    const early = ts.finishRun();
    expect(rs.finishRun()).toEqual(early);
    expect(early.converged).toBe(false);
    expect(early.settling!.imep).toHaveLength(15);
  }, 300000);
});
