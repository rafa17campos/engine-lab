//! Ideal-gas thermodynamics: NASA 7-coefficient species (GRI-Mech 3.0, absolute
//! enthalpies), fuel vapours with a quadratic cp, and the mixture model every gas volume
//! uses (species masses + absolute internal energy). Mirrors src/core/thermo.

use crate::jsmath as m;

/// A temperature correction this small, K, is the last one: what it leaves goes with its square (some 1e-8 K).
const NEWTON_LAST: f64 = 1e-2;

pub const R_UNIVERSAL: f64 = 8.314462618;
pub const T_REF: f64 = 298.15;
pub const NS: usize = 7;
pub const I_N2: usize = 0;
pub const I_O2: usize = 1;
pub const I_CO2: usize = 2;
pub const I_H2O: usize = 3;
pub const I_CO: usize = 4;
pub const I_H2: usize = 5;
pub const I_FUEL: usize = 6;
pub const N2_PER_O2: f64 = 0.79 / 0.21;

pub type Nasa7 = [f64; 7];

#[derive(Clone, Debug)]
pub enum Thermo {
    Nasa { low: Nasa7, high: Nasa7, t_mid: f64 },
    /// cp/R = a + bT + cT² up to the parabola's peak, constant above it.
    Quadratic { hf_r: f64, a: f64, b: f64, c: f64, t_peak: f64, cp_peak: f64 },
}

#[derive(Clone, Debug)]
pub struct Species {
    pub molar_mass: f64,
    pub thermo: Thermo,
}

impl Species {
    fn nasa(molar_mass: f64, low: Nasa7, high: Nasa7) -> Self {
        Species { molar_mass, thermo: Thermo::Nasa { low, high, t_mid: 1000.0 } }
    }

    fn quadratic(molar_mass: f64, hf_jmol: f64, a: f64, b: f64, c: f64) -> Self {
        let t_peak = if c < 0.0 { -b / (2.0 * c) } else { f64::INFINITY };
        let cp_peak = a + b * t_peak + c * t_peak * t_peak;
        Species { molar_mass, thermo: Thermo::Quadratic { hf_r: hf_jmol / R_UNIVERSAL, a, b, c, t_peak, cp_peak } }
    }

    #[inline]
    pub fn cp_r(&self, t: f64) -> f64 {
        match &self.thermo {
            Thermo::Nasa { low, high, t_mid } => {
                let a = if t < *t_mid { low } else { high };
                a[0] + t * (a[1] + t * (a[2] + t * (a[3] + t * a[4])))
            }
            Thermo::Quadratic { a, b, c, t_peak, cp_peak, .. } => {
                if t <= *t_peak { a + b * t + c * t * t } else { *cp_peak }
            }
        }
    }

    #[inline]
    pub fn h_r(&self, t: f64) -> f64 {
        match &self.thermo {
            Thermo::Nasa { low, high, t_mid } => {
                let a = if t < *t_mid { low } else { high };
                t * (a[0] + t * (a[1] / 2.0 + t * (a[2] / 3.0 + t * (a[3] / 4.0 + (t * a[4]) / 5.0)))) + a[5]
            }
            Thermo::Quadratic { hf_r, a, b, c, t_peak, cp_peak } => {
                let integral = |t: f64| a * t + (b * t * t) / 2.0 + (c * t * t * t) / 3.0;
                if t <= *t_peak {
                    hf_r + integral(t) - integral(T_REF)
                } else {
                    hf_r + integral(*t_peak) - integral(T_REF) + cp_peak * (t - t_peak)
                }
            }
        }
    }
}

