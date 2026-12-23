//! The valve and the cylinder against exact results and balances.

use wave_lab::cylinder::{Banks, Burn, Cycle, CylinderWall, Duct, Engine, EngineSpec, Far, Port, Valve};
use wave_lab::network::{Joint, Link, Network, Node};
use wave_lab::pipe::{wall_flux, End, Pipe, State, Wall, R_AIR};

const G: f64 = 1.35;
const P0: f64 = 101325.0;
const T0: f64 = 298.0;

fn close(a: f64, b: f64, tol: f64, what: &str) {
    assert!((a - b).abs() <= tol * b.abs(), "{what}: {a} against {b}");
}

fn spec() -> EngineSpec {
    EngineSpec {
        offsets: vec![0.0],
        banks: None,
        bore: 0.087,
        stroke: 0.084,
        rod: 0.14,
        compression: 9.0,
        intake_valve: Valve { count: 1.0, diameter: 0.041, max_lift: 0.0095, open: 30.0, close: 65.0, cd: 0.65, racing_cam: false, racing_port: false },
        exhaust_valve: Valve { count: 1.0, diameter: 0.035, max_lift: 0.009, open: 65.0, close: 30.0, cd: 0.65, racing_cam: false, racing_port: false },
        intake: Duct { length: 0.3, diameter: 0.034, cells: 30, wall: Wall { friction: 0.02, ..Wall::default() } },
        exhaust: Duct { length: 0.8, diameter: 0.038, cells: 80, wall: Wall { friction: 0.02, temperature: Some(600.0), heat_factor: 1.0 } },
        gamma: G,
        p0: P0,
        t0: T0,
        air_t: T0,
        inlet: Far::Fixed(P0, T0),
        outlet: Far::Fixed(P0, T0),
        burn: Some(Burn { start: -14.0, duration: 50.0, a: 5.0, m: 2.0, heat_per_air: 2.5e6 }),
        wall: Some(CylinderWall { temperature: 480.0, factor: 1.4 }),
        port: Some(Port { length: 0.1, temperature: 400.0 }),
        rpm: 5000.0,
    }
}

fn isentropic_throat(p0: f64, t0: f64, p: f64) -> f64 {
    let critical = (2.0 / (G + 1.0)).powf(G / (G - 1.0));
    let x = (p / p0).max(critical);
    let rho = p0 / (R_AIR * t0) * x.powf(1.0 / G);
    rho * (2.0 * G / (G - 1.0) * R_AIR * t0 * (1.0 - x.powf((G - 1.0) / G))).sqrt()
}

/// Steady flow through a valve and a straight pipe, both ways, subsonic and choked: the flow is
/// the throat's, and total enthalpy is the source's.
#[test]
fn steady_flow_through_a_valve() {
    for (p, t, ratio) in [(1.1 * P0, 400.0, 0.5), (1.5 * P0, 900.0, 0.3), (4.0 * P0, 1200.0, 0.15)] {
        let init = |_: f64| State { rho: P0 / (R_AIR * t), u: 0.0, p: P0 };
        // Cylinder at the left, air at the right: the pipe's end is at the air's pressure.
        let mut pipe = Pipe::new(0.3, 40, G, End::Valve { ratio, p, t }, End::Open { p: P0, t: T0 }, |_| 1e-3, init);
        pipe.advance(0.3);
        let s = pipe.state(20);
        close(s.rho * s.u, ratio * isentropic_throat(p, t, P0), 1e-3, "flow out of the cylinder");
        close(s.p / (s.rho * R_AIR) + s.u * s.u * (G - 1.0) / (2.0 * G * R_AIR), t, 1e-3, "total temperature");
        // The other way: from the air (at p, t) through the pipe into a cylinder at P0.
        let init = |_: f64| State { rho: p / (R_AIR * t), u: 0.0, p };
        let mut pipe = Pipe::new(0.3, 40, G, End::Open { p, t }, End::Valve { ratio, p: P0, t: T0 }, |_| 1e-3, init);
        pipe.advance(0.3);
        let s = pipe.state(20);
        close(s.rho * s.u, ratio * isentropic_throat(p, t, P0), 1e-3, "flow into the cylinder");
    }
}

