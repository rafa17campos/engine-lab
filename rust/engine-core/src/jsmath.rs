//! Math functions with JavaScript's semantics.
//!
//! `exp`, `ln`, `pow`, `sin`, `cos` and `cbrt` come from JavaScript's `Math` with the
//! `js-math` feature (bit-for-bit parity with the TypeScript simulator), otherwise from
//! Rust's libm. `max`/`min`/`sign`/`round` follow `Math.max` etc. (NaN propagates, the
//! sign of zero), which Rust's own methods do not.

#[cfg(feature = "js-math")]
mod imp {
    #[link(wasm_import_module = "math")]
    extern "C" {
        #[link_name = "exp"]
        fn js_exp(x: f64) -> f64;
        #[link_name = "log"]
        fn js_log(x: f64) -> f64;
        #[link_name = "pow"]
        fn js_pow(x: f64, y: f64) -> f64;
        #[link_name = "sin"]
        fn js_sin(x: f64) -> f64;
        #[link_name = "cos"]
        fn js_cos(x: f64) -> f64;
        #[link_name = "cbrt"]
        fn js_cbrt(x: f64) -> f64;
    }
    #[inline]
    pub fn exp(x: f64) -> f64 { unsafe { js_exp(x) } }
    #[inline]
    pub fn ln(x: f64) -> f64 { unsafe { js_log(x) } }
    #[inline]
    pub fn pow(x: f64, y: f64) -> f64 { unsafe { js_pow(x, y) } }
    #[inline]
    pub fn sin(x: f64) -> f64 { unsafe { js_sin(x) } }
    #[inline]
    pub fn cos(x: f64) -> f64 { unsafe { js_cos(x) } }
    #[inline]
    pub fn cbrt(x: f64) -> f64 { unsafe { js_cbrt(x) } }
}

#[cfg(not(feature = "js-math"))]
mod imp {
    #[inline]
    pub fn exp(x: f64) -> f64 { x.exp() }
    #[inline]
    pub fn ln(x: f64) -> f64 { x.ln() }
    #[inline]
    pub fn pow(x: f64, y: f64) -> f64 { x.powf(y) }
    #[inline]
    pub fn sin(x: f64) -> f64 { x.sin() }
    #[inline]
    pub fn cos(x: f64) -> f64 { x.cos() }
    #[inline]
    pub fn cbrt(x: f64) -> f64 { x.cbrt() }
}

pub use imp::*;

/// `Math.max(a, b)`.
#[inline]
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a == 0.0 && a.is_sign_negative() {
        b
    } else {
        a
    }
}

/// `Math.min(a, b)`.
#[inline]
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a == 0.0 && a.is_sign_positive() {
        b
    } else {
        a
    }
}

/// `Math.min(Math.max(v, lo), hi)`, the usual clamp written that way in the TypeScript.
#[inline]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    min(max(v, lo), hi)
}

/// `Math.sign(x)`.
#[inline]
pub fn sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

/// `Math.round(x)`: halves round up.
#[inline]
pub fn round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// `Math.sqrt` is IEEE-exact in both languages.
#[inline]
pub fn sqrt(x: f64) -> f64 {
    x.sqrt()
}

pub const PI: f64 = std::f64::consts::PI;
