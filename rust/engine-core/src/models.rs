//! Submodels: slider-crank geometry, valve lift, orifice flow, Wiebe burn and flame
//! speed, heat transfer, friction, ignition delay, knock delay and the pollutant and
//! aftertreatment laws. Mirrors src/core/{geometry,valves,flow,emissions}.ts and models/.

use crate::config::ValveSpec;
use crate::jsmath as m;
use crate::thermo::{Fuel, I_CO, I_CO2, I_O2, NS};

// ------------------------------------------------------------------ geometry

pub struct CylinderGeometry {
    pub bore: f64,
    pub stroke: f64,
    pub rod: f64,
    pub piston_area: f64,
    pub displaced: f64,
    pub clearance: f64,
    a: f64,
}

impl CylinderGeometry {
    pub fn new(bore: f64, stroke: f64, rod: f64, compression_ratio: f64) -> Self {
        let piston_area = (m::PI / 4.0) * bore * bore;
        let displaced = piston_area * stroke;
        CylinderGeometry { bore, stroke, rod, piston_area, displaced, clearance: displaced / (compression_ratio - 1.0), a: stroke / 2.0 }
    }

    pub fn piston_travel(&self, deg: f64) -> f64 {
        let th = (deg * m::PI) / 180.0;
        let s = m::sin(th);
        self.a + self.rod - (self.a * m::cos(th) + m::sqrt(m::max(self.rod * self.rod - self.a * self.a * s * s, 0.0)))
    }

    #[inline]
    pub fn volume(&self, deg: f64) -> f64 {
        self.clearance + self.piston_area * self.piston_travel(deg)
    }

    /// Volume, m3, and its rate, m3 per degree, from one sine and cosine.
    pub fn volume_and_rate(&self, deg: f64) -> (f64, f64) {
        let th = (deg * m::PI) / 180.0;
        let s = m::sin(th);
        let c = m::cos(th);
        let root = m::sqrt(m::max(self.rod * self.rod - self.a * self.a * s * s, 1e-12));
        let v = self.clearance + self.piston_area * (self.a + self.rod - (self.a * c + root));
        (v, (self.piston_area * (self.a * s * (1.0 + (self.a * c) / root)) * m::PI) / 180.0)
    }

    #[inline]
    pub fn wall_area(&self, volume: f64) -> f64 {
        2.0 * self.piston_area + (4.0 * volume) / self.bore
    }

    /// Wall area averaged over a revolution, m2.
    pub fn mean_wall_area(&self) -> f64 {
        let mut s = 0.0;
        for i in 0..360 {
            s += self.wall_area(self.volume(i as f64));
        }
        s / 360.0
    }
}

/// `((x % 720) + 720) % 720`, the same number without the divisions where x is near the range.
#[inline]
pub fn positive_mod(x: f64) -> f64 {
    let r = if x > -720.0 && x < 720.0 {
        x
    } else if x >= 720.0 && x < 1440.0 {
        x - 720.0
    } else {
        x % 720.0
    };
    let s = r + 720.0;
    if s < 720.0 {
        s
    } else if s < 1440.0 {
        s - 720.0
    } else {
        s % 720.0
    }
}

/// Wrap an angle into [-180, 540): one four-stroke cycle starting at intake BDC.
#[inline]
pub fn wrap_cycle(deg: f64) -> f64 {
    positive_mod(deg + 180.0) - 180.0
}

// ------------------------------------------------------------------ valves

/// Intake lift of the 2008 Honda RA808E Formula 1 V8: cam angle, degrees, and lift, mm, read off fig. 7 of
/// Hayakawa et al., Development of Valvetrain for Formula One Engine (Honda R&D Technical Review,
/// F1 Special, 2009), ramps off.
#[rustfmt::skip]
const RACING_CAM: [(f64, f64); 27] = [
    (39.0, 0.0), (45.0, 0.2), (52.0, 0.65), (60.0, 1.6), (66.0, 2.6), (75.0, 4.7), (80.0, 5.9), (85.0, 7.5), (90.0, 8.7),
    (95.0, 9.9), (100.0, 11.0), (105.0, 12.0), (110.0, 12.7), (116.0, 13.2), (122.0, 13.3), (128.0, 13.15), (135.0, 12.5), (140.0, 11.8),
    (146.0, 10.8), (152.0, 9.5), (157.0, 8.2), (163.0, 6.5), (170.0, 4.5), (175.0, 3.0), (180.0, 1.7), (184.0, 1.0), (194.0, 0.0),
];
const RACING_CAM_START: f64 = 39.0;
const RACING_CAM_SPAN: f64 = 155.0;
const RACING_CAM_PEAK: f64 = 13.3;
/// Lift over valve diameter and discharge coefficient on the curtain area, both intake valves open,
/// measured on the head of a high performance engine (stroke/bore 0.431): Algieri, Fluid dynamic
/// efficiency of a high performance multi-valve internal combustion engine during the intake phase,
/// Thermal Science 17 (2013) 25, fig. 3. Not measured past 0.4, where the area is held: more lift adds nothing.
#[rustfmt::skip]
const RACING_PORT_LIMIT: f64 = 0.4;
const RACING_PORT: [(f64, f64); 15] = [
    (0.05, 0.676), (0.075, 0.688), (0.1, 0.685), (0.125, 0.67), (0.15, 0.648), (0.175, 0.633), (0.2, 0.612), (0.225, 0.585),
    (0.25, 0.556), (0.275, 0.524), (0.3, 0.498), (0.325, 0.473), (0.35, 0.451), (0.375, 0.43), (0.4, 0.41),
];

