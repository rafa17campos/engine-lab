//! What a cycle returns, serialised to the same JSON shape as the TypeScript `CycleResult`.
//! JSON has no Infinity or NaN: those numbers go out as the strings "Infinity", "-Infinity"
//! and "NaN", which the TypeScript side turns back into numbers.

use serde::{Serialize, Serializer};

/// A number that may be non-finite.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Num(pub f64);

impl Serialize for Num {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let v = self.0;
        if v.is_finite() {
            s.serialize_f64(v)
        } else if v.is_nan() {
            s.serialize_str("NaN")
        } else if v > 0.0 {
            s.serialize_str("Infinity")
        } else {
            s.serialize_str("-Infinity")
        }
    }
}

impl From<f64> for Num {
    fn from(v: f64) -> Self {
        Num(v)
    }
}

/// A list of numbers that may be non-finite.
#[derive(Clone, Debug, Default)]
pub struct Nums(pub Vec<f64>);

impl Serialize for Nums {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeSeq;
        let mut seq = s.serialize_seq(Some(self.0.len()))?;
        for v in &self.0 {
            seq.serialize_element(&Num(*v))?;
        }
        seq.end()
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleTrace {
    pub theta: Nums,
    pub volume: Nums,
    pub pressure: Nums,
    pub temperature: Nums,
    pub burned: Nums,
    pub burned_gas: Nums,
    pub lift_intake: Nums,
    pub lift_exhaust: Nums,
    pub flow_intake: Nums,
    pub flow_exhaust: Nums,
    pub heat_loss: Nums,
    pub intake_pressure: Nums,
    pub exhaust_pressure: Nums,
    pub tailpipe_flow: Nums,
    pub intake_port_pressure: Nums,
    pub exhaust_port_pressure: Nums,
    pub exhaust_valve_flow_total: Nums,
}

#[derive(Clone, Debug, Serialize)]
pub struct PollutantSet {
    pub co: Num,
    pub hc: Num,
    pub nox: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pm: Option<Num>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalystResult {
    pub conversion: PollutantSet,
    pub light_off: Num,
}

#[derive(Clone, Debug, Serialize)]
pub struct ScrResult {
    pub conversion: Num,
}

#[derive(Clone, Debug, Serialize)]
pub struct PressureDrop {
    pub catalyst: Num,
    pub filter: Num,
}

/// Grams per cycle.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmissionGrams {
    pub engine_out: PollutantSet,
    pub tailpipe: PollutantSet,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Emissions {
    pub engine_out: PollutantSet,
    pub tailpipe: PollutantSet,
    pub ppm: PollutantSet,
    pub co2: Num,
    pub grams: EmissionGrams,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalyst: Option<CatalystResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scr: Option<ScrResult>,
    pub pressure_drop: PressureDrop,
    pub lambda: Num,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurboResult {
    pub speed: Num,
    pub tip_speed: Num,
    pub boost: Num,
    pub target: Num,
    pub wastegate: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vanes: Option<Num>,
    pub compressor_efficiency: Num,
    pub choke_share: Num,
    pub inlet_pressure: Num,
    #[serde(rename = "compressorOutletT")]
    pub compressor_outlet_t: Num,
    #[serde(rename = "chargeT")]
    pub charge_t: Num,
    pub turbine_power: Num,
    pub compressor_power: Num,
    pub exhaust_backpressure: Num,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DieselResult {
    pub injection_start: Num,
    pub injection_end: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ignition_angle: Option<Num>,
    pub ignition_delay: Num,
    pub ignition_delay_ms: Num,
    pub premixed_fraction: Num,
    pub max_pressure_rise: Num,
    pub fuel_per_stroke: Num,
    pub rail_pressure: Num,
    pub flame_temperature: Num,
    /** Lambda in the cylinder: trapped oxygen over the fuel injected (see the TS side). */
    pub trapped_lambda: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pilot: Option<PilotResult>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotResult {
    pub injection_start: Num,
    pub injection_end: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ignition_angle: Option<Num>,
    pub ignition_delay: Num,
    pub ignition_delay_ms: Num,
    pub premixed_fraction: Num,
    pub fuel: Num,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnockResult {
    pub occurs: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub onset_angle: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_gas_fraction: Option<Num>,
    pub integral: Num,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EcuResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spark: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spark_map: Option<Num>,
    pub knock_retard: Num,
    pub phi: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boost: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub injection_start: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pilot_quantity: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pilot_dwell: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub egr: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cam_intake: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cam_exhaust: Option<Num>,
    pub charge: Num,
    pub knock_settled: bool,
    pub fuel_cut: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub egr_valve: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub egr_throttle: Option<Num>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Energy {
    pub fuel: Num,
    pub brake: Num,
    pub friction: Num,
    pub pumping: Num,
    pub wall_heat: Num,
    pub cooler_heat: Num,
    pub exhaust_pipe_heat: Num,
    pub exhaust: Num,
    pub closure_error: Num,
    pub mass_closure_error: Num,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trapped {
    pub masses: Nums,
    #[serde(rename = "U")]
    pub u: Num,
    #[serde(rename = "T")]
    pub t: Num,
    pub p: Num,
    #[serde(rename = "V")]
    pub v: Num,
    pub theta: Num,
}

/// How a point settled, cycle by cycle: what the convergence test watches.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleLog {
    pub imep: Nums,
    pub air: Nums,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turbo_speed: Option<Nums>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wastegate: Option<Nums>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub knock_retard: Option<Nums>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleResult {
    pub rpm: Num,
    pub throttle: Num,
    pub cycles: u32,
    pub converged: bool,
    /// Cycle by cycle, how the point settled (`run` only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settling: Option<SettleLog>,
    pub displacement: Num,
    pub imep_gross: Num,
    pub imep_net: Num,
    pub pmep: Num,
    pub fmep: Num,
    pub bmep: Num,
    pub torque: Num,
    pub power: Num,
    pub air_per_cycle: Num,
    pub fuel_per_cycle: Num,
    pub volumetric_efficiency: Num,
    pub trapped_mass: Num,
    pub trapped_fuel: Num,
    pub residual_fraction: Num,
    pub indicated_efficiency: Num,
    pub brake_efficiency: Num,
    pub bsfc: Num,
    pub p_max: Num,
    pub p_max_angle: Num,
    pub burn_duration: Num,
    pub ca10: Num,
    pub ca50: Num,
    pub ca90: Num,
    pub burned_at_exhaust_open: Num,
    pub mean_piston_speed: Num,
    pub spark_angle: Num,
    pub knock: KnockResult,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ecu: Option<EcuResult>,
    pub mean_intake_pressure: Num,
    pub mean_exhaust_temperature: Num,
    pub mean_intake_temperature: Num,
    pub peak_gas_temperature: Num,
    pub peak_burned_temperature: Num,
    pub wall_temperature: Num,
    pub emissions: Emissions,
    pub egr_rate: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turbo: Option<TurboResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diesel: Option<DieselResult>,
    pub energy: Energy,
    pub lhv: Num,
    pub trapped: Trapped,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trace: Option<CycleTrace>,
}

/// Gas state of a converged point, to start a nearby one from it.
#[derive(Clone, Debug, Serialize)]
pub struct WarmStartOut {
    pub layout: String,
    pub gas: Nums,
    pub temperatures: Nums,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turbo: Option<WarmTurboOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ecu: Option<WarmEcuOut>,
    #[serde(rename = "wallT", skip_serializing_if = "Option::is_none")]
    pub wall_t: Option<Num>,
}

#[derive(Clone, Debug, Serialize)]
pub struct WarmTurboOut {
    pub omega: Num,
    pub actuator: Num,
    pub integral: Num,
    pub flow: Num,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmEcuOut {
    pub retard: Num,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charge: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub egr_valve: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub egr_throttle: Option<Num>,
}
