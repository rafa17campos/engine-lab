//! The pipe against exact solutions: there is no second implementation to compare with.

use std::f64::consts::PI;
use wave_lab::pipe::{simple_wave, sound, End, Pipe, State, R_AIR};

const G: f64 = 1.4;
const P0: f64 = 1e5;
const T0: f64 = 300.0;

fn rest() -> State {
    State { rho: P0 / (R_AIR * T0), u: 0.0, p: P0 }
}
fn c0() -> f64 {
    sound(&rest(), G)
}
fn open() -> End {
    End::Open { p: P0, t: T0 }
}
fn bump(x: f64, centre: f64, half: f64) -> f64 {
    let z = (x - centre) / half;
    if z.abs() >= 1.0 { 0.0 } else { (0.5 * PI * z).cos().powi(2) }
}
/// Straight 1 m pipe with a pulse of `amp` Pa at 0.3 m running to the right.
fn with_pulse(amp: f64, cells: usize, right: End) -> Pipe {
    Pipe::new(1.0, cells, G, End::Closed, right, |_| 1e-3, |x| simple_wave(&rest(), P0 + amp * bump(x, 0.3, 0.12), 1.0, G))
}
/// Gauge pressure of largest size between two positions, and where.
fn crest(p: &Pipe, from: f64, to: f64) -> (f64, f64) {
    (0..p.cells())
        .map(|i| ((i as f64 + 0.5) * p.dx, p.state(i).p - P0))
        .filter(|(x, _)| *x >= from && *x <= to)
        .fold((0.0, 0.0), |best, v| if v.1.abs() > best.1.abs() { v } else { best })
}

/// Middle of the pulse (its centroid): the crest itself is too flat to place to a few millimetres.
fn middle(p: &Pipe) -> f64 {
    let (a, b) = (0..p.cells()).fold((0.0, 0.0), |(a, b), i| {
        let dp = p.state(i).p - P0;
        (a + dp * (i as f64 + 0.5) * p.dx, b + dp)
    });
    a / b
}

/// Exact solution of Sod's shock tube at x/t = s (Toro, chapter 4; star values of his table 4.2).
fn sod(s: f64) -> State {
    let (l, r) = (State { rho: 1.0, u: 0.0, p: 1.0 }, State { rho: 0.125, u: 0.0, p: 0.1 });
    let (p, u) = (0.303130178, 0.927452620);
    let cl = sound(&l, G);
    let rho_l = l.rho * (p / l.p).powf(1.0 / G);
    let m = (G - 1.0) / (G + 1.0);
    let rho_r = r.rho * (p / r.p + m) / (m * p / r.p + 1.0);
    let shock = sound(&r, G) * ((G + 1.0) / (2.0 * G) * p / r.p + (G - 1.0) / (2.0 * G)).sqrt();
    if s < -cl {
        l
    } else if s < u - (G * p / rho_l).sqrt() {
        let uf = 2.0 / (G + 1.0) * (cl + s);
        let k = (cl - 0.5 * (G - 1.0) * uf) / cl;
        State { rho: k.powf(2.0 / (G - 1.0)), u: uf, p: k.powf(2.0 * G / (G - 1.0)) }
    } else if s < u {
        State { rho: rho_l, u, p }
    } else if s < shock {
        State { rho: rho_r, u, p }
    } else {
        r
    }
}
fn sod_error(cells: usize) -> f64 {
    let mut p = Pipe::new(1.0, cells, G, End::Closed, End::Closed, |_| 1.0, |x| sod(if x < 0.5 { -9.0 } else { 9.0 }));
    p.advance(0.2);
    (0..cells).map(|i| (p.state(i).rho - sod(((i as f64 + 0.5) * p.dx - 0.5) / 0.2).rho).abs() * p.dx).sum()
}

#[test]
fn sod_shock_tube() {
    let (coarse, fine) = (sod_error(100), sod_error(400));
    assert!(fine < 0.004, "{fine}");
    // Four times the cells: with shocks and contacts the error falls a little slower than 1/n.
    assert!(coarse / fine > 2.5, "{coarse} {fine}");
}

#[test]
fn gas_at_rest_in_a_cone_stays_at_rest() {
    let mut p = Pipe::new(1.0, 100, G, End::Closed, open(), |x| 1e-3 * (1.0 + 3.0 * x), |_| rest());
    p.advance(0.01);
    for i in 0..100 {
        assert!((p.state(i).p - P0).abs() < 1e-5 && p.state(i).u.abs() < 1e-7, "{:?}", p.state(i));
    }
}

#[test]
fn a_shut_pipe_keeps_its_mass_and_energy() {
    let mut p = Pipe::new(1.0, 100, G, End::Closed, End::Closed, |x| 1e-3 * (1.0 + 3.0 * x), |x| simple_wave(&rest(), P0 * (1.0 + bump(x, 0.3, 0.12)), 1.0, G));
    let (m, e) = p.totals();
    p.advance(0.02);
    let (m1, e1) = p.totals();
    assert!((m1 / m - 1.0).abs() < 1e-12 && (e1 / e - 1.0).abs() < 1e-12, "{} {}", m1 / m - 1.0, e1 / e - 1.0);
}