pub fn n2() -> Species {
    Species::nasa(0.0280134, [3.298677, 1.4082404e-3, -3.963222e-6, 5.641515e-9, -2.444854e-12, -1020.8999, 3.950372], [2.92664, 1.4879768e-3, -5.68476e-7, 1.0097038e-10, -6.753351e-15, -922.7977, 5.980528])
}
pub fn o2() -> Species {
    Species::nasa(0.0319988, [3.78245636, -2.99673416e-3, 9.84730201e-6, -9.68129509e-9, 3.24372837e-12, -1063.94356, 3.65767573], [3.28253784, 1.48308754e-3, -7.57966669e-7, 2.09470555e-10, -2.16717794e-14, -1088.45772, 5.45323129])
}
pub fn co2() -> Species {
    Species::nasa(0.0440095, [2.35677352, 8.98459677e-3, -7.12356269e-6, 2.45919022e-9, -1.43699548e-13, -48371.9697, 9.90105222], [3.85746029, 4.41437026e-3, -2.21481404e-6, 5.23490188e-10, -4.72084164e-14, -48759.166, 2.27163806])
}
pub fn h2o() -> Species {
    Species::nasa(0.0180153, [4.19864056, -2.0364341e-3, 6.52040211e-6, -5.48797062e-9, 1.77197817e-12, -30293.7267, -0.849032208], [3.03399249, 2.17691804e-3, -1.64072518e-7, -9.7041987e-11, 1.68200992e-14, -30004.2971, 4.9667701])
}
pub fn co() -> Species {
    Species::nasa(0.0280101, [3.57953347, -6.1035368e-4, 1.01681433e-6, 9.07005884e-10, -9.04424499e-13, -14344.086, 3.50840928], [2.71518561, 2.06252743e-3, -9.98825771e-7, 2.30053008e-10, -2.03647716e-14, -14151.8724, 7.81868772])
}
pub fn h2() -> Species {
    Species::nasa(0.00201588, [2.34433112, 7.98052075e-3, -1.9478151e-5, 2.01572094e-8, -7.37611761e-12, -917.935173, 0.683010238], [3.3372792, -4.94024731e-5, 4.99456778e-7, -1.79566394e-10, 2.00255376e-14, -950.158922, -3.20502331])
}

#[derive(Clone, Debug)]
pub struct FlameSpeed {
    pub bm: f64,
    pub bphi: f64,
    pub phi_m: f64,
}

#[derive(Clone, Debug)]
pub struct Fuel {
    pub c: f64,
    pub h: f64,
    pub o: f64,
    pub thermo: Species,
    pub flame_speed: FlameSpeed,
    pub latent_heat: f64,
    pub compression_ignition: bool,
    pub default_cetane: Option<f64>,
    pub liquid_density: Option<f64>,
}

pub fn fuel(id: &str) -> Option<Fuel> {
    match id {
        "gasoline" => Some(Fuel {
            c: 8.0,
            h: 15.0,
            o: 0.0,
            thermo: Species::quadratic(0.1112047, -118.8e3, -0.5286, 0.087714, -3.4286e-5),
            flame_speed: FlameSpeed { bm: 0.2632, bphi: -0.8472, phi_m: 1.13 },
            latent_heat: 350e3,
            compression_ignition: false,
            default_cetane: None,
            liquid_density: None,
        }),
        "diesel" => Some(Fuel {
            c: 12.0,
            h: 23.0,
            o: 0.0,
            thermo: Species::quadratic(0.167316, -292.0e3, -0.5286 * 1.5, 0.087714 * 1.5, -3.4286e-5 * 1.5),
            flame_speed: FlameSpeed { bm: 0.2632, bphi: -0.8472, phi_m: 1.13 },
            latent_heat: 250e3,
            compression_ignition: true,
            default_cetane: Some(52.0),
            liquid_density: Some(830.0),
        }),
        _ => None,
    }
}

/// Output of `GasModel::state_from_energy` (totals for the whole volume).
#[derive(Clone, Copy, Debug, Default)]
pub struct MixtureState {
    pub t: f64,
    pub moles: f64,
    pub mass: f64,
    pub cp: f64,
    pub h: f64,
}

pub type Composition = [f64; NS];

pub struct GasModel {
    pub fuel: Fuel,
    pub species: Vec<Species>,
    pub molar_mass: [f64; NS],
    coef: [f64; 6 * 14],
}

