//! Engine control unit, the part that runs every cycle: map lookups and knock control.
//! The default calibration (MBT map, presets' maps) stays in src/core/ecu.ts.

use crate::config::{diesel_boost_by_pedal, rail_share, EcuConfig, EngineConfig, Map1D, Map2D};
use crate::jsmath as m;

fn clamp_index(axis: &[f64], v: f64) -> (usize, usize, f64) {
    let n = axis.len();
    if n == 1 || v <= axis[0] {
        return (0, 0, 0.0);
    }
    if v >= axis[n - 1] {
        return (n - 1, n - 1, 0.0);
    }
    let mut i = 0;
    while i < n - 2 && axis[i + 1] <= v {
        i += 1;
    }
    (i, i + 1, (v - axis[i]) / (axis[i + 1] - axis[i]))
}

pub fn lookup1d(map: &Map1D, x: f64) -> f64 {
    let (i, j, f) = clamp_index(&map.x, x);
    map.z[i] + (map.z[j] - map.z[i]) * f
}

/// Share of the full-pedal boost a diesel's pedal asks for.
pub fn diesel_boost_demand(pedal: f64) -> f64 {
    let z = &diesel_boost_by_pedal::Z;
    let (i, j, f) = clamp_index(&diesel_boost_by_pedal::X, pedal);
    z[i] + (z[j] - z[i]) * f
}

/// Lowest rail pressure held, Pa, or the maximum if that is lower (an assumption, see ecu.ts).
const RAIL_FLOOR: f64 = 250e5;

/// Rail pressure the ECU holds, Pa, from the highest one the system gives (diesel), at a speed and for
/// the fuel of one injection, kg per stroke per m3 of displacement.
pub fn rail_pressure_at(max: f64, rpm: f64, fuel: f64) -> f64 {
    let z = &rail_share::Z;
    let (i0, i1, fx) = clamp_index(&rail_share::X, rpm);
    let (j0, j1, fy) = clamp_index(&rail_share::Y, fuel * 1000.0);
    let a = z[j0][i0] + (z[j0][i1] - z[j0][i0]) * fx;
    let b = z[j1][i0] + (z[j1][i1] - z[j1][i0]) * fx;
    m::max(max * (a + (b - a) * fy), m::min(max, RAIL_FLOOR))
}

pub fn lookup2d(map: &Map2D, x: f64, y: f64) -> f64 {
    let (i0, i1, fx) = clamp_index(&map.x, x);
    let (j0, j1, fy) = clamp_index(&map.y, y);
    let a = map.z[j0][i0] + (map.z[j0][i1] - map.z[j0][i0]) * fx;
    let b = map.z[j1][i0] + (map.z[j1][i1] - map.z[j1][i0]) * fx;
    a + (b - a) * fy
}

/// Highest EGR rate target the ECU takes (EGR_MAX_RATE in ecu.ts).
pub const EGR_MAX_RATE: f64 = 0.6;

/// What the ECU decides for one cycle.
#[derive(Clone, Debug, Default)]
pub struct EcuCommand {
    pub spark: Option<f64>,
    pub spark_map: Option<f64>,
    pub knock_retard: f64,
    pub phi: f64,
    pub boost: Option<f64>,
    pub injection_start: Option<f64>,
    pub egr: Option<f64>,
    pub cam_intake: Option<f64>,
    pub cam_exhaust: Option<f64>,
    pub charge: f64,
}

/// Pedal range over which the full-pedal enrichment blends in (ENRICH_PEDAL in ecu.ts).
pub const ENRICH_FROM: f64 = 0.85;
pub const ENRICH_TO: f64 = 0.95;

