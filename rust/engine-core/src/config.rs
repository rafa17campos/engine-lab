//! Engine description, read from the same JSON as the TypeScript `EngineConfig`
//! (src/core/config.ts) and the simulation options. SI units, crank angles in degrees.

use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValveSpec {
    pub count: f64,
    pub diameter: f64,
    pub max_lift: f64,
    pub open: f64,
    pub close: f64,
    pub cd: f64,
    pub cam: Option<Racing>,
    pub port: Option<Racing>,
}

/// Marks the measured racing lift curve or port flow (see models.rs).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Racing {
    Racing,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cylinders {
    pub count: usize,
    pub bore: f64,
    pub stroke: f64,
    pub rod_length: f64,
    pub compression_ratio: f64,
    pub firing_order: Vec<usize>,
    pub layout: Option<Layout>,
}

/// In line, V or boxer, and the crankshaft (see layout.rs).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub kind: String,
    pub bank_angle: Option<f64>,
    pub crank: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Intake {
    pub plenum_volume: f64,
    pub throttle_diameter: f64,
    pub runner_length: Option<f64>,
    pub runner_diameter: Option<f64>,
    pub filter_drop: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Exhaust {
    pub plenum_volume: f64,
    pub tailpipe_diameter: f64,
    pub runner_length: Option<f64>,
    pub runner_diameter: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Egr {
    pub opening: f64,
    pub diameter: f64,
    pub cooled: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Aftertreatment {
    pub catalyst: bool,
    pub filter: bool,
    pub soot_load: f64,
    pub scr: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turbo {
    pub enabled: bool,
    pub boost: f64,
    pub turbine_diameter: f64,
    pub compressor_diameter: f64,
    pub intercooler: bool,
    pub variable_geometry: Option<bool>,
    /// Kind of compressor: "wide", "highFlow" or "racing" (default: "wide"; "vgt" and "petrol" are their old names).
    pub compressor: Option<String>,
    pub compressor_trim: Option<f64>,
    /// Air restrictor throat diameter ahead of the compressor, m.
    pub restrictor: Option<f64>,
    /// A compressor of one's own: figures that replace the kind's (see CompressorCustom in config.ts).
    pub compressor_custom: Option<CompressorCustom>,
}

/// The figures the simulation reads; the burst speed and the surge line are the diagnosis's (TypeScript).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressorCustom {
    pub slip: Option<f64>,
    pub backsweep: Option<f64>,
    pub efficiency: Option<f64>,
    pub best_flow: Option<f64>,
    pub choke_flow: Option<f64>,
    pub bearing: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Knock {
    pub delay_multiplier: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Injection {
    Vapour,
    Port,
    Direct,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuelSpec {
    pub id: String,
    pub equivalence_ratio: f64,
    pub octane: f64,
    pub injection: Option<Injection>,
    pub air_share: Option<f64>,
    pub cetane: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diesel {
    pub injection_start: f64,
    pub rail_pressure: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CombustionModel {
    Wiebe,
    Instant,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Combustion {
    pub model: CombustionModel,
    pub spark_advance: f64,
    pub burn_duration: f64,
    pub wiebe_a: f64,
    pub wiebe_m: f64,
    pub efficiency: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum HeatTransferModel {
    Woschni,
    Adiabatic,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatTransfer {
    pub model: HeatTransferModel,
    pub wall_temperature: f64,
    pub multiplier: f64,
    /// From the walls to the coolant, W/m2 K: sets the wall temperature by a heat balance.
    pub conductance: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Friction {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Ambient {
    pub pressure: f64,
    pub temperature: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Operating {
    pub rpm: f64,
    pub throttle: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Map1D {
    pub x: Vec<f64>,
    pub z: Vec<f64>,
}

/// `z[j][i]` is the value at `x[i]`, `y[j]`.
#[derive(Clone, Debug, Deserialize)]
pub struct Map2D {
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    pub z: Vec<Vec<f64>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EcuConfig {
    pub enabled: bool,
    pub spark: Option<Map2D>,
    pub lambda: Option<Map2D>,
    pub enrich: Option<Map1D>,
    pub egr: Option<Map2D>,
    pub cam_intake: Option<Map2D>,
    pub cam_exhaust: Option<Map2D>,
    pub boost: Option<Map1D>,
    pub injection: Option<Map2D>,
    pub smoke: Option<Map1D>,
    /// Absent reads as off, as in the TypeScript (undefined is falsy).
    #[serde(default)]
    pub knock_control: bool,
    pub rev_limit: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineConfig {
    pub cylinders: Cylinders,
    pub intake_valve: ValveSpec,
    pub exhaust_valve: ValveSpec,
    pub intake: Intake,
    pub exhaust: Exhaust,
    pub vvt: Option<Vvt>,
    pub egr: Option<Egr>,
    pub aftertreatment: Option<Aftertreatment>,
    pub turbo: Option<Turbo>,
    pub knock: Option<Knock>,
    pub fuel: FuelSpec,
    pub diesel: Option<Diesel>,
    pub combustion: Combustion,
    pub heat_transfer: HeatTransfer,
    pub friction: Friction,
    pub ambient: Ambient,
    pub operating: Operating,
    pub ecu: Option<EcuConfig>,
}

impl EngineConfig {
    pub fn turbo_on(&self) -> bool {
        self.turbo.as_ref().map_or(false, |t| t.enabled)
    }
}

/// A number from the TypeScript side, which writes the non-finite ones as "NaN",
/// "Infinity" or "-Infinity" (JSON has no such numbers); null reads as NaN.
#[derive(Deserialize)]
#[serde(untagged)]
enum Lenient {
    Num(f64),
    Str(String),
    Null(()),
}

fn lenient(v: Lenient) -> f64 {
    match v {
        Lenient::Num(x) => x,
        Lenient::Str(s) if s == "Infinity" => f64::INFINITY,
        Lenient::Str(s) if s == "-Infinity" => f64::NEG_INFINITY,
        _ => f64::NAN,
    }
}

fn de_f64<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    Lenient::deserialize(d).map(lenient)
}

fn de_f64s<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<f64>, D::Error> {
    Vec::<Lenient>::deserialize(d).map(|v| v.into_iter().map(lenient).collect())
}

fn de_opt_f64<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    Option::<Lenient>::deserialize(d).map(|v| v.map(lenient))
}

#[derive(Clone, Debug, Deserialize)]
pub struct Vvt {
    pub intake: f64,
    pub exhaust: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct WarmTurbo {
    #[serde(deserialize_with = "de_f64")]
    pub omega: f64,
    #[serde(deserialize_with = "de_f64")]
    pub actuator: f64,
    #[serde(deserialize_with = "de_f64")]
    pub integral: f64,
    #[serde(deserialize_with = "de_f64")]
    pub flow: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmEcu {
    #[serde(deserialize_with = "de_f64")]
    pub retard: f64,
    #[serde(default, deserialize_with = "de_opt_f64")]
    pub charge: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    pub egr_valve: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    pub egr_throttle: Option<f64>,
    #[serde(default)]
    pub egr_vanes: Option<WarmEgrVanes>,
}

/// What the EGR loop of a diesel with variable geometry holds (EgrVanes in simulator.rs).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct WarmEgrVanes {
    #[serde(deserialize_with = "de_f64")]
    pub cap: f64,
    #[serde(deserialize_with = "de_f64")]
    pub hope: f64,
    #[serde(deserialize_with = "de_f64")]
    pub asked: f64,
    #[serde(deserialize_with = "de_f64")]
    pub boost: f64,
    pub spent: u32,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct WarmStart {
    /// The volumes the state is of (see the simulator's `layout`).
    #[serde(default)]
    pub layout: String,
    #[serde(deserialize_with = "de_f64s")]
    pub gas: Vec<f64>,
    #[serde(deserialize_with = "de_f64s")]
    pub temperatures: Vec<f64>,
    pub turbo: Option<WarmTurbo>,
    pub ecu: Option<WarmEcu>,
    #[serde(rename = "wallT", default, deserialize_with = "de_opt_f64")]
    pub wall_t: Option<f64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulationOptions {
    pub step: Option<f64>,
    /// End a run on the accurate step (default).
    pub refine: Option<bool>,
    /// How far a wave may travel in an accurate step, in runner segments (default PIPE_ACCURACY).
    pub wave_travel: Option<f64>,
    /// Segments in each intake runner (default INTAKE_SEGMENTS). A warm start needs the same number.
    pub intake_segments: Option<usize>,
    /// Share of the turbo rotor's inertia to run with (default 1); for steady points only.
    pub rotor_inertia: Option<f64>,
    pub max_cycles: Option<u32>,
    pub min_cycles: Option<u32>,
    pub tolerance: Option<f64>,
    pub trace: Option<bool>,
    pub warm_start: Option<WarmStart>,
    pub transient: Option<bool>,
    /// Adaptive step (Dormand-Prince 5(4)) with this relative tolerance instead of fixed RK4.
    pub adaptive: Option<f64>,
    /// Largest adaptive step, deg (default 3).
    pub max_step: Option<f64>,
}

pub use crate::layout::firing_offsets;

pub const CATALYST_VOLUME_RATIO: f64 = 1.0;
pub const FILTER_VOLUME_RATIO: f64 = 1.2;
pub const PORT_AIR_SHARE: f64 = 0.3;
pub const DIRECT_INJECTION_ANGLE: f64 = 420.0;
pub const FUEL_TEMPERATURE: f64 = 320.0;
pub const DEFAULT_DIESEL_INJECTION: (f64, f64) = (6.0, 1600e5);

/// Rail pressure by engine speed and fuel per stroke (mg per litre of displacement), as a share of
/// its maximum (source in the TypeScript twin).
pub mod rail_share {
    pub const X: [f64; 15] = [1000.0, 1250.0, 1500.0, 1750.0, 2000.0, 2250.0, 2500.0, 2750.0, 3000.0, 3250.0, 3500.0, 3750.0, 4000.0, 4250.0, 4400.0];
    pub const Y: [f64; 13] = [20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0, 110.0, 120.0, 130.0, 140.0];
    pub const Z: [[f64; 15]; 13] = [
        [0.17, 0.188, 0.201, 0.205, 0.227, 0.227, 0.253, 0.302, 0.348, 0.367, 0.383, 0.401, 0.405, 0.41, 0.412],
        [0.17, 0.208, 0.254, 0.254, 0.26, 0.277, 0.307, 0.348, 0.397, 0.407, 0.416, 0.427, 0.433, 0.434, 0.436],
        [0.205, 0.238, 0.284, 0.284, 0.329, 0.35, 0.373, 0.415, 0.443, 0.46, 0.473, 0.482, 0.489, 0.489, 0.493],
        [0.252, 0.297, 0.323, 0.345, 0.394, 0.43, 0.452, 0.485, 0.493, 0.511, 0.523, 0.54, 0.55, 0.55, 0.55],
        [0.287, 0.339, 0.374, 0.435, 0.461, 0.485, 0.5, 0.525, 0.537, 0.559, 0.573, 0.599, 0.634, 0.634, 0.638],
        [0.328, 0.388, 0.418, 0.476, 0.506, 0.529, 0.535, 0.553, 0.573, 0.607, 0.634, 0.676, 0.736, 0.736, 0.742],
        [0.358, 0.419, 0.455, 0.505, 0.535, 0.566, 0.566, 0.584, 0.612, 0.66, 0.701, 0.762, 0.844, 0.844, 0.852],
        [0.379, 0.448, 0.5, 0.534, 0.563, 0.592, 0.597, 0.62, 0.652, 0.725, 0.791, 0.863, 0.937, 0.937, 0.953],
        [0.385, 0.455, 0.512, 0.557, 0.597, 0.616, 0.636, 0.665, 0.711, 0.791, 0.877, 0.936, 0.998, 0.998, 0.998],
        [0.385, 0.457, 0.514, 0.563, 0.626, 0.663, 0.706, 0.744, 0.803, 0.872, 0.947, 0.977, 1.0, 1.0, 1.0],
        [0.385, 0.457, 0.514, 0.567, 0.646, 0.723, 0.781, 0.829, 0.886, 0.938, 0.994, 0.996, 1.0, 1.0, 1.0],
        [0.385, 0.457, 0.514, 0.573, 0.655, 0.737, 0.812, 0.878, 0.935, 0.967, 1.0, 1.0, 1.0, 1.0, 1.0],
        [0.385, 0.457, 0.517, 0.575, 0.657, 0.737, 0.817, 0.889, 0.938, 0.969, 1.0, 1.0, 1.0, 1.0, 1.0],
    ];
}

/// A kind of compressor from a measured map (see COMPRESSOR_DATA in src/core/config.ts), flows
/// scaled to the wheel's trim. The surge line is only read by the diagnosis (TypeScript).
#[derive(Clone, Copy, Debug)]
pub struct Compressor {
    pub slip: f64,
    pub backsweep: f64,
    pub efficiency: f64,
    pub best_flow: f64,
    pub choke_flow: f64,
    pub bearing: f64,
}

/// The end of the speed lines is never closer to the best flow than this (ratio of flows).
pub const COMPRESSOR_MIN_RANGE: f64 = 1.1;

pub fn compressor_of(t: &Turbo) -> Compressor {
    // slip, backsweep, efficiency, best flow, choke flow, trim, bearing
    let family = t.compressor.as_deref().unwrap_or("wide");
    let (slip, backsweep, efficiency, best, choke, trim, bearing) = match family {
        "wide" | "vgt" => (0.865, 3.9, 0.74, 0.075, 0.11, 55.0, 1.0),
        "racing" => (1.06, 3.8, 0.8, 0.13, 0.17, 65.0, 0.5),
        "highFlow" | "petrol" => (0.97, 3.0, 0.77, 0.1, 0.14, 53.0, 1.0),
        // An unknown kind is the default one, as in TypeScript.
        _ => (0.865, 3.9, 0.74, 0.075, 0.11, 55.0, 1.0),
    };
    let none = CompressorCustom::default();
    let c = t.compressor_custom.as_ref().unwrap_or(&none);
    let best = c.best_flow.unwrap_or(best);
    let choke = c.choke_flow.unwrap_or(choke).max(best * COMPRESSOR_MIN_RANGE);
    let k = t.compressor_trim.unwrap_or(trim) / trim;
    Compressor {
        slip: c.slip.unwrap_or(slip), backsweep: c.backsweep.unwrap_or(backsweep) / k, efficiency: c.efficiency.unwrap_or(efficiency),
        best_flow: best * k, choke_flow: choke * k, bearing: c.bearing.unwrap_or(bearing),
    }
}

/// Compressor efficiency at the end of the measured speed lines (Garrett's 58 % choke line)
/// and the share of extra flow over which it falls to the floor past them (see config.ts).
pub const COMPRESSOR_LINE_END: f64 = 0.58;
pub const COMPRESSOR_CHOKE_FALL: f64 = 0.2;
/// Fall of the efficiency towards low flow, 1 - this x^2 (GT1749V speed lines; see config.ts).
pub const COMPRESSOR_LOW_FLOW_FALL: f64 = 0.65;

/// Air restrictor: venturi discharge coefficient, unrecovered share of the drop to its throat,
/// and the duct ahead of the compressor relative to the displacement (see config.ts).
pub const RESTRICTOR_CD: f64 = 0.98;
pub const RESTRICTOR_LOSS: f64 = 0.15;
pub const RESTRICTOR_VOLUME_RATIO: f64 = 1.0;

/// Wall temperature from a heat balance (sources in the TypeScript twin).
pub mod wall_data {
    pub const COOLANT: f64 = 363.0;
    pub const CAPACITY: f64 = 18e3;
}

pub mod turbo_data {
    pub const TURBINE_PEAK_EFFICIENCY: f64 = 0.72;
    pub const OPTIMUM_BLADE_SPEED_RATIO: f64 = 0.7;
    /// Variable geometry: peak efficiency and best blade speed ratio by vane position (see TS).
    pub const VGT_BEST_POSITION: f64 = 0.6;
    pub const VGT_EFFICIENCY_FALL_CLOSED: f64 = 0.7;
    pub const VGT_EFFICIENCY_FALL_OPEN: f64 = 1.0;
    pub const VGT_BSR_CLOSED: f64 = 0.44;
    pub const VGT_BSR_SLOPE: f64 = 0.4;
    pub const TURBINE_WHEEL_RATIO: f64 = 0.9;
    /// Bearing friction, P = k omega^2, for a 45 mm compressor wheel (scales with its area).
    pub const BEARING_LOSS45: f64 = 1.0e-6;
    pub const INERTIA45: f64 = 1.2e-5;
    pub const CONTROL_GAIN: f64 = 2.0;
    pub const CONTROL_TIME: f64 = 0.3;
    pub const ACTUATOR_STROKE: f64 = 0.3;
    pub const INTERCOOLER_EFFECTIVENESS: f64 = 0.75;
    pub const WASTEGATE_RATIO: f64 = 1.2;
    pub const PEDAL_SPLIT: f64 = 0.5;
    pub const MIN_VANE_OPENING: f64 = 0.35;
    pub const OPEN_LOOP_BELOW: f64 = 5000.0;
    pub const START_TIP_SPEED: f64 = 15.0;
}

/// Share of the full-pedal boost a diesel's pedal asks for (DIESEL_BOOST_BY_PEDAL in config.ts).
pub mod diesel_boost_by_pedal {
    pub const X: [f64; 7] = [0.0, 0.3, 0.5, 0.62, 0.75, 0.88, 1.0];
    pub const Z: [f64; 7] = [0.0, 0.3, 0.74, 0.88, 0.97, 0.99, 1.0];
}

pub mod diesel_data {
    pub const NOZZLE_AREA_PER_VOLUME: f64 = 1.9e-4;
    pub const NOZZLE_CD: f64 = 0.75;
    pub const IDLE_SHARE: f64 = 0.12;
    pub const FULL_PEDAL_FROM: f64 = 0.85;
    pub const FULL_PEDAL_TO: f64 = 0.95;
    pub const FULL_PEDAL_FUEL: f64 = 2.0;
    pub const PREMIXED_DURATION: f64 = 0.5e-3;
    pub const PREMIXED_WIEBE_A: f64 = 5.0;
    pub const PREMIXED_WIEBE_M: f64 = 2.0;
    pub const TURBULENCE_SHARE: f64 = 0.2;
    pub const SPRAY_LAMBDA: f64 = 1.4;
    pub const SWIRL_RATIO: f64 = 4.0;
    pub const MIXING: f64 = 3.0;
    pub const DISSIPATION: f64 = 0.3;
    pub const FLAME_MIXING: f64 = 0.263;
    pub const SOOT_FORMATION: f64 = 14.0;
    pub const SOOT_OXIDATION: f64 = 2000.0;
    pub const SOOT_FORMATION_ENERGY: f64 = 52335.0;
    pub const SOOT_OXIDATION_ENERGY: f64 = 58615.0;
    pub const FILTER_EFFICIENCY: f64 = 0.99;
    pub const SCR_CONVERSION: f64 = 0.92;
    pub const SCR_LIGHT_OFF: f64 = 500.0;
}
