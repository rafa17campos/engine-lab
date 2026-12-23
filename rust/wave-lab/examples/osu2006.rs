//! The single-cylinder research engine of Mariucci, "An Experimental and Computational
//! Investigation of the Effect of Primary Intake Runner Geometry on the Performance of a Single
//! Cylinder Engine" (MS thesis, The Ohio State University, 2006), one cylinder of a Jaguar 3.0 V6:
//! measured volumetric efficiency by speed, and pressure in the intake runner, with its baseline
//! runner (intake 1) at full pedal.
//! `cargo run --release --example osu2006 [valve cd] [exhaust pipe m] [friction] [wall factor] [added inlet length m]`
//!
//! From the thesis: bore, stroke, rod, compression, lifts, pipes (62.3 cm of 4.2 cm from the valves
//! to the mouth; 4.88 m of 6.03 cm to the silencer), coolant 366 K, room 302 K, burn by speed
//! (appendix B), and the valve timing with the lash taken up, read off its figures. The valves,
//! 35 and 30 mm, are those sold for the Ford Duratec 30 of the same bore and stroke. Assumed: the
//! lift law, the flow coefficient, the cylinder wall temperature, the exhaust port (as wide as the
//! pipe) and the silencer (taken as open air).

use wave_lab::cylinder::{Burn, Cycle, CylinderWall, Duct, Engine, EngineSpec, Far, Port, Valve};
use wave_lab::pipe::Wall;

/// rpm, volumetric efficiency (%, read off figure 4.5), burn start (degrees after TDC) and length.
const POINTS: [(f64, f64, f64, f64); 18] = [
    (1500.0, 92.8, 4.0, 52.0), (2000.0, 84.7, 0.0, 50.0), (2250.0, 85.4, -1.5, 46.0), (2500.0, 92.4, -5.0, 44.0),
    (2750.0, 91.5, -5.0, 44.0), (3000.0, 103.2, -6.0, 46.0), (3250.0, 99.4, -5.0, 53.0), (3500.0, 101.2, -5.0, 50.0),
    (3650.0, 107.0, -6.0, 54.0), (3750.0, 111.4, -3.0, 50.0), (3850.0, 109.2, -6.0, 45.0), (4000.0, 100.5, -8.0, 47.0),
    (4250.0, 94.8, -10.0, 48.0), (4500.0, 98.0, -12.0, 54.0), (4750.0, 100.8, -15.0, 59.0), (5000.0, 95.6, -13.0, 55.0),
    (5250.0, 85.3, -14.0, 58.0), (5500.0, 81.0, -10.0, 62.0),
];
/// rpm; lowest and highest pressure 24.65 cm from the valves (bar) and where the highest one is
/// in the intake stroke (crank degrees), read off figures 4.6 to 4.8.
const WAVES: [(f64, f64, f64, f64); 3] = [(3000.0, 0.76, 1.217, 538.0), (3750.0, 0.70, 1.317, 558.0), (4750.0, 0.68, 1.465, 572.0)];

fn main() {
    let arg = |i: usize, d: f64| std::env::args().nth(i).and_then(|a| a.parse().ok()).unwrap_or(d);
    let (cd, exhaust, friction, factor, extra) = (arg(1, 0.65), arg(2, 4.885), arg(3, 0.02), arg(4, 1.0), arg(5, 0.0));
    let length = 0.6226 + extra;
    let mut out = Vec::new();
    println!("rpm | measured % | model %");
    for (rpm, measured, start, duration) in POINTS {
        let mut e = Engine::new(EngineSpec {
            offsets: vec![0.0],
            banks: None,
            bore: 0.089,
            stroke: 0.0795,
            rod: 0.1381,
            compression: 10.5,
            intake_valve: Valve { count: 2.0, diameter: 0.035, max_lift: 0.00914, open: 34.0, close: 32.0, cd, racing_cam: false, racing_port: false },
            exhaust_valve: Valve { count: 2.0, diameter: 0.030, max_lift: 0.00937, open: 61.5, close: 8.0, cd, racing_cam: false, racing_port: false },
            intake: Duct { length, diameter: 0.042, cells: (length * 100.0).round() as usize, wall: Wall { friction, ..Wall::default() } },
            exhaust: Duct { length: exhaust, diameter: 0.0603, cells: (exhaust * 50.0).round() as usize, wall: Wall { friction, temperature: Some(600.0), heat_factor: 1.0 } },
            gamma: 1.35,
            p0: 101325.0,
            t0: 302.0,
            air_t: 302.0,
            inlet: Far::Fixed(101325.0, 302.0),
            outlet: Far::Fixed(101325.0, 302.0),
            burn: Some(Burn { start, duration, a: 5.0, m: 2.0, heat_per_air: 2.9e6 }),
            wall: Some(CylinderWall { temperature: 450.0, factor }),
            port: Some(Port { length: 0.1, temperature: 366.0 }),
            rpm,
        });
        let Some((c, _, settled)) = e.settle(1e-3, 120) else {
            println!("{rpm} | {measured} | broke down");
            continue;
        };
        out.push((measured, 100.0 * c.filling));
        println!("{rpm} | {measured:.1} | {:.1}{}", 100.0 * c.filling, if settled { "" } else { "*" });
        if let Some(w) = WAVES.iter().find(|w| w.0 == rpm) {
            let tap = e.intake(0).cells() - 1 - (0.2465 / e.intake(0).dx) as usize;
            let (mut low, mut high, mut peak) = (f64::MAX, f64::MIN, (0.0, 0.0));
            // One more cycle, from bottom dead centre: angles 180 to 900.
            let from = e.angle;
            for d in 1..=720 {
                e.advance(from + d as f64, &mut Cycle::default());
                let (p, deg) = (e.intake(0).state(tap).p / 1e5, (e.angle).rem_euclid(720.0));
                low = low.min(p);
                high = high.max(p);
                if (450.0..630.0).contains(&deg) && p > peak.1 {
                    peak = (deg, p);
                }
            }
            println!("   runner pressure, bar: measured {:.2} to {:.2}, intake peak at {}; model {low:.2} to {high:.2}, at {}", w.1, w.2, w.3, peak.0);
        }
    }
    let n = out.len() as f64;
    let mean = |f: &dyn Fn(&(f64, f64)) -> f64| out.iter().map(f).sum::<f64>() / n;
    let (a, b) = (mean(&|o| o.0), mean(&|o| o.1));
    let (va, vb, ab) = (mean(&|o| (o.0 - a).powi(2)), mean(&|o| (o.1 - b).powi(2)), mean(&|o| (o.0 - a) * (o.1 - b)));
    println!("mean {a:.1} / {b:.1}; spread {:.1} / {:.1}; rms error {:.1}; over its mean {:.1} %; correlation {:.2}",
        va.sqrt(), vb.sqrt(), mean(&|o| (o.0 - o.1).powi(2)).sqrt(), 100.0 * mean(&|o| (o.0 / a - o.1 / b).powi(2)).sqrt(), ab / (va * vb).sqrt());
}
