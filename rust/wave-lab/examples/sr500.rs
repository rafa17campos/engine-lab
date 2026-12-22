//! Filling of a Yamaha SR500 (the engine simulator's preset) with its pipes open to the air, by
//! speed: `cargo run --release --example sr500 [heat J per kg of air] [cells per 10 cm]`.

use std::time::Instant;
use wave_lab::cylinder::{Burn, Duct, Engine, EngineSpec, Valve};

fn main() {
    let arg = |i: usize, d: f64| std::env::args().nth(i).and_then(|a| a.parse().ok()).unwrap_or(d);
    let (heat, density) = (arg(1, 2.7e6), arg(2, 10.0));
    let cells = |length: f64| (length * 10.0 * density).round() as usize;
    println!("rpm filling imep(bar) pmax(bar) cycles settled seconds");
    for rpm in (1500..=7500).step_by(500) {
        let started = Instant::now();
        let mut e = Engine::new(EngineSpec {
            bore: 0.087,
            stroke: 0.084,
            rod: 0.14,
            compression: 9.0,
            intake_valve: Valve { count: 1.0, diameter: 0.041, max_lift: 0.0095, open: 30.0, close: 65.0, cd: 0.65 },
            exhaust_valve: Valve { count: 1.0, diameter: 0.035, max_lift: 0.009, open: 65.0, close: 30.0, cd: 0.65 },
            intake: Duct { length: 0.3, diameter: 0.034, cells: cells(0.3) },
            exhaust: Duct { length: 0.8, diameter: 0.038, cells: cells(0.8) },
            gamma: 1.35,
            p0: 101325.0,
            t0: 298.15,
            burn: Some(Burn { start: -14.0, duration: 50.0, a: 5.0, m: 2.0, heat_per_air: heat }),
            wall: Some(480.0),
            rpm: rpm as f64,
        });
        match e.settle(1e-3, 80) {
            Some((c, n, ok)) => println!("{rpm} {:.3} {:.2} {:.1} {n} {ok} {:.2}", c.filling, c.work / e.spec.swept() / 1e5, c.peak_pressure / 1e5, started.elapsed().as_secs_f64()),
            None => println!("{rpm} broke down"),
        }
    }
}