pub fn ecu_command(e: &EngineConfig, ecu: &EcuConfig, diesel: bool, rpm: f64, pedal: f64, charge: f64, knock_retard: f64) -> EcuCommand {
    let mut cmd = EcuCommand { knock_retard: 0.0, phi: e.fuel.equivalence_ratio, charge, ..Default::default() };
    if diesel {
        if let Some(map) = &ecu.injection {
            cmd.injection_start = Some(lookup2d(map, rpm, pedal));
        }
        if let Some(map) = &ecu.smoke {
            cmd.phi = 1.0 / m::max(lookup1d(map, rpm), 0.5);
        }
    } else {
        let mut lambda = match &ecu.lambda {
            Some(map) => lookup2d(map, rpm, charge),
            None => 1.0 / e.fuel.equivalence_ratio,
        };
        if let Some(map) = &ecu.enrich {
            if pedal > ENRICH_FROM {
                let f = m::min((pedal - ENRICH_FROM) / (ENRICH_TO - ENRICH_FROM), 1.0);
                lambda += (lookup1d(map, rpm) - lambda) * f;
            }
        }
        if ecu.lambda.is_some() || ecu.enrich.is_some() {
            cmd.phi = 1.0 / m::max(lambda, 0.5);
        }
        if let Some(map) = &ecu.spark {
            let s = lookup2d(map, rpm, charge);
            cmd.spark_map = Some(s);
            cmd.knock_retard = if ecu.knock_control { knock_retard } else { 0.0 };
            cmd.spark = Some(s - cmd.knock_retard);
        }
    }
    if e.turbo_on() {
        if let Some(map) = &ecu.boost {
            cmd.boost = Some(m::max(lookup1d(map, rpm), 0.0));
        }
    }
    if let Some(v) = &e.vvt {
        if let (true, Some(map)) = (v.intake > 0.0, &ecu.cam_intake) {
            cmd.cam_intake = Some(m::min(m::max(lookup2d(map, rpm, pedal), 0.0), v.intake));
        }
        if let (true, Some(map)) = (v.exhaust > 0.0, &ecu.cam_exhaust) {
            cmd.cam_exhaust = Some(m::min(m::max(lookup2d(map, rpm, pedal), 0.0), v.exhaust));
        }
    }
    if let (Some(g), Some(map)) = (&e.egr, &ecu.egr) {
        if g.opening > 0.0 {
            cmd.egr = Some(m::min(m::max(lookup2d(map, rpm, pedal), 0.0), EGR_MAX_RATE));
        }
    }
    cmd
}

pub const STEADY_STEP: f64 = 4.0;
pub const MIN_STEP: f64 = 1.0;
pub const MAX_RETARD: f64 = 30.0;
pub const TRANSIENT_RETARD: f64 = 2.0;
pub const TRANSIENT_RECOVER: f64 = 0.15;

/// Knock control: steady points home in on the knock limit; transients act like a real one.
#[derive(Clone, Debug)]
pub struct KnockControl {
    pub transient: bool,
    pub retard: f64,
    step: f64,
    dir: f64,
    pub settled: bool,
}

impl KnockControl {
    pub fn new(transient: bool, retard: f64) -> Self {
        let step = if retard > 0.0 { STEADY_STEP / 2.0 } else { STEADY_STEP };
        KnockControl { transient, retard, step, dir: 0.0, settled: false }
    }

    /// Search again around the retard found, finely: the engine changed a little.
    pub fn refine(&mut self) {
        self.settled = false;
        self.step = MIN_STEP;
        self.dir = 0.0;
    }

    pub fn update(&mut self, knocked: bool) {
        if self.transient {
            self.retard = if knocked { m::min(self.retard + TRANSIENT_RETARD, MAX_RETARD) } else { m::max(self.retard - TRANSIENT_RECOVER, 0.0) };
            return;
        }
        if self.settled {
            if !knocked {
                return;
            }
            self.settled = false;
            self.step = MIN_STEP;
            self.dir = 1.0;
            self.retard = m::min(self.retard + self.step, MAX_RETARD);
            return;
        }
        if knocked {
            if self.retard >= MAX_RETARD {
                self.settled = true;
                return;
            }
            if self.dir < 0.0 {
                self.step = m::max(self.step / 2.0, MIN_STEP);
            }
            self.dir = 1.0;
            self.retard = m::min(self.retard + self.step, MAX_RETARD);
            return;
        }
        if self.retard <= 0.0 {
            self.settled = true;
            return;
        }
        if self.dir > 0.0 {
            self.step = m::max(self.step / 2.0, MIN_STEP);
        }
        if self.dir > 0.0 && self.step <= MIN_STEP {
            self.settled = true;
            return;
        }
        self.dir = -1.0;
        self.retard = m::max(self.retard - self.step, 0.0);
    }
}
