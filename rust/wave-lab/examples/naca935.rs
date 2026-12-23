//! The single-cylinder engine of Boden and Schecter, "Dynamics of the inlet system of a four-stroke
//! engine", NACA TN 935 (1944): indicated mean pressure (as a stand-in for the air drawn in) and
//! pressure swing in the inlet pipe against the pipe's length.
//! `cargo run --release --example naca935 [exhaust pipe m] [valve cd] [added inlet length m] [friction]`
//!
//! From the note: 5 x 7 in, compression 5, inlet pipe 2.56 in, lifts 0.312 and 0.275 in, both
//! valves open and shut 25 degrees outside the dead centres. Scaled off the sections in NACA
//! Report 250 (the same engine): two 1.95 in valves a side, rod 11.8 in. Not published, assumed:
//! the lift law, the flow coefficient, the exhaust pipe, wall temperatures. The inlet length is
//! read as valve to mouth (the shortest, 6 in, is the port).

use wave_lab::cylinder::{Burn, Cycle, CylinderWall, Duct, Engine, EngineSpec, Far, Port, Valve};
use wave_lab::pipe::Wall;

const INCH: f64 = 0.0254;

/// rpm, then length (in), mean pressure (psi, printed in figures 8 and 9) and the swing of the
/// pipe's pressure (psi peak to peak, read off figure 8; 0: not read).
type Set = (f64, &'static [(f64, f64, f64)]);
const SETS: [Set; 2] = [
    (1600.0, &[(44.0, 147.5, 4.3), (49.0, 155.0, 5.3), (54.0, 152.0, 4.8), (59.0, 160.5, 7.2), (64.0, 153.0, 6.5), (69.0, 154.5, 7.9), (76.0, 155.0, 9.8), (81.0, 149.0, 9.8), (86.0, 141.0, 7.7)]),
    (1220.0, &[(58.0, 155.0, 0.0), (63.0, 160.0, 0.0), (68.0, 158.0, 0.0), (73.0, 157.5, 0.0), (78.0, 170.0, 0.0), (83.0, 165.5, 0.0), (93.0, 155.0, 0.0), (98.0, 159.5, 0.0), (103.0, 169.0, 0.0), (108.0, 166.0, 0.0), (113.0, 156.0, 0.0), (118.0, 152.5, 0.0)]),
];

fn main() {
    let arg = |i: usize, d: f64| std::env::args().nth(i).and_then(|a| a.parse().ok()).unwrap_or(d);
    let (exhaust, cd, extra, friction) = (arg(1, 0.6), arg(2, 0.65), arg(3, 0.0), arg(4, 0.02));
    for (rpm, rows) in SETS {
        let mut out = Vec::new();
        for &(inches, _, _) in rows {
            let length = inches * INCH + extra;
            let valve = |lift: f64| Valve { count: 2.0, diameter: 1.95 * INCH, max_lift: lift * INCH, open: 25.0, close: 25.0, cd, racing_cam: false, racing_port: false };
            let mut e = Engine::new(EngineSpec {
                offsets: vec![0.0],
                banks: None,
                bore: 5.0 * INCH,
                stroke: 7.0 * INCH,
                rod: 11.8 * INCH,
                compression: 5.0,
                intake_valve: valve(0.312),
                exhaust_valve: valve(0.275),
                intake: Duct { length, diameter: 2.56 * INCH, cells: (length * 60.0).round() as usize, wall: Wall { friction, ..Wall::default() } },
                exhaust: Duct { length: exhaust, diameter: 2.56 * INCH, cells: ((exhaust * 60.0).round() as usize).max(8), wall: Wall { friction, temperature: Some(600.0), heat_factor: 1.0 } },
                gamma: 1.35,
                p0: 101325.0,
                t0: 298.15,
                air_t: 298.15,
                inlet: Far::Fixed(101325.0, 298.15),
                outlet: Far::Fixed(101325.0, 298.15),
                burn: Some(Burn { start: -20.0, duration: 50.0, a: 5.0, m: 2.0, heat_per_air: 2.9e6 }),
                wall: Some(CylinderWall { temperature: 450.0, factor: 1.4 }),
                port: Some(Port { length: 0.1, temperature: 400.0 }),
                rpm,
            });
            let Some((c, _, settled)) = e.settle(1e-3, 80) else { continue };
            // One more cycle, watching the pressure 5 in from the valve (the indicator's place).
            let tap = e.intake(0).cells() - 1 - (5.0 * INCH / e.intake(0).dx) as usize;
            let (mut low, mut high) = (f64::MAX, f64::MIN);
            let from = e.angle;
            for d in 1..=720 {
                e.advance(from + d as f64, &mut Cycle::default());
                let p = e.intake(0).state(tap).p;
                low = low.min(p);
                high = high.max(p);
            }
            out.push((c.filling, (high - low) / 6894.76, settled));
        }
        let mean = |v: Vec<f64>| v.iter().sum::<f64>() / v.len() as f64;
        let (measured, model) = (mean(rows.iter().map(|r| r.1).collect()), mean(out.iter().map(|o| o.0).collect()));
        println!("{rpm} rpm, mean filling {model:.3}\nlength(in) | measured mep/mean | filling/mean | measured swing psi | swing psi");
        for (r, o) in rows.iter().zip(&out) {
            println!("{} | {:.3} | {:.3}{} | {:.1} | {:.1}", r.0, r.1 / measured, o.0 / model, if o.2 { "" } else { "*" }, r.2, o.1);
        }
        let dev = mean(rows.iter().zip(&out).map(|(r, o)| (r.1 / measured - o.0 / model).powi(2)).collect()).sqrt();
        println!("rms deviation {:.1} %", 100.0 * dev);
    }
}
