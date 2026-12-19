//! Calls out to the page that hosts the module (WebAssembly only; nothing elsewhere).

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "host")]
extern "C" {
    #[link_name = "cycle"]
    fn host_cycle(imep: f64, air: f64, turbo_speed: f64, wastegate: f64, knock_retard: f64);
}

/// One more cycle of `run` (live progress of a slow point). NaN for what the engine lacks.
#[inline]
pub fn cycle(imep: f64, air: f64, turbo_speed: f64, wastegate: f64, knock_retard: f64) {
    #[cfg(target_arch = "wasm32")]
    unsafe {
        host_cycle(imep, air, turbo_speed, wastegate, knock_retard)
    }
    #[cfg(not(target_arch = "wasm32"))]
    let _ = (imep, air, turbo_speed, wastegate, knock_retard);
}