/// Straight lines between the points of a table; its end values outside.
fn table(t: &[(f64, f64)], x: f64) -> f64 {
    if x <= t[0].0 {
        return t[0].1;
    }
    for i in 1..t.len() {
        if x <= t[i].0 {
            return t[i - 1].1 + ((t[i].1 - t[i - 1].1) * (x - t[i - 1].0)) / (t[i].0 - t[i - 1].0);
        }
    }
    t[t.len() - 1].1
}

pub struct Valve {
    pub spec: ValveSpec,
    pub open_angle: f64,
    pub duration: f64,
}

impl Valve {
    pub fn new(spec: ValveSpec, intake: bool) -> Self {
        let open_angle = if intake { 360.0 - spec.open } else { 180.0 - spec.open };
        let duration = spec.open + 180.0 + spec.close;
        Valve { spec, open_angle, duration }
    }

    #[inline]
    pub fn close_angle(&self) -> f64 {
        self.open_angle + self.duration
    }

    #[inline]
    pub fn lift(&self, deg: f64) -> f64 {
        let d = positive_mod(deg - self.open_angle);
        if d >= self.duration {
            return 0.0;
        }
        if self.spec.cam.is_some() {
            return (self.spec.max_lift * table(&RACING_CAM, RACING_CAM_START + (RACING_CAM_SPAN * d) / self.duration)) / RACING_CAM_PEAK;
        }
        let s = m::sin((m::PI * d) / self.duration);
        self.spec.max_lift * s * m::sqrt(s)
    }

    /// Effective flow area (Cd included) at a lift: curtain area, limited by the port throat.
    #[inline]
    pub fn area_at_lift(&self, l: f64) -> f64 {
        if l <= 0.0 {
            return 0.0;
        }
        let d = self.spec.diameter;
        let curtain = m::PI * d * l;
        if self.spec.port.is_some() {
            let l = m::min(l, RACING_PORT_LIMIT * d);
            return self.spec.count * (m::PI * d * l) * table(&RACING_PORT, l / d);
        }
        let port = 0.85 * (m::PI / 4.0) * d * d;
        self.spec.count * self.spec.cd * m::min(curtain, port)
    }
}

// ------------------------------------------------------------------ flow

/// Quasi-steady compressible flow through a restriction, kg/s (linearised near ratio 1).
pub fn orifice_mass_flow(area: f64, p_up: f64, t_up: f64, r_up: f64, gamma: f64, p_down: f64) -> f64 {
    if area <= 0.0 || p_up <= 0.0 {
        return 0.0;
    }
    let pr = p_down / p_up;
    let g = gamma;
    let base = (area * p_up) / m::sqrt(r_up * t_up);
    // No gas chokes above a pressure ratio of 0.61 (0.607 as gamma goes to 1).
    if pr < 0.61 {
        let b = 2.0 / (g + 1.0);
        let crit = m::pow(b, g / (g - 1.0));
        // Sonic: sqrt(g) b^((g+1)/(2(g-1))), written with the power already at hand.
        if pr <= crit {
            return base * m::sqrt(g * b) * (crit / b);
        }
    }
    let psi = |x: f64| {
        let y = m::pow(x, 1.0 / g);
        m::sqrt(m::max(((2.0 * g) / (g - 1.0)) * (y * y - x * y), 0.0))
    };
    const LIN: f64 = 0.98;
    if pr > LIN {
        return base * psi(LIN) * ((1.0 - pr) / (1.0 - LIN));
    }
    base * psi(pr)
}

pub const IDLE_BYPASS_PER_DISPLACEMENT: f64 = 5.6e-3;

pub fn throttle_area(diameter: f64, opening: f64, displacement: f64) -> f64 {
    let phi0 = (7.0 * m::PI) / 180.0;
    let phi = phi0 + m::min(m::max(opening, 0.0), 1.0) * (m::PI / 2.0 - phi0);
    let full = (m::PI / 4.0) * diameter * diameter;
    let leak = IDLE_BYPASS_PER_DISPLACEMENT * displacement;
    m::max(full * (1.0 - m::cos(phi) / m::cos(phi0)), 0.0) + leak
}

