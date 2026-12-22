//! One-dimensional unsteady flow of a perfect gas in a pipe whose section changes along it:
//! the Euler equations (mass, momentum with its convective term, energy) in finite volumes.
//! MUSCL reconstruction with van Leer's limiter, HLLC fluxes and Heun's two-stage time step
//! (Toro, "Riemann Solvers and Numerical Methods for Fluid Dynamics", chapters 10 and 13-14).
//! The section has to change over several cells: a step within one is not resolved (the wall's
//! push takes one pressure per cell). Wall friction and heat are optional (`Wall`), with steady-flow
//! laws. Left out: the end correction of an open mouth.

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
    /// A valve to a volume of gas at rest (a cylinder) at p and t. `ratio` is the valve's
    /// effective area over the pipe's section, 0 (shut) to 1.
    Valve { ratio: f64, p: f64, t: f64 },
}

/// Mass, momentum and energy: per unit volume (contents) or per unit area and time (flux).
pub type Flux = [f64; 3];

/// What the pipe's wall does to the gas. Default: nothing.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Wall {
    /// Darcy friction factor.
    pub friction: f64,
    /// Wall temperature, K (None: no heat), and a factor on the heat of Dittus-Boelter.
    pub temperature: Option<f64>,
    pub heat_factor: f64,
}

/// Dynamic viscosity of air, Pa s (Sutherland).
pub fn viscosity(t: f64) -> f64 {
    1.458e-6 * t.powf(1.5) / (t + 110.4)
}

/// Its conductivity, W/(m K).
pub fn conductivity(t: f64) -> f64 {
    0.0263 * (t / 300.0).powf(0.8)
}

/// Rates of change of every cell, and the fluxes through the two ends (positive to the right).
pub struct Rates {
    pub cells: Vec<Flux>,
    pub left: Flux,
    pub right: Flux,
    /// Heat from the gas to the wall, W.
    pub heat: f64,
}