/// A mouth is a valve as wide as the pipe, also when cold air meets hot gas inside.
#[test]
fn a_mouth_is_a_wide_open_valve() {
    let hot = |x: f64| State { rho: P0 / (R_AIR * 1000.0), u: 0.0, p: P0 * (1.0 - 0.2 * (-((x - 0.5) / 0.1).powi(2)).exp()) };
    let run = |end: End| {
        let mut p = Pipe::new(1.0, 200, G, End::Closed, end, |_| 1e-3, hot);
        p.advance(0.0015);
        (0..200).map(|i| p.state(i)).collect::<Vec<_>>()
    };
    let (a, b) = (run(End::Open { p: P0, t: T0 }), run(End::Valve { ratio: 1.0, p: P0, t: T0 }));
    assert!(a[199].rho > 2.0 * a[100].rho, "cold air came in");
    for (x, y) in a.iter().zip(&b) {
        close(x.p, y.p, 1e-3, "pressure");
        assert!((x.u - y.u).abs() < 0.5, "speed {} {}", x.u, y.u);
    }
}

/// Mirrored pipes give mirrored flows, and a shut valve is a wall.
#[test]
fn valve_ends_are_symmetric_and_shut_is_a_wall() {
    let bump = |x: f64| State { rho: 1.2, u: 0.0, p: P0 * (1.0 + 0.4 * (-((x - 0.5) / 0.08).powi(2)).exp()) };
    let run = |l: End, r: End, n: usize| {
        let mut p = Pipe::new(1.0, n, G, l, r, |_| 1e-3, bump);
        p.advance(0.004);
        (0..n).map(|i| p.state(i).p).collect::<Vec<_>>()
    };
    let v = End::Valve { ratio: 0.4, p: 1.2 * P0, t: 700.0 };
    let (a, b) = (run(v, End::Closed, 100), run(End::Closed, v, 100));
    for i in 0..100 {
        close(a[i], b[99 - i], 1e-9, "mirror");
    }
    let shut = End::Valve { ratio: 0.0, p: 9.0 * P0, t: 2000.0 };
    assert_eq!(run(shut, shut, 100), run(End::Closed, End::Closed, 100));
    // A barely open valve uses the exact wave relations and a wall the HLLC flux: the two
    // differ by the grid only.
    let ajar = End::Valve { ratio: 1e-6, p: P0, t: 300.0 };
    let gap = |n: usize| {
        let (x, y) = (run(ajar, ajar, n), run(End::Closed, End::Closed, n));
        x.iter().zip(&y).map(|(x, y)| (x - y).abs() / y).fold(0.0, f64::max)
    };
    assert!(gap(100) < 0.01 && gap(400) < 0.5 * gap(100), "{} {}", gap(100), gap(400));
}

/// Valves shut, no burn, no wall heat: the isentrope p V^gamma.
#[test]
fn sealed_cylinder_follows_the_isentrope() {
    let mut s = spec();
    s.intake_valve.max_lift = 0.0;
    s.exhaust_valve.max_lift = 0.0;
    s.burn = None;
    s.wall = None;
    let mut e = Engine::new(s);
    let mut c = Cycle::default();
    assert!(e.advance(0.0, &mut c));
    close(e.cylinder(0).0, P0 * 9f64.powf(G), 1e-4, "pressure at top dead centre");
    assert!(e.advance(180.0, &mut c));
    close(e.cylinder(0).0, P0, 1e-4, "back at bottom dead centre");
}

/// Mass and energy, cylinder and pipes: what is in changes by what crossed the borders.
#[test]
fn keeps_mass_and_energy() {
    let mut e = Engine::new(spec());
    for _ in 0..3 {
        let (m0, e0) = e.totals();
        let c = e.cycle().unwrap();
        let (m1, e1) = e.totals();
        assert!((m1 - m0 - (c.mouth_in - c.mouth_out)).abs() < 1e-11 * m0, "mass");
        assert!((e1 - e0 - (c.enthalpy + c.burned - c.work - c.wall - c.pipe_heat)).abs() < 1e-9 * c.burned, "energy");
    }
}

