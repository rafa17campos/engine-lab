//! The engine as a network of gas volumes (fixed-state reservoirs, plenums, runner
//! segments and cylinders) joined by flow elements (orifices, inertial pipe links, porous
//! substrates, the turbine). Each volume stores species masses and absolute internal
//! energy; the ODE system is integrated in crank angle with classic RK4.
//!
//! A line-by-line port of src/core/simulator.ts: same equations, same order of floating-
//! point operations, so with the `js-math` feature both give the same numbers.

use crate::config::{diesel_data as dd, turbo_data as td, *};
use crate::ecu::{diesel_boost_demand, ecu_command, rail_pressure_at, EcuCommand, KnockControl, MAX_RETARD};
use crate::jsmath as m;
use crate::models::*;
use crate::result::*;
use crate::thermo::*;

const SLOT: usize = NS + 1;
const CONN_ACC: usize = 3;
const CYL_ACC: usize = 4;
const ACC_W_GROSS: usize = 0;
const ACC_W_PUMP: usize = 1;
const ACC_Q: usize = 2;
const ACC_BURN: usize = 3;

pub const INTAKE_SEGMENTS: usize = 8;
pub const EXHAUST_SEGMENTS: usize = 4;
/// Shortest segments, m: see INTAKE_SEGMENT_MIN in simulator.ts.
const INTAKE_SEGMENT_MIN: f64 = 0.0135;
const EXHAUST_SEGMENT_MIN: f64 = 0.02;
/// Segments of a runner `length` long, m: `most` unless they would be shorter than `shortest`.
fn segments_of(length: f64, most: usize, shortest: f64) -> usize {
    most.min(((length / shortest + 1e-9).floor() as usize).max(1))
}
/// Passes to settle a valve's flow with the pressure of the gas arriving at it: two leave it within 0.1 %.
const VALVE_PASSES: usize = 2;
const PIPE_FRICTION: f64 = 0.02;
const INTAKE_RUNNER_ENTRY: (f64, f64) = (0.1, 1.0);
const EXHAUST_RUNNER_EXIT: (f64, f64) = (0.6, 0.5);
const AIRBOX_VOLUME_RATIO: f64 = 4.0;
const AIR_FILTER_DROP: f64 = 2500.0;
const AIRBOX_RATED_PISTON_SPEED: f64 = 20.0;
const EXHAUST_RUNNER_WALL_T: f64 = 600.0;
const EXHAUST_PIPE_WALL_T: f64 = 700.0;
/// Two banks: a collector per bank (this share of the exhaust volume) and a downpipe each to the Y.
const BANK_COLLECTOR_SHARE: f64 = 0.25;
const BANK_PIPE_LENGTH: f64 = 0.4;
const EXHAUST_HEAT_BOOST: f64 = 0.6;
/// Intake ports: length of port in the head per valve (m) and wall temperature (K); Zapf's
/// correlation for flow into the cylinder (see simulator.ts).
const INTAKE_PORT_LENGTH: f64 = 0.1;
const INTAKE_PORT_WALL_T: f64 = 400.0;
const AIR_O2_MASS_FRACTION: f64 = 0.2329;

const STEP_CHOICES: [f64; 6] = [0.5, 0.25, 0.2, 0.125, 0.1, 0.05];
const MAX_STEP_TIME: f64 = 60e-6;
/// Stability of the rows of runner segments: see maxStepTime in simulator.ts.
const PIPE_STABILITY: f64 = std::f64::consts::SQRT_2;
/// And their accuracy: segments a wave may cross in a step (PIPE_ACCURACY in simulator.ts).
const PIPE_ACCURACY: f64 = 0.4;
const INTAKE_WAVE_SPEED: f64 = 650.0;
const EXHAUST_WAVE_SPEED: f64 = 850.0;
const LOOSE_TOLERANCE: f64 = 5.0;
/// EGR loop: share of the error taken out each cycle, through the valve's slope rate/opening
/// (at least the minimum) (EGR_CONTROL in simulator.ts).
const EGR_CONTROL_SHARE: f64 = 0.5;
const EGR_CONTROL_MIN_SLOPE: f64 = 0.1;
const EGR_CONTROL_REOPEN: f64 = 1.03;
/// A diesel's intake throttle for EGR: step of u per unit of rate missing, and the most u (area e^-u).
const EGR_CONTROL_THROTTLE: f64 = 4.0;
const EGR_CONTROL_THROTTLE_MAX: f64 = 3.5;
/// Share of the EGR target to spare for the throttle to start closing with the valve shut.
const EGR_CONTROL_START: f64 = 0.25;
/// The turbine actuator's position fully open, vanes and then wastegate: a cap there caps nothing.
const VGT_FULLY_OPEN: f64 = 2.0;
/// The EGR loop of a diesel with variable geometry: valve, vanes, throttle (EGR_VANES in simulator.ts, with the why of each).
mod egr_vanes {
    pub const MARGIN: f64 = 0.3e5;
    pub const MARGIN_FROM: f64 = 0.03;
    pub const MARGIN_OVER: f64 = 0.05;
    pub const WORTHWHILE: f64 = 1e3;
    pub const VALVE: f64 = 0.75;
    pub const CRACK: f64 = 0.02;
    pub const WIDE: f64 = 0.95;
    pub const AMPLE: f64 = 0.8;
    pub const SHORT: f64 = 0.01;
    pub const LEAST_TARGET: f64 = 0.1;
    pub const SPARE: f64 = 0.1;
    pub const BAND: f64 = 1e4;
    pub const CLOSE: f64 = 0.1;
    pub const OPEN: f64 = 0.03;
    pub const OPEN_PER_PA: f64 = 1e-5;
    pub const CLEAR: f64 = 0.1;
    pub const SHUT: f64 = 0.02;
    pub const THROTTLE: f64 = 0.5;
    pub const THROTTLE_OPEN: f64 = 0.1;
    pub const LEVEL: f64 = 3e3;
    pub const PATIENCE: u32 = 15;
    pub const LITTLE: f64 = 0.5;
    pub const GIVE_UP: f64 = 0.1;
    pub const RETRY: f64 = 0.02;
    pub const RETRY_BOOST: f64 = 1e4;
}

/// What the EGR loop of a diesel with variable geometry holds between cycles.
#[derive(Clone, Copy, Debug)]
struct EgrVanes {
    /// The most the boost control may open the vanes (0 closed, 1 open, up to 2 the wastegate too).
    cap: f64,
    /// Share of the boost margin it still uses: 1 trying, 0 given up.
    hope: f64,
    /// The EGR target and the boost asked for, Pa, it is trying, or gave up, at.
    asked: f64,
    boost: f64,
    /// Cycles in a row with everything spent and little EGR for it.
    spent: u32,
}

impl EgrVanes {
    const IDLE: EgrVanes = EgrVanes { cap: VGT_FULLY_OPEN, hope: 1.0, asked: 0.0, boost: 0.0, spent: 0 };

    /// Whether the vanes have no more to give the EGR: shut, or the boost most of the way to its ceiling (`room`, 0..1, left).
    fn vanes_spent(&self, room: f64) -> bool {
        room < 0.5 || self.cap < egr_vanes::SHUT
    }
}
const NONE: usize = usize::MAX;

