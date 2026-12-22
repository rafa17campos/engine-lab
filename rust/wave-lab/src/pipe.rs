//! One-dimensional unsteady flow of a perfect gas in a pipe whose section changes along it:
//! the Euler equations (mass, momentum with its convective term, energy) in finite volumes.
//! MUSCL reconstruction with van Leer's limiter, HLLC fluxes and Heun's two-stage time step
//! (Toro, "Riemann Solvers and Numerical Methods for Fluid Dynamics", chapters 10 and 13-14).
//! The section has to change over several cells: a step within one is not resolved (the wall's
//! push takes one pressure per cell). Left out: wall friction, heat transfer, and the end
//! correction of an open mouth.

/// Gas constant of air, J/(kg K).
pub const R_AIR: f64 = 287.0;
/// Courant number of the time step (the scheme is stable up to 1).
const CFL: f64 = 0.5;

/// Density, velocity and pressure.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct State {
    pub rho: f64,
    pub u: f64,
    pub p: f64,
}

/// What a pipe ends in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum End {
    /// A wall (a shut valve).
    Closed,
    /// The open air: gas leaves at this pressure, and comes in from rest without losses.
    Open { p: f64, t: f64 },
}

type Flux = [f64; 3];

pub struct Pipe {
    pub gamma: f64,
    pub dx: f64,
    pub left: End,
    pub right: End,
    /// Section at the faces (cells + 1), m^2.
    pub face_area: Vec<f64>,
    /// Mass, momentum and energy per unit volume of each cell.
    cons: Vec<Flux>,
}

impl Pipe {
    /// `area(x)` is the section at x, `init(x)` the gas at the middle of the cell there.
    pub fn new(length: f64, cells: usize, gamma: f64, left: End, right: End, area: impl Fn(f64) -> f64, init: impl Fn(f64) -> State) -> Self {
        let dx = length / cells as f64;
        let face_area = (0..=cells).map(|i| area(i as f64 * dx)).collect();
        let cons = (0..cells).map(|i| to_cons(init((i as f64 + 0.5) * dx), gamma)).collect();
        Pipe { gamma, dx, left, right, face_area, cons }
    }

    pub fn cells(&self) -> usize {
        self.cons.len()
    }

    pub fn state(&self, i: usize) -> State {
        to_prim(&self.cons[i], self.gamma)
    }

    fn volume(&self, i: usize) -> f64 {
        0.5 * (self.face_area[i] + self.face_area[i + 1]) * self.dx
    }

    /// Mass (kg) and energy (J) in the pipe.
    pub fn totals(&self) -> (f64, f64) {
        (0..self.cells()).fold((0.0, 0.0), |(m, e), i| (m + self.cons[i][0] * self.volume(i), e + self.cons[i][2] * self.volume(i)))
    }

    /// Longest stable time step, s.
    pub fn stable_step(&self) -> f64 {
        let fastest = (0..self.cells())
            .map(|i| {
                let s = self.state(i);
                s.u.abs() + sound(&s, self.gamma)
            })
            .fold(0.0, f64::max);
        CFL * self.dx / fastest
    }

    pub fn step(&mut self, dt: f64) {
        let n = self.cells();
        let before = self.cons.clone();
        let k1 = self.rates();
        for i in 0..n {
            for k in 0..3 {
                self.cons[i][k] += dt * k1[i][k];
            }
        }
        let k2 = self.rates();
        for i in 0..n {
            for k in 0..3 {
                self.cons[i][k] = 0.5 * (before[i][k] + self.cons[i][k] + dt * k2[i][k]);
            }
        }
    }

    /// Run for `duration` seconds, landing exactly on its end.
    pub fn advance(&mut self, duration: f64) {
        let mut left = duration;
        while left > 0.0 {
            let dt = self.stable_step();
            if dt.is_nan() || dt <= 0.0 {
                return; // the caller sees it in the states
            }
            let dt = dt.min(left);
            self.step(dt);
            left -= dt;
        }
    }

