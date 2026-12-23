//! An engine: cylinders between their intake and exhaust pipes. The pipes are one-dimensional
//! (pipe.rs) and end in the open air, or in a plenum and in collectors (network.rs); a cylinder is
//! a uniform volume behind two valves.
//!
//! One perfect gas everywhere: the same gamma and gas constant for cold air and burned gas.
//! Angles in crank degrees, 0 at firing top dead centre, as in the engine simulator; valve lift
//! law and areas, slider-crank, Wiebe burn and Woschni wall heat are the engine simulator's too.

use crate::network::{Joint, Link, NetRates, Network, Node, Orifice};
use crate::pipe::{conductivity, viscosity, End, Pipe, State, Wall, R_AIR};
use std::f64::consts::{FRAC_PI_4, PI};

/// Largest step, crank degrees (the burn and the valves have to be followed as well).
const MAX_DEGREES: f64 = 0.5;

#[derive(Clone, Copy, Debug)]
pub struct Valve {
    pub count: f64,
    /// m.
    pub diameter: f64,
    pub max_lift: f64,
    /// Crank degrees: intake before TDC / after BDC, exhaust before BDC / after TDC.
    pub open: f64,
    pub close: f64,
    pub cd: f64,
    /// The measured racing lift curve, and the measured flow of a racing head instead of `cd`; as in the engine simulator.
    pub racing_cam: bool,
    pub racing_port: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Duct {
    pub length: f64,
    pub diameter: f64,
    pub cells: usize,
    pub wall: Wall,
}

/// Heat the incoming charge picks up in the port of the head: Zapf's correlation for flow into the
/// cylinder, Nu = 0.214 Re^0.68 (1 - 0.765 lift/diameter), as in the engine simulator.
#[derive(Clone, Copy, Debug)]
pub struct Port {
    /// Length per valve, m, and wall temperature, K.
    pub length: f64,
    pub temperature: f64,
}

/// Cylinder walls: temperature, K, and a factor on Woschni's heat.
#[derive(Clone, Copy, Debug)]
pub struct CylinderWall {
    pub temperature: f64,
    pub factor: f64,
}

/// Wiebe burn. The heat follows the air of the previous cycle: `heat_per_air` J per kg of it.
#[derive(Clone, Copy, Debug)]
pub struct Burn {
    pub start: f64,
    pub duration: f64,
    pub a: f64,
    pub m: f64,
    pub heat_per_air: f64,
}

/// Where the pipes of one side end.
#[derive(Clone, Copy, Debug)]
pub enum Far {
    /// At a constant pressure (Pa) and temperature (K): the open air, or a very large volume.
    Fixed(f64, f64),
    /// In a volume (m^3) that breathes the outside air through an orifice of effective area
    /// `area` (m^2). It starts at p and t. With `hold`, the area changes from cycle to cycle until
    /// the mean pressure is p: the orifice then stands for whatever gives that drop.
    Volume { volume: f64, area: f64, p: f64, t: f64, hold: bool },
}

/// Two banks: each has its own collector, `share` of the exhaust volume, joined to the rest of it
/// by a pipe. Only with an exhaust that ends in a volume.
#[derive(Clone, Debug)]
pub struct Banks {
    /// 0 or 1 for each cylinder.
    pub of: Vec<usize>,
    pub share: f64,
    pub pipe: Duct,
}

#[derive(Clone, Debug)]
pub struct EngineSpec {
    /// Firing top dead centre of each cylinder, crank degrees; the first at 0.
    pub offsets: Vec<f64>,
    pub banks: Option<Banks>,
    pub bore: f64,
    pub stroke: f64,
    pub rod: f64,
    pub compression: f64,
    pub intake_valve: Valve,
    pub exhaust_valve: Valve,
    pub intake: Duct,
    pub exhaust: Duct,
    pub gamma: f64,
    /// Outside air, Pa and K: what the filling is measured against.
    pub p0: f64,
    pub t0: f64,
    /// The air drawn in, K: colder than outside if fuel evaporates in it.
    pub air_t: f64,
    pub inlet: Far,
    pub outlet: Far,
    /// None: motored.
    pub burn: Option<Burn>,
    /// None: adiabatic.
    pub wall: Option<CylinderWall>,
    pub port: Option<Port>,
    pub rpm: f64,
}

/// One cycle's balances over the whole engine, from cylinder 1's bottom dead centre before
/// compression to its next one.
#[derive(Clone, Debug, Default)]
pub struct Cycle {
    /// Net gas through the intake valves, kg, in all and by cylinder.
    pub air: f64,
    pub airs: Vec<f64>,
    /// The same over the swept volume of outside air.
    pub filling: f64,
    /// Net gas out through the exhaust valves, kg.
    pub exhaust: f64,
    /// Gas in from the outside air and out to it, kg, and its total enthalpy, in less out, J.
    pub mouth_in: f64,
    pub mouth_out: f64,
    pub enthalpy: f64,
    /// Work on the pistons, heat of the burn, heat to the cylinder walls (less what the port gives
    /// back to the charge) and to the pipes' walls, J.
    pub work: f64,
    pub burned: f64,
    pub wall: f64,
    pub pipe_heat: f64,
    pub peak_pressure: f64,
    /// Mean pressures of the plenum and of the collector, Pa (0 without them).
    pub plenum: f64,
    pub collector: f64,
}

struct Cylinder {
    /// Air of the last whole cycle: it sets the heat of the next burn.
    air: f64,
    /// Pressure, temperature and volume when the intake valve shut.
    ivc: Option<(f64, f64, f64)>,
}

/// The network's volumes and pipes, in this order: volumes, the cylinders, then the plenum and the
/// collectors; pipes, each cylinder's intake, each cylinder's exhaust, then the banks' downpipes.
pub struct Engine {
    pub spec: EngineSpec,
    pub net: Network,
    /// Crank angle, grows without wrapping.
    pub angle: f64,
    cylinders: Vec<Cylinder>,
}

/// What the cylinders add to the network's slopes.
struct Slope {
    airs: Vec<f64>,
    exhaust: f64,
    work: f64,
    burned: f64,
    wall: f64,
}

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

impl Valve {
    /// Lift, m, `d` degrees after it opens: sin^1.5, or a racing cam's.
    fn lift(&self, d: f64) -> f64 {
        let d = d.rem_euclid(720.0);
        let duration = self.open + 180.0 + self.close;
        if d >= duration {
            return 0.0;
        }
        if self.racing_cam {
            return self.max_lift * table(&RACING_CAM, RACING_CAM_START + RACING_CAM_SPAN * d / duration) / RACING_CAM_PEAK;
        }
        let s = (PI * d / duration).sin().max(0.0);
        self.max_lift * s * s.sqrt()
    }