impl GasModel {
    pub fn new(fuel: Fuel) -> Self {
        let species = vec![n2(), o2(), co2(), h2o(), co(), h2(), fuel.thermo.clone()];
        let mut molar_mass = [0.0; NS];
        for k in 0..NS {
            molar_mass[k] = species[k].molar_mass;
        }
        let mut coef = [0.0; 6 * 14];
        for k in 0..6 {
            if let Thermo::Nasa { low, high, .. } = &species[k].thermo {
                coef[k * 14..k * 14 + 7].copy_from_slice(low);
                coef[k * 14 + 7..k * 14 + 14].copy_from_slice(high);
            }
        }
        GasModel { fuel, species, molar_mass, coef }
    }

    /// The mixture's NASA polynomial (a1..a6) of one temperature range, summed over species 0..5.
    #[inline]
    fn sum_poly(&self, moles: &[f64; 6], high: bool) -> [f64; 6] {
        let shift = if high { 7 } else { 0 };
        let mut a = [0.0f64; 6];
        for k in 0..6 {
            let nk = moles[k];
            if nk == 0.0 {
                continue;
            }
            let row: &[f64; 6] = self.coef[k * 14 + shift..k * 14 + shift + 6].try_into().unwrap();
            for j in 0..6 {
                a[j] += nk * row[j];
            }
        }
        a
    }

    /// Temperature from internal energy plus the properties the solver needs, in one pass: the
    /// mixture's NASA polynomial is summed once (only the range the temperature is in; the fuel is
    /// added separately) and the last correction is applied without another pass, the enthalpy
    /// and the heat capacity following it along their slopes.
    pub fn state_from_energy(&self, m: &[f64], off: usize, u: f64, guess: f64) -> MixtureState {
        let m: &[f64; NS] = m[off..off + NS].try_into().unwrap();
        let mut moles = [0.0f64; 6];
        for k in 0..6 {
            moles[k] = m[k] / self.molar_mass[k];
        }
        let mut n = 0.0;
        let mut mass = 0.0;
        for k in 0..6 {
            mass += m[k];
            n += moles[k];
        }
        let mf = m[6];
        mass += mf;
        let nf = mf / self.molar_mass[6];
        n += nf;
        let fuel = &self.species[6];
        let ur = u / R_UNIVERSAL;
        let mut t = m::min(m::max(guess, 150.0), 5000.0);
        let mut h_r = 0.0;
        let mut cp_r = 0.0;
        let mut high = !(t < 1000.0);
        let mut a = self.sum_poly(&moles, high);
        for _ in 0..30 {
            if high != !(t < 1000.0) {
                high = !high;
                a = self.sum_poly(&moles, high);
            }
            cp_r = a[0] + t * (a[1] + t * (a[2] + t * (a[3] + t * a[4])));
            h_r = t * (a[0] + t * (a[1] / 2.0 + t * (a[2] / 3.0 + t * (a[3] / 4.0 + (t * a[4]) / 5.0)))) + a[5];
            if nf > 0.0 {
                cp_r += nf * fuel.cp_r(t);
                h_r += nf * fuel.h_r(t);
            }
            let f = h_r - n * t - ur;
            let dt = f / (cp_r - n);
            if n <= 0.0 {
                break;
            }
            if dt.abs() < NEWTON_LAST {
                t -= dt;
                h_r -= cp_r * dt;
                cp_r -= (a[1] + t * (2.0 * a[2] + t * (3.0 * a[3] + t * 4.0 * a[4]))) * dt;
                break;
            }
            t -= dt;
            if t < 100.0 {
                t = 100.0;
            }
            if t > 6000.0 {
                t = 6000.0;
            }
        }
        MixtureState { t, moles: n, mass, cp: cp_r * R_UNIVERSAL, h: h_r * R_UNIVERSAL }
    }

    #[inline]
    pub fn moles(&self, m: &[f64], off: usize) -> f64 {
        let mut n = 0.0;
        for k in 0..NS {
            n += m[off + k] / self.molar_mass[k];
        }
        n
    }

    #[inline]
    pub fn mass(&self, m: &[f64], off: usize) -> f64 {
        let mut s = 0.0;
        for k in 0..NS {
            s += m[off + k];
        }
        s
    }