    fn rates(&self) -> Vec<Flux> {
        let n = self.cells();
        let g = self.gamma;
        let w: Vec<State> = (0..n).map(|i| self.state(i)).collect();
        let before = ghost(self.left, &w[0], -1.0, g);
        let after = ghost(self.right, &w[n - 1], 1.0, g);
        // Each cell's state at its two faces.
        let faces: Vec<(State, State)> = (0..n)
            .map(|i| {
                let a = if i == 0 { &before } else { &w[i - 1] };
                let b = if i + 1 == n { &after } else { &w[i + 1] };
                reconstruct(a, &w[i], b)
            })
            .collect();
        let flux: Vec<Flux> = (0..=n)
            .map(|i| {
                if i == 0 {
                    end_flux(self.left, &faces[0].0, -1.0, g)
                } else if i == n {
                    end_flux(self.right, &faces[n - 1].1, 1.0, g)
                } else {
                    hllc(&faces[i - 1].1, &faces[i].0, g)
                }
            })
            .collect();
        (0..n)
            .map(|i| {
                let (al, ar) = (self.face_area[i], self.face_area[i + 1]);
                let v = self.volume(i);
                let mut r = [0.0; 3];
                for k in 0..3 {
                    r[k] = (flux[i][k] * al - flux[i + 1][k] * ar) / v;
                }
                // Push of the sloping wall: gas at rest in a cone stays at rest.
                r[1] += w[i].p * (ar - al) / v;
                r
            })
            .collect()
    }
}

pub fn sound(s: &State, g: f64) -> f64 {
    (g * s.p / s.rho).sqrt()
}

/// The gas of a wave running to the right (+1) or left (-1) that raises the gas at rest
/// (`rest`) to pressure `p`: isentropic, u = +-2 (c - c0)/(gamma - 1).
pub fn simple_wave(rest: &State, p: f64, direction: f64, g: f64) -> State {
    let rho = rest.rho * (p / rest.p).powf(1.0 / g);
    let s = State { rho, u: 0.0, p };
    State { u: direction * 2.0 / (g - 1.0) * (sound(&s, g) - sound(rest, g)), ..s }
}

fn to_cons(s: State, g: f64) -> Flux {
    [s.rho, s.rho * s.u, s.p / (g - 1.0) + 0.5 * s.rho * s.u * s.u]
}

fn to_prim(c: &Flux, g: f64) -> State {
    let u = c[1] / c[0];
    State { rho: c[0], u, p: (g - 1.0) * (c[2] - 0.5 * c[1] * u) }
}

fn physical_flux(s: &State, g: f64) -> Flux {
    let c = to_cons(*s, g);
    [c[1], c[1] * s.u + s.p, s.u * (c[2] + s.p)]
}

fn van_leer(a: f64, b: f64) -> f64 {
    if a * b <= 0.0 {
        0.0
    } else {
        2.0 * a * b / (a + b)
    }
}

fn reconstruct(a: &State, s: &State, b: &State) -> (State, State) {
    let half = State {
        rho: 0.5 * van_leer(s.rho - a.rho, b.rho - s.rho),
        u: 0.5 * van_leer(s.u - a.u, b.u - s.u),
        p: 0.5 * van_leer(s.p - a.p, b.p - s.p),
    };
    (
        State { rho: s.rho - half.rho, u: s.u - half.u, p: s.p - half.p },
        State { rho: s.rho + half.rho, u: s.u + half.u, p: s.p + half.p },
    )
}

