//! One cylinder between two pipes: intake pipe, intake valve, cylinder, exhaust valve, exhaust
//! pipe, both pipes open to the air at their far ends. The cylinder is a uniform volume; the
//! pipes are one-dimensional (pipe.rs). Cylinder and pipes take the same Heun steps with the
//! same fluxes at the valves, so mass and energy are kept to round-off.
//!
//! One perfect gas everywhere: the same gamma and gas constant for cold air and burned gas.
//! Angles in crank degrees, 0 at firing top dead centre, as in the engine simulator; valve lift
//! law and areas, slider-crank, Wiebe burn and Woschni wall heat are the engine simulator's too.

use crate::pipe::{conductivity, viscosity, End, Pipe, Rates, State, Wall, R_AIR};
use std::f64::consts::{FRAC_PI_4, PI};

/// Largest step, crank degrees (the burn and the valves have to be followed as well).
const MAX_DEGREES: f64 = 0.25;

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

#[derive(Clone, Copy, Debug)]
pub struct EngineSpec {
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
    /// Pressure (Pa) and temperature (K) at the far end of each pipe: the outside air, or the
    /// plenum and the collector, held constant.
    pub inlet: (f64, f64),
    pub outlet: (f64, f64),
    /// None: motored.
    pub burn: Option<Burn>,
    /// None: adiabatic.
    pub wall: Option<CylinderWall>,
    pub port: Option<Port>,
    pub rpm: f64,
}

/// One cycle's balances, from bottom dead centre before compression to the next one.
#[derive(Clone, Copy, Debug, Default)]
pub struct Cycle {
    /// Net gas through the intake valve, kg, and over a swept volume of outside air.
    pub air: f64,
    pub filling: f64,
    /// Net gas out through the exhaust valve, kg.
    pub exhaust: f64,
    /// Net gas in at the intake mouth and out at the exhaust mouth, kg.
    pub mouth_in: f64,
    pub mouth_out: f64,
    /// Total enthalpy in at the intake mouth less that out at the exhaust mouth, J.
    pub enthalpy: f64,
    /// Work on the piston, heat of the burn, heat to the cylinder walls (less what the port gives
    /// back to the charge) and to the pipes' walls, J.
    pub work: f64,
    pub burned: f64,
    pub wall: f64,
    pub pipe_heat: f64,
    pub peak_pressure: f64,
}

pub struct Engine {
    pub spec: EngineSpec,
    pub intake: Pipe,
    pub exhaust: Pipe,
    /// Crank angle, grows without wrapping.
    pub angle: f64,
    /// Mass (kg) and internal energy (J) in the cylinder.
    pub mass: f64,
    pub energy: f64,
    /// Air of the last whole cycle: it sets the heat of the next burn.
    air: f64,
    /// Pressure, temperature and volume when the intake valve shut.
    ivc: Option<(f64, f64, f64)>,
}

struct Slope {
    mass: f64,
    energy: f64,
    air: f64,
    exhaust: f64,
    mouth_in: f64,
    mouth_out: f64,
    enthalpy: f64,
    work: f64,
    burned: f64,
    wall: f64,
    pipe_heat: f64,
}

impl Valve {
    /// Lift, m, `d` degrees after it opens: sin^1.5.
    fn lift(&self, d: f64) -> f64 {
        let d = d.rem_euclid(720.0);
        let duration = self.open + 180.0 + self.close;
        if d >= duration {
            return 0.0;
        }
        let s = (PI * d / duration).sin().max(0.0);
        self.max_lift * s * s.sqrt()
    }

    /// Effective area, m^2: curtain or throat.
    fn area(&self, d: f64) -> f64 {
        let curtain = PI * self.diameter * self.lift(d);
        let throat = 0.85 * FRAC_PI_4 * self.diameter * self.diameter;
        self.count * self.cd * curtain.min(throat)
    }
}

impl Duct {
    fn area(&self) -> f64 {
        FRAC_PI_4 * self.diameter * self.diameter
    }
}