#[derive(Clone, Copy, PartialEq, Eq)]
enum NodeKind {
    Reservoir,
    Plenum,
    Cylinder,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum NodeName {
    Inlet,
    Outlet,
    Intake,
    Airbox,
    Exhaust,
    Cyl,
    IntakeRunner,
    ExhaustRunner,
    ExhaustBank,
    Catalyst,
    Filter,
    TurbineOut,
    EgrCooler,
    Ambient,
    Restrictor,
}

#[derive(Clone)]
struct Fixed {
    p: f64,
    t: f64,
    y: Composition,
}

#[derive(Clone, Copy)]
struct Wall {
    area: f64,
    d: f64,
    tw: f64,
    link: isize,
    /// A second link whose flow adds to `link`'s (the wastegate, beside the turbine); -1 if none.
    link2: isize,
    boost: f64,
}

struct Node {
    kind: NodeKind,
    name: NodeName,
    slot: usize,
    volume: f64,
    cylinder: usize,
    fixed: Option<Fixed>,
    heat: Option<(f64, f64)>,
    wall: Option<Wall>,
    pipe: Option<PipeCell>,
}

/// A segment of a runner: the flow states of the links at its two ends (next to a valve, its one
/// link twice), the connections there, and its section and length.
#[derive(Clone, Copy)]
struct PipeCell {
    links: (usize, usize),
    ends: (usize, usize),
    area: f64,
    length: f64,
}

/// What the crank angle alone sets for a cylinder: its volume, the rate of it, and its valves.
#[derive(Clone, Copy, Default)]
struct CylinderAt {
    v: f64,
    dv: f64,
    lift_in: f64,
    lift_ex: f64,
    area_in: f64,
    area_ex: f64,
}

#[derive(Clone, Copy)]
enum Area {
    Fixed(f64),
    Throttle,
    /// Valves of a cylinder, by its index.
    IntakeValve(usize),
    ExhaustValve(usize),
    Turbine,
    Wastegate,
    /// EGR valve: its full-share area, times the share the ECU asks for.
    Egr(f64),
}

#[derive(Clone, Copy)]
struct Inertia {
    index: usize,
    area: f64,
    dx: f64,
    diameter: f64,
    minor: Option<(f64, f64)>,
}

struct Connection {
    a: usize,
    b: usize,
    area: Area,
    inertia: Option<Inertia>,
    porous: Option<PorousLaw>,
    turbine: bool,
    /// A venturi (air restrictor): the share of the drop to its throat its diffuser gives back.
    venturi: Option<f64>,
}

#[derive(Clone)]
struct Ivc {
    p: f64,
    t: f64,
    v: f64,
    mass: f64,
    masses: Composition,
    u: f64,
    residual: f64,
}

#[derive(Clone)]
struct Spark {
    start: f64,
    duration: f64,
    n_fuel: f64,
    nu: Composition,
    burned_instantly: bool,
}

#[derive(Clone)]
struct Emis {
    x: Composition,
    n: f64,
    fuel_left: f64,
    n_no: f64,
    x_co: Option<f64>,
    tb_max: f64,
    x_co_at_max: f64,
}

#[derive(Clone)]
struct Last {
    spark: Option<Spark>,
    knock_integral: f64,
    knock_onset: Option<f64>,
    knock_end_gas: Option<f64>,
}

#[derive(Clone)]
struct Flame {
    reactants: Composition,
    products: Composition,
    x: Composition,
    tad: f64,
}

#[derive(Clone)]
struct DieselCycle {
    soi: f64,
    eoi: f64,
    rail: f64,
    rate: f64,
    velocity: f64,
    m_fuel: f64,
    injected: f64,
    delay_integral: f64,
    ignition: Option<f64>,
    n_premixed: f64,
    premixed_duration: f64,
    energy: f64,
    mix: f64,
    ignition_state: Option<(f64, f64)>,
    flame: Option<Flame>,
    burned: f64,
    acc_last: f64,
    hot: f64,
    hot_no: f64,
    frozen_no: f64,
    soot: f64,
    max_rise: f64,
    p_last: f64,
    profile: Option<(Vec<f64>, Vec<f64>)>,
    done: bool,
}

#[derive(Clone, Default)]
struct CylinderCycle {
    ivc: Option<Ivc>,
    spark: Option<Spark>,
    knock_integral: f64,
    knock_onset: Option<f64>,
    knock_end_gas: Option<f64>,
    spark0: Option<(f64, f64)>,
    emis: Option<Emis>,
    diesel: Option<DieselCycle>,
    diesel_burned_prev: Option<f64>,
    o2_at_ivc: Option<f64>,
    /// CO2 mass fraction of this cylinder's burned gas at exhaust opening (residual reference).
    burned_co2: Option<f64>,
    p_max: f64,
    p_max_angle: f64,
    last: Option<Last>,
}

struct TurboState {
    vgt: bool,
    target_p: f64,
    nozzle_area: f64,
    wastegate_area: f64,
    j: f64,
    kb: f64,
    rc: f64,
    rt: f64,
    omega: f64,
    actuator: f64,
    integral: f64,
    u: f64,
    t2: f64,
    t3: f64,
    flow: f64,
    eta: f64,
    /// Work the compressor puts into each kg of air at its speed and flow, J/kg.
    work: f64,
    comp: Compressor,
    p1: f64,
    e_t: f64,
    e_c: f64,
}

struct EcuState {
    knock: KnockControl,
    charge: Option<f64>,
    last: Option<EcuCommand>,
}

#[derive(Default, Clone, Copy)]
struct EmisSum {
    no: f64,
    co: f64,
    gas: f64,
    fuel_left: f64,
    soot: f64,
}

#[derive(Default, Clone, Copy)]
struct Summary {
    w_gross: f64,
    w_pump: f64,
    q: f64,
    mass_in: f64,
    h_in: f64,
    fuel_in: f64,
    mass_out: f64,
    h_out: f64,
    egr_mass: f64,
    q_cooler: f64,
    q_pipe: f64,
    w_turbine: f64,
    d_e: f64,
    d_m: f64,
    d_fuel: f64,
    air: f64,
    imep_net: f64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Exchange,
    Compression,
    Combustion,
}

/// Local crank angle where a cylinder takes new cam phaser positions (CAM_LATCH_ANGLE in the TypeScript).
const CAM_LATCH_ANGLE: f64 = 90.0;

/// How far past its spark angle a cylinder still fires late when the spark moves earlier, deg.
const LATE_SPARK_WINDOW: f64 = 45.0;

/// The same for a diesel's start of injection, deg.
const LATE_INJECTION_WINDOW: f64 = 45.0;

fn crossed(a: f64, b: f64, target: f64) -> bool {
    let k = ((a - target) / 720.0).ceil();
    let t = target + 720.0 * k;
    t > a - 1e-9 && t <= b + 1e-9 && !((t - a).abs() < 1e-9)
}

fn sum(a: &[f64]) -> f64 {
    let mut s = 0.0;
    for v in a {
        s += *v;
    }
    s
}

/// Longest step in time for this engine, s, with waves crossing `travel` segments in one.
fn max_step_time(e: &EngineConfig, travel: f64, intake_segments: usize, exhaust_segments: usize) -> f64 {
    let in_l = e.intake.runner_length.unwrap_or(0.0);
    let ex_l = e.exhaust.runner_length.unwrap_or(0.0);
    let mut t = MAX_STEP_TIME;
    if in_l > 0.0 {
        t = t.min((travel * in_l) / intake_segments as f64 / INTAKE_WAVE_SPEED);
    }
    if ex_l > 0.0 {
        t = t.min((travel * ex_l) / exhaust_segments as f64 / EXHAUST_WAVE_SPEED);
    }
    t
}

fn step_for(omega: f64, longest: f64) -> f64 {
    for h in STEP_CHOICES {
        if h / omega <= longest {
            return h;
        }
    }
    STEP_CHOICES[STEP_CHOICES.len() - 1]
}

/// The run going on (`begin_run` … `finish_run`), so it can go a few cycles at a time.
struct RunState {
    n: u32,
    prev: Option<(f64, f64)>,
    converged: bool,
    done: bool,
    max_cycles: u32,
    min_cycles: u32,
    tol: f64,
    knock_search: bool,
    /// The accurate step, while the run still settles on a longer one.
    fine: Option<f64>,
    log: SettleLog,
    /// Per cycle, the furthest any settling criterion is from its tolerance (NaN when not measured).
    worst: Vec<f64>,
}

/// A run still settling steadily may go on past its cycle limit, up to this many times it.
const EXTEND_FACTOR: u32 = 4;
/// "Steadily": its worst settling criterion shrank below this share over the last 10 cycles.
const EXTEND_DECAY: f64 = 0.98;

impl RunState {
    /// Past its cycle limit a run goes on while it is still settling steadily (see the TS side).
    fn still_settling(&self) -> bool {
        // Cycles where the knock search started over carry no measure (NaN): step over them.
        let w = &self.worst;
        let len = w.len() as i64;
        let at = |i: i64| -> f64 { if i >= 0 { w[i as usize] } else { f64::NAN } };
        let mut a = len - 1;
        while a >= 0 && at(a).is_nan() && a > len - 4 {
            a -= 1;
        }
        let mut b = a - 10;
        while b >= 0 && at(b).is_nan() && b > a - 20 {
            b -= 1;
        }
        if a < 0 || b < 0 || at(a).is_nan() || at(b).is_nan() {
            return false;
        }
        // The pace per cycle, and the cycles it would still take at that pace.
        let per_cycle = m::ln(at(a) / at(b)) / ((a - b) as f64);
        if !(per_cycle < m::ln(EXTEND_DECAY) / 10.0) {
            return false;
        }
        let needed = m::ln(m::max(at(a), 1.0)) / -per_cycle;
        self.n as f64 + needed <= (EXTEND_FACTOR * self.max_cycles) as f64
    }
}

pub struct EngineSimulator {
    intake_segments: usize,
    exhaust_segments: usize,
    /// What volumes the engine has (see the TypeScript twin): a warm start needs the same ones.
    layout: String,
    pub config: EngineConfig,
    options: SimulationOptions,
    run_state: Option<RunState>,
    gas: GasModel,
    geom: CylinderGeometry,
    intake_valve: Valve,
    exhaust_valve: Valve,
    offsets: Vec<f64>,
    nodes: Vec<Node>,
    connections: Vec<Connection>,
    omega: f64,
    mean_piston_speed: f64,
    /// Wall temperature, K: fixed, or from the heat balance after each cycle.
    wall_t: f64,
    mean_wall_area: f64,
    pub h: f64,
    n_slots: usize,
    cyl_nodes: Vec<usize>,
    intake_node: usize,
    exhaust_node: usize,
    inlet_conn: usize,
    tailpipe_conn: usize,
    porous_catalyst: Option<usize>,
    porous_filter: Option<usize>,
    dp_sum: (f64, f64),
    mean_sum: (f64, f64, f64, f64),
    gas_peak: f64,
    burned_peak: f64,
    emis_sum: EmisSum,
    diesel_last: Option<DieselCycle>,
    egr_conn: usize,
    /// Volume between an air restrictor and the compressor (NONE: none); the last slot.
    restrictor_node: usize,
    /// EGR valve opening the ECU asks for, share of the configured one.
    egr_share: f64,
    /// How far the ECU has closed a diesel's intake throttle for EGR (area e^-this), its step and last move.
    egr_throttle: f64,
    egr_throttle_gain: f64,
    egr_throttle_last: f64,
    /// A diesel with variable geometry and the ECU on: what its EGR loop does with the vanes.
    egr_vanes: Option<EgrVanes>,
    /// Whether each cylinder's intake port is a runner segment (heated by the head).
    intake_port_heated: Vec<bool>,
    /// Cam phasers (deg of crank): intake advance and exhaust retard, per cylinder and as the ECU asks.
    cam_in: Vec<f64>,
    cam_ex: Vec<f64>,
    cam_in_cmd: f64,
    cam_ex_cmd: f64,
    intake_port_node: Vec<usize>,
    exhaust_port_node: Vec<usize>,
    intake_conn: Vec<usize>,
    exhaust_conn: Vec<usize>,
    pub y: Vec<f64>,
    cyc: Vec<CylinderCycle>,
    theta: f64,
    acc_base: usize,
    cyl_acc_base: usize,
    node_heat_acc: usize,
    inj_acc: usize,
    injection: Injection,
    diesel: bool,
    phi: f64,
    flame_peak: f64,
    turbo: Option<TurboState>,
    turbine_acc: usize,
    compressor_acc: usize,
    inlet_node: usize,
    exhaust_heat_acc: usize,
    direct_fuel: Option<f64>,
    /// Diesel: fuel per cycle the pedal asks for (all cylinders), kg; none while the fuel is cut.
    diesel_request: f64,
    /// The same through a fuel cut: what the first cycle after it is metered from.
    pedal_request: f64,
    /// Diesel: what full pedal asks for is set by the engine as configured (its boost and smoke
    /// limit), not by the ECU's maps: like a real ECU's driver's-wish map, the pedal asks for a
    /// quantity of fuel, and the smoke limiter (and the boost) only cap what it gets. Otherwise a
    /// leaner smoke limit at full pedal would take fuel away at every pedal.
    pedal_boost: f64,
    pedal_fuel_per_air: f64,
    fuel_per_air: f64,
    throttle_a: f64,
    ecu: Option<EcuState>,
    pub fuel_cut: bool,
    /// Torque intervention: spark retard from the map, degrees; diesel fuel scale.
    pub spark_retard: f64,
    pub fuel_scale: f64,
    last_fuel_cut: bool,
    inertial_base: usize,
    lean_reaction: Composition,
    stored0: (f64, f64, f64),
    // per-node scratch
    t: Vec<f64>,
    p: Vec<f64>,
    r: Vec<f64>,
    gamma: Vec<f64>,
    hm: Vec<f64>,
    mass: Vec<f64>,
    /// Density and speed of sound.
    rho: Vec<f64>,
    sound: Vec<f64>,
    /// The temperature a volume's whole energy gives, a runner segment's kinetic share included: where the next solve starts.
    t_total: Vec<f64>,
    /// Angle at which the arrays above hold the state `y` (NaN: they hold another one).
    nodes_at: f64,
    /// Volume, its rate and the valves of each cylinder at the angle `geo_at`.
    geo: Vec<CylinderAt>,
    geo_at: f64,
    /// Bore, m, to the -0.2, for the wall heat.
    bore_power: f64,
    /// Reynolds number where 0.0199 Re^0.8 comes down to the laminar 3.66 in a pipe.
    laminar_pipe: f64,
    flows: Vec<f64>,
    /// Momentum flux of the gas in each runner segment, N.
    momentum: Vec<f64>,
    q_rate: Vec<f64>,
    // RK4 work buffers
    k1: Vec<f64>,
    k2: Vec<f64>,
    k3: Vec<f64>,
    k4: Vec<f64>,
    yt: Vec<f64>,
    // Adaptive step (Dormand-Prince 5(4)): extra stages, the 5th-order result, error scales
    k5: Vec<f64>,
    k6: Vec<f64>,
    k7: Vec<f64>,
    ynew: Vec<f64>,
    scale: Vec<f64>,
    slot_node: Vec<usize>,
    flow_ref: f64,
    h_adapt: f64,
    pub cycle_steps: u32,
    pub cycle_rejects: u32,
}

/// How far a diesel's pedal is into its last stretch, where it asks for all the engine can give, 0..1.
fn diesel_full_pedal(pedal: f64) -> f64 {
    m::min(m::max((pedal - dd::FULL_PEDAL_FROM) / (dd::FULL_PEDAL_TO - dd::FULL_PEDAL_FROM), 0.0), 1.0)
}

impl EngineSimulator {
    pub fn new(config: EngineConfig, options: SimulationOptions) -> Result<Self, String> {
        let e = config;
        let fuel = fuel(&e.fuel.id).ok_or_else(|| format!("unknown fuel {}", e.fuel.id))?;
        let gas = GasModel::new(fuel.clone());
        let geom = CylinderGeometry::new(e.cylinders.bore, e.cylinders.stroke, e.cylinders.rod_length, e.cylinders.compression_ratio);
        let intake_valve = Valve::new(e.intake_valve.clone(), true);
        let exhaust_valve = Valve::new(e.exhaust_valve.clone(), false);
        let offsets = firing_offsets(&e);
        let omega = e.operating.rpm * 6.0;
        let mean_piston_speed = (2.0 * e.cylinders.stroke * e.operating.rpm) / 60.0;
        let wall_t = e.heat_transfer.wall_temperature;
        let mean_wall_area = geom.mean_wall_area();
        let intake_segments = segments_of(e.intake.runner_length.unwrap_or(0.0), options.intake_segments.unwrap_or(INTAKE_SEGMENTS), INTAKE_SEGMENT_MIN);
        let exhaust_segments = segments_of(e.exhaust.runner_length.unwrap_or(0.0), EXHAUST_SEGMENTS, EXHAUST_SEGMENT_MIN);
        let h = options.step.unwrap_or_else(|| step_for(omega, max_step_time(&e, PIPE_STABILITY, intake_segments, exhaust_segments)));

        let amb = e.ambient.clone();
        let diesel = fuel.compression_ignition;
        let injection = if diesel { Injection::Direct } else { e.fuel.injection.unwrap_or(Injection::Vapour) };
        let phi = e.fuel.equivalence_ratio;
        let premixed = gas.fresh_charge(phi);
        let air = gas.fresh_charge(0.0);
        let fresh = if injection == Injection::Direct { air } else { premixed };
        let fuel_per_air = ((phi * air[I_O2]) / gas.molar_mass[I_O2] / gas.stoich_o2()) * gas.molar_mass[I_FUEL];
        let pedal_boost = if e.turbo_on() { e.turbo.as_ref().unwrap().boost } else { 0.0 };
        let lean_reaction = gas.reaction_per_mole_fuel(f64::INFINITY);

        let n_cyl = e.cylinders.count;
        let bore_power = m::pow(e.cylinders.bore, -0.2);
        let mut sim = EngineSimulator {
            intake_segments,
            exhaust_segments,
            layout: String::new(),
            config: e,
            options,
            run_state: None,
            gas,
            geom,
            intake_valve,
            exhaust_valve,
            offsets,
            nodes: Vec::new(),
            connections: Vec::new(),
            omega,
            mean_piston_speed,
            wall_t,
            mean_wall_area,
            h,
            n_slots: 0,
            cyl_nodes: Vec::new(),
            intake_node: 0,
            exhaust_node: 0,
            inlet_conn: 0,
            tailpipe_conn: 0,
            porous_catalyst: None,
            porous_filter: None,
            dp_sum: (0.0, 0.0),
            mean_sum: (0.0, 0.0, 0.0, 0.0),
            gas_peak: 0.0,
            burned_peak: 0.0,
            emis_sum: EmisSum::default(),
            diesel_last: None,
            egr_conn: NONE,
            restrictor_node: NONE,
            egr_share: 1.0,
            egr_throttle: 0.0,
            egr_throttle_gain: EGR_CONTROL_THROTTLE,
            egr_throttle_last: 0.0,
            egr_vanes: None,
            intake_port_heated: Vec::new(),
            cam_in: vec![0.0; n_cyl],
            cam_ex: vec![0.0; n_cyl],
            cam_in_cmd: 0.0,
            cam_ex_cmd: 0.0,
            intake_port_node: Vec::new(),
            exhaust_port_node: Vec::new(),
            intake_conn: Vec::new(),
            exhaust_conn: Vec::new(),
            y: Vec::new(),
            cyc: Vec::new(),
            theta: -180.0,
            acc_base: 0,
            cyl_acc_base: 0,
            node_heat_acc: 0,
            inj_acc: 0,
            injection,
            diesel,
            phi,
            flame_peak: 0.0,
            turbo: None,
            turbine_acc: 0,
            compressor_acc: 0,
            inlet_node: 0,
            exhaust_heat_acc: 0,
            direct_fuel: None,
            diesel_request: 0.0,
            pedal_request: 0.0,
            fuel_per_air,
            pedal_boost,
            pedal_fuel_per_air: fuel_per_air,
            throttle_a: 0.0,
            ecu: None,
            fuel_cut: false,
            spark_retard: 0.0,
            fuel_scale: 1.0,
            last_fuel_cut: false,
            inertial_base: 0,
            lean_reaction,
            stored0: (0.0, 0.0, 0.0),
            t: Vec::new(),
            p: Vec::new(),
            r: Vec::new(),
            gamma: Vec::new(),
            hm: Vec::new(),
            mass: Vec::new(),
            rho: Vec::new(),
            sound: Vec::new(),
            t_total: Vec::new(),
            nodes_at: f64::NAN,
            geo: vec![CylinderAt::default(); n_cyl],
            geo_at: f64::NAN,
            bore_power,
            laminar_pipe: m::pow(3.66 / 0.0199, 1.25),
            flows: Vec::new(),
            momentum: Vec::new(),
            q_rate: Vec::new(),
            k1: Vec::new(),
            k2: Vec::new(),
            k3: Vec::new(),
            k4: Vec::new(),
            yt: Vec::new(),
            k5: Vec::new(),
            k6: Vec::new(),
            k7: Vec::new(),
            ynew: Vec::new(),
            scale: Vec::new(),
            slot_node: Vec::new(),
            flow_ref: 0.0,
            h_adapt: 0.5,
            cycle_steps: 0,
            cycle_rejects: 0,
        };
        let inlet_t = if injection == Injection::Port {
            sim.cooled_temperature(&fresh, amb.temperature, sim.config.fuel.air_share.unwrap_or(PORT_AIR_SHARE) * fresh[I_FUEL] * fuel.latent_heat)
        } else {
            amb.temperature
        };

        let mut slot = 0usize;
        let mut add = |sim: &mut EngineSimulator, kind: NodeKind, name: NodeName, volume: f64, cylinder: usize, fixed: Option<Fixed>, heat: Option<(f64, f64)>| -> usize {
            let s = if kind == NodeKind::Reservoir {
                NONE
            } else {
                slot += 1;
                slot - 1
            };
            sim.nodes.push(Node { kind, name, slot: s, volume, cylinder, fixed, heat, wall: None, pipe: None });
            sim.nodes.len() - 1
        };
        let inlet = add(&mut sim, NodeKind::Reservoir, NodeName::Inlet, 0.0, 0, Some(Fixed { p: amb.pressure, t: inlet_t, y: fresh }), None);
        sim.inlet_node = inlet;
        let outlet = add(&mut sim, NodeKind::Reservoir, NodeName::Outlet, 0.0, 0, Some(Fixed { p: amb.pressure, t: amb.temperature, y: air }), None);
        let pv = sim.config.intake.plenum_volume;
        sim.intake_node = add(&mut sim, NodeKind::Plenum, NodeName::Intake, pv, 0, None, None);
        let vd_total = sim.geom.displaced * n_cyl as f64;
        let rated_flow = (vd_total * AIRBOX_RATED_PISTON_SPEED) / (4.0 * sim.config.cylinders.stroke);
        let filter_a = rated_flow / m::sqrt((2.0 * sim.config.intake.filter_drop.unwrap_or(AIR_FILTER_DROP)) / 1.18);
        let airbox = add(&mut sim, NodeKind::Plenum, NodeName::Airbox, AIRBOX_VOLUME_RATIO * vd_total, 0, None, None);
        let banked = crate::layout::has_banks(&sim.config);
        let bank_of = crate::layout::cylinder_banks(&sim.config);
        let bank_v = if banked { BANK_COLLECTOR_SHARE * sim.config.exhaust.plenum_volume } else { 0.0 };
        let main_v = sim.config.exhaust.plenum_volume - 2.0 * bank_v;
        sim.exhaust_node = add(&mut sim, NodeKind::Plenum, NodeName::Exhaust, main_v, 0, None, None);
        for c in 0..n_cyl {
            let n = add(&mut sim, NodeKind::Cylinder, NodeName::Cyl, 0.0, c, None, None);
            sim.cyl_nodes.push(n);
        }

        let in_l = sim.config.intake.runner_length.unwrap_or(0.0);
        let in_d = sim.config.intake.runner_diameter.unwrap_or(0.04);
        let ex_l = sim.config.exhaust.runner_length.unwrap_or(0.0);
        let ex_d = sim.config.exhaust.runner_diameter.unwrap_or(0.035);
        let mut in_segs: Vec<Vec<usize>> = Vec::new();
        let mut ex_segs: Vec<Vec<usize>> = Vec::new();
        for _ in 0..n_cyl {
            let mut si = Vec::new();
            let mut se = Vec::new();
            if in_l > 0.0 {
                for _ in 0..intake_segments {
                    si.push(add(&mut sim, NodeKind::Plenum, NodeName::IntakeRunner, (m::PI / 4.0) * in_d * in_d * (in_l / intake_segments as f64), 0, None, None));
                }
            }
            if ex_l > 0.0 {
                for _ in 0..exhaust_segments {
                    se.push(add(&mut sim, NodeKind::Plenum, NodeName::ExhaustRunner, (m::PI / 4.0) * ex_d * ex_d * (ex_l / exhaust_segments as f64), 0, None, None));
                }
            }
            in_segs.push(si);
            ex_segs.push(se);
        }
        let egr = sim.config.egr.clone();
        let egr_on = egr.as_ref().map_or(false, |g| g.opening > 0.0);
        let at = sim.config.aftertreatment.clone();
        let vd = sim.geom.displaced * n_cyl as f64;
        let cat_v = if at.as_ref().map_or(false, |a| a.catalyst) { CATALYST_VOLUME_RATIO * vd } else { 0.0 };
        let filter_v = if at.as_ref().map_or(false, |a| a.filter) { FILTER_VOLUME_RATIO * vd } else { 0.0 };
        let cat_node = if cat_v != 0.0 { add(&mut sim, NodeKind::Plenum, NodeName::Catalyst, 0.8 * cat_v, 0, None, None) } else { NONE };
        let filter_node = if filter_v != 0.0 { add(&mut sim, NodeKind::Plenum, NodeName::Filter, 0.5 * filter_v, 0, None, None) } else { NONE };
        let turbo_on = sim.config.turbo_on();
        let turbo_out_node = if turbo_on { add(&mut sim, NodeKind::Plenum, NodeName::TurbineOut, 0.5 * vd, 0, None, None) } else { NONE };
        if turbo_on {
            let tb = sim.config.turbo.clone().unwrap();
            let vgt = tb.variable_geometry.unwrap_or(false);
            let d = tb.compressor_diameter;
            let comp = compressor_of(&tb);
            let target_p = amb.pressure + sim.boost_asked(tb.boost);
            sim.turbo = Some(TurboState {
                vgt,
                target_p,
                nozzle_area: 0.0,
                wastegate_area: 0.0,
                j: td::INERTIA45 * m::pow(d / 0.045, 5.0) * sim.options.rotor_inertia.unwrap_or(1.0),
                kb: comp.bearing * td::BEARING_LOSS45 * m::pow(d / 0.045, 2.0),
                rc: d / 2.0,
                rt: (td::TURBINE_WHEEL_RATIO * d) / 2.0,
                omega: 0.0,
                actuator: 0.0,
                integral: 0.0,
                u: 0.0,
                t2: amb.temperature,
                t3: amb.temperature,
                e_t: 0.0,
                e_c: 0.0,
                flow: 0.0,
                eta: comp.efficiency,
                work: 0.0,
                comp,
                p1: amb.pressure,
            });
        }
        let cooler = if egr_on {
            let g = egr.as_ref().unwrap();
            add(&mut sim, NodeKind::Plenum, NodeName::EgrCooler, 3e-4, 0, None, Some((if g.cooled { 40.0 } else { 0.0 }, 363.0)))
        } else {
            NONE
        };
        let collectors: Vec<usize> = if banked { (0..2).map(|_| add(&mut sim, NodeKind::Plenum, NodeName::ExhaustBank, bank_v, 0, None, None)).collect() } else { Vec::new() };
        let collector_of = |sim: &EngineSimulator, c: usize| if banked { collectors[bank_of[c]] } else { sim.exhaust_node };
        // Air restrictor: ambient -> throat -> the duct ahead of the compressor (see TypeScript).
        let restrictor = if turbo_on { sim.config.turbo.as_ref().and_then(|t| t.restrictor).unwrap_or(0.0) } else { 0.0 };
        let mut ambient_node = NONE;
        if restrictor > 0.0 {
            ambient_node = add(&mut sim, NodeKind::Reservoir, NodeName::Ambient, 0.0, 0, Some(Fixed { p: amb.pressure, t: amb.temperature, y: air }), None);
            let v = RESTRICTOR_VOLUME_RATIO * sim.geom.displaced * n_cyl as f64;
            sim.restrictor_node = add(&mut sim, NodeKind::Plenum, NodeName::Restrictor, v, 0, None, None);
        }
        let flags = [cat_v > 0.0, filter_v > 0.0, turbo_on, egr_on, banked, restrictor > 0.0].map(|f| if f { " 1" } else { " 0" }).concat();
        sim.layout = format!("{} {} {}{}", n_cyl, if in_l > 0.0 { intake_segments } else { 0 }, if ex_l > 0.0 { exhaust_segments } else { 0 }, flags);
        sim.n_slots = slot;

        let mut n_inertial = 0usize;
        let mut pipe = |sim: &mut EngineSimulator, a: usize, b: usize, d: f64, dx: f64, minor: Option<(f64, f64)>| -> usize {
            sim.connections.push(Connection {
                a,
                b,
                area: Area::Fixed(0.0),
                inertia: Some(Inertia { index: n_inertial, area: (m::PI / 4.0) * d * d, dx, diameter: d, minor }),
                porous: None,
                turbine: false,
                venturi: None,
            });
            n_inertial += 1;
            sim.connections.len() - 1
        };
        let orifice = |sim: &mut EngineSimulator, a: usize, b: usize, area: Area| -> usize {
            sim.connections.push(Connection { a, b, area, inertia: None, porous: None, turbine: false, venturi: None });
            sim.connections.len() - 1
        };

        sim.throttle_a = 0.85 * throttle_area(sim.config.intake.throttle_diameter, sim.throttle_plate(), sim.geom.displaced * n_cyl as f64);
        let tail_a = 0.9 * (m::PI / 4.0) * m::pow(sim.config.exhaust.tailpipe_diameter, 2.0);
        if sim.diesel {
            sim.update_diesel_request();
        }
        sim.inlet_conn = orifice(&mut sim, inlet, airbox, Area::Fixed(filter_a));
        let intake_node = sim.intake_node;
        orifice(&mut sim, airbox, intake_node, Area::Throttle);
        for c in 0..n_cyl {
            let mut up = sim.intake_node;
            for (k, &s) in in_segs[c].iter().enumerate() {
                let dx = if k == 0 { in_l / intake_segments as f64 / 2.0 } else { in_l / intake_segments as f64 };
                pipe(&mut sim, up, s, in_d, dx, if k == 0 { Some(INTAKE_RUNNER_ENTRY) } else { None });
                up = s;
            }
            sim.intake_port_node.push(up);
            sim.intake_port_heated.push(!in_segs[c].is_empty());
            let cyl = sim.cyl_nodes[c];
            let iv = orifice(&mut sim, up, cyl, Area::IntakeValve(c));
            sim.intake_conn.push(iv);
            let first = if !ex_segs[c].is_empty() { ex_segs[c][0] } else { collector_of(&sim, c) };
            sim.exhaust_port_node.push(first);
            let ev = orifice(&mut sim, cyl, first, Area::ExhaustValve(c));
            sim.exhaust_conn.push(ev);
            let len = ex_segs[c].len();
            for k in 0..len {
                let s = ex_segs[c][k];
                let next = if k + 1 < len { ex_segs[c][k + 1] } else { collector_of(&sim, c) };
                let dx = if k + 1 < len { ex_l / exhaust_segments as f64 } else { ex_l / exhaust_segments as f64 / 2.0 };
                pipe(&mut sim, s, next, ex_d, dx, if k + 1 < len { None } else { Some(EXHAUST_RUNNER_EXIT) });
            }
        }
        for list in in_segs.iter().chain(ex_segs.iter()) {
            for &s in list {
                let left = sim.connections.iter().position(|cn| cn.b == s).unwrap();
                let right = sim.connections.iter().position(|cn| cn.a == s).unwrap();
                let (l, r) = (sim.connections[left].inertia, sim.connections[right].inertia);
                let own = l.or(r).unwrap();
                let length = sim.nodes[s].volume / own.area;
                sim.nodes[s].pipe = Some(PipeCell { links: (l.map_or(own.index, |x| x.index), r.map_or(own.index, |x| x.index)), ends: (left, right), area: own.area, length });
            }
        }
        for c in 0..n_cyl {
            for &s in &ex_segs[c] {
                let link = sim.connections.iter().position(|cn| cn.a == s && cn.inertia.is_some()).map_or(-1, |v| v as isize);
                sim.nodes[s].wall = Some(Wall { area: m::PI * ex_d * (ex_l / exhaust_segments as f64), d: ex_d, tw: EXHAUST_RUNNER_WALL_T, link, link2: -1, boost: EXHAUST_HEAT_BOOST });
            }
        }
        let down_d = sim.config.exhaust.tailpipe_diameter;
        let exhaust_node = sim.exhaust_node;
        for &b in &collectors {
            let link = pipe(&mut sim, b, exhaust_node, down_d, BANK_PIPE_LENGTH, None);
            sim.nodes[b].wall = Some(Wall { area: (4.0 * bank_v) / down_d + m::PI * down_d * BANK_PIPE_LENGTH, d: down_d, tw: EXHAUST_PIPE_WALL_T, link: link as isize, link2: -1, boost: EXHAUST_HEAT_BOOST });
        }
        sim.nodes[exhaust_node].wall = Some(Wall { area: (4.0 * main_v) / down_d, d: down_d, tw: EXHAUST_PIPE_WALL_T, link: sim.connections.len() as isize, link2: -1, boost: EXHAUST_HEAT_BOOST });
        let mut tail_from = sim.exhaust_node;
        if turbo_out_node != NONE {
            let td_ = sim.config.turbo.clone().unwrap();
            {
                let ts = sim.turbo.as_mut().unwrap();
                ts.nozzle_area = (m::PI / 4.0) * m::pow(td_.turbine_diameter, 2.0);
                ts.wastegate_area = td::WASTEGATE_RATIO * ts.nozzle_area;
            }
            sim.connections.push(Connection { a: tail_from, b: turbo_out_node, area: Area::Turbine, inertia: None, porous: None, turbine: true, venturi: None });
            let gate = orifice(&mut sim, tail_from, turbo_out_node, Area::Wastegate);
            sim.nodes[exhaust_node].wall.as_mut().unwrap().link2 = gate as isize;
            tail_from = turbo_out_node;
        }
        if cat_node != NONE {
            sim.connections.push(Connection { a: tail_from, b: cat_node, area: Area::Fixed(0.0), inertia: None, porous: Some(catalyst_law(cat_v)), turbine: false, venturi: None });
            sim.porous_catalyst = Some(sim.connections.len() - 1);
            tail_from = cat_node;
        }
        if filter_node != NONE {
            let soot = at.as_ref().unwrap().soot_load;
            sim.connections.push(Connection { a: tail_from, b: filter_node, area: Area::Fixed(0.0), inertia: None, porous: Some(filter_law(filter_v, soot)), turbine: false, venturi: None });
            sim.porous_filter = Some(sim.connections.len() - 1);
            tail_from = filter_node;
        }
        sim.tailpipe_conn = orifice(&mut sim, tail_from, outlet, Area::Fixed(tail_a));
        if sim.restrictor_node != NONE {
            let throat = RESTRICTOR_CD * (m::PI / 4.0) * restrictor * restrictor;
            let rn = sim.restrictor_node;
            sim.connections.push(Connection { a: ambient_node, b: rn, area: Area::Fixed(throat), inertia: None, porous: None, turbine: false, venturi: Some(1.0 - RESTRICTOR_LOSS) });
        }
        if egr_on {
            let g = egr.as_ref().unwrap();
            let full = (m::PI / 4.0) * m::pow(g.diameter, 2.0);
            let valve_a = 0.8 * full * g.opening;
            sim.egr_conn = orifice(&mut sim, exhaust_node, cooler, Area::Egr(valve_a));
            orifice(&mut sim, cooler, intake_node, Area::Fixed(0.8 * full));
        }

        sim.inertial_base = sim.n_slots * SLOT;
        sim.acc_base = sim.inertial_base + n_inertial;
        sim.cyl_acc_base = sim.acc_base + sim.connections.len() * CONN_ACC;
        sim.node_heat_acc = sim.cyl_acc_base + n_cyl * CYL_ACC;
        sim.inj_acc = sim.node_heat_acc + 1;
        sim.exhaust_heat_acc = sim.inj_acc + 2;
        sim.turbine_acc = sim.exhaust_heat_acc + 1;
        sim.compressor_acc = sim.turbine_acc + 1;
        let ny = sim.compressor_acc + 1;
        sim.y = vec![0.0; ny];
        let nn = sim.nodes.len();
        sim.t = vec![0.0; nn];
        sim.p = vec![0.0; nn];
        sim.r = vec![0.0; nn];
        sim.gamma = vec![0.0; nn];
        sim.hm = vec![0.0; nn];
        sim.mass = vec![0.0; nn];
        sim.rho = vec![0.0; nn];
        sim.sound = vec![0.0; nn];
        sim.t_total = vec![0.0; nn];
        sim.flows = vec![0.0; sim.connections.len()];
        sim.momentum = vec![0.0; sim.nodes.len()];
        sim.q_rate = vec![0.0; n_cyl];
        sim.cyc = vec![CylinderCycle::default(); n_cyl];
        sim.k1 = vec![0.0; ny];
        sim.k2 = vec![0.0; ny];
        sim.k3 = vec![0.0; ny];
        sim.k4 = vec![0.0; ny];
        sim.yt = vec![0.0; ny];
        if sim.options.adaptive.is_some() {
            sim.k5 = vec![0.0; ny];
            sim.k6 = vec![0.0; ny];
            sim.k7 = vec![0.0; ny];
            sim.ynew = vec![0.0; ny];
            sim.scale = vec![0.0; sim.acc_base];
            sim.slot_node = vec![0; sim.n_slots];
            for (i, n) in sim.nodes.iter().enumerate() {
                if n.slot != NONE {
                    sim.slot_node[n.slot] = i;
                }
            }
        }

        for i in 0..nn {
            let (kind, name, cylinder, volume) = {
                let n = &sim.nodes[i];
                (n.kind, n.name, n.cylinder, n.volume)
            };
            if kind == NodeKind::Reservoir {
                continue;
            }
            let v = if kind == NodeKind::Cylinder { sim.geom.volume(-180.0 - sim.offsets[cylinder]) } else { volume };
            let hot = matches!(name, NodeName::Exhaust | NodeName::ExhaustBank | NodeName::ExhaustRunner | NodeName::EgrCooler | NodeName::TurbineOut);
            let duct = matches!(name, NodeName::Restrictor);
            let yy = if hot || duct { air } else { fresh };
            // The air box, ahead of the throttle, holds air as it comes in; the rest starts a little warm.
            let t = if hot { 700.0 } else if matches!(name, NodeName::Airbox) { inlet_t } else if duct { amb.temperature } else { amb.temperature + 20.0 };
            sim.fill_node(i, &yy, amb.pressure, t, v);
        }
        // A state of an engine with other volumes says nothing of this one: not its gas, nor what its ECU held.
        let ws = sim.options.warm_start.clone().filter(|w| w.layout == sim.layout);
        if let Some(ws) = &ws {
            sim.y[..sim.acc_base].copy_from_slice(&ws.gas);
            sim.t.copy_from_slice(&ws.temperatures);
            if let (Some(wt), Some(ts)) = (&ws.turbo, sim.turbo.as_mut()) {
                ts.omega = wt.omega;
                ts.actuator = wt.actuator;
                ts.integral = wt.integral;
                ts.flow = wt.flow;
            }
            if let (Some(t), true) = (ws.wall_t.filter(|t| t.is_finite()), sim.conductance() != 0.0) {
                sim.wall_t = t;
            }
        }
        if sim.config.ecu.as_ref().map_or(false, |x| x.enabled) {
            let retard = ws.as_ref().and_then(|w| w.ecu.as_ref()).map_or(0.0, |x| x.retard);
            sim.ecu = Some(EcuState { knock: KnockControl::new(sim.options.transient.unwrap_or(false), retard), charge: None, last: None });
            if let Some(ch) = ws.as_ref().and_then(|w| w.ecu.as_ref()).and_then(|x| x.charge) {
                sim.ecu.as_mut().unwrap().charge = Some(ch);
            }
            if let Some(v) = ws.as_ref().and_then(|w| w.ecu.as_ref()).and_then(|x| x.egr_valve) {
                // A valve left shut starts open in a steady run (see the TypeScript).
                if v > 0.0 || sim.options.transient.unwrap_or(false) {
                    sim.egr_share = v;
                }
            }
            if let Some(v) = ws.as_ref().and_then(|w| w.ecu.as_ref()).and_then(|x| x.egr_throttle) {
                sim.egr_throttle = v;
            }
            if sim.diesel && sim.turbo.as_ref().map_or(false, |ts| ts.vgt) {
                let mut v = EgrVanes::IDLE;
                if let Some(held) = ws.as_ref().and_then(|w| w.ecu.as_ref()).and_then(|x| x.egr_vanes.as_ref()) {
                    v.cap = held.cap;
                    // As with the shut valve: a steady run tries again where the one before it gave up.
                    if sim.options.transient.unwrap_or(false) {
                        v.hope = held.hope;
                        v.asked = held.asked;
                        v.boost = held.boost;
                        v.spent = held.spent;
                    }
                }
                sim.egr_vanes = Some(v);
            }
            sim.apply_ecu();
            let (ci, ce) = (sim.cam_in_cmd, sim.cam_ex_cmd);
            sim.cam_in.iter_mut().for_each(|v| *v = ci);
            sim.cam_ex.iter_mut().for_each(|v| *v = ce);
        }
        // Without a warm start and with the throttle part-shut, the intake side starts at the
        // pressure where the throttle passes what the engine draws (see the TypeScript).
        if ws.is_none() && !sim.diesel && sim.throttle_plate() < 1.0 {
            let p_im = sim.initial_intake_pressure();
            // In the TypeScript `fresh` is the inlet's own array, which the ECU's first mixture
            // has just overwritten: the refill takes that mixture, not the configured one.
            let fresh = if injection == Injection::Direct { fresh } else { sim.nodes[sim.inlet_node].fixed.as_ref().unwrap().y };
            for i in 0..nn {
                let (kind, name, cylinder, volume) = {
                    let n = &sim.nodes[i];
                    (n.kind, n.name, n.cylinder, n.volume)
                };
                if !matches!(name, NodeName::Intake | NodeName::IntakeRunner) && kind != NodeKind::Cylinder {
                    continue;
                }
                let v = if kind == NodeKind::Cylinder { sim.geom.volume(-180.0 - sim.offsets[cylinder]) } else { volume };
                sim.fill_node(i, &fresh, p_im, amb.temperature + 20.0, v);
            }
        }
        if sim.turbo.is_some() {
            if ws.as_ref().map_or(true, |w| w.turbo.is_none()) {
                let ts = sim.turbo.as_mut().unwrap();
                let k = 0.4 / 1.4;
                let pr = ts.target_p / amb.pressure;
                let work = (1005.0 * amb.temperature * (m::pow(pr, k) - 1.0)) / ts.comp.efficiency;
                ts.omega = m::max(m::sqrt(work / (ts.comp.slip - ts.comp.backsweep * ts.comp.best_flow)), td::START_TIP_SPEED) / ts.rc;
            }
            sim.apply_boost();
        }
        sim.t_total.copy_from_slice(&sim.t);
        Ok(sim)
    }