    pub fn internal_energy(&self, m: &[f64], t: f64, off: usize) -> f64 {
        let mut u = 0.0;
        for k in 0..NS {
            u += (m[off + k] / self.molar_mass[k]) * (self.species[k].h_r(t) - t);
        }
        u * R_UNIVERSAL
    }

    pub fn enthalpy(&self, m: &[f64], t: f64, off: usize) -> f64 {
        let mut h = 0.0;
        for k in 0..NS {
            h += (m[off + k] / self.molar_mass[k]) * self.species[k].h_r(t);
        }
        h * R_UNIVERSAL
    }

    pub fn heat_capacity_p(&self, m: &[f64], t: f64, off: usize) -> f64 {
        let mut c = 0.0;
        for k in 0..NS {
            c += (m[off + k] / self.molar_mass[k]) * self.species[k].cp_r(t);
        }
        c * R_UNIVERSAL
    }

    pub fn stoich_o2(&self) -> f64 {
        let f = &self.fuel;
        f.c + f.h / 4.0 - f.o / 2.0
    }

    pub fn stoich_afr(&self) -> f64 {
        let n_o2 = self.stoich_o2();
        let air = n_o2 * (self.molar_mass[I_O2] + N2_PER_O2 * self.molar_mass[I_N2]);
        air / self.molar_mass[I_FUEL]
    }

    /// Unit-mass fresh charge (air + vaporised fuel) at equivalence ratio phi.
    pub fn fresh_charge(&self, phi: f64) -> Composition {
        let mut n = [0.0; NS];
        if phi > 0.0 {
            n[I_O2] = self.stoich_o2() / phi;
            n[I_N2] = n[I_O2] * N2_PER_O2;
            n[I_FUEL] = 1.0;
        } else {
            n[I_O2] = 0.21;
            n[I_N2] = 0.79;
        }
        let mut mm = [0.0; NS];
        for k in 0..NS {
            mm[k] = n[k] * self.molar_mass[k];
        }
        let total = self.mass(&mm, 0);
        for k in 0..NS {
            mm[k] /= total;
        }
        mm
    }

    /// Moles of each species changed when one mole of fuel burns with `o2_available` moles
    /// of O2 per mole of fuel (lean: complete; rich: water-gas shift with K = 3.5).
    pub fn reaction_per_mole_fuel(&self, o2_available: f64) -> Composition {
        let (x, y, z) = (self.fuel.c, self.fuel.h, self.fuel.o);
        let s = self.stoich_o2();
        let mut nu = [0.0; NS];
        nu[I_FUEL] = -1.0;
        if o2_available >= s {
            nu[I_O2] = -s;
            nu[I_CO2] = x;
            nu[I_H2O] = y / 2.0;
            return nu;
        }
        let a = m::max(o2_available, 0.0);
        let k = 3.5;
        let c0 = 2.0 * a + z - x;
        let aa = 1.0 - k;
        let bb = k * c0 - c0 - x - (k * y) / 2.0;
        let cc = c0 * x;
        let disc = m::sqrt(m::max(bb * bb - 4.0 * aa * cc, 0.0));
        let mut b = (-bb - disc) / (2.0 * aa);
        if !(b >= 0.0 && b <= x) {
            b = (-bb + disc) / (2.0 * aa);
        }
        b = m::min(m::max(b, 0.0), x);
        let d = m::min(m::max(c0 - b, 0.0), y / 2.0);
        nu[I_O2] = -a;
        nu[I_CO2] = b;
        nu[I_CO] = x - b;
        nu[I_H2O] = d;
        nu[I_H2] = y / 2.0 - d;
        nu
    }

    pub fn lower_heating_value(&self) -> f64 {
        let nu = self.reaction_per_mole_fuel(self.stoich_o2());
        let mut dh = 0.0;
        for k in 0..NS {
            dh += nu[k] * self.species[k].h_r(298.15);
        }
        (-dh * R_UNIVERSAL) / self.molar_mass[I_FUEL]
    }

    pub fn heating_value(&self, liquid: bool) -> f64 {
        self.lower_heating_value() - if liquid { self.fuel.latent_heat } else { 0.0 }
    }
}