    /// Effective area, m^2: curtain or throat.
    fn area(&self, d: f64) -> f64 {
        let curtain = PI * self.diameter * self.lift(d);
        if self.racing_port {
            let lift = self.lift(d).min(RACING_PORT_LIMIT * self.diameter);
            return self.count * (PI * self.diameter * lift) * table(&RACING_PORT, lift / self.diameter);
        }
        let throat = 0.85 * FRAC_PI_4 * self.diameter * self.diameter;
        self.count * self.cd * curtain.min(throat)
    }
}

impl Duct {
    fn area(&self) -> f64 {
        FRAC_PI_4 * self.diameter * self.diameter
    }

    fn pipe(&self, gamma: f64, (p, t): (f64, f64)) -> Pipe {
        let (area, gas) = (self.area(), State { rho: p / (R_AIR * t), u: 0.0, p });
        let mut pipe = Pipe::new(self.length, self.cells, gamma, End::Closed, End::Closed, |_| area, |_| gas);
        pipe.wall = self.wall;
        pipe
    }
}

/// Crank angle within the cycle, -180 to 540.
fn wrap(deg: f64) -> f64 {
    (deg + 180.0).rem_euclid(720.0) - 180.0
}

impl EngineSpec {
    /// Of one cylinder, m^3.
    pub fn swept(&self) -> f64 {
        FRAC_PI_4 * self.bore * self.bore * self.stroke
    }

    /// Cylinder volume, m^3.
    pub fn volume(&self, deg: f64) -> f64 {
        let (a, th) = (0.5 * self.stroke, deg.to_radians());
        let travel = a + self.rod - a * th.cos() - (self.rod * self.rod - (a * th.sin()).powi(2)).sqrt();
        self.swept() / (self.compression - 1.0) + FRAC_PI_4 * self.bore * self.bore * travel
    }

    /// Its slope, m^3 per degree.
    fn volume_slope(&self, deg: f64) -> f64 {
        let (a, th) = (0.5 * self.stroke, deg.to_radians());
        let (s, c) = th.sin_cos();
        let travel = a * s * (1.0 + a * c / (self.rod * self.rod - a * a * s * s).sqrt());
        FRAC_PI_4 * self.bore * self.bore * travel * PI / 180.0
    }

