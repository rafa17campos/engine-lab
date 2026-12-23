//! Engine lab, wave lab: what a pressure pulse does in a pipe, and a cylinder between two pipes. Rust only: there is no
//! TypeScript twin, the reference is the exact solutions in tests/. Nothing here feeds the
//! engine simulator, its maps or its calibrations.

pub mod cylinder;
pub mod network;
pub mod pipe;

use cylinder::{Banks, Burn, Cycle, CylinderWall, Duct, Engine, EngineSpec, Far, Port, Valve};
use pipe::{simple_wave, End, Pipe, State, Wall, R_AIR};
use std::cell::RefCell;

/// A pipe of gas at rest with one pulse in it, running to the right.
#[derive(Clone, Copy, Debug)]
pub struct PulseSpec {
    /// m.
    pub length: f64,
    /// Diameter at the left and right ends, m (a cone between them).
    pub d_left: f64,
    pub d_right: f64,
    /// Gas temperature (K) and ratio of specific heats.
    pub t: f64,
    pub gamma: f64,
    pub left_open: bool,
    pub right_open: bool,
    /// Pressure around the pipe and in it, Pa.
    pub p0: f64,
    /// Height of the pulse over p0, Pa (negative: a suction pulse).
    pub pulse: f64,
    /// Middle and half-width of the pulse, m.
    pub centre: f64,
    pub half_width: f64,
    /// s.
    pub duration: f64,
    pub cells: usize,
    pub frames: usize,
}

/// Smooth hump, 1 at 0 and 0 (with no slope) from 1 on.
fn hump(z: f64) -> f64 {
    if z.abs() >= 1.0 {
        0.0
    } else {
        let c = (std::f64::consts::FRAC_PI_2 * z).cos();
        c * c
    }
}

pub fn pulse_pipe(s: &PulseSpec) -> Pipe {
    let rest = State { rho: s.p0 / (R_AIR * s.t), u: 0.0, p: s.p0 };
    let end = |open: bool| if open { End::Open { p: s.p0, t: s.t } } else { End::Closed };
    Pipe::new(
        s.length,
        s.cells,
        s.gamma,
        end(s.left_open),
        end(s.right_open),
        |x| {
            let d = s.d_left + (s.d_right - s.d_left) * x / s.length;
            std::f64::consts::FRAC_PI_4 * d * d
        },
        |x| simple_wave(&rest, s.p0 + s.pulse * hump((x - s.centre) / s.half_width), 1.0, s.gamma),
    )
}

/// Gauge pressure (Pa) by frame and cell, the first frame at time 0 and the last at `duration`.
pub fn run_pulse(s: &PulseSpec) -> Option<Vec<f32>> {
    let positive = [s.length, s.d_left, s.d_right, s.t, s.gamma - 1.0, s.p0, s.p0 + s.pulse, s.half_width, s.duration];
    if positive.iter().any(|v| !(v.is_finite() && *v > 0.0)) || !s.centre.is_finite() || !(8..=2000).contains(&s.cells) || !(2..=4000).contains(&s.frames) {
        return None;
    }
    let mut pipe = pulse_pipe(s);
    let mut out = Vec::with_capacity(s.cells * s.frames);
    for f in 0..s.frames {
        if f > 0 {
            pipe.advance(s.duration / (s.frames - 1) as f64);
        }
        out.extend((0..s.cells).map(|i| (pipe.state(i).p - s.p0) as f32));
    }
    out.iter().all(|v| v.is_finite()).then_some(out)
}

/// Most cylinders an engine may have, and the room its figures take (see `engine_of`).
pub const MAX_CYLINDERS: usize = 16;
pub const ENGINE_FIGURES: usize = 51 + 2 * MAX_CYLINDERS;
/// Crank degrees of the trace, one value each, from -180 to 540 with both ends.
pub const TRACE: usize = 721;