pub struct Pipe {
    pub gamma: f64,
    pub dx: f64,
    pub left: End,
    pub right: End,
    pub wall: Wall,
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
        Pipe { gamma, dx, left, right, wall: Wall::default(), face_area, cons }
    }

    pub fn cells(&self) -> usize {
        self.cons.len()
    }

    pub fn state(&self, i: usize) -> State {
        to_prim(&self.cons[i], self.gamma)
    }

    /// K.
    pub fn temperature(&self, i: usize) -> f64 {
        let s = self.state(i);
        s.p / (s.rho * R_AIR)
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
        let before = self.contents();
        let k1 = self.rates();
        self.predict(&k1, dt);
        let k2 = self.rates();
        self.correct(&before, &k2, dt);
    }

    /// The two stages of Heun's step, apart so that a cylinder can take them along with its pipes.
    pub(crate) fn contents(&self) -> Vec<Flux> {
        self.cons.clone()
    }

    pub(crate) fn predict(&mut self, k: &Rates, dt: f64) {
        for (c, r) in self.cons.iter_mut().zip(&k.cells) {
            for j in 0..3 {
                c[j] += dt * r[j];
            }
        }
    }

    pub(crate) fn correct(&mut self, before: &[Flux], k: &Rates, dt: f64) {
        for ((c, b), r) in self.cons.iter_mut().zip(before).zip(&k.cells) {
            for j in 0..3 {
                c[j] = 0.5 * (b[j] + c[j] + dt * r[j]);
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

    pub(crate) fn rates(&self) -> Rates {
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
        let mut heat = 0.0;
        let cells = (0..n)
            .map(|i| {
                let (al, ar) = (self.face_area[i], self.face_area[i + 1]);
                let v = self.volume(i);
                let mut r = [0.0; 3];
                for k in 0..3 {
                    r[k] = (flux[i][k] * al - flux[i + 1][k] * ar) / v;
                }
                // Push of the sloping wall: gas at rest in a cone stays at rest.
                r[1] += w[i].p * (ar - al) / v;
                let d = (2.0 * (al + ar) / std::f64::consts::PI).sqrt();
                // Friction takes momentum but no energy: the wall does not move.
                r[1] -= self.wall.friction / (2.0 * d) * w[i].rho * w[i].u * w[i].u.abs();
                if let Some(tw) = self.wall.temperature {
                    let q = 4.0 / d * self.wall.heat_factor * wall_flux(&w[i], d, tw);
                    r[2] -= q;
                    heat += q * v;
                }
                r
            })
            .collect();
        Rates { cells, left: flux[0], right: flux[n], heat }
    }
}

/// Heat to the wall, W/m^2: Dittus-Boelter for turbulent flow (Pr 0.7), laminar at least.
pub fn wall_flux(s: &State, d: f64, wall_temperature: f64) -> f64 {
    let t = s.p / (s.rho * R_AIR);
    let reynolds = s.rho * s.u.abs() * d / viscosity(t);
    let nusselt = (0.0199 * reynolds.powf(0.8)).max(3.66);
    nusselt * conductivity(t) / d * (t - wall_temperature)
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
        End::Valve { ratio, p, t } => port(s, ratio, p, t, out, g).unwrap_or_else(|| mirror(s)),
    }
}

fn end_flux(end: End, s: &State, out: f64, g: f64) -> Flux {
    match end {
        End::Closed if out > 0.0 => hllc(s, &mirror(s), g),
        End::Closed => hllc(&mirror(s), s, g),
        End::Open { p, t } => physical_flux(&mouth(s, p, t, out, g), g),
        End::Valve { ratio, p, t } => match port(s, ratio, p, t, out, g) {
            Some(plane) => physical_flux(&plane, g),
            None => end_flux(End::Closed, s, out, g),
        },
    }
}

/// Speed towards the end (positive leaving) of the pipe's gas once its pressure is brought from
/// s.p to p: an isentropic wave when it falls, a shock when it rises (Toro, section 4.2).
fn speed_at(s: &State, out: f64, p: f64, g: f64) -> f64 {
    let c = sound(s, g);
    let u = out * s.u;
    if p > s.p {
        u - (p - s.p) * (2.0 / ((g + 1.0) * s.rho) / (p + (g - 1.0) / (g + 1.0) * s.p)).sqrt()
    } else {
        u + 2.0 / (g - 1.0) * c * (1.0 - (p / s.p).powf((g - 1.0) / (2.0 * g)))
    }
}

fn density_at(s: &State, p: f64, g: f64) -> f64 {
    let x = p / s.p;
    if x > 1.0 {
        let b = (g - 1.0) / (g + 1.0);
        s.rho * (x + b) / (b * x + 1.0)
    } else {
        s.rho * x.powf(1.0 / g)
    }
}

/// Mass flow per unit area of an isentropic nozzle from rest at (p0, c0) to a throat at p,
/// sonic at most.
pub(crate) fn nozzle(p0: f64, c0: f64, p: f64, g: f64) -> f64 {
    let critical = (2.0 / (g + 1.0)).powf(g / (g - 1.0));
    let x = (p / p0).clamp(critical, 1.0);
    let speed = c0 * (2.0 / (g - 1.0) * (1.0 - x.powf((g - 1.0) / g))).max(0.0).sqrt();
    g * p0 / (c0 * c0) * x.powf(1.0 / g) * speed
}

/// Zero of f between a and b, where it changes sign (false position, Illinois variant).
fn root(f: impl Fn(f64) -> f64, mut a: f64, mut b: f64) -> f64 {
    let (mut fa, mut fb) = (f(a), f(b));
    for _ in 0..100 {
        if fa == fb || (b - a).abs() <= 1e-13 * b.abs() {
            break;
        }
        let x = (a * fb - b * fa) / (fb - fa);
        let fx = f(x);
        if fx == 0.0 {
            return x;
        }
        if fx * fb < 0.0 {
            a = b;
            fa = fb;
        } else {
            fa *= 0.5;
        }
        b = x;
        fb = fx;
    }
    b
}

/// The gas in the pipe's end plane behind a valve of area `ratio` times the pipe's, open to gas
/// at rest at (p0, t0). None when shut. Quasi-steady, Benson's constant-pressure valve: the
/// throat is an isentropic nozzle and its jet spreads into the pipe without recovering pressure.
/// The wave that reaches the end from inside carries the pipe's own gas up to the new one, so
/// their temperatures may differ.
fn port(s: &State, ratio: f64, p0: f64, t0: f64, out: f64, g: f64) -> Option<State> {
    if ratio <= 1e-9 {
        return None;
    }
    let ratio = ratio.min(1.0);
    let k = 2.0 / (g - 1.0);
    if speed_at(s, out, p0, g) < 0.0 {
        // Out of the cylinder into the pipe.
        let c0 = (g * R_AIR * t0).sqrt();
        // Speed in the pipe that carries the throat's flow at pressure p with the total enthalpy.
        let entry = |p: f64| {
            let m = ratio * nozzle(p0, c0, p, g);
            let b = g * p;
            2.0 * m * c0 * c0 / (b + (b * b + 4.0 * m * m * c0 * c0 / k).sqrt())
        };
        let f = |p: f64| entry(p) + speed_at(s, out, p, g);
        // Below this pressure the pipe itself would run faster than sound.
        let sonic = ratio * p0 * (2.0 / (g + 1.0)).powf(g / (g - 1.0));
        let p = if f(sonic) <= 0.0 { sonic } else { root(f, sonic, p0) };
        let u = entry(p);
        let c2 = c0 * c0 - u * u / k;
        return Some(State { rho: g * p / c2, u: -out * u, p });
    }
    // Out of the pipe into the cylinder.
    let c = sound(s, g);
    let u = out * s.u;
    if u >= c && ratio >= 1.0 {
        return Some(*s);
    }
    // Pressure that stops the gas at the end: the shut valve's.
    let mut stop = s.p.max(p0);
    while speed_at(s, out, stop, g) > 0.0 {
        stop *= 2.0;
    }
    let sonic = if u >= c { s.p } else { s.p * ((u + k * c) / (1.0 + k) / c).powf(g * k) };
    let low = p0.max(sonic);
    let f = |p: f64| {
        let (v, rho) = (speed_at(s, out, p, g).max(0.0), density_at(s, p, g));
        let c2 = g * p / rho;
        let total = 1.0 + v * v / (k * c2);
        let stagnation = p * total.powf(0.5 * g * k);
        rho * v - ratio * nozzle(stagnation, (c2 * total).sqrt(), p0, g)
    };
    let p = if f(low) <= 0.0 { low } else { root(f, low, stop) };
    Some(State { rho: density_at(s, p, g), u: out * speed_at(s, out, p, g).max(0.0), p })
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
    // Coming in from the air at rest at speed v: c_in^2 = c0^2 - v^2 / k, at the pressure where
    // the wave from inside has given the pipe's own gas (which may be hotter) the same speed.
    // In closed form, so that gas at rest stays at rest to round-off.
    let c0 = (g * R_AIR * t0).sqrt();
    let still = k * c * (p0 / s.p).powf(1.0 / (g * k));
    let a = k * c0 * c0 / (still * still);
    let gap = a * (still - j) * (still + j);
    let v = (gap / (a * j + (a * a * j * j + (1.0 + a) * gap).sqrt())).max(0.0);
    // No faster than sound at the mouth.
    let v = v.min(c0 * (2.0 / (g + 1.0)).sqrt());
    let c_in = (c0 * c0 - v * v / k).sqrt();
    let p = p0 * (c_in / c0).powf(g * k);
    State { rho: g * p / (c_in * c_in), u: -out * v, p }
}