impl EngineSpec {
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
    /// At rest and full of outside air, at the bottom dead centre before compression.
    pub fn new(spec: EngineSpec) -> Self {
        let at_rest = |(p, t): (f64, f64)| State { rho: p / (R_AIR * t), u: 0.0, p };
        let open = |(p, t): (f64, f64)| End::Open { p, t };
        let air = at_rest((spec.p0, spec.t0));
        let pipe = |d: Duct, left: End, right: End, gas: State| {
            let mut p = Pipe::new(d.length, d.cells, spec.gamma, left, right, move |_| d.area(), |_| gas);
            p.wall = d.wall;
            p
        };
        let v = spec.volume(-180.0);
        Engine {
            intake: pipe(spec.intake, open(spec.inlet), End::Closed, at_rest(spec.inlet)),
            exhaust: pipe(spec.exhaust, End::Closed, open(spec.outlet), at_rest(spec.outlet)),
            angle: -180.0,
            mass: air.rho * v,
            energy: spec.p0 * v / (spec.gamma - 1.0),
            air: air.rho * spec.swept(),
            ivc: None,
            spec,
        }
    }

    /// Cylinder pressure (Pa) and temperature (K).
    pub fn cylinder(&self) -> (f64, f64) {
        let p = (self.spec.gamma - 1.0) * self.energy / self.spec.volume(self.angle);
        (p, (self.spec.gamma - 1.0) * self.energy / (self.mass * R_AIR))
    }

    /// Mass (kg) and energy (J) in the cylinder and the pipes.
    pub fn totals(&self) -> (f64, f64) {
        let ((mi, ei), (me, ee)) = (self.intake.totals(), self.exhaust.totals());
        (self.mass + mi + me, self.energy + ei + ee)
    }

    fn set_valves(&mut self) {
        let (p, t) = self.cylinder();
        let s = &self.spec;
        self.intake.right = End::Valve { ratio: s.intake_area(self.angle) / s.intake.area(), p, t };
        self.exhaust.left = End::Valve { ratio: s.exhaust_area(self.angle) / s.exhaust.area(), p, t };
    }

    /// Heat to the walls, W (Woschni).
    fn wall_heat(&self, p: f64, t: f64) -> f64 {
        let s = &self.spec;
        let Some(wall) = s.wall else { return 0.0 };
        let v = s.volume(self.angle);
        let piston_speed = 2.0 * s.stroke * s.rpm / 60.0;
        let shut = s.intake_area(self.angle) == 0.0 && s.exhaust_area(self.angle) == 0.0;
        let mut w = if shut { 2.28 } else { 6.18 } * piston_speed;
        let after_spark = s.burn.is_some_and(|b| (self.angle + 180.0).rem_euclid(720.0) - 180.0 > b.start);
        if let (true, true, Some((pi, ti, vi))) = (shut, after_spark, self.ivc) {
            let motored = pi * (vi / v).powf(s.gamma);
            w += 3.24e-3 * s.swept() * ti / (pi * vi) * (p - motored).max(0.0);
        }
        let h = 3.26 * s.bore.powf(-0.2) * (p / 1000.0).powf(0.8) * t.powf(-0.55) * w.powf(0.8);
        wall.factor * h * (2.0 * FRAC_PI_4 * s.bore * s.bore + 4.0 * v / s.bore) * (t - wall.temperature)
    }

    /// Heat from the port to the charge going in at `flow` kg/s, W.
    fn port_heat(&self, flow: f64) -> f64 {
        let s = &self.spec;
        let Some(port) = s.port else { return 0.0 };
        if flow <= 0.0 {
            return 0.0; // the engine simulator heats the port's gas both ways; here only the charge
        }
        let v = &s.intake_valve;
        let t = self.intake.temperature(self.intake.cells() - 1);
        let reynolds = 4.0 * flow / (v.count * PI * v.diameter * viscosity(t));
        let lift = v.lift(self.angle - 360.0 + v.open);
        let nusselt = 0.214 * reynolds.powf(0.68) * (1.0 - 0.765 * lift / v.diameter);
        let area = v.count * PI * v.diameter * port.length;
        // The gas cannot leave hotter than the wall.
        let ntu = nusselt * conductivity(t) / v.diameter * area / (flow * s.gamma / (s.gamma - 1.0) * R_AIR);
        flow * s.gamma / (s.gamma - 1.0) * R_AIR * (port.temperature - t) * (1.0 - (-ntu).exp())
    }

