//! Engine lab physics core. The modules mirror src/core of the TypeScript app; the
//! functions below are a minimal C ABI for WebAssembly: JSON in, JSON out, one handle
//! per simulator.

pub mod config;
pub mod ecu;
pub mod host;
pub mod jsmath;
pub mod layout;
pub mod models;
pub mod result;
pub mod simulator;
pub mod thermo;

use simulator::EngineSimulator;
use std::cell::RefCell;

thread_local! {
    static SIMS: RefCell<Vec<Option<EngineSimulator>>> = RefCell::new(Vec::new());
    static OUT: RefCell<Vec<u8>> = RefCell::new(Vec::new());
}

fn set_out(bytes: Vec<u8>) {
    OUT.with(|o| *o.borrow_mut() = bytes);
}

fn with_sim<R>(handle: i32, f: impl FnOnce(&mut EngineSimulator) -> R) -> Option<R> {
    SIMS.with(|s| s.borrow_mut().get_mut(handle as usize).and_then(|x| x.as_mut()).map(f))
}

unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    }
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must come from `alloc(len)`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn out_len() -> usize {
    OUT.with(|o| o.borrow().len())
}

/// Build a simulator from a config and options (both JSON). Returns the handle, or -1
/// with the error message in the output buffer.
///
/// # Safety
/// The pointers must address `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn sim_new(cfg: *const u8, cfg_len: usize, opt: *const u8, opt_len: usize) -> i32 {
    let config = match serde_json::from_slice(bytes(cfg, cfg_len)) {
        Ok(c) => c,
        Err(e) => {
            set_out(format!("config: {e}").into_bytes());
            return -1;
        }
    };
    let options = if opt_len == 0 {
        Default::default()
    } else {
        match serde_json::from_slice(bytes(opt, opt_len)) {
            Ok(o) => o,
            Err(e) => {
                set_out(format!("options: {e}").into_bytes());
                return -1;
            }
        }
    };
    match EngineSimulator::new(config, options) {
        Ok(sim) => SIMS.with(|s| {
            let mut s = s.borrow_mut();
            if let Some(i) = s.iter().position(|x| x.is_none()) {
                s[i] = Some(sim);
                i as i32
            } else {
                s.push(Some(sim));
                (s.len() - 1) as i32
            }
        }),
        Err(e) => {
            set_out(e.into_bytes());
            -1
        }
    }
}

#[no_mangle]
pub extern "C" fn sim_free(handle: i32) {
    SIMS.with(|s| {
        if let Some(x) = s.borrow_mut().get_mut(handle as usize) {
            *x = None;
        }
    });
}

fn json_out<T: serde::Serialize>(v: &T) -> i32 {
    match serde_json::to_vec(v) {
        Ok(b) => {
            set_out(b);
            0
        }
        Err(e) => {
            set_out(e.to_string().into_bytes());
            -1
        }
    }
}

/// Run to a steady cycle; the CycleResult JSON goes to the output buffer.
#[no_mangle]
pub extern "C" fn sim_run(handle: i32) -> i32 {
    with_sim(handle, |s| json_out(&s.run())).unwrap_or(-2)
}

/// Start a run that goes a few cycles at a time (`sim_run_advance`, then `sim_run_finish`).
#[no_mangle]
pub extern "C" fn sim_run_begin(handle: i32) -> i32 {
    with_sim(handle, |s| {
        s.begin_run();
        0
    })
    .unwrap_or(-2)
}

/// Up to `cycles` more cycles: 1 once settled or out of cycles, 0 if not yet.
#[no_mangle]
pub extern "C" fn sim_run_advance(handle: i32, cycles: u32) -> i32 {
    with_sim(handle, |s| i32::from(s.advance_run(cycles))).unwrap_or(-2)
}

/// End the run where it is; the CycleResult JSON goes to the output buffer.
#[no_mangle]
pub extern "C" fn sim_run_finish(handle: i32) -> i32 {
    with_sim(handle, |s| json_out(&s.finish_run())).unwrap_or(-2)
}

/// One cycle as it comes (transients).
#[no_mangle]
pub extern "C" fn sim_step(handle: i32, trace: i32) -> i32 {
    with_sim(handle, |s| json_out(&s.step(trace != 0))).unwrap_or(-2)
}

/// The warm-start state JSON.
#[no_mangle]
pub extern "C" fn sim_snapshot(handle: i32) -> i32 {
    with_sim(handle, |s| json_out(&s.state_snapshot())).unwrap_or(-2)
}

/// Cycles as they come from here on, after a run (knock control acts like a real one).
#[no_mangle]
pub extern "C" fn sim_begin_transient(handle: i32) -> i32 {
    with_sim(handle, |s| {
        s.begin_transient();
        0
    })
    .unwrap_or(-2)
}

#[no_mangle]
pub extern "C" fn sim_set_operating(handle: i32, rpm: f64, pedal: f64) -> i32 {
    with_sim(handle, |s| {
        s.set_operating(rpm, pedal);
        0
    })
    .unwrap_or(-2)
}

#[no_mangle]
pub extern "C" fn sim_set_fuel_cut(handle: i32, on: i32) -> i32 {
    with_sim(handle, |s| {
        s.fuel_cut = on != 0;
        0
    })
    .unwrap_or(-2)
}

/// Torque intervention: spark retard from the map (degrees) and diesel fuel scale.
#[no_mangle]
pub extern "C" fn sim_set_intervention(handle: i32, retard: f64, fuel_scale: f64) -> i32 {
    with_sim(handle, |s| {
        s.spark_retard = retard;
        s.fuel_scale = fuel_scale;
        0
    })
    .unwrap_or(-2)
}

/// The crank-angle step in use (degrees).
#[no_mangle]
pub extern "C" fn sim_step_size(handle: i32) -> f64 {
    with_sim(handle, |s| s.h).unwrap_or(f64::NAN)
}

/// Length of the ODE state vector.
#[no_mangle]
pub extern "C" fn sim_state_len(handle: i32) -> i32 {
    with_sim(handle, |s| s.y.len() as i32).unwrap_or(-2)
}

/// Accepted and rejected steps in the last cycle (adaptive step only).
#[no_mangle]
pub extern "C" fn sim_cycle_steps(handle: i32) -> f64 {
    with_sim(handle, |s| s.cycle_steps as f64 + s.cycle_rejects as f64 / 1e4).unwrap_or(f64::NAN)
}