    fn initial_intake_pressure(&self) -> f64 {
        let e = &self.config;
        let p0 = e.ambient.pressure;
        let t = e.ambient.temperature + 20.0;
        let draw = (0.9 * self.geom.displaced * e.cylinders.count as f64 * e.operating.rpm) / (120.0 * 287.0 * t);
        let mut lo = 0.02 * p0;
        let mut hi = p0;
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if orifice_mass_flow(self.throttle_a, p0, e.ambient.temperature, 287.0, 1.4, mid) > draw * mid {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }

    fn throttle_plate(&self) -> f64 {
        let pedal = self.config.operating.throttle;
        if self.diesel {
            return 1.0;
        }
        if self.config.turbo_on() { m::min(1.0, pedal / td::PEDAL_SPLIT) } else { pedal }
    }

    fn boost_demand(&self) -> f64 {
        let pedal = self.config.operating.throttle;
        if self.diesel {
            return diesel_boost_demand(pedal);
        }
        m::min(m::max((pedal - td::PEDAL_SPLIT) / (1.0 - td::PEDAL_SPLIT), 0.0), 1.0)
    }

    /// Boost the pedal asks for where the full-pedal target is `full` (see `boostAsked` in simulator.ts).
    fn boost_asked(&self, full: f64) -> f64 {
        let own = self.pedal_boost;
        if !self.diesel || full <= own {
            return full * self.boost_demand();
        }
        let last = diesel_full_pedal(self.config.operating.throttle);
        (full * last + own * (1.0 - last)) * self.boost_demand()
    }

    /// Turbine peak efficiency and blade speed ratio of best efficiency, by vane position.
    fn turbine_map(&self) -> (f64, f64) {
        let ts = self.turbo.as_ref().unwrap();
        if !ts.vgt {
            return (td::TURBINE_PEAK_EFFICIENCY, td::OPTIMUM_BLADE_SPEED_RATIO);
        }
        let x = m::min(m::max(ts.actuator, 0.0), 1.0);
        let d = x - td::VGT_BEST_POSITION;
        (
            td::TURBINE_PEAK_EFFICIENCY * (1.0 - (if d < 0.0 { td::VGT_EFFICIENCY_FALL_CLOSED } else { td::VGT_EFFICIENCY_FALL_OPEN }) * d * d),
            td::VGT_BSR_CLOSED + td::VGT_BSR_SLOPE * m::min(x, td::VGT_BEST_POSITION),
        )
    }

    fn vane_opening(&self) -> f64 {
        let ts = self.turbo.as_ref().unwrap();
        if !ts.vgt {
            return 1.0;
        }
        td::MIN_VANE_OPENING + (1.0 - td::MIN_VANE_OPENING) * m::min(ts.actuator, 1.0)
    }

    fn wastegate_opening(&self) -> f64 {
        let ts = self.turbo.as_ref().unwrap();
        m::min(m::max(if ts.vgt { ts.actuator - 1.0 } else { ts.actuator }, 0.0), 1.0)
    }

    fn apply_boost(&mut self) {
        let amb_p = self.config.ambient.pressure;
        let ta = self.config.ambient.temperature;
        let intercooler = self.config.turbo.as_ref().map_or(false, |t| t.intercooler);
        let k = 0.4 / 1.4;
        // Behind an air restrictor the compressor works from the duct's pressure and temperature.
        let r = self.restrictor_node;
        let behind = r != NONE && self.p[r] > 0.0;
        let p_behind = if behind { self.p[r] } else { amb_p };
        let t1 = if behind { self.t[r] } else { ta };
        let (work, t3, eta, p1) = {
            let ts = self.turbo.as_mut().unwrap();
            ts.p1 = p_behind;
            ts.u = ts.omega * ts.rc;
            let rho1 = ts.p1 / (287.0 * t1);
            let phi = if ts.u > 1.0 { ts.flow / (rho1 * ts.u * m::pow(2.0 * ts.rc, 2.0)) } else { 0.0 };
            let best = ts.comp.best_flow;
            let choke = ts.comp.choke_flow;
            // The work coefficient falls along the speed line (backswept blades), see simulator.ts.
            let work = (ts.comp.slip - ts.comp.backsweep * m::min(phi, choke * (1.0 + COMPRESSOR_CHOKE_FALL))) * ts.u * ts.u;
            ts.work = work;
            ts.t2 = t1 + work / 1005.0;
            // The intercooler cools towards the outside air.
            ts.t3 = if intercooler { ts.t2 - td::INTERCOOLER_EFFECTIVENESS * (ts.t2 - ta) } else { ts.t2 };
            let peak = ts.comp.efficiency;
            // Measured speed lines end at COMPRESSOR_LINE_END; past that, choke (see simulator.ts).
            ts.eta = if phi <= best {
                let x = (best - phi) / best;
                peak * m::max(1.0 - COMPRESSOR_LOW_FLOW_FALL * x * x, 0.05)
            } else if phi <= choke {
                let x = (phi - best) / (choke - best);
                peak - (peak - COMPRESSOR_LINE_END) * x * x
            } else {
                m::max(COMPRESSOR_LINE_END * (1.0 - (phi / choke - 1.0) / COMPRESSOR_CHOKE_FALL), peak * 0.05)
            };
            (work, ts.t3, ts.eta, ts.p1)
        };
        let new_p = p1 * m::pow(1.0 + (eta * work) / (1005.0 * t1), 1.0 / k);
        let fy = self.nodes[self.inlet_node].fixed.as_ref().unwrap().y;
        let new_t = if self.injection == Injection::Port {
            self.cooled_temperature(&fy, t3, self.config.fuel.air_share.unwrap_or(PORT_AIR_SHARE) * fy[I_FUEL] * self.gas.fuel.latent_heat)
        } else {
            t3
        };
        let f = self.nodes[self.inlet_node].fixed.as_mut().unwrap();
        f.p = new_p;
        f.t = new_t;
    }

    fn turbo_step(&mut self, dt: f64) {
        let (y_t, y_c) = (self.y[self.turbine_acc], self.y[self.compressor_acc]);
        let fp = self.nodes[self.inlet_node].fixed.as_ref().unwrap().p;
        let amb_p = self.config.ambient.pressure;
        let cap = self.egr_vanes.map(|v| v.cap);
        {
            let ts = self.turbo.as_mut().unwrap();
            let d_t = y_t - ts.e_t;
            let d_c = y_c - ts.e_c;
            ts.e_t = y_t;
            ts.e_c = y_c;
            if ts.u > 1.0 {
                ts.flow += (d_c / (ts.work * dt) - ts.flow) * m::min(dt / 0.05, 1.0);
            }
            let energy = 0.5 * ts.j * ts.omega * ts.omega + d_t - d_c - ts.kb * ts.omega * ts.omega * dt;
            ts.omega = m::sqrt((2.0 * m::max(energy, 0.0)) / ts.j);
            let top = if ts.vgt { 2.0 } else { 1.0 };
            if ts.target_p <= amb_p + td::OPEN_LOOP_BELOW {
                // No boost (or next to none) asked for: open the turbine bypass at the actuator's speed.
                ts.actuator = m::min(ts.actuator + (top * dt) / td::ACTUATOR_STROKE, top);
                ts.integral = ts.actuator;
            } else {
                let err = (fp - ts.target_p) / ts.target_p;
                ts.integral = m::min(m::max(ts.integral + (err * dt) / td::CONTROL_TIME, 0.0), top);
                ts.actuator = m::min(m::max(ts.integral + td::CONTROL_GAIN * err, 0.0), top);
            }
            // A diesel's EGR loop may hold the vanes more closed than the boost needs: the more closed wins.
            if let Some(cap) = cap {
                if ts.actuator > cap {
                    ts.actuator = cap;
                    ts.integral = m::min(ts.integral, cap);
                }
            }
        }
        self.apply_boost();
    }

    fn cooled_temperature(&self, yy: &Composition, t0: f64, dh: f64) -> f64 {
        let g = &self.gas;
        let target = g.enthalpy(yy, t0, 0) - dh;
        let mut t = t0;
        for _ in 0..20 {
            let f = g.enthalpy(yy, t, 0) - target;
            t -= f / g.heat_capacity_p(yy, t, 0);
            if f.abs() < 1e-6 {
                break;
            }
        }
        t
    }

    fn inject_direct(&mut self, c: usize, o: usize) {
        if self.fuel_cut {
            return;
        }
        let m_fuel = match self.direct_fuel {
            Some(v) => v,
            None => {
                let n_o2 = match self.cyc[c].o2_at_ivc {
                    Some(v) => v,
                    None => {
                        let now = self.node_volume(self.cyl_nodes[c], self.theta);
                        (self.y[o + I_O2] / self.gas.molar_mass[I_O2]) * (self.geom.volume(self.ivc_angle(c)) / m::max(now, 1e-9))
                    }
                };
                ((self.phi * n_o2) / self.gas.stoich_o2()) * self.gas.molar_mass[I_FUEL]
            }
        };
        self.add_liquid_fuel(o, m_fuel);
    }

    fn direct_fuel_for(&self, c: usize, o: usize) -> f64 {
        if self.fuel_cut {
            return 0.0;
        }
        if let Some(v) = self.direct_fuel {
            return v;
        }
        let g = &self.gas;
        let n_o2 = self.cyc[c].o2_at_ivc.unwrap_or(self.y[o + I_O2] / g.molar_mass[I_O2]);
        let smoke = ((self.phi * n_o2) / g.stoich_o2()) * g.molar_mass[I_FUEL];
        m::min(smoke, self.diesel_request / self.cyl_nodes.len() as f64)
    }

    fn add_liquid_fuel(&mut self, o: usize, m_fuel: f64) {
        let mut unit = [0.0; NS];
        unit[I_FUEL] = 1.0;
        let h_liquid = self.gas.enthalpy(&unit, FUEL_TEMPERATURE, 0) - self.gas.fuel.latent_heat;
        self.nodes_at = f64::NAN;
        self.y[o + I_FUEL] += m_fuel;
        self.y[o + NS] += m_fuel * h_liquid;
        self.y[self.inj_acc] += m_fuel;
        self.y[self.inj_acc + 1] += m_fuel * h_liquid;
    }

    pub fn state_snapshot(&self) -> WarmStartOut {
        WarmStartOut {
            layout: self.layout.clone(),
            gas: Nums(self.y[..self.acc_base].to_vec()),
            temperatures: Nums(self.t.clone()),
            turbo: self.turbo.as_ref().map(|ts| WarmTurboOut { omega: Num(ts.omega), actuator: Num(ts.actuator), integral: Num(ts.integral), flow: Num(ts.flow) }),
            ecu: self.ecu.as_ref().map(|x| WarmEcuOut {
                retard: Num(x.knock.retard),
                charge: x.charge.map(Num),
                egr_valve: Some(Num(self.egr_share)),
                egr_throttle: Some(Num(self.egr_throttle)),
                egr_vanes: self.egr_vanes.map(|v| WarmEgrVanesOut { cap: Num(v.cap), hope: Num(v.hope), asked: Num(v.asked), boost: Num(v.boost), spent: v.spent }),
            }),
            wall_t: if self.conductance() != 0.0 { Some(Num(self.wall_t)) } else { None },
        }
    }

    /// Conductance from the walls to the coolant, W/m2 K; 0 with the walls at a fixed temperature.
    fn conductance(&self) -> f64 {
        self.config.heat_transfer.conductance.unwrap_or(0.0)
    }

    /// The wall temperature after a cycle that gave the walls `q` (see the TypeScript twin). Returns the change, K.
    fn update_wall(&mut self, q: f64, settle: bool) -> f64 {
        let u = self.conductance();
        if u == 0.0 {
            return 0.0;
        }
        let seconds = 120.0 / self.config.operating.rpm;
        let flux = q / self.cyl_nodes.len() as f64 / seconds / self.mean_wall_area;
        let change = (wall_data::COOLANT + flux / u - self.wall_t) * if settle { 1.0 } else { 1.0 - m::exp((-seconds * u) / wall_data::CAPACITY) };
        self.wall_t += change;
        change
    }

    /// From here on, cycles as they come (`step`) after `run` has settled the engine: knock
    /// control acts like a real one, from the retard it holds (see the TypeScript twin).
    pub fn begin_transient(&mut self) {
        if let Some(ecu) = self.ecu.as_mut() {
            ecu.knock = KnockControl::new(true, ecu.knock.retard);
        }
    }

    pub fn set_operating(&mut self, rpm: f64, pedal: f64) {
        self.config.operating.rpm = rpm;
        self.config.operating.throttle = pedal;
        self.omega = rpm * 6.0;
        self.mean_piston_speed = (2.0 * self.config.cylinders.stroke * rpm) / 60.0;
        if self.options.step.is_none() {
            self.h = step_for(self.omega, max_step_time(&self.config, PIPE_STABILITY, self.intake_segments, self.exhaust_segments));
        }
        self.throttle_a = 0.85 * throttle_area(self.config.intake.throttle_diameter, self.throttle_plate(), self.geom.displaced * self.config.cylinders.count as f64);
        if self.turbo.is_some() {
            let tp = self.config.ambient.pressure + self.boost_asked(self.config.turbo.as_ref().unwrap().boost);
            self.turbo.as_mut().unwrap().target_p = tp;
        }
        if self.diesel {
            self.update_diesel_request();
        }
    }

    fn update_diesel_request(&mut self) {
        let e = &self.config;
        let amb = &e.ambient;
        let rho_ref = (amb.pressure + self.pedal_boost) / (287.0 * (amb.temperature + 20.0));
        let vd_total = self.geom.displaced * e.cylinders.count as f64;
        let p = e.operating.throttle;
        let wish = m::max(p, dd::IDLE_SHARE) * (1.0 + diesel_full_pedal(p) * (dd::FULL_PEDAL_FUEL - 1.0));
        self.pedal_request = wish * rho_ref * vd_total * self.pedal_fuel_per_air * self.fuel_scale;
        self.diesel_request = if self.fuel_cut { 0.0 } else { self.pedal_request };
    }

    fn set_mixture(&mut self, phi: f64) {
        self.phi = phi;
        let air = self.gas.fresh_charge(0.0);
        self.fuel_per_air = ((phi * air[I_O2]) / self.gas.molar_mass[I_O2] / self.gas.stoich_o2()) * self.gas.molar_mass[I_FUEL];
        if self.injection != Injection::Direct {
            let fresh = self.gas.fresh_charge(if self.fuel_cut { 0.0 } else { phi });
            let new_t = if self.turbo.is_none() {
                let amb_t = self.config.ambient.temperature;
                Some(if self.injection == Injection::Port {
                    self.cooled_temperature(&fresh, amb_t, self.config.fuel.air_share.unwrap_or(PORT_AIR_SHARE) * fresh[I_FUEL] * self.gas.fuel.latent_heat)
                } else {
                    amb_t
                })
            } else {
                None
            };
            let f = self.nodes[self.inlet_node].fixed.as_mut().unwrap();
            f.y = fresh;
            if let Some(t) = new_t {
                f.t = t;
            }
        }
    }

    fn apply_ecu(&mut self) {
        let enabled = self.config.ecu.as_ref().map_or(false, |x| x.enabled);
        if self.ecu.is_none() || !enabled {
            if self.fuel_cut != self.last_fuel_cut {
                let phi = self.phi;
                self.set_mixture(phi);
            }
            self.last_fuel_cut = self.fuel_cut;
            return;
        }
        let amb_p = self.config.ambient.pressure;
        let guess = 0.9 * (if let Some(ts) = &self.turbo { ts.target_p / amb_p } else { 1.0 }) * m::min(1.0, self.throttle_plate() * 3.0);
        let st = self.ecu.as_ref().unwrap();
        let mut cmd = ecu_command(&self.config, self.config.ecu.as_ref().unwrap(), self.diesel, self.config.operating.rpm, self.config.operating.throttle, st.charge.unwrap_or(guess), st.knock.retard);
        if let Some(s) = cmd.spark {
            if self.spark_retard != 0.0 {
                cmd.spark = Some(s - self.spark_retard);
            }
        }
        if let Some(s) = cmd.spark {
            self.config.combustion.spark_advance = s;
        }
        // EGR: a target of none shuts the valve; otherwise the valve stays where the loop has it. With
        // no map there is no loop: what a warm start's loop held is let go.
        match cmd.egr {
            None => {
                self.egr_share = 1.0;
                self.egr_throttle = 0.0;
            }
            Some(s) if s <= 0.0 => {
                self.egr_share = 0.0;
                self.egr_throttle = 0.0;
            }
            Some(_) => {}
        }
        if self.egr_vanes.is_some() && !cmd.egr.map_or(false, |v| v > 0.0) {
            self.egr_vanes = Some(EgrVanes::IDLE);
        }
        if let Some(v) = cmd.cam_intake {
            self.cam_in_cmd = v;
        }
        if let Some(v) = cmd.cam_exhaust {
            self.cam_ex_cmd = v;
        }
        if let Some(soi) = cmd.injection_start {
            let rail = self.config.diesel.as_ref().map_or(DEFAULT_DIESEL_INJECTION.1, |d| d.rail_pressure);
            self.config.diesel = Some(Diesel { injection_start: soi, rail_pressure: rail });
        }
        if let Some(b) = cmd.boost {
            if self.turbo.is_some() {
                self.config.turbo.as_mut().unwrap().boost = b;
                let tp = amb_p + self.boost_asked(b);
                self.turbo.as_mut().unwrap().target_p = tp;
            }
        }
        let phi = cmd.phi;
        self.ecu.as_mut().unwrap().last = Some(cmd);
        self.set_mixture(phi);
        self.last_fuel_cut = self.fuel_cut;
        if self.diesel {
            self.update_diesel_request();
        }
    }

    /// Moves a diesel's EGR intake throttle by x (rate missing); the step halves on each change of direction.
    fn move_egr_throttle(&mut self, x: f64) {
        if !self.diesel {
            return;
        }
        self.egr_throttle_gain = if x * self.egr_throttle_last < 0.0 { m::max(self.egr_throttle_gain / 2.0, EGR_CONTROL_THROTTLE / 32.0) } else { m::min(self.egr_throttle_gain * 1.25, EGR_CONTROL_THROTTLE) };
        self.egr_throttle_last = x;
        self.egr_throttle = m::min(m::max(self.egr_throttle + self.egr_throttle_gain * x, 0.0), EGR_CONTROL_THROTTLE_MAX);
    }

    /// What the ECU measures after a cycle (see observeEcu in simulator.ts): the air, the EGR
    /// rate its loop moves the valve on, and knock.
    fn observe_ecu(&mut self, air: f64, egr_mass: f64, listen_for_knock: bool) {
        if self.ecu.is_none() {
            return;
        }
        if let Some(target) = self.ecu.as_ref().unwrap().last.as_ref().and_then(|c| c.egr) {
            if target > 0.0 {
                let rate = egr_mass / m::max(air + m::max(egr_mass, 0.0), 1e-12);
                // The driver comes first on a diesel: the valve's error is the smaller of the rate missing
                // and the air to spare at the smoke limit (see observeEcu in simulator.ts).
                let spare = if self.diesel { (air * self.fuel_per_air) / m::max(self.diesel_request, 1e-12) - 1.0 } else { f64::INFINITY };
                if let Some(v) = self.egr_vanes {
                    self.egr_by_vanes(v, target, rate, spare);
                } else {
                    self.egr_by_throttle(target, rate, spare);
                }
            }
        }
        let amb = &self.config.ambient;
        let rho_air = amb.pressure / ((R_UNIVERSAL * self.gas.moles(&self.gas.fresh_charge(0.0), 0)) * amb.temperature);
        let charge = air / (rho_air * self.geom.displaced * self.config.cylinders.count as f64);
        self.ecu.as_mut().unwrap().charge = Some(charge);
        if !listen_for_knock || self.diesel || !self.config.ecu.as_ref().map_or(false, |x| x.knock_control) {
            return;
        }
        let knocked = self.knocked_last_cycle();
        self.ecu.as_mut().unwrap().knock.update(knocked);
    }

    /// The EGR loop of every engine but the diesels with variable geometry: the valve, and a diesel's intake throttle.
    fn egr_by_throttle(&mut self, target: f64, rate: f64, spare: f64) {
        let err = m::min(target - rate, spare);
        if self.egr_share > 0.0 && rate <= 0.0 {
            // The boost blows back through the valve: shut, and throttle the intake.
            self.egr_share = 0.0;
            self.throttle_to_open_egr(target, spare);
        } else if self.egr_share > 0.0 || self.exhaust_pushes_egr() {
            if self.egr_throttle > 0.0 && err < 0.0 {
                self.move_egr_throttle(err);
            } else {
                if self.egr_share >= 1.0 && err > 0.0 {
                    self.move_egr_throttle(err);
                }
                self.move_egr_valve(err, rate, EGR_CONTROL_SHARE, 0.0);
            }
        } else {
            self.throttle_to_open_egr(target, spare);
        }
    }

    /// Whether the exhaust sits far enough above the intake to open a shut EGR valve.
    fn exhaust_pushes_egr(&self) -> bool {
        self.mean_sum.2 >= EGR_CONTROL_REOPEN * self.mean_sum.1
    }

    /// Moves the EGR valve to take out `gain` of the error, through its own response.
    fn move_egr_valve(&mut self, err: f64, rate: f64, gain: f64, least: f64) {
        let slope = m::max(if self.egr_share > 0.0 { rate / self.egr_share } else { 0.0 }, EGR_CONTROL_MIN_SLOPE);
        self.egr_share = m::min(m::max(self.egr_share + (gain * err) / slope, least), 1.0);
    }

    /// With the valve shut, throttles the intake until the exhaust can push the gas; where the air
    /// would run out first the throttle lets go (see throttleToOpenEgr in simulator.ts).
    fn throttle_to_open_egr(&mut self, target: f64, spare: f64) {
        let room = ((1.0 + spare) * self.mean_sum.2) / (EGR_CONTROL_REOPEN * self.mean_sum.1) - 1.0;
        let enough = if self.egr_throttle > 0.0 { 0.0 } else { EGR_CONTROL_START * target };
        self.move_egr_throttle(if room > enough { m::min(target, room) } else { -1.0 });
    }

    /// The EGR loop of a diesel with variable geometry, once a cycle (see egrByVanes in simulator.ts).
    fn egr_by_vanes(&mut self, mut v: EgrVanes, target: f64, rate: f64, spare: f64) {
        use egr_vanes as k;
        let ts = self.turbo.as_ref().unwrap();
        let (target_p, actuator) = (ts.target_p, ts.actuator);
        if (target - v.asked).abs() > k::RETRY || (target_p - v.boost).abs() > k::RETRY_BOOST {
            v.hope = 1.0;
            v.spent = 0;
            v.asked = target;
            v.boost = target_p;
        }
        let margin = k::MARGIN * m::min(m::max((target - k::MARGIN_FROM) / k::MARGIN_OVER, 0.0), 1.0) * v.hope;
        // The turbo's boost is the full-pedal map's at this speed (see apply_ecu).
        let ceiling = m::min(target_p + margin, self.config.ambient.pressure + self.config.turbo.as_ref().unwrap().boost);
        let trying = ceiling - target_p > k::WORTHWHILE;
        let boost = self.nodes[self.inlet_node].fixed.as_ref().unwrap().p;
        let extra = self.mean_sum.1 / 720.0 - target_p;
        let room = m::min(m::max((ceiling - boost) / k::BAND, 0.0), 1.0);
        let missing = target - rate;
        let effort = missing / m::max(target, k::LEAST_TARGET);
        let wide = self.egr_share >= k::WIDE;

        let mut opens = if boost > ceiling { m::min((boost - ceiling) * k::OPEN_PER_PA, k::CLOSE) } else { 0.0 };
        let mut throttle = self.egr_throttle;
        if trying && wide && missing > k::SHORT && spare > 0.0 {
            if boost < ceiling {
                v.cap = m::max(m::min(m::min(v.cap, actuator), 1.0) - k::CLOSE * m::min(m::min(effort, spare / k::SPARE), 1.0) * room, 0.0);
            }
            if v.vanes_spent(room) {
                throttle = m::min(throttle + k::THROTTLE * m::min(m::min(effort, m::max(extra / k::BAND, 0.0)), 1.0), EGR_CONTROL_THROTTLE_MAX);
            }
        } else if !trying || self.egr_share < k::AMPLE || spare < 0.0 {
            // The throttle lets go first; with nothing to try for, both at once.
            if !trying || throttle <= 0.0 {
                opens += k::OPEN;
            }
            throttle = m::max(throttle - k::THROTTLE_OPEN, 0.0);
        }
        // The manifold never goes under the boost the pedal asks for.
        if extra < 0.0 {
            throttle = m::max(throttle - k::THROTTLE * m::min(-extra / k::BAND, 1.0), 0.0);
        }
        self.egr_throttle = throttle;
        if opens > 0.0 {
            v.cap = if v.cap > actuator + k::CLEAR { VGT_FULLY_OPEN } else { m::min(v.cap + opens, VGT_FULLY_OPEN) };
        }

        // Everything spent for little: the air, or the valve, the vanes and the extra boost.
        let nothing_left = v.vanes_spent(room) && (spare <= 0.0 || (wide && extra < k::LEVEL));
        v.spent = if trying && nothing_left && rate < k::LITTLE * target { v.spent + 1 } else { 0 };
        if v.spent >= k::PATIENCE {
            v.asked = target;
            v.boost = target_p;
        }
        if v.hope < 1.0 || v.spent >= k::PATIENCE {
            v.hope = m::max(v.hope - k::GIVE_UP, 0.0);
            v.spent = 0;
        }
        self.egr_vanes = Some(v);

        if !trying && self.egr_share > 0.0 && rate <= 0.0 {
            self.egr_share = 0.0; // the boost blows back through the valve
        } else if trying || self.egr_share > 0.0 || self.exhaust_pushes_egr() {
            self.move_egr_valve(m::min(missing, spare), rate, k::VALVE, if trying { k::CRACK } else { 0.0 });
        }
    }

    /// How far the vanes' part of the EGR loop is from rest, as a settling error (see egrVanesError in simulator.ts).
    fn egr_vanes_error(&self, cap_before: f64) -> f64 {
        match &self.egr_vanes {
            Some(v) => {
                let deciding = v.spent > 0 || (v.hope > 0.0 && v.hope < 1.0);
                m::max((v.cap - cap_before).abs(), if deciding { 1.0 } else { 0.0 }) * 0.1
            }
            None => 0.0,
        }
    }

    /// Intake closing and exhaust opening of cylinder c (local deg), its cam phasers included.
    fn ivc_angle(&self, c: usize) -> f64 {
        self.intake_valve.close_angle() - self.cam_in[c]
    }
    fn evo_angle(&self, c: usize) -> f64 {
        self.exhaust_valve.open_angle + self.cam_ex[c]
    }

    fn knocked_last_cycle(&self) -> bool {
        self.cyc.iter().any(|c| {
            let onset = if c.spark.is_some() || c.last.is_none() { c.knock_onset } else { c.last.as_ref().unwrap().knock_onset };
            onset.is_some()
        })
    }

    fn fill_node(&mut self, i: usize, yy: &Composition, p: f64, t: f64, v: f64) {
        let o = self.nodes[i].slot * SLOT;
        let rm = (R_UNIVERSAL * self.gas.moles(yy, 0)) / self.gas.mass(yy, 0);
        let mm = (p * v) / (rm * t);
        for k in 0..NS {
            self.y[o + k] = yy[k] * mm;
        }
        self.y[o + NS] = self.gas.internal_energy(&self.y, t, o);
        self.t[i] = t;
    }

    #[inline]
    fn node_volume(&self, i: usize, theta: f64) -> f64 {
        let n = &self.nodes[i];
        if n.kind == NodeKind::Cylinder { self.geom.volume(theta - self.offsets[n.cylinder]) } else { n.volume }
    }

    /// What the crank angle alone sets, once per angle: two RK4 stages and the end of the step share it.
    fn update_geometry(&mut self, theta: f64) {
        if theta == self.geo_at {
            return;
        }
        self.geo_at = theta;
        for c in 0..self.geo.len() {
            let local = theta - self.offsets[c];
            let (v, dv) = self.geom.volume_and_rate(local);
            let lift_in = self.intake_valve.lift(local + self.cam_in[c]);
            let lift_ex = self.exhaust_valve.lift(local - self.cam_ex[c]);
            let (area_in, area_ex) = (self.intake_valve.area_at_lift(lift_in), self.exhaust_valve.area_at_lift(lift_ex));
            self.geo[c] = CylinderAt { v, dv, lift_in, lift_ex, area_in, area_ex };
        }
    }

    /// Fill the per-node scratch arrays from a state vector (`which`: 0 = y, 1 = yt).
    fn evaluate_nodes(&mut self, which: u8, theta: f64) {
        self.update_geometry(theta);
        // The end of a step left them ready for the next one, unless an event changed the state.
        if which == 0 && (theta - self.nodes_at).abs() < 1e-9 {
            return;
        }
        self.nodes_at = if which == 0 { theta } else { f64::NAN };
        let y: &[f64] = if which == 0 { &self.y } else { &self.yt };
        let g = &self.gas;
        for i in 0..self.nodes.len() {
            let n = &self.nodes[i];
            if n.kind == NodeKind::Reservoir {
                let f = n.fixed.as_ref().unwrap();
                let yy = &f.y;
                self.t[i] = f.t;
                self.p[i] = f.p;
                self.r[i] = (R_UNIVERSAL * g.moles(yy, 0)) / g.mass(yy, 0);
                let cp = g.heat_capacity_p(yy, f.t, 0) / g.mass(yy, 0);
                self.gamma[i] = cp / (cp - self.r[i]);
                self.hm[i] = g.enthalpy(yy, f.t, 0) / g.mass(yy, 0);
                self.mass[i] = 1.0;
                continue;
            }
            let o = n.slot * SLOT;
            let mm = g.mass(y, o);
            if !(mm > 1e-12) {
                self.mass[i] = 1e-12;
                self.p[i] = 1.0;
                self.r[i] = 287.0;
                self.gamma[i] = 1.4;
                self.hm[i] = 0.0;
                continue;
            }
            let st = g.state_from_energy(y, o, y[o + NS], self.t_total[i]);
            let t = st.t;
            let v = if n.kind == NodeKind::Cylinder { self.geo[n.cylinder].v } else { n.volume };
            self.t_total[i] = t;
            self.t[i] = t;
            self.mass[i] = mm;
            self.p[i] = (st.moles * R_UNIVERSAL * t) / v;
            self.r[i] = (st.moles * R_UNIVERSAL) / mm;
            let cp = st.cp / mm;
            self.gamma[i] = cp / (cp - self.r[i]);
            self.hm[i] = st.h / mm;
            if let Some(cell) = &n.pipe {
                // The energy of a pipe segment is internal and kinetic. `t` above took it all for
                // internal: down to the gas's own temperature, and to the total enthalpy it carries.
                let (g1, r1) = (self.gamma[i], self.r[i]);
                let flow = 0.5 * (y[self.inertial_base + cell.links.0] + y[self.inertial_base + cell.links.1]);
                let u = (flow * cell.length) / mm;
                let sonic2 = (g1 * r1 * t) / (1.0 + 0.5 * g1 * (g1 - 1.0));
                let ke = 0.5 * m::min(u * u, sonic2);
                self.t[i] = t - (ke * (g1 - 1.0)) / r1;
                self.p[i] = (st.moles * R_UNIVERSAL * self.t[i]) / v;
                self.hm[i] -= (g1 - 1.0) * ke;
            }
        }
        for i in 0..self.nodes.len() {
            let rt = self.r[i] * self.t[i];
            self.rho[i] = self.p[i] / rt;
            self.sound[i] = m::sqrt(self.gamma[i] * rt);
        }
    }

    /// Flow out of a runner segment through the valve at its end, kg/s, from the flow `link`
    /// towards the valve at its other end. The gas gets there with the segment's total
    /// pressure, from the mean of both flows: a few passes settle the valve's own.
    fn valve_flow(&self, i: usize, link: f64, area: f64, cyl: usize) -> f64 {
        let cell = self.nodes[i].pipe.as_ref().unwrap();
        let (g, r, t, p) = (self.gamma[i], self.r[i], self.t[i], self.p[i]);
        let full = self.rho[i] * cell.area * self.sound[i];
        let mut own = link;
        for _ in 0..VALVE_PASSES {
            let mach = m::min(m::max((0.5 * (link + own)) / full, 0.0), 1.0);
            let s = 1.0 + 0.5 * (g - 1.0) * mach * mach;
            let total = p * m::pow(s, g / (g - 1.0));
            own = if total >= self.p[cyl] {
                orifice_mass_flow(area, total, t * s, r, g, self.p[cyl])
            } else {
                -orifice_mass_flow(area, self.p[cyl], self.t[cyl], self.r[cyl], self.gamma[cyl], total)
            };
        }
        own
    }

    fn phase_of(&self, c: usize, theta: f64) -> Phase {
        let local = theta - self.offsets[c];
        if self.geo[c].lift_in > 0.0 || self.geo[c].lift_ex > 0.0 {
            return Phase::Exchange;
        }
        if self.diesel {
            return if self.cyc[c].diesel.as_ref().map_or(false, |d| d.ignition.is_some()) { Phase::Combustion } else { Phase::Compression };
        }
        match &self.cyc[c].spark {
            Some(s) if wrap_cycle(local) >= s.start => Phase::Combustion,
            _ => Phase::Compression,
        }
    }

    #[inline]
    fn area_at(&self, area: Area) -> f64 {
        match area {
            Area::Fixed(a) => a,
            Area::Throttle => self.throttle_a * m::exp(-self.egr_throttle),
            Area::IntakeValve(c) => self.geo[c].area_in,
            Area::ExhaustValve(c) => self.geo[c].area_ex,
            Area::Turbine => self.vane_opening() * self.turbo.as_ref().unwrap().nozzle_area,
            Area::Wastegate => self.wastegate_opening() * self.turbo.as_ref().unwrap().wastegate_area,
            Area::Egr(a) => a * self.egr_share,
        }
    }

    fn heat_loss(&self, c: usize, phase: Phase, p: f64, t: f64, v: f64) -> f64 {
        let ht = &self.config.heat_transfer;
        if ht.model == HeatTransferModel::Adiabatic {
            return 0.0;
        }
        let c1 = if phase == Phase::Exchange { 6.18 } else { 2.28 };
        let mut w = c1 * self.mean_piston_speed;
        if phase == Phase::Combustion {
            if let Some(ivc) = &self.cyc[c].ivc {
                let motored = ivc.p * m::pow(ivc.v / v, 1.33);
                w += 3.24e-3 * ((self.geom.displaced * ivc.t) / (ivc.p * ivc.v)) * m::max(p - motored, 0.0);
            }
        }
        let h = 3.26 * self.bore_power * m::pow((p / 1000.0) * w, 0.8) * m::pow(t, -0.55);
        ht.multiplier * h * self.geom.wall_area(v) * (t - self.wall_t)
    }

    /// dy/dθ (per degree) of the state `which` (0 = y, 1 = yt), into the buffer `out` (1..4 = k1..k4, 0 = scratch k1).
    fn derivative(&mut self, theta: f64, which: u8, out: u8) {
        let mut dy = std::mem::take(match out {
            1 => &mut self.k1,
            2 => &mut self.k2,
            3 => &mut self.k3,
            5 => &mut self.k5,
            6 => &mut self.k6,
            7 => &mut self.k7,
            _ => &mut self.k4,
        });
        dy.iter_mut().for_each(|v| *v = 0.0);
        self.evaluate_nodes(which, theta);
        let y: &[f64] = if which == 0 { &self.y } else { &self.yt };
        let dtdth = 1.0 / self.omega;
        let g = &self.gas;

        // Runner segments: the flow through the valve at the end of a pipe, then the momentum they carry.
        for i in 0..self.nodes.len() {
            let Some(cell) = self.nodes[i].pipe else { continue };
            let mut left = y[self.inertial_base + cell.links.0];
            let mut right = y[self.inertial_base + cell.links.1];
            let (l, r) = (&self.connections[cell.ends.0], &self.connections[cell.ends.1]);
            if l.inertia.is_none() {
                let area = self.area_at(l.area);
                left = if area > 0.0 { -self.valve_flow(i, -right, area, l.a) } else { 0.0 };
                self.flows[cell.ends.0] = left;
            }
            if r.inertia.is_none() {
                let area = self.area_at(r.area);
                right = if area > 0.0 { self.valve_flow(i, left, area, r.b) } else { 0.0 };
                self.flows[cell.ends.1] = right;
            }
            let full = self.rho[i] * cell.area;
            let u = m::min((0.5 * (left + right)).abs() / full, self.sound[i]);
            self.momentum[i] = full * u * u;
        }

        for j in 0..self.connections.len() {
            let c = &self.connections[j];
            let (a, b) = (c.a, c.b);
            let mut mdot = 0.0;
            if let Some(pi) = &c.inertia {
                let si = self.inertial_base + pi.index;
                let state = y[si];
                let donor = if state >= 0.0 { a } else { b };
                let (rho, sound) = (self.rho[donor], self.sound[donor]);
                let cap = rho * sound * pi.area;
                mdot = if state.abs() > cap { m::sign(state) * cap } else { state };
                let u = mdot / m::max(rho * pi.area, 1e-12);
                let k = match pi.minor {
                    Some((fwd, rev)) => {
                        if u >= 0.0 { fwd } else { rev }
                    }
                    None => 0.0,
                };
                let friction = (PIPE_FRICTION * (pi.dx / pi.diameter) + k) * 0.5 * rho * u * u.abs();
                let mut accel = (pi.area / pi.dx) * (self.p[a] - self.p[b] - friction);
                // Gas at rest in a volume: its pressure is the total one, half the momentum flux
                // above the static one of the pipe's mouth.
                let mouth = 0.5 * (rho * pi.area) * u * u;
                let from = if self.nodes[a].pipe.is_some() { self.momentum[a] } else { mouth };
                let to = if self.nodes[b].pipe.is_some() { self.momentum[b] } else { mouth };
                accel += (from - to) / pi.dx;
                if mdot != state {
                    accel -= ((state - mdot) * sound) / pi.dx;
                }
                dy[si] = accel * dtdth;
            } else if let Some(law) = &c.porous {
                let dp = self.p[a] - self.p[b];
                let donor = if dp >= 0.0 { a } else { b };
                mdot = m::sign(dp) * porous_mass_flow(law, dp.abs(), self.rho[donor], self.t[donor]);
            } else if self.nodes[a].pipe.is_some() || self.nodes[b].pipe.is_some() {
                mdot = self.flows[j];
            } else {
                let area = self.area_at(c.area);
                if area > 0.0 {
                    if let (Some(v), true) = (c.venturi, self.p[a] >= self.p[b]) {
                        // The throat pressure, from what the diffuser recovers on the way to b.
                        let p_throat = m::max((self.p[b] - v * self.p[a]) / (1.0 - v), 0.0);
                        mdot = orifice_mass_flow(area, self.p[a], self.t[a], self.r[a], self.gamma[a], p_throat);
                    } else if self.p[a] >= self.p[b] {
                        mdot = orifice_mass_flow(area, self.p[a], self.t[a], self.r[a], self.gamma[a], self.p[b]);
                    } else {
                        mdot = -orifice_mass_flow(area, self.p[b], self.t[b], self.r[b], self.gamma[b], self.p[a]);
                    }
                }
            }
            self.flows[j] = mdot;
            if mdot == 0.0 {
                continue;
            }
            let up = if mdot > 0.0 { a } else { b };
            let up_node = &self.nodes[up];
            let h_up = self.hm[up];
            let mut w_turbine = 0.0;
            if c.turbine && mdot > 0.0 {
                let g1 = self.gamma[a];
                let cp = (g1 * self.r[a]) / (g1 - 1.0);
                let ratio = m::min(self.p[b] / self.p[a], 1.0);
                let dh_is = cp * self.t[a] * (1.0 - m::pow(ratio, (g1 - 1.0) / g1));
                if dh_is > 0.0 {
                    let ts = self.turbo.as_ref().unwrap();
                    let (peak, best) = self.turbine_map();
                    let bsr = (ts.omega * ts.rt) / m::sqrt(2.0 * dh_is) / best;
                    w_turbine = peak * m::max(bsr * (2.0 - bsr), 0.0) * dh_is;
                    dy[self.turbine_acc] += mdot * w_turbine * dtdth;
                }
            }
            if j == self.inlet_conn && mdot > 0.0 {
                if let Some(ts) = &self.turbo {
                    // The air only: fuel mixed upstream rides along but is not compressed work.
                    let fuel_share = match up_node.fixed.as_ref() {
                        Some(f) => f.y[I_FUEL],
                        None => y[up_node.slot * SLOT + I_FUEL] / self.mass[up],
                    };
                    dy[self.compressor_acc] += mdot * (1.0 - fuel_share) * ts.work * dtdth;
                }
            }
            // What it takes from the side upstream, per degree, reaches the other (less the turbine's work).
            let f = mdot * dtdth;
            let mut moved = [0.0f64; SLOT];
            match up_node.fixed.as_ref() {
                Some(fixed) => {
                    for k in 0..NS {
                        moved[k] = fixed.y[k] * f;
                    }
                }
                None => {
                    let per_mass = f / self.mass[up];
                    let o = up_node.slot * SLOT;
                    let from: &[f64; SLOT] = y[o..o + SLOT].try_into().unwrap();
                    for k in 0..NS {
                        moved[k] = from[k] * per_mass;
                    }
                }
            }
            moved[NS] = h_up * f;
            let acc = self.acc_base + j * CONN_ACC;
            dy[acc] += f;
            dy[acc + 1] += moved[NS];
            dy[acc + 2] += moved[I_FUEL];
            if self.nodes[a].kind != NodeKind::Reservoir {
                let o = self.nodes[a].slot * SLOT;
                let side: &mut [f64; SLOT] = (&mut dy[o..o + SLOT]).try_into().unwrap();
                for k in 0..SLOT {
                    side[k] -= moved[k];
                }
            }
            if self.nodes[b].kind != NodeKind::Reservoir {
                let o = self.nodes[b].slot * SLOT;
                let side: &mut [f64; SLOT] = (&mut dy[o..o + SLOT]).try_into().unwrap();
                for k in 0..SLOT {
                    side[k] += moved[k];
                }
                side[NS] -= w_turbine * f;
            }
            // Behind a restrictor the compressor draws the air it delivers from the duct ahead of it.
            if j == self.inlet_conn && self.restrictor_node != NONE {
                let r = self.restrictor_node;
                let o = self.nodes[r].slot * SLOT;
                for k in 0..NS {
                    dy[o + k] -= (mdot * y[o + k]) / self.mass[r] * dtdth;
                }
                dy[o + NS] -= mdot * self.hm[r] * dtdth;
            }
        }

        for i in 0..self.nodes.len() {
            if let Some((ua, tc)) = self.nodes[i].heat {
                if ua <= 0.0 {
                    continue;
                }
                let q = ua * (self.t[i] - tc);
                dy[self.nodes[i].slot * SLOT + NS] -= q * dtdth;
                dy[self.node_heat_acc] += q * dtdth;
            }
        }

        for i in 0..self.nodes.len() {
            let w = match self.nodes[i].wall {
                Some(w) if w.link >= 0 => w,
                _ => continue,
            };
            let t = self.t[i];
            let mu = viscosity(t);
            let flow = if w.link2 >= 0 { self.flows[w.link as usize].abs() + self.flows[w.link2 as usize].abs() } else { self.flows[w.link as usize].abs() };
            let re = (4.0 * flow) / (m::PI * w.d * mu);
            // Nusselt number by the conductivity of hot air: one power for both where the flow is turbulent (see the TypeScript).
            let nu_k = 0.0263 * (if re > self.laminar_pipe { 0.0199 * m::pow(re * (t / 300.0), 0.8) } else { 3.66 * m::pow(t / 300.0, 0.8) });
            let q = (w.boost * nu_k) / w.d * w.area * (t - w.tw);
            dy[self.nodes[i].slot * SLOT + NS] -= q * dtdth;
            dy[self.exhaust_heat_acc] += q * dtdth;
        }

        // Intake ports: heat from the head to the charge passing through (off the cylinder's wall heat).
        for c in 0..self.intake_port_node.len() {
            if !self.intake_port_heated[c] || self.config.heat_transfer.model == HeatTransferModel::Adiabatic {
                continue;
            }
            let i = self.intake_port_node[c];
            let (count, d) = (self.config.intake_valve.count, self.config.intake_valve.diameter);
            let t = self.t[i];
            let re = (4.0 * self.flows[self.intake_conn[c]].abs()) / count / (m::PI * d * viscosity(t));
            let lift = self.geo[c].lift_in;
            let nu = m::max(0.214 * m::pow(re, 0.68) * (1.0 - (0.765 * lift) / d), 3.66);
            let k = 0.0263 * m::pow(t / 300.0, 0.8);
            let q = ((nu * k) / d) * (count * m::PI * d * INTAKE_PORT_LENGTH) * (t - INTAKE_PORT_WALL_T);
            dy[self.nodes[i].slot * SLOT + NS] -= q * dtdth;
            dy[self.cyl_acc_base + c * CYL_ACC + ACC_Q] += q * dtdth;
        }

        let eff = self.config.combustion.efficiency;
        let (wa, wm) = (self.config.combustion.wiebe_a, self.config.combustion.wiebe_m);
        for c in 0..self.cyl_nodes.len() {
            let i = self.cyl_nodes[c];
            let o = self.nodes[i].slot * SLOT;
            let local = theta - self.offsets[c];
            let (v, dv) = (self.geo[c].v, self.geo[c].dv);
            let phase = self.phase_of(c, theta);
            let q = self.heat_loss(c, phase, self.p[i], self.t[i], v);
            self.q_rate[c] = q;
            dy[o + NS] += -self.p[i] * dv - q * dtdth;
            let ca = self.cyl_acc_base + c * CYL_ACC;
            let w = wrap_cycle(local + 1e-7);
            dy[ca + if w < 180.0 { ACC_W_GROSS } else { ACC_W_PUMP }] += self.p[i] * dv;
            dy[ca + ACC_Q] += q * dtdth;

            let cyc = &self.cyc[c];
            if let Some(dc) = &cyc.diesel {
                if dc.ignition.is_some() && !dc.done && y[o + I_FUEL] > 0.0 {
                    let rate = self.diesel_burn_rate(dc, y, o, wrap_cycle(local));
                    if rate > 0.0 {
                        let nu = &self.lean_reaction;
                        for k in 0..NS {
                            dy[o + k] += nu[k] * g.molar_mass[k] * rate;
                        }
                        dy[ca + ACC_BURN] += rate;
                    }
                }
            }
            if let Some(s) = &cyc.spark {
                if !s.burned_instantly && y[o + I_FUEL] > 0.0 {
                    let rate = s.n_fuel * eff * wiebe_rate(wrap_cycle(local), s.start, s.duration, wa, wm);
                    if rate > 0.0 {
                        for k in 0..NS {
                            dy[o + k] += s.nu[k] * g.molar_mass[k] * rate;
                        }
                        dy[ca + ACC_BURN] += rate;
                    }
                }
            }
        }
        match out {
            1 => self.k1 = dy,
            2 => self.k2 = dy,
            3 => self.k3 = dy,
            5 => self.k5 = dy,
            6 => self.k6 = dy,
            7 => self.k7 = dy,
            _ => self.k4 = dy,
        }
    }

    fn diesel_burn_rate(&self, d: &DieselCycle, y: &[f64], o: usize, lw: f64) -> f64 {
        let g = &self.gas;
        let eff = self.config.combustion.efficiency;
        let (a, mm) = (dd::PREMIXED_WIEBE_A, dd::PREMIXED_WIEBE_M);
        let ign = d.ignition.unwrap();
        let premixed = d.n_premixed * eff;
        let rate_pre = premixed * wiebe_rate(lw, ign, d.premixed_duration, a, mm);
        let premixed_left = premixed * (1.0 - wiebe(lw, ign, d.premixed_duration, a, mm));
        let n_fuel = y[o + I_FUEL] / g.molar_mass[I_FUEL];
        let unburnable = (1.0 - eff) * (d.injected / g.molar_mass[I_FUEL]);
        let avail = m::max(n_fuel - premixed_left - unburnable, 0.0);
        let o2_left = m::max(y[o + I_O2] / g.molar_mass[I_O2] / g.stoich_o2() - premixed_left, 0.0);
        let y_o2 = y[o + I_O2] / g.mass(y, o);
        let rate_mix = (d.mix / self.omega) * m::min(avail, o2_left) * m::min(y_o2 / AIR_O2_MASS_FRACTION, 1.0);
        rate_pre + rate_mix
    }

    fn rk4(&mut self, theta: f64, h: f64) {
        let n = self.y.len();
        self.derivative(theta, 0, 1);
        for i in 0..n {
            self.yt[i] = self.y[i] + 0.5 * h * self.k1[i];
        }
        self.derivative(theta + 0.5 * h, 1, 2);
        for i in 0..n {
            self.yt[i] = self.y[i] + 0.5 * h * self.k2[i];
        }
        self.derivative(theta + 0.5 * h, 1, 3);
        for i in 0..n {
            self.yt[i] = self.y[i] + h * self.k3[i];
        }
        self.derivative(theta + h, 1, 4);
        for i in 0..n {
            self.y[i] += (h / 6.0) * (self.k1[i] + 2.0 * self.k2[i] + 2.0 * self.k3[i] + self.k4[i]);
        }
        for s in 0..self.n_slots {
            for k in 0..NS {
                if self.y[s * SLOT + k] < 0.0 {
                    self.y[s * SLOT + k] = 0.0;
                }
            }
        }
    }

    /// One Dormand-Prince 5(4) trial step: the 5th-order state goes to `ynew`; returns the
    /// error estimate relative to the tolerance (accept when <= 1).
    fn dp45(&mut self, theta: f64, h: f64, rtol: f64) -> f64 {
        const C: [f64; 7] = [0.0, 1.0 / 5.0, 3.0 / 10.0, 4.0 / 5.0, 8.0 / 9.0, 1.0, 1.0];
        const A: [[f64; 6]; 7] = [
            [0.0; 6],
            [1.0 / 5.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            [3.0 / 40.0, 9.0 / 40.0, 0.0, 0.0, 0.0, 0.0],
            [44.0 / 45.0, -56.0 / 15.0, 32.0 / 9.0, 0.0, 0.0, 0.0],
            [19372.0 / 6561.0, -25360.0 / 2187.0, 64448.0 / 6561.0, -212.0 / 729.0, 0.0, 0.0],
            [9017.0 / 3168.0, -355.0 / 33.0, 46732.0 / 5247.0, 49.0 / 176.0, -5103.0 / 18656.0, 0.0],
            [35.0 / 384.0, 0.0, 500.0 / 1113.0, 125.0 / 192.0, -2187.0 / 6784.0, 11.0 / 84.0],
        ];
        const E: [f64; 7] = [71.0 / 57600.0, 0.0, -71.0 / 16695.0, 71.0 / 1920.0, -17253.0 / 339200.0, 22.0 / 525.0, -1.0 / 40.0];
        let n = self.y.len();
        self.derivative(theta, 0, 1);
        for stage in 1..7 {
            let a = &A[stage];
            {
                let ks: [&Vec<f64>; 6] = [&self.k1, &self.k2, &self.k3, &self.k4, &self.k5, &self.k6];
                let target = if stage == 6 { &mut self.ynew } else { &mut self.yt };
                for i in 0..n {
                    let mut acc = 0.0;
                    for (j, k) in ks.iter().enumerate().take(stage) {
                        if a[j] != 0.0 {
                            acc += a[j] * k[i];
                        }
                    }
                    target[i] = self.y[i] + h * acc;
                }
            }
            if stage == 6 {
                self.yt.copy_from_slice(&self.ynew);
            }
            self.derivative(theta + C[stage] * h, 1, [0, 2, 3, 4, 5, 6, 7][stage]);
        }
        // Error scales: species against the volume's total mass, energy against its thermal
        // energy, pipe flows against a mean cylinder flow.
        let mut err: f64 = 0.0;
        for s in 0..self.n_slots {
            let o = s * SLOT;
            let mut mass = 0.0;
            for k in 0..NS {
                mass += self.y[o + k];
            }
            let ms = rtol * mass + 1e-15;
            let es = rtol * mass * 1000.0 * self.t[self.slot_node[s]] + 1e-12;
            for k in 0..=NS {
                let e = h * (E[0] * self.k1[o + k] + E[2] * self.k3[o + k] + E[3] * self.k4[o + k] + E[4] * self.k5[o + k] + E[5] * self.k6[o + k] + E[6] * self.k7[o + k]);
                err = err.max(e.abs() / if k < NS { ms } else { es });
            }
        }
        for i in self.inertial_base..self.acc_base {
            let e = h * (E[0] * self.k1[i] + E[2] * self.k3[i] + E[3] * self.k4[i] + E[4] * self.k5[i] + E[5] * self.k6[i] + E[6] * self.k7[i]);
            err = err.max(e.abs() / (rtol * (self.y[i].abs() + self.flow_ref)));
        }
        if !err.is_finite() {
            return f64::INFINITY;
        }
        err
    }

    /// Angles (absolute, in (from, from + 720]) where something switches on or off: valve
    /// openings and closings, spark, injection. The adaptive step lands on each of them.
    fn event_angles(&self, from: f64) -> Vec<f64> {
        let mut local = vec![CAM_LATCH_ANGLE];
        if self.diesel {
            local.push(-self.config.diesel.as_ref().map_or(DEFAULT_DIESEL_INJECTION.0, |d| d.injection_start));
        } else {
            local.push(if self.config.combustion.model == CombustionModel::Instant { 0.0 } else { -self.config.combustion.spark_advance });
            if self.injection == Injection::Direct {
                local.push(DIRECT_INJECTION_ANGLE);
            }
        }
        let mut out = Vec::new();
        for (c, &off) in self.offsets.iter().enumerate() {
            let (ci, ce) = (self.cam_in[c], self.cam_ex[c]);
            let valves = [self.intake_valve.open_angle - ci, self.intake_valve.close_angle() - ci, self.exhaust_valve.open_angle + ce, self.exhaust_valve.close_angle() + ce];
            for &l in valves.iter().chain(local.iter()) {
                let t = l + off;
                let k = ((from - t) / 720.0).floor() + 1.0;
                let mut a = t + 720.0 * k;
                while a <= from + 1e-9 {
                    a += 720.0;
                }
                out.push(a);
            }
        }
        out.sort_by(|a, b| a.partial_cmp(b).unwrap());
        out
    }

    fn run_cycle_adaptive(&mut self, record: bool, rtol: f64) -> Option<CycleTrace> {
        let mut trace = if record { Some(CycleTrace::default()) } else { None };
        let start = self.theta;
        let end = start + 720.0;
        let events = self.event_angles(start);
        let mut next_event = 0;
        let max_step = self.options.max_step.unwrap_or(3.0);
        let min_step = 1e-3;
        self.flow_ref = 1.2 * self.geom.displaced * self.config.operating.rpm / 120.0;
        self.cycle_steps = 0;
        self.cycle_rejects = 0;
        let mut next_sample = start;
        let mut h = m::min(m::max(self.h_adapt, min_step), max_step);
        let mut a = start;
        while a < end - 1e-9 {
            if let Some(tr) = trace.as_mut() {
                if (a - next_sample).abs() < 1e-9 {
                    self.sample(tr, a);
                    next_sample += 1.0;
                }
            }
            while next_event < events.len() && events[next_event] <= a + 1e-9 {
                next_event += 1;
            }
            let mut limit = end;
            if next_event < events.len() {
                limit = m::min(limit, events[next_event]);
            }
            if record {
                limit = m::min(limit, next_sample);
            }
            let mut landed = false;
            let mut step = h;
            if a + step >= limit - 1e-9 {
                step = limit - a;
                landed = true;
            }
            let err = self.dp45(a, step, rtol);
            if err > 1.0 && step > min_step {
                self.cycle_rejects += 1;
                h = m::max(step * m::max(0.9 * err.powf(-0.2), 0.2), min_step);
                continue;
            }
            self.cycle_steps += 1;
            let grow = if err > 0.0 { m::min(0.9 * err.powf(-0.2), 5.0) } else { 5.0 };
            // A step cut short to land on an event says nothing about the next one.
            if !landed || grow < 1.0 {
                h = m::min(m::max(step * grow, min_step), max_step);
            }
            std::mem::swap(&mut self.y, &mut self.ynew);
            for s in 0..self.n_slots {
                for k in 0..NS {
                    if self.y[s * SLOT + k] < 0.0 {
                        self.y[s * SLOT + k] = 0.0;
                    }
                }
            }
            let b = if landed { limit } else { a + step };
            self.after_step(a, b);
            a = b;
        }
        self.h_adapt = h;
        trace
    }

    /// Everything that follows an accepted step from a to b: turbo shaft, events, means.
    fn after_step(&mut self, a: f64, b: f64) {
        let h = b - a;
        if self.turbo.is_some() {
            let dt = h / (6.0 * self.config.operating.rpm);
            self.turbo_step(dt);
        }
        self.evaluate_nodes(0, b);
        for c in 0..self.cyl_nodes.len() {
            self.handle_events(c, a, b);
        }
        self.mean_sum.0 += self.t[self.exhaust_node] * h;
        self.mean_sum.1 += self.p[self.intake_node] * h;
        self.mean_sum.2 += self.p[self.exhaust_node] * h;
        self.mean_sum.3 += self.t[self.intake_node] * h;
        for k in 0..self.cyl_nodes.len() {
            let n = self.cyl_nodes[k];
            if self.t[n] > self.gas_peak {
                self.gas_peak = self.t[n];
            }
        }
        if let Some(j) = self.porous_catalyst {
            let cn = &self.connections[j];
            self.dp_sum.0 += (self.p[cn.a] - self.p[cn.b]) * h;
        }
        if let Some(j) = self.porous_filter {
            let cn = &self.connections[j];
            self.dp_sum.1 += (self.p[cn.a] - self.p[cn.b]) * h;
        }
        self.theta = b;
    }

    fn handle_events(&mut self, c: usize, a: f64, b: f64) {
        let off = self.offsets[c];
        let la = a - off;
        let lb = b - off;
        let i = self.cyl_nodes[c];
        let o = self.nodes[i].slot * SLOT;

        if self.injection == Injection::Direct && !self.diesel && crossed(la, lb, DIRECT_INJECTION_ANGLE) {
            self.inject_direct(c, o);
        }
        // Cam phasers: each cylinder takes the ECU's cam positions mid-expansion, both valves shut.
        if crossed(la, lb, CAM_LATCH_ANGLE) {
            self.cam_in[c] = self.cam_in_cmd;
            self.cam_ex[c] = self.cam_ex_cmd;
            self.geo_at = f64::NAN;
        }
        if crossed(la, lb, self.evo_angle(c)) {
            let y_co2 = self.y[o + I_CO2] / self.mass[i];
            let before = match &self.cyc[c].ivc { Some(v) => v.masses[I_CO2] / v.mass, None => 0.0 };
            // Only a charge that burned sets the reference (a misfire or fuel cut keeps the last one).
            // The reference is the CO2 of the charge burned out: all its carbon (CO, unburned fuel)
            // as CO2, since a late spark may leave the burn unfinished when the exhaust opens.
            if y_co2 > 1.05 * before + 1e-4 {
                let mm = &self.gas.molar_mass;
                let carbon = (self.y[o + I_FUEL] * self.gas.fuel.c) / mm[I_FUEL] + self.y[o + I_CO2] / mm[I_CO2] + self.y[o + I_CO] / mm[I_CO];
                self.cyc[c].burned_co2 = Some((carbon * mm[I_CO2]) / self.mass[i]);
            }
        }
        if crossed(la, lb, self.ivc_angle(c)) {
            let v = self.geom.volume(lb);
            let mut masses = [0.0; NS];
            masses.copy_from_slice(&self.y[o..o + NS]);
            let exh = self.nodes[self.exhaust_node].slot * SLOT;
            // Residual against the cylinder's own burned gas; the plenum's until it has burned once.
            let y_co2_exh = match self.cyc[c].burned_co2 { Some(v) => v, None => self.y[exh + I_CO2] / self.mass[self.exhaust_node] };
            // The cylinder's burned gas counted like the reference: its carbon as CO2.
            let mm_r = &self.gas.molar_mass;
            let y_co2_cyl = (masses[I_CO2] + (masses[I_CO] * mm_r[I_CO2]) / mm_r[I_CO]) / self.mass[i];
            let ivc = Ivc {
                p: self.p[i],
                t: self.t[i],
                v,
                mass: self.mass[i],
                masses,
                u: self.y[o + NS],
                residual: if y_co2_exh > 0.0 { m::min(y_co2_cyl / y_co2_exh, 1.0) } else { 0.0 },
            };
            let o2 = masses[I_O2] / self.gas.molar_mass[I_O2];
            let cyc = &mut self.cyc[c];
            cyc.o2_at_ivc = Some(o2);
            cyc.ivc = Some(ivc);
            cyc.last = Some(Last { spark: cyc.spark.clone(), knock_integral: cyc.knock_integral, knock_onset: cyc.knock_onset, knock_end_gas: cyc.knock_end_gas });
            cyc.knock_integral = 0.0;
            cyc.knock_onset = None;
            cyc.knock_end_gas = None;
            cyc.spark = None;
            if let Some(d) = &cyc.diesel {
                cyc.diesel_burned_prev = Some(d.burned);
            }
            cyc.diesel = None;
        }
        if self.diesel {
            self.diesel_events(c, a, b, o, i);
            let p = self.p[i];
            let cyc = &mut self.cyc[c];
            if p > cyc.p_max {
                cyc.p_max = p;
                cyc.p_max_angle = wrap_cycle(lb);
            }
            return;
        }
        let model = self.config.combustion.model;
        let spark_angle = if model == CombustionModel::Instant { 0.0 } else { -self.config.combustion.spark_advance };
        // A spark moved earlier between cycles can land behind a cylinder already past it: it fires at once, late.
        let late_by = wrap_cycle(la) - spark_angle;
        let late = late_by > 1e-9 && late_by < LATE_SPARK_WINDOW;
        if self.cyc[c].ivc.is_some() && self.cyc[c].spark.is_none() && !self.fuel_cut && (crossed(la, lb, spark_angle) || late) {
            let fire_at = if late { wrap_cycle(la) } else { spark_angle };
            let g = &self.gas;
            let n_fuel = self.y[o + I_FUEL] / g.molar_mass[I_FUEL];
            let n_o2 = self.y[o + I_O2] / g.molar_mass[I_O2];
            let eff = self.config.combustion.efficiency;
            let burnable = n_fuel * eff;
            let nu = g.reaction_per_mole_fuel(if burnable > 0.0 { n_o2 / burnable } else { f64::INFINITY });
            let phi = if n_o2 > 0.0 { (n_fuel * g.stoich_o2()) / n_o2 } else { 1.0 };
            let residual = self.cyc[c].ivc.as_ref().unwrap().residual;
            let duration = burn_duration(self.config.combustion.burn_duration, &g.fuel, self.config.operating.rpm, phi, self.t[i], self.p[i], residual);
            let mut nb = [0.0; NS];
            for k in 0..NS {
                nb[k] = m::max(self.y[o + k] / g.molar_mass[k] + nu[k] * burnable, 0.0);
            }
            let x = mole_fractions(&nb);
            let mut n = 0.0;
            for k in 0..NS {
                n += nb[k];
            }
            let spark0 = (self.p[i], self.t[i]);
            let emis = Emis { x, n, fuel_left: nb[I_FUEL], n_no: 0.0, x_co: None, tb_max: 0.0, x_co_at_max: x[I_CO] };
            let spark = if model == CombustionModel::Instant {
                self.nodes_at = f64::NAN;
                for k in 0..NS {
                    self.y[o + k] = m::max(self.y[o + k] + nu[k] * self.gas.molar_mass[k] * burnable, 0.0);
                }
                self.y[self.cyl_acc_base + c * CYL_ACC + ACC_BURN] += burnable;
                Spark { start: 0.0, duration: 1e-6, n_fuel, nu, burned_instantly: true }
            } else {
                Spark { start: fire_at, duration, n_fuel, nu, burned_instantly: false }
            };
            let cyc = &mut self.cyc[c];
            cyc.spark0 = Some(spark0);
            cyc.emis = Some(emis);
            cyc.spark = Some(spark);
        }
        if self.cyc[c].ivc.is_some() && self.cyc[c].knock_onset.is_none() && model == CombustionModel::Wiebe {
            let lw = wrap_cycle(lb);
            if lw > -180.0 && lw < 180.0 {
                let (wa, wm) = (self.config.combustion.wiebe_a, self.config.combustion.wiebe_m);
                let p = self.p[i];
                let t_mean = self.t[i];
                let octane = self.config.fuel.octane;
                let mult = self.config.knock.as_ref().map_or(1.0, |k| k.delay_multiplier);
                let omega = self.omega;
                let cyc = &mut self.cyc[c];
                let xb = match &cyc.spark {
                    Some(s) => wiebe(lw, s.start, s.duration, wa, wm),
                    None => 0.0,
                };
                if xb < 0.95 {
                    let tu = match (&cyc.spark, cyc.spark0) {
                        (Some(_), Some((p0, t0))) => t0 * m::pow(p / p0, 0.25),
                        _ => t_mean,
                    };
                    let tau = autoignition_delay(octane, p, tu) * mult;
                    cyc.knock_integral += (b - a) / omega / tau;
                    if cyc.knock_integral >= 1.0 && cyc.spark.is_some() {
                        cyc.knock_onset = Some(lw);
                        cyc.knock_end_gas = Some(1.0 - xb);
                    }
                }
            }
        }
        if self.cyc[c].emis.is_some() && self.cyc[c].spark.is_some() {
            self.track_pollutants(c, i, a, b, lb);
        }
        let p = self.p[i];
        let cyc = &mut self.cyc[c];
        if p > cyc.p_max {
            cyc.p_max = p;
            cyc.p_max_angle = wrap_cycle(lb);
        }
    }

    fn diesel_events(&mut self, c: usize, a: f64, b: f64, o: usize, i: usize) {
        let off = self.offsets[c];
        let la = a - off;
        let lb = b - off;
        let (inj_start, rail_max) = self.config.diesel.as_ref().map_or(DEFAULT_DIESEL_INJECTION, |d| (d.injection_start, d.rail_pressure));
        // A start moved earlier between cycles can land behind a cylinder that has not injected yet: it injects at once, late.
        // The new start may also be right where the cylinder is (`crossed` leaves that to the step that ended there).
        let start = -inj_start;
        let late_by = wrap_cycle(la) - start;
        let late = late_by > -1e-9 && late_by < LATE_INJECTION_WINDOW;
        if self.cyc[c].ivc.is_some() && self.cyc[c].diesel.is_none() && (crossed(la, lb, start) || late) {
            let soi = if late { wrap_cycle(la) } else { start };
            let m_fuel = self.direct_fuel_for(c, o);
            let rho_f = self.gas.fuel.liquid_density.unwrap_or(830.0);
            let rail = rail_pressure_at(rail_max, self.config.operating.rpm, m_fuel / self.geom.displaced);
            let dp = m::max(rail - self.p[i], 1e5);
            let velocity = m::sqrt((2.0 * dp) / rho_f);
            let rate = dd::NOZZLE_CD * dd::NOZZLE_AREA_PER_VOLUME * self.geom.displaced * rho_f * velocity;
            self.cyc[c].diesel = Some(DieselCycle {
                soi,
                eoi: soi + (m_fuel / rate) * self.omega,
                rail,
                rate,
                velocity,
                m_fuel,
                injected: 0.0,
                delay_integral: 0.0,
                ignition: None,
                n_premixed: 0.0,
                premixed_duration: dd::PREMIXED_DURATION * self.omega,
                energy: 0.0,
                mix: 0.0,
                ignition_state: None,
                flame: None,
                burned: 0.0,
                acc_last: self.y[self.cyl_acc_base + c * CYL_ACC + ACC_BURN],
                hot: 0.0,
                hot_no: 0.0,
                frozen_no: 0.0,
                soot: 0.0,
                max_rise: 0.0,
                p_last: self.p[i],
                profile: if c == 0 { Some((Vec::new(), Vec::new())) } else { None },
                done: false,
            });
        }
        let mut d = match self.cyc[c].diesel.take() {
            Some(d) if !d.done => d,
            other => {
                self.cyc[c].diesel = other;
                return;
            }
        };
        self.diesel_step(c, &mut d, a, b, la, lb, o, i);
        self.cyc[c].diesel = Some(d);
    }

    #[allow(clippy::too_many_arguments)]
    fn diesel_step(&mut self, c: usize, d: &mut DieselCycle, a: f64, b: f64, la: f64, lb: f64, o: usize, i: usize) {
        let lw = wrap_cycle(lb);
        let lw_a = lw - (b - a);
        let dt = (b - a) / self.omega;
        let from = m::max(lw_a, d.soi);
        let to = m::min(lw, d.eoi);
        let mut m_step = 0.0;
        if to > from {
            m_step = m::min(d.rate * ((to - from) / self.omega), d.m_fuel - d.injected);
            if m_step > 0.0 {
                self.add_liquid_fuel(o, m_step);
                d.injected += m_step;
            }
        }
        let v = self.node_volume(i, b);
        let size = m::cbrt(v);
        let mix_mass = d.injected * (1.0 + dd::SPRAY_LAMBDA * self.gas.stoich_afr());
        let k = if mix_mass > 0.0 { d.energy / mix_mass } else { 0.0 };
        let swirl = dd::SWIRL_RATIO * 2.0 * m::PI * (self.config.operating.rpm / 60.0) * (self.geom.bore / 4.0);
        let turnover = m::sqrt(k + swirl * swirl) / size;
        d.energy = m::max(d.energy + dd::TURBULENCE_SHARE * 0.5 * m_step * m::pow(d.velocity, 2.0) - dd::DISSIPATION * turnover * d.energy * dt, 0.0);
        d.mix = dd::MIXING * turnover;
        let p = self.p[i];
        let t = self.t[i];
        if d.ignition.is_none() {
            d.p_last = p;
            if d.injected > 0.0 {
                let cetane = self.config.fuel.cetane.or(self.gas.fuel.default_cetane).unwrap_or(50.0);
                d.delay_integral += (b - a) / ignition_delay_degrees(cetane, p, t, self.mean_piston_speed);
                if d.delay_integral >= 1.0 {
                    d.ignition = Some(lw);
                    // Watson's phi: this cycle's fuel on the trapped oxygen (see the TypeScript).
                    let tau_ms = ((lw - d.soi) / self.omega) * 1000.0;
                    let n_o2 = self.y[o + I_O2] / self.gas.molar_mass[I_O2];
                    let phi_cycle = if n_o2 > 0.0 { ((d.m_fuel / self.gas.molar_mass[I_FUEL]) * self.gas.stoich_o2()) / n_o2 } else { 1.0 };
                    let beta = 1.0 - (0.926 * m::pow(m::max(phi_cycle, 0.05), 0.37)) / m::pow(m::max(tau_ms, 0.05), 0.26);
                    d.n_premixed = (m::min(m::max(beta, 0.0), 1.0) * d.injected) / self.gas.molar_mass[I_FUEL];
                    d.ignition_state = Some((p, t));
                    d.flame = Some(self.stoichiometric_flame(c));
                }
            }
            if d.ignition.is_none() && lw > 90.0 {
                self.close_diesel(c, d, o);
            }
            return;
        }
        let ca = self.cyl_acc_base + c * CYL_ACC + ACC_BURN;
        let acc = self.y[ca];
        if acc < d.acc_last {
            d.acc_last = 0.0;
        }
        let dn = acc - d.acc_last;
        d.acc_last = acc;
        d.burned += dn;
        if let Some((angle, burned)) = &mut d.profile {
            angle.push(lw);
            burned.push(d.burned);
        }
        d.max_rise = m::max(d.max_rise, (p - d.p_last) / (b - a));
        d.p_last = p;
        let (p0, t0) = d.ignition_state.unwrap();
        let tu = m::min(t0 * m::pow(p / p0, 0.26), t);
        let mut flame = d.flame.take().unwrap();
        let tf = self.flame_temperature(&mut flame, tu, p);
        self.flame_peak = m::max(self.flame_peak, tf);
        let keep = m::exp((-dt * d.mix) / dd::FLAME_MIXING);
        d.frozen_no += d.hot_no * (1.0 - keep);
        d.hot_no *= keep;
        d.hot = d.hot * keep + dn * sum(&flame.products);
        if d.hot > 0.0 {
            let diss = co2_dissociation(&flame.x, tf, p);
            let v_hot = (d.hot * R_UNIVERSAL * tf) / p;
            let rate = zeldovich_rate(tf, p, flame.x[I_O2] + diss, flame.x[I_N2], d.hot_no / d.hot);
            d.hot_no = m::max(d.hot_no + rate * v_hot * dt, 0.0);
        }
        d.flame = Some(flame);
        let g = &self.gas;
        let bar = p / 1e5;
        let x_o2 = (self.y[o + I_O2] / g.molar_mass[I_O2]) / m::max(g.moles(&self.y, o), 1e-12);
        let fuel_vapour = self.y[o + I_FUEL];
        let form = dd::SOOT_FORMATION * fuel_vapour * m::sqrt(bar) * m::exp(-dd::SOOT_FORMATION_ENERGY / (R_UNIVERSAL * tf));
        let oxid = dd::SOOT_OXIDATION * d.soot * x_o2 * m::pow(bar, 1.8) * m::exp(-dd::SOOT_OXIDATION_ENERGY / (R_UNIVERSAL * t));
        d.soot = m::max(d.soot + (form - oxid) * dt, 0.0);
        if crossed(la, lb, self.evo_angle(c)) {
            self.close_diesel(c, d, o);
        }
    }

    fn close_diesel(&mut self, c: usize, d: &mut DieselCycle, o: usize) {
        d.done = true;
        let g = &self.gas;
        self.emis_sum.no += d.frozen_no + d.hot_no;
        self.emis_sum.fuel_left += self.y[o + I_FUEL] / g.molar_mass[I_FUEL];
        self.emis_sum.gas += g.moles(&self.y, o);
        self.emis_sum.soot += d.soot;
        if c == 0 {
            self.diesel_last = Some(d.clone());
        }
    }

    fn stoichiometric_flame(&self, c: usize) -> Flame {
        let g = &self.gas;
        let mut charge = [0.0; NS];
        let mm = &self.cyc[c].ivc.as_ref().unwrap().masses;
        for k in 0..NS {
            charge[k] = if k == I_FUEL { 0.0 } else { mm[k] / g.molar_mass[k] };
        }
        let per_fuel = g.stoich_o2() / m::max(charge[I_O2], 1e-12);
        let mut reactants = [0.0; NS];
        for k in 0..NS {
            reactants[k] = charge[k] * per_fuel;
        }
        reactants[I_FUEL] = 1.0;
        let nu = &self.lean_reaction;
        let mut products = [0.0; NS];
        for k in 0..NS {
            products[k] = m::max(reactants[k] + nu[k], 0.0);
        }
        Flame { reactants, products, x: mole_fractions(&products), tad: 0.0 }
    }

    fn flame_temperature(&self, f: &mut Flame, tu: f64, p: f64) -> f64 {
        let g = &self.gas;
        let h_r = |n: &Composition, t: f64| {
            let mut h = 0.0;
            for k in 0..NS {
                if n[k] > 0.0 {
                    h += n[k] * g.species[k].h_r(t);
                }
            }
            h
        };
        let cp_r = |n: &Composition, t: f64| {
            let mut c = 0.0;
            for k in 0..NS {
                if n[k] > 0.0 {
                    c += n[k] * g.species[k].cp_r(t);
                }
            }
            c
        };
        let target = h_r(&f.reactants, tu);
        let mut t = if f.tad > 0.0 { f.tad } else { 2600.0 };
        for _ in 0..30 {
            let dt = (h_r(&f.products, t) - target) / cp_r(&f.products, t);
            t -= dt;
            if dt.abs() < 0.05 {
                break;
            }
        }
        f.tad = t;
        dissociated_temperature(&f.x, t, p)
    }

    fn track_pollutants(&mut self, c: usize, i: usize, a: f64, b: f64, lb: f64) {
        let lw = wrap_cycle(lb);
        let evo = wrap_cycle(self.evo_angle(c));
        if crossed(a - self.offsets[c], lb, self.evo_angle(c)) {
            let em = self.cyc[c].emis.take().unwrap();
            self.emis_sum.no += em.n_no;
            self.emis_sum.co += em.x_co.unwrap_or(em.x_co_at_max) * em.n;
            self.emis_sum.gas += em.n;
            self.emis_sum.fuel_left += em.fuel_left;
            return;
        }
        let s = self.cyc[c].spark.as_ref().unwrap();
        if lw <= s.start || lw >= evo {
            return;
        }
        let (wa, wm) = (self.config.combustion.wiebe_a, self.config.combustion.wiebe_m);
        let xb = if s.burned_instantly { 1.0 } else { wiebe(lw, s.start, s.duration, wa, wm) };
        if xb < 0.1 {
            return;
        }
        let p = self.p[i];
        let tm = self.t[i];
        let v = self.node_volume(i, b);
        let omega = self.omega;
        let cyc = &mut self.cyc[c];
        let tu = match cyc.spark0 {
            Some((p0, t0)) => m::min(t0 * m::pow(p / p0, 0.25), tm),
            None => tm,
        };
        let em = cyc.emis.as_mut().unwrap();
        let tb = dissociated_temperature(&em.x, m::min(m::max((tm - (1.0 - xb) * tu) / xb, tm), 3400.0), p);
        let d = co2_dissociation(&em.x, tb, p);
        if tb > self.burned_peak {
            self.burned_peak = tb;
        }
        if tb > em.tb_max {
            em.tb_max = tb;
            em.x_co_at_max = em.x[I_CO] + 2.0 * co2_dissociation(&em.x, m::min(tb, FREEZE_T), p);
        }
        if em.x_co.is_none() && em.tb_max >= FREEZE_T && tb < FREEZE_T {
            em.x_co = Some(em.x[I_CO] + 2.0 * co2_dissociation(&em.x, FREEZE_T, p));
        }
        let vb = v * xb * (tb / tm);
        let nb = xb * em.n;
        let rate = zeldovich_rate(tb, p, em.x[I_O2] + d, em.x[I_N2], em.n_no / m::max(nb, 1e-12));
        em.n_no = m::max(em.n_no + (rate * vb * (b - a)) / omega, 0.0);
    }

    /// Integrate one full 720-degree cycle from the current angle; returns the trace if asked.
    fn run_cycle(&mut self, record: bool) -> Option<CycleTrace> {
        // The mixture, the boost or the cams may have changed since the last cycle.
        self.nodes_at = f64::NAN;
        self.geo_at = f64::NAN;
        let acc_base = self.acc_base;
        self.y[acc_base..].iter_mut().for_each(|v| *v = 0.0);
        self.stored0 = self.stored_totals();
        for c in self.cyc.iter_mut() {
            c.p_max = 0.0;
            c.p_max_angle = 0.0;
        }
        self.dp_sum = (0.0, 0.0);
        if let Some(ts) = self.turbo.as_mut() {
            ts.e_t = 0.0;
            ts.e_c = 0.0;
        }
        let dt = self.h / (6.0 * self.config.operating.rpm);
        self.mean_sum = (0.0, 0.0, 0.0, 0.0);
        self.gas_peak = 0.0;
        self.burned_peak = 0.0;
        self.emis_sum = EmisSum::default();
        self.flame_peak = 0.0;
        if let Some(rtol) = self.options.adaptive {
            return self.run_cycle_adaptive(record, rtol);
        }
        let mut trace = if record { Some(CycleTrace::default()) } else { None };
        let h = self.h;
        let steps = m::round(720.0 / h) as usize;
        let every = m::max(1.0, m::round(1.0 / h)) as usize;
        let start = self.theta;
        for s in 0..steps {
            let a = start + s as f64 * h;
            if let Some(tr) = trace.as_mut() {
                if s % every == 0 {
                    self.sample(tr, a);
                }
            }
            self.rk4(a, h);
            if self.turbo.is_some() {
                self.turbo_step(dt);
            }
            let b = a + h;
            self.evaluate_nodes(0, b);
            for c in 0..self.cyl_nodes.len() {
                self.handle_events(c, a, b);
            }
            self.mean_sum.0 += self.t[self.exhaust_node] * h;
            self.mean_sum.1 += self.p[self.intake_node] * h;
            self.mean_sum.2 += self.p[self.exhaust_node] * h;
            self.mean_sum.3 += self.t[self.intake_node] * h;
            for k in 0..self.cyl_nodes.len() {
                let n = self.cyl_nodes[k];
                if self.t[n] > self.gas_peak {
                    self.gas_peak = self.t[n];
                }
            }
            if let Some(j) = self.porous_catalyst {
                let cn = &self.connections[j];
                self.dp_sum.0 += (self.p[cn.a] - self.p[cn.b]) * h;
            }
            if let Some(j) = self.porous_filter {
                let cn = &self.connections[j];
                self.dp_sum.1 += (self.p[cn.a] - self.p[cn.b]) * h;
            }
            self.theta = b;
        }
        trace
    }

    fn sample(&mut self, tr: &mut CycleTrace, theta: f64) {
        self.evaluate_nodes(0, theta);
        // Fills flows and the wall heat rates (into a scratch buffer, k4 is free here).
        self.derivative(theta, 0, 4);
        let i = self.cyl_nodes[0];
        let local = theta - self.offsets[0];
        let lw = wrap_cycle(local);
        let mut xb = 0.0;
        let cyc0 = &self.cyc[0];
        if self.diesel {
            let total = cyc0.diesel_burned_prev.unwrap_or(0.0);
            if let Some(dc) = &cyc0.diesel {
                if total != 0.0 && !total.is_nan() {
                    if let Some(ign) = dc.ignition {
                        if lw >= ign {
                            xb = m::min(dc.burned / total, 1.0);
                        }
                    }
                }
            }
        } else if let Some(s) = &cyc0.spark {
            if lw >= s.start {
                let (wa, wm) = (self.config.combustion.wiebe_a, self.config.combustion.wiebe_m);
                xb = if s.burned_instantly { 1.0 } else { wiebe(lw, s.start, s.duration, wa, wm) };
            }
        }
        tr.theta.0.push(lw);
        tr.volume.0.push(self.geom.volume(local));
        tr.pressure.0.push(self.p[i]);
        tr.temperature.0.push(self.t[i]);
        tr.burned.0.push(xb);
        let exh = self.nodes[self.exhaust_node].slot * SLOT;
        let y_co2_exh = match self.cyc[0].burned_co2 { Some(v) => v, None => self.y[exh + I_CO2] / self.mass[self.exhaust_node] };
        let oc = self.nodes[i].slot * SLOT;
        let mm_t = &self.gas.molar_mass;
        let y_co2_cyl = (self.y[oc + I_CO2] + (self.y[oc + I_CO] * mm_t[I_CO2]) / mm_t[I_CO]) / self.mass[i];
        tr.burned_gas.0.push(if y_co2_exh > 0.0 { m::min(m::max(y_co2_cyl / y_co2_exh, 0.0), 1.0) } else { 0.0 });
        tr.lift_intake.0.push(self.intake_valve.lift(local + self.cam_in[0]));
        tr.lift_exhaust.0.push(self.exhaust_valve.lift(local - self.cam_ex[0]));
        tr.flow_intake.0.push(self.flows[self.intake_conn[0]]);
        tr.flow_exhaust.0.push(self.flows[self.exhaust_conn[0]]);
        tr.heat_loss.0.push(self.q_rate[0]);
        tr.intake_pressure.0.push(self.p[self.intake_node]);
        tr.exhaust_pressure.0.push(self.p[self.exhaust_node]);
        tr.tailpipe_flow.0.push(self.flows[self.tailpipe_conn]);
        tr.intake_port_pressure.0.push(self.p[self.intake_port_node[0]]);
        tr.exhaust_port_pressure.0.push(self.p[self.exhaust_port_node[0]]);
        let mut total = 0.0;
        for &j in &self.exhaust_conn {
            total += self.flows[j];
        }
        tr.exhaust_valve_flow_total.0.push(total);
    }

    /// Run cycles until the cycle-to-cycle change is below tolerance; return the converged cycle.
    pub fn run(&mut self) -> CycleResult {
        self.begin_run();
        self.advance_run(u32::MAX);
        self.finish_run()
    }

    /// Start a run that goes forward with `advance_run` (the caller can stop in between).
    pub fn begin_run(&mut self) {
        let knock_search = self.ecu.is_some() && !self.diesel && self.config.ecu.as_ref().map_or(false, |x| x.knock_control);
        let max_cycles = self.options.max_cycles.unwrap_or(if self.turbo.is_some() {
            if knock_search { 300 } else { 200 }
        } else if knock_search {
            120
        } else {
            40
        });
        let mut log = SettleLog::default();
        if self.turbo.is_some() {
            log.turbo_speed = Some(Nums(Vec::new()));
            log.wastegate = Some(Nums(Vec::new()));
        }
        if knock_search {
            log.knock_retard = Some(Nums(Vec::new()));
        }
        if self.options.step.is_none() {
            self.h = step_for(self.omega, max_step_time(&self.config, PIPE_STABILITY, self.intake_segments, self.exhaust_segments));
        }
        let fine = step_for(self.omega, max_step_time(&self.config, self.options.wave_travel.unwrap_or(PIPE_ACCURACY), self.intake_segments, self.exhaust_segments));
        let refine = self.options.step.is_none() && self.options.adaptive.is_none() && self.options.refine.unwrap_or(true) && fine < self.h;
        self.run_state = Some(RunState {
            n: 1,
            prev: None,
            converged: false,
            done: false,
            max_cycles,
            min_cycles: self.options.min_cycles.unwrap_or(4),
            tol: self.options.tolerance.unwrap_or(1e-3),
            knock_search,
            fine: if refine { Some(fine) } else { None },
            log,
            worst: Vec::new(),
        });
    }

    /// Up to `cycles` more cycles of the run; true once it has settled or used all its cycles.
    pub fn advance_run(&mut self, cycles: u32) -> bool {
        let mut st = self.run_state.take().expect("begin_run first");
        let mut k = 0u32;
        while k < cycles && !st.done {
            k += 1;
            if st.n > st.max_cycles && !st.still_settling() {
                st.done = true;
                break;
            }
            let n = st.n;
            let (omega_before, act_before) = self.turbo.as_ref().map_or((0.0, 0.0), |ts| (ts.omega, ts.actuator));
            let egr_before = self.egr_share;
            let throttle_before = self.egr_throttle;
            let cap_before = self.egr_vanes.map_or(0.0, |v| v.cap);
            self.apply_ecu();
            self.run_cycle(false);
            let summary = self.summarize();
            self.observe_ecu(summary.air, summary.egr_mass, false);
            let fuel_error = self.meter_direct_fuel(summary.air, summary.fuel_in, self.y[self.inj_acc]);
            // The walls settle to a kelvin at the default tolerance.
            let wall_error = self.update_wall(summary.q, true).abs() * 1e-3;
            st.log.imep.0.push(summary.imep_net);
            st.log.air.0.push(summary.air);
            let (mut speed, mut gate, mut retard) = (f64::NAN, f64::NAN, f64::NAN);
            if let Some(ts) = &self.turbo {
                speed = (ts.omega * 60.0) / (2.0 * std::f64::consts::PI);
                gate = ts.actuator;
                st.log.turbo_speed.as_mut().unwrap().0.push(speed);
                st.log.wastegate.as_mut().unwrap().0.push(gate);
            }
            if st.knock_search {
                retard = self.ecu.as_ref().unwrap().knock.retard;
                st.log.knock_retard.as_mut().unwrap().0.push(retard);
            }
            crate::host::cycle(summary.imep_net, summary.air, speed, gate, retard);
            let turbo_error = m::max(
                match &self.turbo {
                    Some(ts) => m::max((ts.omega - omega_before).abs() / ts.omega / 0.3, (ts.actuator - act_before).abs() * 0.1),
                    None => 0.0,
                },
                m::max(m::max((self.egr_share - egr_before).abs() * 0.1, (self.egr_throttle - throttle_before).abs() * 0.1), self.egr_vanes_error(cap_before)),
            );
            let kc_active = self.ecu.is_some() && !self.diesel && self.config.ecu.as_ref().map_or(false, |x| x.knock_control);
            let searching = kc_active && !self.ecu.as_ref().unwrap().knock.settled;
            let t = if searching || st.fine.is_some() { LOOSE_TOLERANCE * st.tol } else { st.tol };
            let prev = st.prev;
            st.n += 1;
            if let Some((p_imep, p_air)) = prev {
                {
                    let d_i = (summary.imep_net - p_imep).abs() / m::max(summary.imep_net.abs(), 1e4);
                    let d_a = (summary.air - p_air).abs() / m::max(summary.air, 1e-9);
                    let d_m = ((summary.mass_in - summary.mass_out) / m::max(summary.mass_in, 1e-12)).abs();
                    // A mixture still washing through the intake (or burned gas through the exhaust)
                    // moves the trapped charge by less than the tolerance per cycle but by much more in
                    // all: the fuel balance sees it whole. Against the fuel let in, or a tenth of what
                    // the air would burn (fuel cut, light diesel load).
                    let fuel_ref = m::max(m::max(summary.fuel_in, (0.1 * summary.air) / self.gas.stoich_afr()), 1e-12);
                    let d_f = summary.d_fuel.abs() / fuel_ref;
                    // Same for heat: a big volume still warming or cooling drifts the point slowly. Against
                    // the heat of the same fuel.
                    let d_h = summary.d_e.abs() / (fuel_ref * self.gas.heating_value(self.injection != Injection::Vapour));
                    let w = m::max(m::max(m::max(m::max(m::max(m::max(m::max(fuel_error, turbo_error), wall_error), d_i), d_a), d_m / 3.0), d_f / 3.0), d_h / 3.0) / st.tol;
                    st.worst.push(w);
                    if n >= st.min_cycles && fuel_error < t && turbo_error < t && wall_error < t && d_i < t && d_a < t && d_m < 3.0 * t && d_f < 3.0 * t && d_h < 3.0 * t {
                        if searching {
                            let knocked = self.knocked_last_cycle();
                            self.ecu.as_mut().unwrap().knock.update(knocked);
                            st.prev = None;
                            continue;
                        }
                        if kc_active && self.knocked_last_cycle() && self.ecu.as_ref().unwrap().knock.retard < MAX_RETARD {
                            self.ecu.as_mut().unwrap().knock.update(true);
                            st.prev = None;
                            continue;
                        }
                        // Settled on the quick step: on to the accurate one, with as many cycles again to settle.
                        if let Some(fine) = st.fine.take() {
                            self.h = fine;
                            st.max_cycles += n;
                            st.min_cycles += n;
                            if kc_active {
                                self.ecu.as_mut().unwrap().knock.refine();
                            }
                            st.prev = None;
                            continue;
                        }
                        st.n = n;
                        st.converged = true;
                        st.done = true;
                        break;
                    }
                }
            } else {
                st.worst.push(f64::NAN);
            }
            st.prev = Some((summary.imep_net, summary.air));
        }
        if st.n > st.max_cycles && !st.still_settling() {
            st.done = true;
        }
        let done = st.done;
        self.run_state = Some(st);
        done
    }

    /// End the run (settled or not): one more cycle, recorded, and its result.
    pub fn finish_run(&mut self) -> CycleResult {
        let st = self.run_state.take().expect("begin_run first");
        self.apply_ecu();
        let record = self.options.trace.unwrap_or(true);
        let trace = self.run_cycle(record);
        let summary = self.summarize();
        let mut result = self.build_result(&summary, trace, st.n + 1, st.converged);
        result.settling = Some(st.log);
        result
    }

    /// One cycle as it comes, without waiting for a steady state (transients).
    pub fn step(&mut self, trace: bool) -> CycleResult {
        self.apply_ecu();
        let tr = self.run_cycle(trace);
        let summary = self.summarize();
        self.observe_ecu(summary.air, summary.egr_mass, true);
        self.meter_direct_fuel(summary.air, summary.fuel_in, self.y[self.inj_acc]);
        let result = self.build_result(&summary, tr, 1, false);
        self.update_wall(summary.q, false);
        result
    }

    fn meter_direct_fuel(&mut self, air: f64, fuel_in: f64, injected: f64) -> f64 {
        if self.injection != Injection::Direct {
            return 0.0;
        }
        let target = if self.diesel { m::min(self.diesel_request, air * self.fuel_per_air) } else { air * self.fuel_per_air };
        let kept = if injected > 0.0 { m::min(m::max(fuel_in / injected, 0.5), 1.0) } else { 1.0 };
        // A fuel cut acts on the injectors (direct_fuel_for): the quantity for the next cycle goes on following the pedal.
        let next = if self.diesel { m::min(self.pedal_request, air * self.fuel_per_air) } else { target };
        self.direct_fuel = Some(next / kept / self.config.cylinders.count as f64);
        (fuel_in - target).abs() / m::max(target, 1e-12)
    }

    fn stored_totals(&self) -> (f64, f64, f64) {
        let mut mass = 0.0;
        let mut energy = 0.0;
        let mut carbon = 0.0;
        let mm = &self.gas.molar_mass;
        let c_fuel = self.gas.fuel.c;
        // The restrictor's duct (the last slot) is outside the engine, as the air before the compressor.
        let slots = if self.restrictor_node != NONE { self.n_slots - 1 } else { self.n_slots };
        for s in 0..slots {
            for k in 0..NS {
                mass += self.y[s * SLOT + k];
            }
            energy += self.y[s * SLOT + NS];
            // Carbon atoms held as fuel, CO2 and CO, mol: what is left of the fuel let in.
            carbon += (self.y[s * SLOT + I_FUEL] * c_fuel) / mm[I_FUEL] + self.y[s * SLOT + I_CO2] / mm[I_CO2] + self.y[s * SLOT + I_CO] / mm[I_CO];
        }
        (mass, energy, carbon)
    }

    fn summarize(&self) -> Summary {
        let y = &self.y;
        let nc = self.cyl_nodes.len();
        let (mut w_gross, mut w_pump, mut q) = (0.0, 0.0, 0.0);
        for c in 0..nc {
            let ca = self.cyl_acc_base + c * CYL_ACC;
            w_gross += y[ca + ACC_W_GROSS];
            w_pump += y[ca + ACC_W_PUMP];
            q += y[ca + ACC_Q];
        }
        let thr = self.acc_base + self.inlet_conn * CONN_ACC;
        let tail = self.acc_base + self.tailpipe_conn * CONN_ACC;
        let thr_mass = y[thr];
        let thr_fuel = y[thr + 2];
        let mass_in = thr_mass + y[self.inj_acc];
        let h_in = y[thr + 1] + y[self.inj_acc + 1];
        let fuel_in = thr_fuel + y[self.inj_acc];
        let mass_out = y[tail];
        let h_out = y[tail + 1];
        let egr_mass = if self.egr_conn != NONE { y[self.acc_base + self.egr_conn * CONN_ACC] } else { 0.0 };
        let stored = self.stored_totals();
        let vd = self.geom.displaced * nc as f64;
        Summary {
            w_gross,
            w_pump,
            q,
            mass_in,
            h_in,
            fuel_in,
            mass_out,
            h_out,
            egr_mass,
            q_cooler: y[self.node_heat_acc],
            q_pipe: y[self.exhaust_heat_acc],
            w_turbine: y[self.turbine_acc],
            d_e: stored.1 - self.stored0.1,
            d_m: stored.0 - self.stored0.0,
            // Fuel (as fuel mass) that piled up in, or washed out of, the volumes over the cycle.
            d_fuel: ((stored.2 - self.stored0.2) * self.gas.molar_mass[I_FUEL]) / self.gas.fuel.c,
            air: thr_mass - thr_fuel,
            imep_net: (w_gross + w_pump) / vd,
        }
    }

    fn emissions_result(&self, s: &Summary, brake: f64, residual: f64, exhaust_t: f64) -> Emissions {
        let g = &self.gas;
        let lambda = if self.diesel { s.air / m::max(s.fuel_in * g.stoich_afr(), 1e-12) } else { 1.0 / self.phi };
        let em = &self.emis_sum;
        let fuel_moles = s.fuel_in / g.molar_mass[I_FUEL];
        let co_moles = if self.diesel { 0.5 * em.fuel_left * g.fuel.c } else { em.co };
        let nox = em.no * M_NO2 * 1e3;
        let co = co_moles * M_CO * 1e3;
        let hc_moles = if self.diesel { 0.5 * em.fuel_left * g.fuel.c } else { fuel_moles * g.fuel.c * hc_extra_fraction(lambda, residual) + em.fuel_left * g.fuel.c };
        let hc = hc_moles * M_HC1 * 1e3;
        let co2 = (fuel_moles * g.fuel.c - co_moles - hc_moles) * 44.0095e-3 * 1e3;
        let kwh = brake / 3.6e6;
        let specific = |grams: f64| if kwh > 0.0 { grams / kwh } else { f64::INFINITY };
        let pm = if self.diesel { Some(specific(em.soot * 1e3)) } else { None };
        let (eo_co, eo_hc, eo_nox) = (specific(co), specific(hc), specific(nox));
        let at = self.config.aftertreatment.as_ref();
        let catalyst = if at.map_or(false, |a| a.catalyst) {
            let (wco, whc, wnox) = twc_window(lambda);
            let lit = light_off(exhaust_t);
            Some((wco * lit, whc * lit, wnox * lit, lit))
        } else {
            None
        };
        let conv = catalyst.map_or((0.0, 0.0, 0.0), |c| (c.0, c.1, c.2));
        let scr = if at.map_or(false, |a| a.scr.unwrap_or(false)) { Some(dd::SCR_CONVERSION / (1.0 + m::exp(-(exhaust_t - dd::SCR_LIGHT_OFF) / 20.0))) } else { None };
        let nox_left = (1.0 - conv.2) * (1.0 - scr.unwrap_or(0.0));
        let pm_left = if at.map_or(false, |a| a.filter) { 1.0 - dd::FILTER_EFFICIENCY } else { 1.0 };
        let gas = m::max(em.gas, 1e-12);
        Emissions {
            engine_out: PollutantSet { co: Num(eo_co), hc: Num(eo_hc), nox: Num(eo_nox), pm: pm.map(Num) },
            tailpipe: PollutantSet { co: Num(eo_co * (1.0 - conv.0)), hc: Num(eo_hc * (1.0 - conv.1)), nox: Num(eo_nox * nox_left), pm: pm.map(|v| Num(v * pm_left)) },
            ppm: PollutantSet { co: Num((co_moles / gas) * 1e6), hc: Num((hc_moles / gas) * 1e6), nox: Num((em.no / gas) * 1e6), pm: None },
            co2: Num(specific(co2)),
            grams: EmissionGrams {
                engine_out: PollutantSet { co: Num(co), hc: Num(hc), nox: Num(nox), pm: if self.diesel { Some(Num(em.soot * 1e3)) } else { None } },
                tailpipe: PollutantSet {
                    co: Num(co * (1.0 - conv.0)),
                    hc: Num(hc * (1.0 - conv.1)),
                    nox: Num(nox * nox_left),
                    pm: if self.diesel { Some(Num(em.soot * 1e3 * pm_left)) } else { None },
                },
            },
            catalyst: catalyst.map(|c| CatalystResult { conversion: PollutantSet { co: Num(c.0), hc: Num(c.1), nox: Num(c.2), pm: None }, light_off: Num(c.3) }),
            scr: scr.map(|v| ScrResult { conversion: Num(v) }),
            pressure_drop: PressureDrop { catalyst: Num(self.dp_sum.0 / 720.0), filter: Num(self.dp_sum.1 / 720.0) },
            lambda: Num(lambda),
        }
    }

    /// Burn angles of cylinder 1 from its recorded diesel heat release.
    fn diesel_burn(&self) -> (f64, f64, f64, f64, f64, f64) {
        let empty = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
        let d = match &self.diesel_last {
            Some(d) => d,
            None => return empty,
        };
        let (ign, (angle, burned)) = match (d.ignition, &d.profile) {
            (Some(i), Some(p)) if !p.1.is_empty() => (i, p),
            _ => return empty,
        };
        let total = (d.injected / self.gas.molar_mass[I_FUEL]) * self.config.combustion.efficiency;
        let at = |f: f64| {
            let target = f * total;
            for k in 0..burned.len() {
                if burned[k] >= target {
                    let b0 = if k > 0 { burned[k - 1] } else { 0.0 };
                    let a0 = if k > 0 { angle[k - 1] } else { ign };
                    return a0 + ((angle[k] - a0) * (target - b0)) / m::max(burned[k] - b0, 1e-30);
                }
            }
            angle[angle.len() - 1]
        };
        let ca95 = at(0.95);
        let at_open = if total > 0.0 { m::min(burned[burned.len() - 1] / total, 1.0) } else { 0.0 };
        (ign, ca95 - ign, at(0.1), at(0.5), at(0.9), at_open)
    }

    fn diesel_result(&self) -> Option<DieselResult> {
        if !self.diesel {
            return None;
        }
        let d = self.diesel_last.as_ref()?;
        let delay = match d.ignition {
            Some(i) => i - d.soi,
            None => f64::NAN,
        };
        Some(DieselResult {
            injection_start: Num(d.soi),
            injection_end: Num(d.soi + ((d.injected / d.rate) * self.omega)),
            ignition_angle: d.ignition.map(Num),
            ignition_delay: Num(delay),
            ignition_delay_ms: Num((delay / self.omega) * 1000.0),
            premixed_fraction: Num(if d.injected > 0.0 { (d.n_premixed * self.gas.molar_mass[I_FUEL]) / d.injected } else { 0.0 }),
            max_pressure_rise: Num(d.max_rise),
            fuel_per_stroke: Num(d.injected),
            rail_pressure: Num(d.rail),
            flame_temperature: Num(self.flame_peak),
            trapped_lambda: Num(self.trapped_lambda(d.injected)),
        })
    }

    /** Oxygen trapped in cylinder 1 at intake closing over what this fuel would burn. */
    fn trapped_lambda(&self, fuel: f64) -> f64 {
        match self.cyc[0].o2_at_ivc {
            Some(o2) if fuel > 0.0 => o2 / ((fuel / self.gas.molar_mass[I_FUEL]) * self.gas.stoich_o2()),
            _ => f64::INFINITY,
        }
    }

    fn turbo_result(&self, turbine_work: f64, compressor_work: f64) -> Option<TurboResult> {
        let ts = self.turbo.as_ref()?;
        let amb = &self.config.ambient;
        let per_second = self.config.operating.rpm / 120.0;
        let rho1 = ts.p1 / (287.0 * amb.temperature);
        let phi = ts.flow / (rho1 * ts.u * m::pow(2.0 * ts.rc, 2.0));
        Some(TurboResult {
            speed: Num((ts.omega * 30.0) / m::PI),
            tip_speed: Num(ts.u),
            boost: Num(self.nodes[self.inlet_node].fixed.as_ref().unwrap().p - amb.pressure),
            target: Num(ts.target_p - amb.pressure),
            wastegate: Num(self.wastegate_opening()),
            vanes: if ts.vgt { Some(Num(self.vane_opening())) } else { None },
            compressor_efficiency: Num(ts.eta),
            choke_share: Num(phi / ts.comp.choke_flow),
            inlet_pressure: Num(ts.p1),
            compressor_outlet_t: Num(ts.t2),
            charge_t: Num(ts.t3),
            turbine_power: Num(turbine_work * per_second - ts.kb * ts.omega * ts.omega),
            compressor_power: Num(compressor_work * per_second),
            exhaust_backpressure: Num(self.mean_sum.2 / 720.0 - amb.pressure),
        })
    }

    fn build_result(&self, s: &Summary, trace: Option<CycleTrace>, cycles: u32, converged: bool) -> CycleResult {
        let e = &self.config;
        let nc = self.cyl_nodes.len();
        let vd = self.geom.displaced * nc as f64;
        let lhv = self.gas.heating_value(self.injection != Injection::Vapour);
        let imep_gross = s.w_gross / vd;
        let pmep = s.w_pump / vd;
        let imep_net = imep_gross + pmep;
        let mut p_max = f64::NEG_INFINITY;
        for c in &self.cyc {
            p_max = m::max(p_max, c.p_max);
        }
        let f = &e.friction;
        let fmep = chen_flynn_fmep(f.a, f.b, f.c, f.d, p_max, self.mean_piston_speed);
        let bmep = imep_net - fmep;
        let torque = (bmep * vd) / (4.0 * m::PI);
        let power = (torque * e.operating.rpm * 2.0 * m::PI) / 60.0;
        let fuel_energy = s.fuel_in * lhv;
        let w_net = s.w_gross + s.w_pump;
        let brake = bmep * vd;
        let friction = fmep * vd;
        let rho_air = e.ambient.pressure / (((R_UNIVERSAL * self.gas.moles(&self.gas.fresh_charge(0.0), 0)) / 1.0) * e.ambient.temperature);
        let cyc0 = &self.cyc[0];
        let ivc = cyc0.ivc.clone().unwrap_or(Ivc { p: 0.0, t: 0.0, v: 0.0, mass: 0.0, masses: [0.0; NS], u: 0.0, residual: 0.0 });
        let burned_this: Last = if cyc0.spark.is_some() || cyc0.last.is_none() {
            Last { spark: cyc0.spark.clone(), knock_integral: cyc0.knock_integral, knock_onset: cyc0.knock_onset, knock_end_gas: cyc0.knock_end_gas }
        } else {
            cyc0.last.clone().unwrap()
        };
        let sp = &burned_this.spark;
        let (a, mm) = (e.combustion.wiebe_a, e.combustion.wiebe_m);
        let dur = match sp {
            Some(s) if !s.burned_instantly => s.duration,
            _ => 0.0,
        };
        let start = sp.as_ref().map_or(0.0, |s| s.start);
        let exhaust_mean_t = self.mean_sum.0 / 720.0;
        let intake_mean = self.mean_sum.1 / 720.0;
        let emissions = self.emissions_result(s, brake, ivc.residual, exhaust_mean_t);
        let (b_start, b_duration, ca10, ca50, ca90, at_open) = if self.diesel {
            self.diesel_burn()
        } else {
            let wa = |fr: f64| if dur != 0.0 { wiebe_angle(fr, dur, a, mm) } else { 0.0 };
            let at_open = match sp {
                None => 0.0,
                Some(s) if s.burned_instantly => 1.0,
                Some(_) => wiebe(wrap_cycle(self.evo_angle(0)), start, dur, a, mm),
            };
            (start, dur, start + wa(0.1), start + wa(0.5), start + wa(0.9), at_open)
        };
        let ecu = self.ecu.as_ref().and_then(|st| {
            st.last.as_ref().map(|c| EcuResult {
                spark: c.spark.map(Num),
                spark_map: c.spark_map.map(Num),
                knock_retard: Num(c.knock_retard),
                phi: Num(c.phi),
                boost: c.boost.map(Num),
                injection_start: c.injection_start.map(Num),
                egr: c.egr.map(Num),
                cam_intake: c.cam_intake.map(Num),
                cam_exhaust: c.cam_exhaust.map(Num),
                charge: Num(c.charge),
                knock_settled: st.knock.settled,
                fuel_cut: self.fuel_cut,
                egr_valve: c.egr.map(|_| Num(self.egr_share)),
                egr_throttle: c.egr.map(|_| Num(1.0 - m::exp(-self.egr_throttle))),
            })
        });
        CycleResult {
            rpm: Num(e.operating.rpm),
            throttle: Num(e.operating.throttle),
            cycles,
            converged,
            settling: None,
            displacement: Num(vd),
            imep_gross: Num(imep_gross),
            imep_net: Num(imep_net),
            pmep: Num(pmep),
            fmep: Num(fmep),
            bmep: Num(bmep),
            torque: Num(torque),
            power: Num(power),
            air_per_cycle: Num(s.air),
            fuel_per_cycle: Num(s.fuel_in),
            volumetric_efficiency: Num(s.air / (rho_air * vd)),
            trapped_mass: Num(ivc.mass),
            trapped_fuel: Num(ivc.masses[I_FUEL]),
            residual_fraction: Num(ivc.residual),
            indicated_efficiency: Num(if fuel_energy > 0.0 { w_net / fuel_energy } else { 0.0 }),
            brake_efficiency: Num(if fuel_energy > 0.0 { brake / fuel_energy } else { 0.0 }),
            bsfc: Num(if brake > 0.0 { (s.fuel_in / brake) * 3.6e9 } else { f64::INFINITY }),
            p_max: Num(cyc0.p_max),
            p_max_angle: Num(cyc0.p_max_angle),
            burn_duration: Num(b_duration),
            ca10: Num(ca10),
            ca50: Num(ca50),
            ca90: Num(ca90),
            burned_at_exhaust_open: Num(at_open),
            mean_piston_speed: Num(self.mean_piston_speed),
            spark_angle: Num(if self.diesel {
                b_start
            } else if e.combustion.model == CombustionModel::Instant {
                0.0
            } else {
                -e.combustion.spark_advance
            }),
            knock: KnockResult {
                occurs: burned_this.knock_onset.is_some(),
                onset_angle: burned_this.knock_onset.map(Num),
                end_gas_fraction: burned_this.knock_end_gas.map(Num),
                integral: Num(burned_this.knock_integral),
            },
            ecu,
            mean_intake_pressure: Num(intake_mean),
            mean_exhaust_temperature: Num(exhaust_mean_t),
            mean_intake_temperature: Num(self.mean_sum.3 / 720.0),
            peak_gas_temperature: Num(self.gas_peak),
            peak_burned_temperature: Num(self.burned_peak),
            wall_temperature: Num(self.wall_t),
            emissions,
            egr_rate: Num(if s.egr_mass > 0.0 { s.egr_mass / (s.air + s.egr_mass) } else { 0.0 }),
            turbo: self.turbo_result(s.w_turbine, self.y[self.compressor_acc]),
            diesel: self.diesel_result(),
            energy: Energy {
                fuel: Num(fuel_energy),
                brake: Num(brake),
                friction: Num(friction),
                pumping: Num(-s.w_pump),
                wall_heat: Num(s.q),
                cooler_heat: Num(s.q_cooler),
                exhaust_pipe_heat: Num(s.q_pipe),
                exhaust: Num(fuel_energy - w_net - s.q - s.q_cooler),
                closure_error: Num(if fuel_energy > 0.0 { (s.h_in - s.h_out - w_net - s.q - s.q_cooler - s.q_pipe - s.w_turbine - s.d_e) / fuel_energy } else { 0.0 }),
                mass_closure_error: Num(if s.mass_in > 0.0 { (s.mass_in - s.mass_out - s.d_m) / s.mass_in } else { 0.0 }),
            },
            lhv: Num(lhv),
            trapped: Trapped { masses: Nums(ivc.masses.to_vec()), u: Num(ivc.u), t: Num(ivc.t), p: Num(ivc.p), v: Num(ivc.v), theta: Num(wrap_cycle(self.ivc_angle(0))) },
            trace,
        }
    }
}