    fn burn_rate(&self) -> f64 {
        let Some(b) = self.spec.burn else { return 0.0 };
        let z = ((self.angle + 180.0).rem_euclid(720.0) - 180.0 - b.start) / b.duration;
        if z <= 0.0 || z > 2.0 {
            return 0.0;
        }
        b.heat_per_air * self.air * b.a * (b.m + 1.0) / b.duration * z.powf(b.m) * (-b.a * z.powf(b.m + 1.0)).exp()
    }

    /// Everything's slope in time, from the fluxes at the ends of the pipes.
    fn slope(&self, inlet: &Rates, outlet: &Rates) -> Slope {
        let s = &self.spec;
        let (ai, ae) = (s.intake.area(), s.exhaust.area());
        let (p, t) = self.cylinder();
        let speed = 6.0 * s.rpm; // degrees per second
        let work = p * s.volume_slope(self.angle) * speed;
        let burned = self.burn_rate() * speed;
        let (air, exhaust) = (inlet.right[0] * ai, outlet.left[0] * ae);
        let wall = self.wall_heat(p, t) - self.port_heat(air);
        Slope {
            mass: air - exhaust,
            energy: inlet.right[2] * ai - outlet.left[2] * ae - work + burned - wall,
            air,
            exhaust,
            mouth_in: inlet.left[0] * ai,
            mouth_out: outlet.right[0] * ae,
            enthalpy: inlet.left[2] * ai - outlet.right[2] * ae,
            work,
            burned,
            wall,
            pipe_heat: inlet.heat + outlet.heat,
        }
    }

    /// One step, at most to the crank angle `limit`. Adds what flowed to `c`.
    fn step(&mut self, limit: f64, c: &mut Cycle) -> bool {
        let speed = 6.0 * self.spec.rpm;
        let mut dt = self.intake.stable_step().min(self.exhaust.stable_step()).min(MAX_DEGREES / speed);
        if dt.is_nan() || dt <= 0.0 || self.energy.is_nan() || self.energy <= 0.0 || self.mass <= 0.0 {
            return false;
        }
        let start = self.angle;
        let last = start + dt * speed >= limit;
        if last {
            dt = (limit - start) / speed;
        }
        let (mass, energy) = (self.mass, self.energy);
        let (before_in, before_ex) = (self.intake.contents(), self.exhaust.contents());

        self.set_valves();
        let (ri, re) = (self.intake.rates(), self.exhaust.rates());
        let a = self.slope(&ri, &re);
        self.intake.predict(&ri, dt);
        self.exhaust.predict(&re, dt);
        self.mass += dt * a.mass;
        self.energy += dt * a.energy;
        self.angle = if last { limit } else { start + dt * speed };

        self.set_valves();
        let (ri, re) = (self.intake.rates(), self.exhaust.rates());
        let b = self.slope(&ri, &re);
        self.intake.correct(&before_in, &ri, dt);
        self.exhaust.correct(&before_ex, &re, dt);
        self.mass = 0.5 * (mass + self.mass + dt * b.mass);
        self.energy = 0.5 * (energy + self.energy + dt * b.energy);

        let half = 0.5 * dt;
        c.air += half * (a.air + b.air);
        c.exhaust += half * (a.exhaust + b.exhaust);
        c.mouth_in += half * (a.mouth_in + b.mouth_in);
        c.mouth_out += half * (a.mouth_out + b.mouth_out);
        c.enthalpy += half * (a.enthalpy + b.enthalpy);
        c.work += half * (a.work + b.work);
        c.burned += half * (a.burned + b.burned);
        c.wall += half * (a.wall + b.wall);
        c.pipe_heat += half * (a.pipe_heat + b.pipe_heat);
        let (p, t) = self.cylinder();
        c.peak_pressure = c.peak_pressure.max(p);
        if self.spec.intake_area(start) > 0.0 && self.spec.intake_area(self.angle) == 0.0 {
            self.ivc = Some((p, t, self.spec.volume(self.angle)));
        }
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

    /// One whole cycle (720 degrees).
    pub fn cycle(&mut self) -> Option<Cycle> {
        let mut c = Cycle::default();
        if !self.advance(self.angle + 720.0, &mut c) {
            return None;
        }
        c.filling = c.air / (self.spec.p0 / (R_AIR * self.spec.t0) * self.spec.swept());
        self.air = c.air.max(0.0);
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