/// So slow that waves and valve losses vanish, valves timed at the dead centres, no burn: the
/// cylinder swallows exactly its swept volume of outside air.
#[test]
fn slow_engine_fills_its_swept_volume() {
    let mut s = spec();
    for v in [&mut s.intake_valve, &mut s.exhaust_valve] {
        v.open = 0.0;
        v.close = 0.0;
    }
    s.burn = None;
    s.wall = None;
    s.port = None;
    s.rpm = 60.0;
    s.intake = Duct { length: 0.1, diameter: 0.034, cells: 8, wall: Wall::default() };
    s.exhaust = Duct { length: 0.1, diameter: 0.038, cells: 8, wall: Wall::default() };
    let mut e = Engine::new(s);
    let (c, _, _) = e.settle(1e-4, 8).unwrap();
    close(c.filling, 1.0, 5e-3, "filling");
}

/// Twice the cells, nearly the same filling.
#[test]
fn filling_does_not_hang_on_the_grid() {
    let fill = |k: usize| {
        let mut s = spec();
        s.intake.cells *= k;
        s.exhaust.cells *= k;
        let (c, _, ok) = Engine::new(s).settle(1e-3, 60).unwrap();
        assert!(ok, "settles");
        c.filling
    };
    close(fill(1), fill(2), 0.01, "filling");
}

/// Steady flow through a rough pipe without heat: Fanno's relation between two sections.
#[test]
fn friction_follows_fanno() {
    let (d, f) = (0.03_f64, 0.02);
    for p in [1.1 * P0, 1.6 * P0] {
        let area = std::f64::consts::FRAC_PI_4 * d * d;
        let mut pipe = Pipe::new(1.0, 100, G, End::Open { p, t: T0 }, End::Open { p: P0, t: T0 }, |_| area, |_| State { rho: P0 / (R_AIR * T0), u: 0.0, p: P0 });
        pipe.wall.friction = f;
        pipe.advance(0.5);
        // f L / D left to the sonic section.
        let to_sonic = |i: usize| {
            let s = pipe.state(i);
            let m2 = s.u * s.u * s.rho / (G * s.p);
            (1.0 - m2) / (G * m2) + (G + 1.0) / (2.0 * G) * ((G + 1.0) * m2 / (2.0 + (G - 1.0) * m2)).ln()
        };
        close(to_sonic(10) - to_sonic(90), f * 0.8 / d, 5e-3, "f L / D");
    }
}

/// Steady flow through a hot pipe: the gas gains what the wall gives, by the correlation.
#[test]
fn wall_heat_warms_the_flow() {
    let d = 0.03_f64;
    let area = std::f64::consts::FRAC_PI_4 * d * d;
    let mut pipe = Pipe::new(1.0, 100, G, End::Open { p: 1.1 * P0, t: T0 }, End::Open { p: P0, t: T0 }, |_| area, |_| State { rho: P0 / (R_AIR * T0), u: 0.0, p: P0 });
    pipe.wall = Wall { friction: 0.02, temperature: Some(600.0), heat_factor: 1.0 };
    pipe.advance(0.5);
    let cp = G / (G - 1.0) * R_AIR;
    let total = |i: usize| cp * pipe.temperature(i) + 0.5 * pipe.state(i).u.powi(2);
    let flow = pipe.state(50).rho * pipe.state(50).u * area;
    let given: f64 = (10..90).map(|i| -0.5 * (wall_flux(&pipe.state(i), d, 600.0) + wall_flux(&pipe.state(i + 1), d, 600.0)) * std::f64::consts::PI * d * pipe.dx).sum();
    assert!(total(90) - total(10) > 10.0 * cp, "it does warm up");
    close(flow * (total(90) - total(10)), given, 5e-3, "heat");
}