    pub fn intake_area(&self, deg: f64) -> f64 {
        self.intake_valve.area(deg - 360.0 + self.intake_valve.open)
    }

    pub fn exhaust_area(&self, deg: f64) -> f64 {
        self.exhaust_valve.area(deg - 180.0 + self.exhaust_valve.open)
    }
}

impl Engine {
    /// At rest and full of outside air, cylinder 1 at the bottom dead centre before compression.
    pub fn new(spec: EngineSpec) -> Self {
        let (g, n) = (spec.gamma, spec.offsets.len());
        let angle = -180.0;
        let mut nodes: Vec<Node> = spec.offsets.iter().map(|o| Node::filled(spec.volume(angle - o), spec.p0, spec.t0, g)).collect();
        let air = Joint::Air(spec.p0, spec.air_t);
        let mut orifices = Vec::new();
        // Adds a volume and returns where it is.
        let mut volume = |v: f64, p: f64, t: f64| {
            nodes.push(Node::filled(v, p, t, g));
            Joint::Node(nodes.len() - 1)
        };
        let (intake_end, intake_gas) = match spec.inlet {
            Far::Fixed(p, t) => (Joint::Air(p, t), (p, t)),
            Far::Volume { volume: v, area, p, t, .. } => {
                let to = volume(v, p, t);
                orifices.push(Orifice { from: air, to, area });
                (to, (p, t))
            }
        };
        let mut downpipes = Vec::new();
        let (exhaust_ends, exhaust_gas) = match spec.outlet {
            Far::Fixed(p, t) => (vec![Joint::Air(p, t); n], (p, t)),
            Far::Volume { volume: v, area, p, t, .. } => {
                let share = spec.banks.as_ref().map_or(0.0, |b| b.share);
                let main = volume(v * (1.0 - 2.0 * share), p, t);
                orifices.push(Orifice { from: main, to: air, area });
                let ends = match &spec.banks {
                    None => vec![main; n],
                    Some(b) => {
                        let bank = [volume(v * share, p, t), volume(v * share, p, t)];
                        for left in bank {
                            downpipes.push(Link { pipe: b.pipe.pipe(g, (p, t)), left, right: main, open_left: 1.0, open_right: 1.0 });
                        }
                        b.of.iter().map(|&k| bank[k.min(1)]).collect()
                    }
                };
                (ends, (p, t))
            }
        };
        let mut links = Vec::new();
        for c in 0..n {
            links.push(Link { pipe: spec.intake.pipe(g, intake_gas), left: intake_end, right: Joint::Node(c), open_left: 1.0, open_right: 0.0 });
        }
        for (c, end) in exhaust_ends.iter().enumerate() {
            links.push(Link { pipe: spec.exhaust.pipe(g, exhaust_gas), left: Joint::Node(c), right: *end, open_left: 0.0, open_right: 1.0 });
        }
        links.append(&mut downpipes);
        let full = spec.p0 / (R_AIR * spec.t0) * spec.swept();
        Engine {
            net: Network { gamma: g, nodes, links, orifices },
            angle,
            cylinders: (0..n).map(|_| Cylinder { air: full, ivc: None }).collect(),
            spec,
        }
    }

    /// Pressure (Pa) and temperature (K) in cylinder `c`.
    pub fn cylinder(&self, c: usize) -> (f64, f64) {
        self.net.nodes[c].state(self.spec.gamma)
    }

    pub fn intake(&self, c: usize) -> &Pipe {
        &self.net.links[c].pipe
    }

    pub fn exhaust(&self, c: usize) -> &Pipe {
        &self.net.links[self.cylinders.len() + c].pipe
    }

    /// Pressure in the plenum and in the last volume before the open air, if there are any, Pa.
    pub fn plenum(&self) -> Option<f64> {
        self.net.orifices.iter().find_map(|o| if let Joint::Node(_) = o.to { Some(self.net.state(o.to).0) } else { None })
    }

    pub fn collector(&self) -> Option<f64> {
        self.net.orifices.iter().find_map(|o| if let Joint::Node(_) = o.from { Some(self.net.state(o.from).0) } else { None })
    }

    /// Mass (kg) and energy (J) in the whole engine.
    pub fn totals(&self) -> (f64, f64) {
        self.net.totals()
    }

    /// Crank angle of cylinder `c`, from its own firing top dead centre.
    fn local(&self, c: usize) -> f64 {
        self.angle - self.spec.offsets[c]
    }