#[test]
fn a_wall_returns_the_pulse_and_an_open_end_inverts_it() {
    // 100 Pa: linear acoustics. From 0.3 m to the end and back to 0.5 m is 1.2 m.
    for (end, sign) in [(End::Closed, 1.0), (open(), -1.0)] {
        let mut p = with_pulse(100.0, 400, end);
        p.advance(1.2 / c0());
        let (x, a) = (middle(&p), crest(&p, 0.0, 1.0).1);
        println!("{end:?}: {a:.1} Pa at {x:.4} m");
        assert!((x - 0.5).abs() < 0.003, "{x}");
        assert!((a - sign * 100.0).abs() < 3.0, "{end:?} {a}");
    }
}

#[test]
fn a_change_of_section_splits_the_pulse() {
    // Linear acoustics: reflected (A1 - A2)/(A1 + A2), passed 2 A1/(A1 + A2). The section
    // changes along 2 cm, short beside the 24 cm of the pulse.
    for ratio in [3.0, 1.0 / 3.0] {
        let area = |x: f64| 1e-3 * (1.0 + (ratio - 1.0) * ((x - 0.79) / 0.02).clamp(0.0, 1.0));
        let mut p = Pipe::new(1.6, 1600, G, End::Closed, End::Closed, area, |x| simple_wave(&rest(), P0 + 100.0 * bump(x, 0.5, 0.12), 1.0, G));
        p.advance(0.6 / c0());
        let (_, back) = crest(&p, 0.3, 0.7);
        let (_, on) = crest(&p, 0.9, 1.3);
        println!("{ratio:.2}: back {back:.1} on {on:.1}");
        assert!((back - 100.0 * (1.0 - ratio) / (1.0 + ratio)).abs() < 2.5, "{ratio} {back}");
        assert!((on - 200.0 / (1.0 + ratio)).abs() < 2.5, "{ratio} {on}");
    }
}

#[test]
fn a_pipe_rings_at_its_own_note() {
    // Shut at one end: c/4L. Shut at both: c/2L.
    for (end, k) in [(open(), 0.5 * PI), (End::Closed, PI)] {
        let f = k * c0() / (2.0 * PI);
        let mut p = Pipe::new(1.0, 200, G, End::Closed, end, |_| 1e-3, |x| {
            let p = P0 + 50.0 * (k * x).cos();
            State { rho: rest().rho * (p / P0).powf(1.0 / G), u: 0.0, p }
        });
        // Time of the falls through zero at the shut end, four periods apart.
        let dt = 1.0 / (f * 400.0);
        let (mut last, mut falls) = (p.state(0).p - P0, Vec::new());
        for i in 1..2400 {
            p.advance(dt);
            let now = p.state(0).p - P0;
            if last > 0.0 && now <= 0.0 {
                falls.push((i as f64 - now / (now - last)) * dt);
            }
            last = now;
        }
        let measured = 4.0 / (falls[4] - falls[0]);
        assert!((measured / f - 1.0).abs() < 0.003, "{measured} {f}");
    }
}

#[test]
fn a_strong_pulse_runs_faster_than_sound() {
    // Simple wave: the crest runs at u + c = c0 + (gamma + 1)/2 u until it becomes a shock.
    let amp = 0.2 * P0;
    let u = simple_wave(&rest(), P0 + amp, 1.0, G).u;
    let speed = c0() + 0.5 * (G + 1.0) * u;
    assert!(speed > 1.15 * c0());
    let mut p = with_pulse(amp, 800, End::Closed);
    let t = 0.2 / speed;
    p.advance(t);
    let (x, a) = crest(&p, 0.0, 1.0);
    assert!((x - 0.5).abs() < 0.006, "{x}");
    assert!((a / amp - 1.0).abs() < 0.02, "{a}");
}

#[test]
fn a_mouth_sucks_and_blows_as_a_nozzle() {
    // Steady flow out of a long pipe leaves at the air's pressure; steady flow in follows Bernoulli
    // for a gas: from rest outside, the stagnation temperature and pressure are kept.
    let mut p = Pipe::new(4.0, 400, G, open(), open(), |_| 1e-3, |_| State { u: 100.0, ..rest() });
    p.advance(1.0 / c0());
    let s = p.state(0);
    let c = sound(&s, G);
    let m2 = (s.u / c).powi(2);
    let stagnation = s.p * (1.0 + 0.2 * m2).powf(3.5);
    assert!(s.u > 50.0);
    assert!((stagnation / P0 - 1.0).abs() < 1e-3, "{stagnation}");
    assert!((p.state(399).p / P0 - 1.0).abs() < 1e-3);
}
