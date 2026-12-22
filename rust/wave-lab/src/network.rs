//! Pipes that meet: one-dimensional pipes (pipe.rs) between volumes of gas at rest (cylinders,
//! plenums, collectors) and the open air, and orifices between the volumes. A volume has one
//! pressure and temperature; what a pipe pushes into it loses its speed there. A small volume is
//! the constant-pressure junction of the textbooks (Benson). Pipes and volumes take the same Heun
//! steps with the same fluxes, so mass and energy are kept to round-off.

use crate::pipe::{nozzle, End, Flux, Pipe, Rates, R_AIR};

/// What the end of a pipe or an orifice opens to.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Joint {
    /// The open air, Pa and K.
    Air(f64, f64),
    /// A volume, by index.
    Node(usize),
}

/// A volume of gas at rest.
#[derive(Clone, Copy, Debug)]
pub struct Node {
    /// kg, J (internal energy), m^3.
    pub mass: f64,
    pub energy: f64,
    pub volume: f64,
}

pub struct Link {
    pub pipe: Pipe,
    pub left: Joint,
    pub right: Joint,
    /// Open area at each end over the pipe's section: 1 a plain mouth, 0 shut, between them a valve.
    pub open_left: f64,
    pub open_right: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Orifice {
    pub from: Joint,
    pub to: Joint,
    /// Effective area, m^2.
    pub area: f64,
}

pub struct Network {
    pub gamma: f64,
    pub nodes: Vec<Node>,
    pub links: Vec<Link>,
    pub orifices: Vec<Orifice>,
}

/// Slopes in time of everything, and what crosses the borders.
pub struct NetRates {
    pub links: Vec<Rates>,
    /// kg/s and W into each volume.
    pub nodes: Vec<(f64, f64)>,
    /// From the open air into the network, kg/s; out of it to the air, kg/s.
    pub air_in: f64,
    pub air_out: f64,
    /// Total enthalpy from the air less that to it, W.
    pub enthalpy: f64,
    /// Heat to the walls of the pipes, W.
    pub heat: f64,
}

pub struct Snapshot {
    links: Vec<Vec<Flux>>,
    nodes: Vec<Node>,
}

impl Node {
    pub fn filled(volume: f64, p: f64, t: f64, gamma: f64) -> Self {
        Node { mass: p * volume / (R_AIR * t), energy: p * volume / (gamma - 1.0), volume }
    }

    /// Pressure (Pa) and temperature (K).
    pub fn state(&self, gamma: f64) -> (f64, f64) {
        ((gamma - 1.0) * self.energy / self.volume, (gamma - 1.0) * self.energy / (self.mass * R_AIR))
    }
}

impl Network {
    pub fn state(&self, j: Joint) -> (f64, f64) {
        match j {
            Joint::Air(p, t) => (p, t),
            Joint::Node(i) => self.nodes[i].state(self.gamma),
        }
    }

    /// Mass (kg) and energy (J) in volumes and pipes.
    pub fn totals(&self) -> (f64, f64) {
        let nodes = self.nodes.iter().map(|n| (n.mass, n.energy));
        nodes.chain(self.links.iter().map(|l| l.pipe.totals())).fold((0.0, 0.0), |(m, e), (a, b)| (m + a, e + b))
    }

    /// Longest stable time step, s: the pipes' own, and half the time in which a volume's pressure
    /// follows that of the pipes open to it, V / (A c).
    pub fn stable_step(&self) -> f64 {
        let mut open = vec![0.0; self.nodes.len()];
        let mut add = |j: Joint, area: f64| {
            if let Joint::Node(i) = j {
                open[i] += area;
            }
        };
        let mut shortest = f64::INFINITY;
        for l in &self.links {
            add(l.left, l.open_left * l.pipe.face_area[0]);
            add(l.right, l.open_right * l.pipe.face_area[l.pipe.cells()]);
            let dt = l.pipe.stable_step();
            if dt.is_nan() {
                return dt;
            }
            shortest = shortest.min(dt);
        }
        for o in &self.orifices {
            add(o.from, o.area);
            add(o.to, o.area);
        }
        for (n, area) in self.nodes.iter().zip(&open) {
            let c = (self.gamma * R_AIR * n.state(self.gamma).1).sqrt();
            shortest = shortest.min(0.5 * n.volume / (area * c));
        }
        shortest
    }

