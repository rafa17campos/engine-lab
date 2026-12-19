//! Cylinder layout and the firing it gives, as src/core/layout.ts (see there).

use crate::config::EngineConfig;

fn inline_pins(m: usize) -> Option<&'static [f64]> {
    match m {
        1 => Some(&[0.0]),
        2 => Some(&[0.0, 180.0]),
        3 => Some(&[0.0, 240.0, 120.0]),
        4 => Some(&[0.0, 180.0, 180.0, 0.0]),
        5 => Some(&[0.0, 144.0, 288.0, 72.0, 216.0]),
        6 => Some(&[0.0, 240.0, 120.0, 120.0, 240.0, 0.0]),
        _ => None,
    }
}
const CROSS_PLANE: [f64; 4] = [0.0, 90.0, 270.0, 180.0];

fn modulo(x: f64, m: f64) -> f64 {
    ((x % m) + m) % m
}

/// Two banks (V or boxer with an even count and pins for half of it), or one.
pub fn has_banks(e: &EngineConfig) -> bool {
    let n = e.cylinders.count;
    match &e.cylinders.layout {
        Some(l) => l.kind != "inline" && n >= 2 && n % 2 == 0 && inline_pins(n / 2).is_some(),
        None => false,
    }
}

/// Bank of each cylinder: 0 (A) or 1 (B).
pub fn cylinder_banks(e: &EngineConfig) -> Vec<usize> {
    let n = e.cylinders.count;
    let banked = has_banks(e);
    (0..n).map(|i| if banked && i >= n / 2 { 1 } else { 0 }).collect()
}

/// Angle between the banks, deg: 0 in line, 180 boxer.
pub fn bank_angle(e: &EngineConfig) -> f64 {
    if !has_banks(e) {
        return 0.0;
    }
    let l = e.cylinders.layout.as_ref().unwrap();
    if l.kind == "boxer" { 180.0 } else { l.bank_angle.unwrap_or(90.0) }
}

/// Evenly spaced firing in the firing order.
pub fn even_offsets(e: &EngineConfig) -> Vec<f64> {
    let n = e.cylinders.count;
    let order: Vec<usize> = if e.cylinders.firing_order.len() == n { e.cylinders.firing_order.clone() } else { (1..=n).collect() };
    let mut offsets = vec![0.0; n];
    for (slot, &cyl) in order.iter().enumerate() {
        offsets[cyl - 1] = (slot as f64 * 720.0) / n as f64;
    }
    offsets
}

/// Crank angle of each cylinder's firing TDC, 0-720, cylinder 1 at 0.
pub fn firing_offsets(e: &EngineConfig) -> Vec<f64> {
    let crank = e.cylinders.layout.as_ref().and_then(|l| l.crank.clone()).unwrap_or_else(|| "even".to_string());
    let kind = e.cylinders.layout.as_ref().map_or("inline".to_string(), |l| l.kind.clone());
    if !has_banks(e) || (kind == "v" && crank == "even") {
        return even_offsets(e);
    }
    let n = e.cylinders.count;
    let m = n / 2;
    let alpha = bank_angle(e);
    let pins: &[f64] = if kind == "v" && crank == "cross" && m == 4 { &CROSS_PLANE } else { inline_pins(m).unwrap() };
    let pin_b = if kind == "boxer" { 180.0 } else { 0.0 };
    let tdc: Vec<f64> = (0..n).map(|i| if i < m { modulo(-alpha / 2.0 - pins[i], 360.0) } else { modulo(alpha / 2.0 - pins[i - m] - pin_b, 360.0) }).collect();
    let mut best: Vec<f64> = Vec::new();
    let (mut best_min, mut best_max) = (-1.0f64, f64::INFINITY);
    let mut times = vec![0.0; n];
    for mask in 0..(1usize << (n - 1)) {
        for i in 0..n {
            times[i] = tdc[i] + if i > 0 && (mask >> (i - 1)) & 1 == 1 { 360.0 } else { 0.0 };
        }
        let mut s: Vec<f64> = times.iter().map(|&t| modulo(t - times[0], 720.0)).collect();
        s.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let (mut lo, mut hi) = (f64::INFINITY, 0.0f64);
        for k in 0..n {
            let gap = (if k + 1 < n { s[k + 1] } else { s[0] + 720.0 }) - s[k];
            lo = lo.min(gap);
            hi = hi.max(gap);
        }
        if lo > best_min + 1e-9 || ((lo - best_min).abs() <= 1e-9 && hi < best_max - 1e-9) {
            best_min = lo;
            best_max = hi;
            best = times.iter().map(|&t| modulo(t - times[0], 720.0)).collect();
        }
    }
    best
}