/// The engine from its figures in SI units and degrees (waveLab.ts writes them in this order):
/// 51 of them and then, for each cylinder, its firing angle and, after all those, its bank.
/// None if they make no sense.
pub fn engine_of(v: &[f64; ENGINE_FIGURES]) -> Option<EngineSpec> {
    let mut next = v.iter().copied();
    let mut n = || next.next().unwrap_or(f64::NAN);
    let (bore, stroke, rod, compression) = (n(), n(), n(), n());
    let mut valve = || Valve { count: n(), diameter: n(), max_lift: n(), open: n(), close: n(), cd: n(), racing_cam: n() > 0.0, racing_port: n() > 0.0 };
    let (intake_valve, exhaust_valve) = (valve(), valve());
    let duct = |length: f64, diameter: f64, friction: f64, temperature: f64| Duct {
        length,
        diameter,
        // 1 cm cells, but at least 8 and at most 300; temperature 0: no heat.
        cells: (length * 100.0).round().clamp(8.0, 300.0) as usize,
        wall: Wall { friction, temperature: (temperature > 0.0).then_some(temperature), heat_factor: 1.0 },
    };
    let intake = duct(n(), n(), n(), n());
    let exhaust = duct(n(), n(), n(), n());
    let (p0, t0, air_t) = (n(), n(), n());
    let mut volumes = [[0.0; 4]; 2];
    volumes.iter_mut().flatten().for_each(|x| *x = n());
    let down = duct(n(), n(), exhaust.wall.friction, 700.0);
    let share = n();
    let burn = Burn { start: n(), duration: n(), a: n(), m: n(), heat_per_air: n() };
    let wall = CylinderWall { temperature: n(), factor: n() };
    let (rpm, count) = (n(), n());
    if !(1.0..=MAX_CYLINDERS as f64).contains(&count) {
        return None;
    }
    let offsets: Vec<f64> = (0..count as usize).map(|_| n()).collect();
    let of: Vec<usize> = (0..count as usize).map(|_| n() as usize).collect();
    let far = |[volume, area, p, t]: [f64; 4]| Far::Volume { volume, area, p, t, hold: true };
    let mut positive = vec![bore, stroke, compression - 1.0, rod - 0.5 * stroke, intake.length, intake.diameter, exhaust.length, exhaust.diameter, p0, t0, air_t, burn.duration, rpm, 0.5 - share];
    positive.extend(volumes.iter().flatten());
    let banks = (share > 0.0).then(|| Banks { of, share, pipe: down });
    if banks.is_some() {
        positive.extend([down.length, down.diameter]);
    }
    for v in [&intake_valve, &exhaust_valve] {
        positive.extend([v.count, v.diameter, v.open + v.close + 180.0]);
    }
    if !v.iter().all(|x| x.is_finite()) || !positive.iter().all(|x| *x > 0.0) {
        return None;
    }
    Some(EngineSpec {
        offsets,
        banks,
        bore,
        stroke,
        rod,
        compression,
        intake_valve,
        exhaust_valve,
        intake,
        exhaust,
        gamma: 1.35,
        p0,
        t0,
        air_t,
        inlet: far(volumes[0]),
        outlet: far(volumes[1]),
        burn: Some(burn),
        wall: Some(wall),
        port: Some(Port { length: 0.1, temperature: 400.0 }),
        rpm,
    })
}

/// Runs an engine until its cycles repeat. Returns filling, indicated mean pressure (Pa), cycles,
/// whether it settled (1 or 0) and the mean pressures of plenum and collector (Pa), then three
/// traces of TRACE values (Pa): cylinder 1's intake pipe and exhaust pipe next to their valves,
/// and the cylinder itself.
pub fn run_engine(spec: EngineSpec) -> Option<Vec<f32>> {
    let swept = spec.swept() * spec.offsets.len() as f64;
    let mut e = Engine::new(spec);
    let (c, cycles, settled) = e.settle(1e-3, 80)?;
    let mut traces = [Vec::with_capacity(TRACE), Vec::with_capacity(TRACE), Vec::with_capacity(TRACE)];
    let from = e.angle;
    for d in 0..TRACE {
        if d > 0 && !e.advance(from + d as f64, &mut Cycle::default()) {
            return None;
        }
        traces[0].push(e.intake(0).state(e.intake(0).cells() - 1).p as f32);
        traces[1].push(e.exhaust(0).state(0).p as f32);
        traces[2].push(e.cylinder(0).0 as f32);
    }
    let mut out = vec![c.filling as f32, (c.work / swept) as f32, cycles as f32, if settled { 1.0 } else { 0.0 }, c.plenum as f32, c.collector as f32];
    traces.iter().for_each(|t| out.extend(t));
    out.iter().all(|v| v.is_finite()).then_some(out)
}

/// Where to write the ENGINE_FIGURES figures before `engine_run`.
#[no_mangle]
pub extern "C" fn in_ptr() -> *mut f64 {
    IN.with(|i| i.borrow_mut().as_mut_ptr())
}

/// Runs the engine written at `in_ptr` and returns how many values `out_ptr` points to, 0 if
/// the figures make no sense.
#[no_mangle]
pub extern "C" fn engine_run() -> usize {
    let data = IN.with(|i| engine_of(&i.borrow())).and_then(run_engine).unwrap_or_default();
    OUT.with(|o| {
        *o.borrow_mut() = data;
        o.borrow().len()
    })
}

thread_local! {
    static OUT: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static IN: RefCell<[f64; ENGINE_FIGURES]> = const { RefCell::new([0.0; ENGINE_FIGURES]) };
}

/// Runs a pulse (see PulseSpec) and returns how many values `out_ptr` points to, 0 if the
/// figures make no sense.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn pulse_run(length: f64, d_left: f64, d_right: f64, t: f64, gamma: f64, left_open: i32, right_open: i32, p0: f64, pulse: f64, centre: f64, half_width: f64, duration: f64, cells: usize, frames: usize) -> usize {
    let spec = PulseSpec { length, d_left, d_right, t, gamma, left_open: left_open != 0, right_open: right_open != 0, p0, pulse, centre, half_width, duration, cells, frames };
    let data = run_pulse(&spec).unwrap_or_default();
    OUT.with(|o| {
        *o.borrow_mut() = data;
        o.borrow().len()
    })
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *const f32 {
    OUT.with(|o| o.borrow().as_ptr())
}