    /// Whether every volume still holds gas.
    pub fn sound(&self) -> bool {
        self.nodes.iter().all(|n| n.mass > 0.0 && n.energy > 0.0)
    }

    pub fn rates(&mut self) -> NetRates {
        for k in 0..self.links.len() {
            let end = |j: Joint, open: f64| {
                let (p, t) = self.state(j);
                if open >= 1.0 { End::Open { p, t } } else { End::Valve { ratio: open, p, t } }
            };
            let l = &self.links[k];
            let (left, right) = (end(l.left, l.open_left), end(l.right, l.open_right));
            self.links[k].pipe.left = left;
            self.links[k].pipe.right = right;
        }
        let links: Vec<Rates> = self.links.iter().map(|l| l.pipe.rates()).collect();
        let mut r = NetRates { links: Vec::new(), nodes: vec![(0.0, 0.0); self.nodes.len()], air_in: 0.0, air_out: 0.0, enthalpy: 0.0, heat: 0.0 };
        // `mass` and `energy` go into `j` (negative: out of it).
        let give = |r: &mut NetRates, j: Joint, mass: f64, energy: f64| match j {
            Joint::Node(i) => {
                r.nodes[i].0 += mass;
                r.nodes[i].1 += energy;
            }
            Joint::Air(..) => {
                r.air_out += mass.max(0.0);
                r.air_in += (-mass).max(0.0);
                r.enthalpy -= energy;
            }
        };
        for (l, k) in self.links.iter().zip(&links) {
            let (a, b) = (l.pipe.face_area[0], l.pipe.face_area[l.pipe.cells()]);
            give(&mut r, l.left, -k.left[0] * a, -k.left[2] * a);
            give(&mut r, l.right, k.right[0] * b, k.right[2] * b);
            r.heat += k.heat;
        }
        let g = self.gamma;
        for o in &self.orifices {
            let ((pa, ta), (pb, tb)) = (self.state(o.from), self.state(o.to));
            let (up, t, down, sign) = if pa >= pb { (pa, ta, pb, 1.0) } else { (pb, tb, pa, -1.0) };
            let flow = sign * o.area * nozzle(up, (g * R_AIR * t).sqrt(), down, g);
            let energy = flow * g / (g - 1.0) * R_AIR * t;
            give(&mut r, o.from, -flow, -energy);
            give(&mut r, o.to, flow, energy);
        }
        r.links = links;
        r
    }

    pub fn snapshot(&self) -> Snapshot {
        Snapshot { links: self.links.iter().map(|l| l.pipe.contents()).collect(), nodes: self.nodes.clone() }
    }

    /// The two stages of Heun's step.
    pub fn predict(&mut self, k: &NetRates, dt: f64) {
        for (l, r) in self.links.iter_mut().zip(&k.links) {
            l.pipe.predict(r, dt);
        }
        for (n, r) in self.nodes.iter_mut().zip(&k.nodes) {
            n.mass += dt * r.0;
            n.energy += dt * r.1;
        }
    }

    pub fn correct(&mut self, before: &Snapshot, k: &NetRates, dt: f64) {
        for ((l, b), r) in self.links.iter_mut().zip(&before.links).zip(&k.links) {
            l.pipe.correct(b, r, dt);
        }
        for ((n, b), r) in self.nodes.iter_mut().zip(&before.nodes).zip(&k.nodes) {
            n.mass = 0.5 * (b.mass + n.mass + dt * r.0);
            n.energy = 0.5 * (b.energy + n.energy + dt * r.1);
        }
    }

    /// Run for `duration` seconds with nothing but the gas moving. False if the figures broke down.
    pub fn advance(&mut self, duration: f64) -> bool {
        let mut left = duration;
        while left > 0.0 {
            let dt = self.stable_step().min(left);
            if dt.is_nan() || dt <= 0.0 || !self.sound() {
                return false;
            }
            let before = self.snapshot();
            let a = self.rates();
            self.predict(&a, dt);
            let b = self.rates();
            self.correct(&before, &b, dt);
            left -= dt;
        }
        true
    }
}