    /// Piston and valves where the crank is.
    fn place(&mut self) {
        let n = self.cylinders.len();
        for c in 0..n {
            let (s, deg) = (&self.spec, self.local(c));
            self.net.nodes[c].volume = s.volume(deg);
            // A valve wider than its pipe is held to the pipe.
            self.net.links[c].open_right = (s.intake_area(deg) / s.intake.area()).min(1.0);
            self.net.links[n + c].open_left = (s.exhaust_area(deg) / s.exhaust.area()).min(1.0);
        }
    }

    /// Heat to the walls of cylinder `c`, W (Woschni).
    fn wall_heat(&self, c: usize) -> f64 {
        let s = &self.spec;
        let Some(wall) = s.wall else { return 0.0 };
        let ((p, t), deg) = (self.cylinder(c), self.local(c));
        let v = s.volume(deg);
        let piston_speed = 2.0 * s.stroke * s.rpm / 60.0;
        let shut = s.intake_area(deg) == 0.0 && s.exhaust_area(deg) == 0.0;
        let mut w = if shut { 2.28 } else { 6.18 } * piston_speed;
        let after_spark = s.burn.is_some_and(|b| wrap(deg) > b.start);
        if let (true, true, Some((pi, ti, vi))) = (shut, after_spark, self.cylinders[c].ivc) {
            let motored = pi * (vi / v).powf(s.gamma);
            w += 3.24e-3 * s.swept() * ti / (pi * vi) * (p - motored).max(0.0);
        }
        let h = 3.26 * s.bore.powf(-0.2) * (p / 1000.0).powf(0.8) * t.powf(-0.55) * w.powf(0.8);
        wall.factor * h * (2.0 * FRAC_PI_4 * s.bore * s.bore + 4.0 * v / s.bore) * (t - wall.temperature)
    }

    /// Heat from the port to the charge going into cylinder `c` at `flow` kg/s, W.
    fn port_heat(&self, c: usize, flow: f64) -> f64 {
        let s = &self.spec;
        let Some(port) = s.port else { return 0.0 };
        if flow <= 0.0 {
            return 0.0; // the engine simulator heats the port's gas both ways; here only the charge
        }
        let (v, pipe) = (&s.intake_valve, self.intake(c));
        let t = pipe.temperature(pipe.cells() - 1);
        let reynolds = 4.0 * flow / (v.count * PI * v.diameter * viscosity(t));
        let lift = v.lift(self.local(c) - 360.0 + v.open);
        let nusselt = 0.214 * reynolds.powf(0.68) * (1.0 - 0.765 * lift / v.diameter);
        let area = v.count * PI * v.diameter * port.length;
        // The gas cannot leave hotter than the wall.
        let ntu = nusselt * conductivity(t) / v.diameter * area / (flow * s.gamma / (s.gamma - 1.0) * R_AIR);
        flow * s.gamma / (s.gamma - 1.0) * R_AIR * (port.temperature - t) * (1.0 - (-ntu).exp())
    }

    /// Heat of the burn in cylinder `c`, J per crank degree.
    fn burn_rate(&self, c: usize) -> f64 {
        let Some(b) = self.spec.burn else { return 0.0 };
        let z = (wrap(self.local(c)) - b.start) / b.duration;
        if z <= 0.0 || z > 2.0 {
            return 0.0;
        }
        b.heat_per_air * self.cylinders[c].air * b.a * (b.m + 1.0) / b.duration * z.powf(b.m) * (-b.a * z.powf(b.m + 1.0)).exp()
    }

    /// The network's slopes with the cylinders' work, burn and wall heat in them.
    fn rates(&mut self) -> (NetRates, Slope) {
        self.place();
        let mut r = self.net.rates();
        let n = self.cylinders.len();
        let speed = 6.0 * self.spec.rpm; // degrees per second
        let mut k = Slope { airs: Vec::with_capacity(n), exhaust: 0.0, work: 0.0, burned: 0.0, wall: 0.0 };
        for c in 0..n {
            let air = r.links[c].right[0] * self.spec.intake.area();
            let work = self.cylinder(c).0 * self.spec.volume_slope(self.local(c)) * speed;
            let burned = self.burn_rate(c) * speed;
            let wall = self.wall_heat(c) - self.port_heat(c, air);
            r.nodes[c].1 += burned - work - wall;
            k.airs.push(air);
            k.exhaust += r.links[n + c].left[0] * self.spec.exhaust.area();
            k.work += work;
            k.burned += burned;
            k.wall += wall;
        }
        (r, k)
    }