/// HLLC flux with Toro's pressure-based wave speeds (sections 10.4-10.6).
fn hllc(l: &State, r: &State, g: f64) -> Flux {
    let (cl, cr) = (sound(l, g), sound(r, g));
    let p_star = (0.5 * (l.p + r.p) - 0.125 * (r.u - l.u) * (l.rho + r.rho) * (cl + cr)).max(0.0);
    let q = |p: f64| if p_star <= p { 1.0 } else { (1.0 + (g + 1.0) / (2.0 * g) * (p_star / p - 1.0)).sqrt() };
    let (sl, sr) = (l.u - cl * q(l.p), r.u + cr * q(r.p));
    if sl >= 0.0 {
        return physical_flux(l, g);
    }
    if sr <= 0.0 {
        return physical_flux(r, g);
    }
    let s_mid = (r.p - l.p + l.rho * l.u * (sl - l.u) - r.rho * r.u * (sr - r.u)) / (l.rho * (sl - l.u) - r.rho * (sr - r.u));
    let (k, sk) = if s_mid >= 0.0 { (l, sl) } else { (r, sr) };
    let (u, f) = (to_cons(*k, g), physical_flux(k, g));
    let m = k.rho * (sk - k.u) / (sk - s_mid);
    let star = [m, m * s_mid, m * (u[2] / k.rho + (s_mid - k.u) * (s_mid + k.p / (k.rho * (sk - k.u))))];
    [f[0] + sk * (star[0] - u[0]), f[1] + sk * (star[1] - u[1]), f[2] + sk * (star[2] - u[2])]
}

fn mirror(s: &State) -> State {
    State { u: -s.u, ..*s }
}

/// `out` is the direction that leaves the pipe: -1 at the left end, +1 at the right one.
fn ghost(end: End, s: &State, out: f64, g: f64) -> State {
    match end {
        End::Closed => mirror(s),
        End::Open { p, t } => mouth(s, p, t, out, g),
    }
}

fn end_flux(end: End, s: &State, out: f64, g: f64) -> Flux {
    match end {
        End::Closed if out > 0.0 => hllc(s, &mirror(s), g),
        End::Closed => hllc(&mirror(s), s, g),
        End::Open { p, t } => physical_flux(&mouth(s, p, t, out, g), g),
    }
}

/// The gas in the plane of an open mouth, from the wave that reaches it from inside (its
/// Riemann invariant) and the air outside: the classic quasi-steady boundary (Benson, "The
/// Thermodynamics and Gas Dynamics of Internal-Combustion Engines", volume 1).
fn mouth(s: &State, p0: f64, t0: f64, out: f64, g: f64) -> State {
    let c = sound(s, g);
    let u = out * s.u; // positive leaving
    if u >= c {
        return *s; // faster than sound: nothing outside reaches it
    }
    let k = 2.0 / (g - 1.0);
    let j = u + k * c;
    // Leaving: the pressure at the mouth is the air's.
    let rho = s.rho * (p0 / s.p).powf(1.0 / g);
    let c_out = (g * p0 / rho).sqrt();
    let u_out = j - k * c_out;
    if u_out >= 0.0 {
        if u_out <= c_out {
            return State { rho, u: out * u_out, p: p0 };
        }
        // Choked: sonic at the mouth, above the air's pressure.
        let cs = j / (1.0 + k);
        let r = s.rho * (cs / c).powf(k);
        return State { rho: r, u: out * cs, p: r * cs * cs / g };
    }
    // Coming in: from the air at rest, c0^2 = c^2 + (g - 1)/2 u^2, with u + k c = j.
    let c0 = (g * R_AIR * t0).sqrt();
    let (qa, qb, qc) = (1.0 + k, -2.0 * j, j * j - k * k * c0 * c0);
    let disc = (qb * qb - 4.0 * qa * qc).max(0.0).sqrt();
    let u_in = ((-qb - disc) / (2.0 * qa)).min(0.0);
    // No faster than sound at the mouth.
    let sonic = c0 * (2.0 / (g + 1.0)).sqrt();
    let u_in = u_in.max(-sonic);
    let c_in = (c0 * c0 - u_in * u_in / k).sqrt();
    let p = p0 * (c_in / c0).powf(g * k);
    State { rho: g * p / (c_in * c_in), u: out * u_in, p }
}