// ------------------------------------------------------------------ combustion

pub fn wiebe(theta: f64, start: f64, duration: f64, a: f64, mm: f64) -> f64 {
    if theta <= start {
        return 0.0;
    }
    let z = (theta - start) / duration;
    1.0 - m::exp(-a * m::pow(z, mm + 1.0))
}

pub fn wiebe_rate(theta: f64, start: f64, duration: f64, a: f64, mm: f64) -> f64 {
    if theta <= start {
        return 0.0;
    }
    let z = (theta - start) / duration;
    if z > 2.0 {
        return 0.0;
    }
    ((a * (mm + 1.0)) / duration) * m::pow(z, mm) * m::exp(-a * m::pow(z, mm + 1.0))
}

pub fn wiebe_angle(fraction: f64, duration: f64, a: f64, mm: f64) -> f64 {
    duration * m::pow(-m::ln(1.0 - fraction) / a, 1.0 / (mm + 1.0))
}

pub fn laminar_flame_speed(fuel: &Fuel, phi: f64, tu: f64, p: f64, residual: f64) -> f64 {
    let fs = &fuel.flame_speed;
    let s0 = m::max(fs.bm + fs.bphi * m::pow(phi - fs.phi_m, 2.0), 0.02);
    let alpha = 2.18 - 0.8 * (phi - 1.0);
    let beta = -0.16 + 0.22 * (phi - 1.0);
    let dilution = m::max(1.0 - 2.1 * residual, 0.05);
    s0 * m::pow(tu / 298.0, alpha) * m::pow(p / 101325.0, beta) * dilution
}

pub fn burn_duration(ref_duration: f64, fuel: &Fuel, rpm: f64, phi: f64, tu: f64, p: f64, residual: f64) -> f64 {
    let sl = laminar_flame_speed(fuel, phi, tu, p, residual);
    let sl_ref = laminar_flame_speed(fuel, 1.0, 650.0, 12e5, 0.08);
    ref_duration * m::pow(rpm / 3000.0, 0.25) * m::pow(sl_ref / sl, 0.5)
}

pub fn chen_flynn_fmep(a: f64, b: f64, c: f64, d: f64, p_max: f64, mean_piston_speed: f64) -> f64 {
    let bar = a + b * (p_max / 1e5) + c * mean_piston_speed + d * mean_piston_speed * mean_piston_speed;
    bar * 1e5
}

pub fn ignition_delay_degrees(cetane: f64, p: f64, t: f64, mean_piston_speed: f64) -> f64 {
    let ea = 618840.0 / (cetane + 25.0);
    let bar = p / 1e5;
    let pressure_term = m::pow(21.2 / m::max(bar - 12.4, 0.5), 0.63);
    (0.36 + 0.22 * mean_piston_speed) * m::exp(ea * (1.0 / (8.3143 * t) - 1.0 / 17190.0) * pressure_term)
}

pub fn autoignition_delay(octane: f64, p: f64, tu: f64) -> f64 {
    17.68e-3 * m::pow(octane / 100.0, 3.402) * m::pow(p / 101325.0, -1.7) * m::exp(3800.0 / tu)
}

// ------------------------------------------------------------------ emissions

const RU: f64 = 8.314462618;
pub const M_NO2: f64 = 46.0055e-3;
pub const M_CO: f64 = 28.0101e-3;
pub const M_HC1: f64 = 13.87e-3;
pub const FREEZE_T: f64 = 2300.0;

pub fn mole_fractions(n: &[f64; NS]) -> [f64; NS] {
    let mut tot = 0.0;
    for k in 0..NS {
        tot += n[k];
    }
    let mut x = [0.0; NS];
    for k in 0..NS {
        x[k] = if tot > 0.0 { n[k] / tot } else { 0.0 };
    }
    x
}

pub fn co2_dissociation(x: &[f64; NS], t: f64, p: f64) -> f64 {
    let kp = m::exp(-283000.0 / (RU * t) + 86.5 / RU) / m::sqrt(p / 101325.0);
    let (co2, co, o2) = (x[I_CO2], x[I_CO], x[I_O2]);
    let mut lo = 0.0;
    let mut hi = co2 / 2.0;
    if hi <= 0.0 {
        return 0.0;
    }
    for _ in 0..40 {
        let d = 0.5 * (lo + hi);
        let f = (co + 2.0 * d) * m::sqrt(o2 + d) - kp * (co2 - 2.0 * d);
        if f > 0.0 {
            hi = d;
        } else {
            lo = d;
        }
    }
    0.5 * (lo + hi)
}