/// A pulse reaching a junction of three equal pipes: a third of it comes back upside down and two
/// thirds go on into each of the others (constant pressure at the junction).
#[test]
fn a_junction_splits_the_pulse() {
    const CELLS: usize = 200;
    let (area, volume) = (1e-3, 1e-6);
    let pulse = |x: f64| 100.0 * (-((x - 0.5) / 0.06).powi(2)).exp();
    let rest = State { rho: P0 / (R_AIR * T0), u: 0.0, p: P0 };
    let pipe = |incoming: bool| Pipe::new(1.0, CELLS, G, End::Closed, End::Closed, |_| area, |x| if incoming { wave_lab::pipe::simple_wave(&rest, P0 + pulse(x), 1.0, G) } else { rest });
    let link = |p: Pipe, first: bool| {
        let (air, junction) = (Joint::Air(P0, T0), Joint::Node(0));
        if first {
            Link { pipe: p, left: air, right: junction, open_left: 1.0, open_right: 1.0 }
        } else {
            Link { pipe: p, left: junction, right: air, open_left: 1.0, open_right: 1.0 }
        }
    };
    let mut net = Network { gamma: G, nodes: vec![Node::filled(volume, P0, T0, G)], links: vec![link(pipe(true), true), link(pipe(false), false), link(pipe(false), false)], orifices: vec![] };
    let c = (G * R_AIR * T0).sqrt();
    assert!(net.advance(1.0 / c));
    // The area under each pulse, over the area of the one sent: the grid rounds off the crest.
    let area_under = |k: usize| (0..CELLS).map(|i| net.links[k].pipe.state(i).p - P0).sum::<f64>();
    let sent = (0..CELLS).map(|i| pulse((i as f64 + 0.5) / CELLS as f64)).sum::<f64>();
    close(area_under(0), -sent / 3.0, 0.01, "sent back");
    close(area_under(1), sent * 2.0 / 3.0, 0.01, "sent on");
    close(area_under(2), area_under(1), 1e-9, "to both alike");
}

fn four() -> EngineSpec {
    EngineSpec {
        offsets: vec![0.0, 540.0, 180.0, 360.0],
        inlet: Far::Volume { volume: 4e-3, area: 1.2e-3, p: P0, t: T0, hold: false },
        outlet: Far::Volume { volume: 3e-3, area: 1.2e-3, p: P0, t: 900.0, hold: false },
        ..spec()
    }
}

/// Pipes that end in the open air do not feel one another: each cylinder is the single.
#[test]
fn cylinders_apart_are_singles() {
    let single = Engine::new(spec()).settle(1e-5, 60).unwrap().0;
    let apart = Engine::new(EngineSpec { offsets: four().offsets, ..spec() }).settle(1e-5, 60).unwrap().0;
    for air in &apart.airs {
        close(*air, single.air, 2e-3, "air");
    }
    close(apart.work, 4.0 * single.work, 2e-3, "work");
}

/// A huge plenum and collector are the open air.
#[test]
fn huge_volumes_are_the_open_air() {
    let far = Far::Volume { volume: 1e3, area: 1.0, p: P0, t: T0, hold: false };
    let (a, b) = (Engine::new(spec()).settle(1e-4, 60).unwrap().0, Engine::new(EngineSpec { inlet: far, outlet: far, ..spec() }).settle(1e-4, 60).unwrap().0);
    close(b.air, a.air, 1e-3, "air");
}

/// Mass and energy with plenum, collectors and downpipes; evenly fired cylinders fill alike.
#[test]
fn joined_cylinders_keep_mass_and_energy() {
    let down = Duct { length: 0.4, diameter: 0.05, cells: 30, wall: Wall { friction: 0.02, ..Wall::default() } };
    let banked = EngineSpec { banks: Some(Banks { of: vec![0, 1, 1, 0], share: 0.25, pipe: down }), ..four() };
    for s in [four(), banked] {
        let mut e = Engine::new(s);
        for _ in 0..3 {
            let (m0, e0) = e.totals();
            let c = e.cycle().unwrap();
            let (m1, e1) = e.totals();
            assert!((m1 - m0 - (c.mouth_in - c.mouth_out)).abs() < 1e-11 * m0, "mass");
            assert!((e1 - e0 - (c.enthalpy + c.burned - c.work - c.wall - c.pipe_heat)).abs() < 1e-9 * c.burned, "energy");
        }
    }
    let (c, _, settled) = Engine::new(four()).settle(1e-5, 150).unwrap();
    assert!(settled);
    for air in &c.airs {
        close(*air, c.air / 4.0, 2e-3, "even firing, even filling");
    }
}

/// A held orifice ends up giving the mean pressure asked for.
#[test]
fn held_volumes_reach_their_mean_pressure() {
    let (low, high) = (0.96 * P0, 1.08 * P0);
    let s = EngineSpec { inlet: Far::Volume { volume: 4e-3, area: 5e-4, p: low, t: T0, hold: true }, outlet: Far::Volume { volume: 3e-3, area: 5e-3, p: high, t: 900.0, hold: true }, ..four() };
    let (c, _, settled) = Engine::new(s).settle(1e-3, 80).unwrap();
    assert!(settled);
    close(c.plenum, low, 2e-3, "plenum");
    close(c.collector, high, 2e-3, "collector");
}
