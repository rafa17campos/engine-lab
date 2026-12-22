//! Engine lab, wave lab: what a pressure pulse does in a pipe. Rust only: there is no
//! TypeScript twin, the reference is the exact solutions in tests/. Nothing here feeds the
//! engine simulator, its maps or its calibrations.

pub mod cylinder;
pub mod pipe;

use pipe::{simple_wave, End, Pipe, State, R_AIR};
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

thread_local! {
    static OUT: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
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
