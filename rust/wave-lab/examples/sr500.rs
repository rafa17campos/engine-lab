//! Filling of a Yamaha SR500 (the engine simulator's preset) with its pipes open to the air, by
//! speed, as each loss is added:
//! `cargo run --release --example sr500 [heat J per kg of air] [cells per 10 cm]`.

use wave_lab::cylinder::{Burn, CylinderWall, Duct, Engine, EngineSpec, Far, Port, Valve};
use wave_lab::pipe::Wall;

const LOSSES: [&str; 5] = ["none", "+pipe friction", "+exhaust pipe heat", "+cylinder heat x1.4", "+port heat"];

fn main() {
    let arg = |i: usize, d: f64| std::env::args().nth(i).and_then(|a| a.parse().ok()).unwrap_or(d);
    let (heat, density) = (arg(1, 2.976e6), arg(2, 10.0));
    let cells = |length: f64| (length * 10.0 * density).round() as usize;
    println!("filling by rpm (*: did not settle)\nrpm {}", LOSSES.join(" | "));
    for rpm in (1500..=7500).step_by(500) {
        print!("{rpm}");
        for level in 0..LOSSES.len() {
            let friction = if level >= 1 { 0.02 } else { 0.0 };
            let mut e = Engine::new(EngineSpec {
                offsets: vec![0.0],
                banks: None,
                bore: 0.087,
                stroke: 0.084,
                rod: 0.14,
                compression: 9.0,
                intake_valve: Valve { count: 1.0, diameter: 0.041, max_lift: 0.0095, open: 30.0, close: 65.0, cd: 0.65, racing_cam: false, racing_port: false },
                exhaust_valve: Valve { count: 1.0, diameter: 0.035, max_lift: 0.009, open: 65.0, close: 30.0, cd: 0.65, racing_cam: false, racing_port: false },
                intake: Duct { length: 0.3, diameter: 0.034, cells: cells(0.3), wall: Wall { friction, ..Wall::default() } },
                exhaust: Duct { length: 0.8, diameter: 0.038, cells: cells(0.8), wall: Wall { friction, temperature: (level >= 2).then_some(600.0), heat_factor: 1.0 } },
                gamma: 1.35,
                p0: 101325.0,
                t0: 298.15,
                air_t: 298.15,
                inlet: Far::Fixed(101325.0, 298.15),
                outlet: Far::Fixed(101325.0, 298.15),
                burn: Some(Burn { start: -14.0, duration: 50.0, a: 5.0, m: 2.0, heat_per_air: heat }),
                wall: Some(CylinderWall { temperature: 480.0, factor: if level >= 3 { 1.4 } else { 1.0 } }),
                port: (level >= 4).then_some(Port { length: 0.1, temperature: 400.0 }),
                rpm: rpm as f64,
            });
            match e.settle(1e-3, 80) {
                Some((c, _, ok)) => print!(" | {:.3}{}", c.filling, if ok { "" } else { "*" }),
                None => print!(" | broke down"),
            }
        }
        println!();
    }
}