    /// One step, at most to the crank angle `limit`. Adds what flowed to `y`.
    fn step(&mut self, limit: f64, y: &mut Cycle) -> bool {
        let speed = 6.0 * self.spec.rpm;
        let mut dt = self.net.stable_step().min(MAX_DEGREES / speed);
        if dt.is_nan() || dt <= 0.0 || !self.net.sound() {
            return false;
        }
        let start = self.angle;
        let last = start + dt * speed >= limit;
        if last {
            dt = (limit - start) / speed;
        }
        let before = self.net.snapshot();
        let volumes = (self.plenum(), self.collector());
        let (ra, a) = self.rates();
        self.net.predict(&ra, dt);
        self.angle = if last { limit } else { start + dt * speed };
        let (rb, b) = self.rates();
        self.net.correct(&before, &rb, dt);

        let half = 0.5 * dt;
        let n = self.cylinders.len();
        y.airs.resize(n, 0.0);
        for c in 0..n {
            let air = half * (a.airs[c] + b.airs[c]);
            y.airs[c] += air;
            y.air += air;
            let (p, t) = self.cylinder(c);
            y.peak_pressure = y.peak_pressure.max(p);
            let (was, is) = (start - self.spec.offsets[c], self.local(c));
            if self.spec.intake_area(was) > 0.0 && self.spec.intake_area(is) == 0.0 {
                self.cylinders[c].ivc = Some((p, t, self.spec.volume(is)));
            }
        }
        // Over the time of a cycle.
        let share = half * speed / 720.0;
        y.plenum += share * (volumes.0.unwrap_or(0.0) + self.plenum().unwrap_or(0.0));
        y.collector += share * (volumes.1.unwrap_or(0.0) + self.collector().unwrap_or(0.0));
        y.exhaust += half * (a.exhaust + b.exhaust);
        y.mouth_in += half * (ra.air_in + rb.air_in);
        y.mouth_out += half * (ra.air_out + rb.air_out);
        y.enthalpy += half * (ra.enthalpy + rb.enthalpy);
        y.work += half * (a.work + b.work);
        y.burned += half * (a.burned + b.burned);
        y.wall += half * (a.wall + b.wall);
        y.pipe_heat += half * (ra.heat + rb.heat);
        true
    }

    /// Runs to the crank angle `limit`. False if the figures broke down.
    pub fn advance(&mut self, limit: f64, c: &mut Cycle) -> bool {
        while self.angle < limit {
            if !self.step(limit, c) {
                return false;
            }
        }
        true
    }

    /// Brings the held orifices closer to the drop they are to give: flow goes with area and with
    /// the root of the drop.
    fn hold(&mut self, c: &Cycle) {
        let p0 = self.spec.p0;
        for o in &mut self.net.orifices {
            let (far, mean) = if let Joint::Node(_) = o.to { (self.spec.inlet, c.plenum) } else { (self.spec.outlet, c.collector) };
            if let Far::Volume { p, hold: true, .. } = far {
                let ratio = (mean - p0) / (p - p0);
                if ratio.is_finite() {
                    o.area *= ratio.max(0.0).sqrt().clamp(0.7, 1.4);
                }
            }
        }
    }

    /// One whole cycle (720 degrees).
    pub fn cycle(&mut self) -> Option<Cycle> {
        let mut c = Cycle::default();
        if !self.advance(self.angle + 720.0, &mut c) {
            return None;
        }
        let n = self.cylinders.len() as f64;
        c.filling = c.air / (self.spec.p0 / (R_AIR * self.spec.t0) * self.spec.swept() * n);
        for (k, air) in self.cylinders.iter_mut().zip(&c.airs) {
            k.air = air.max(0.0);
        }
        self.hold(&c);
        Some(c)
    }

    /// Cycles until air and work repeat within `tolerance` (relative) three times running.
    /// Returns the last cycle, how many it took, and whether it settled.
    pub fn settle(&mut self, tolerance: f64, max_cycles: usize) -> Option<(Cycle, usize, bool)> {
        let mut last = self.cycle()?;
        let mut quiet = 0;
        for n in 2..=max_cycles {
            let c = self.cycle()?;
            let near = |a: f64, b: f64| (a - b).abs() <= tolerance * a.abs().max(b.abs());
            quiet = if near(c.air, last.air) && near(c.work, last.work) { quiet + 1 } else { 0 };
            last = c;
            if quiet == 3 {
                return Some((last, n, true));
            }
        }
        Some((last, max_cycles, false))
    }
}