pub fn dissociated_temperature(x: &[f64; NS], t0: f64, p: f64) -> f64 {
    let (co2, co, o2) = (x[I_CO2], x[I_CO], x[I_O2]);
    if t0 < 2000.0 || co2 <= 0.0 {
        return t0;
    }
    // t = t0 - K d with d the split of co2_dissociation at that t: one root in d, by Newton kept in its bracket.
    let k = (2.0 * 283e3 * 1.6) / 42.0;
    let scale = m::sqrt(p / 101325.0);
    let mut lo = 0.0;
    let mut hi = m::min(co2 / 2.0, (t0 - 1800.0) / k);
    let mut d = 0.5 * hi;
    for _ in 0..40 {
        let t = t0 - k * d;
        let kp = m::exp(-283000.0 / (RU * t) + 86.5 / RU) / scale;
        let root = m::sqrt(o2 + d);
        let f = (co + 2.0 * d) * root - kp * (co2 - 2.0 * d);
        if f > 0.0 {
            hi = d;
        } else {
            lo = d;
        }
        let slope = 2.0 * root + (0.5 * (co + 2.0 * d)) / root + 2.0 * kp + kp * (co2 - 2.0 * d) * ((283000.0 * k) / (RU * t * t));
        let mut next = d - f / slope;
        if !(next > lo && next < hi) {
            next = 0.5 * (lo + hi);
        }
        let moved = (next - d).abs();
        d = next;
        if moved < 1e-10 {
            break;
        }
    }
    t0 - k * d
}

pub fn zeldovich_rate(t: f64, p: f64, x_o2: f64, x_n2: f64, x_no: f64) -> f64 {
    if t < 1500.0 || x_o2 <= 0.0 {
        return 0.0;
    }
    let c = p / (RU * t) * 1e-6;
    let o2 = x_o2 * c;
    let n2 = x_n2 * c;
    let forward = (6e16 / m::sqrt(t)) * m::exp(-69090.0 / t) * m::sqrt(o2) * n2;
    let x_eq = m::sqrt(20.3 * m::exp(-21650.0 / t) * x_o2 * x_n2);
    if x_eq <= 0.0 {
        return 0.0;
    }
    let alpha = x_no / x_eq;
    let k1f = 7.6e13 * m::exp(-38000.0 / t);
    let k2r = 1.5e9 * t * m::exp(-19500.0 / t);
    let r1r2 = (k1f * n2) / (k2r * x_eq * c);
    ((forward * (1.0 - alpha * alpha)) / (1.0 + alpha * r1r2)) * 1e6
}

pub fn hc_extra_fraction(lambda: f64, residual: f64) -> f64 {
    0.08 * m::max(0.0, lambda - 1.2) + 0.03 * m::max(0.0, residual - 0.2)
}

fn logistic(x: f64) -> f64 {
    1.0 / (1.0 + m::exp(-x))
}

/// Warm three-way catalyst conversion (co, hc, nox) vs exhaust lambda.
pub fn twc_window(lambda: f64) -> (f64, f64, f64) {
    let nox = 0.99 * logistic((1.008 - lambda) / 0.002);
    let co = 0.99 * logistic((lambda - 0.993) / 0.002);
    let hc = 0.98 * logistic((lambda - 0.99) / 0.003);
    (co, hc, nox)
}

pub fn light_off(t: f64) -> f64 {
    logistic((t - 520.0) / 25.0)
}

pub fn viscosity(t: f64) -> f64 {
    (1.458e-6 * t * m::sqrt(t)) / (t + 110.4)
}

#[derive(Clone, Copy, Debug)]
pub struct PorousLaw {
    pub r_lin: f64,
    pub k_quad: f64,
}

pub fn porous_mass_flow(law: &PorousLaw, dp: f64, rho: f64, t: f64) -> f64 {
    let a = viscosity(t) * law.r_lin;
    let b = 0.5 * rho * law.k_quad;
    let q = if b > 0.0 { (2.0 * dp) / (a + m::sqrt(a * a + 4.0 * b * dp)) } else { dp / a };
    rho * q
}

pub fn catalyst_law(v: f64) -> PorousLaw {
    let (l, dh, ofa) = (0.12, 0.94e-3, 0.82);
    let a = (v / l) * ofa;
    PorousLaw { r_lin: (28.46 * l) / (dh * dh * a), k_quad: 1.5 / (a * a) }
}

pub fn filter_law(v: f64, soot_load: f64) -> PorousLaw {
    let (l, inlet_open) = (0.15, 0.4);
    let a = (v / l) * inlet_open;
    PorousLaw { r_lin: (5e5 * (1.0 + 0.35 * soot_load)) / v, k_quad: 3.0 / (a * a) }
}
