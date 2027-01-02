# Engine lab

An interactive four-stroke engine simulator for learning how engine parameters
affect the cycle, torque, power, efficiency and knock, for petrol and diesel engines. Runs entirely in the
browser: React UI, physics in Web Workers. The physics core is written twice: the
TypeScript reference (`src/core`) and a Rust port compiled to WebAssembly
(`rust/engine-core`), which the app runs; both give the same numbers bit for bit.
There is no server: everything, the optional chat assistant included, runs in the page.

## What you can do

Someone who opens it for the first time gets the **simple mode**: one screen for people who know
nothing about engines, with five of them to choose from, an accelerator and an engine speed to
move, three figures, a few plain sentences about what is going on, and experiments that show what
changed and why. It runs the same simulator, always in its quick mode. Another button takes the
engine out on the road: the [real-time driving](#driving-in-real-time) of the complete mode with
only a dial, two pedals and gears that change by themselves. With an experiment that changes the
engine on, it has to be learned first, or can be driven without the change. A button leads to the
complete mode, described below, with the same engine loaded, and another one back; the app
remembers which was used last.

Pick a preset (real engines, from a 500 cc single to Formula 1 V8, V10 and V12) or set every
parameter in the sidebar: geometry and cylinder layout, valves and cams, pipes, turbo,
fuel and injection, EGR, aftertreatment, ECU. Engines export and import as JSON files. In
English or Spanish. The tabs:

- **Cycle**: one operating point in detail: the p-V diagram against the textbook cycles,
  cylinder pressure, valve lift, combustion progress, gas temperatures, the pressure waves
  in the runners, the plausibility checks. Three drawings follow the crank: a cutaway of
  one cylinder, the whole engine (crankpins, the firing diagram, any cylinder enlarged)
  and the gas path from air filter to tailpipe; click a part for its figures and settings.
- **Dyno**, **Spark sweep**, **Turbo response** (pedal step, turbo lag), **Energy** (where
  the fuel goes), **Emissions**, **Textbook vs reality** (the loss ladder from the ideal
  cycle), **Balance** (free forces and moments, crank torque).
- **ECU**: the maps as editable heat maps, live readouts, and automatic calibration for a
  goal (economy, power, stage 1), with precalculated results for the presets.
- **Live pedal**: drive the engine in a car in real time, on its learned map: pedals, gears
  (automatic or by hand) and sound, with the keyboard or with two thumbs on a phone. Or the full
  model: draw the pedal and the engine runs cycle by cycle with free speed, in gear or in neutral,
  with gear changes and six gearbox types, then plays back with sound.
- **Performance & economy**: 0-100 km/h, elasticity, top speed, and routes (WLTP, NEDC, a
  mountain pass, a cruise, a circuit) driven three ways for consumption, CO₂ and
  pollutants; the drive can be listened to.
- **Diagnosis**: what would stop or break the engine across its speed range, and a
  repair assistant that tries a tuner's changes and keeps those that help.

From the header, **Design** sizes a new engine from what it is for and the power wanted,
explaining each decision. The **chat assistant** (bring your own Anthropic or OpenRouter
key; it stays in the browser and goes only to that provider) uses the same tools: it reads
and changes the engine, simulates points, diagnoses, repairs, edits ECU maps and designs.

## Physics

A 0D, crank-angle-resolved model (the same family as the "quasi-dimensional"
tools used in industry before 1D gas dynamics):

- **Network of gas volumes**: fixed-state reservoirs, intake/exhaust plenums and
  cylinders, joined by compressible-flow restrictions (throttle, valves,
  tailpipe). Each volume stores species masses and absolute internal energy, and
  the whole system is integrated with RK4 in crank angle, in steps of 0.5° at high speed. At low
  speed a degree lasts longer and the step shortens (0.25° to 0.05°). While a point settles the step only has
  to be stable: at most 60 µs, and √2 times what a wave takes to cross a runner segment, beyond which it
  blows up. The last cycles go on one short enough to carry the waves well, 0.4 times that
  crossing: the filling is then within 0.25 % of that of a 0.1° step, where the stable one alone was up
  to 6 % short in the turbo engines at 1000 rpm and 10 % in the racing ones at 3000. Transients (the live pedal,
  turbo response) go on the stable one.
- **Cylinder layout**: in line, V (any bank angle) or boxer. The firing comes from the
  geometry: a cylinder is at TDC when its crankpin points along its own axis, and the cam
  picks one of every two such passes (the most even choice). With split crankpins the engine
  fires evenly in its firing order at any V angle; with shared pins (one per pair, laid out
  as an in-line crank of half the cylinders) it fires evenly only at the angle that suits
  the crank, otherwise unevenly (a 90° V-twin at 270°/450°, a 90° V6 at 90°/150°, a 90° V10
  at 54°/72°/90°); a V8 can also have the cross-plane crank. Two banks get two exhaust
  collectors (see the limitations).
- **Balance** (its own tab, computed from the run, not part of the cycle): free forces and
  moments of the reciprocating masses (piston, pin, rings and a third of the rod, estimated
  from bore and stroke or typed in), first and second order, each split into the vector
  turning with the crank (crank counterweights cancel it) and the one turning against it
  (a balance shaft at crank speed; the second order needs shafts at twice crank speed).
  Rotating masses are taken as fully counterweighted, cylinders 1.25 bores apart. It gives
  the textbook results: an inline four's 4λ second-order force, an inline three's √3
  rocking couple, a cross-plane V8's √10 first-order couple, a flat-plane V8's 4√2·λ
  second-order force, nothing for an inline six or a 60° V12. Crank torque over a cycle,
  gas plus piston inertia, from cylinder 1's pressure shifted to each cylinder, and the
  speed swing it gives, δ = ΔE / (J ω²). The tab leads with what two engine mounts, one at each
  end of the block, feel over a turn (counterweights fitted): both pushed together is a free
  force, one against the other a free moment, so an inline three's zero free force with its
  rocking couple is plain to see.
- **Thermodynamics**: NASA 7-coefficient polynomials (GRI-Mech 3.0) with
  *absolute* enthalpies, so combustion heat appears from composition changes and
  energy is conserved by construction. The LHV is derived from the formation enthalpies (petrol's and diesel's are set to give their fuel's measured LHV). Petrol is a C8H15
  surrogate with the figures of the JEC reference fuel (43.2 MJ/kg as liquid, 86.4 % carbon,
  stoichiometric at 14.5); pump E5/E10 carries 1-4 % less energy.
- **Combustion**: Wiebe burn law. Duration scales with engine speed and with the
  Metghalchi-Keck laminar flame speed (λ, temperature, pressure, residual gas).
  Lean, stoichiometric and rich products (water-gas shift equilibrium).
- **Diesel (compression ignition)**: a C12H23 surrogate (LHV 42.85 MJ/kg as liquid).
  No throttle: the pedal asks for a share of the full-load fuel of the engine as configured
  (its boost and smoke limit), rising to twice that from 85 % to 95 % pedal, and a smoke
  limiter caps it to the measured air (λ ≥ the ECU's smoke map; air blown through to the
  exhaust, by an EGR valve held open with the intake above the exhaust, fools it, so the smoke
  warning looks at λ in the cylinder too; the ECU's EGR loop shuts the valve then, once it cannot turn the flow): at full pedal the limiter
  sets the fuel, and a calibrated smoke map or boost does not change the fuel at part pedal, like a
  real driver's-wish map. A map with more boost than the engine is set up with raises it there no further than that boost (below). Common-rail injection from the start of injection at a
  nozzle flow Cd·A·√(2ρΔp) (hole area scales with cylinder size), with the rail at the
  share of its maximum that a BMW N57 holds at that speed and fuel per litre of displacement: at
  full load 39 % at 1000 rpm, 66 % at 2000 and all of it from 3500; with little fuel, 17 % at 1000
  and 41 % at 4400. It never goes under 250 bar (or the maximum, if lower): an assumption, just under the
  305 bar that is the lowest measured there. Ignition when the
  Livengood-Wu integral of the Hardenberg-Hase delay (cetane, p, T; the pressure and temperature
  terms added in the exponent, see the limitations) reaches 1. Watson's
  share of the fuel injected during the delay burns as a premixed spike; the rest burns
  as fast as the spray mixes (Chmela-Orthaber style: turbulent kinetic energy from the
  jet plus port swirl, over the chamber size), slowed by the O2 the burned gas no
  longer has. Emissions: thermal NO in the products of a stoichiometric spray flame at
  its adiabatic temperature (with dissociation) that mix away in 0.263 of the spray's own mixing time (calibrated on the N57); Hiroyasu
  soot formation and oxidation; oxidation catalyst, particulate filter and SCR.
- **Miller cycle**: an intake that closes before BDC (negative closing angle) is just
  valve timing; the model handles it like any other.
- **Wall heat**: Woschni correlation (or adiabatic). The walls sit at the temperature where the
  coolant takes away what the gas gives them (see "Wall temperature" below), or at a fixed one.
- **Friction**: Chen-Flynn FMEP.
- **Knock**: Livengood-Wu integral with the Douaud-Eyzat autoignition delay.
- **Runners**: each intake and exhaust runner is split into lumped segments joined
  by links that integrate the momentum equation (momentum carried by the gas, wall friction,
  sonic mass-flux limit). The segments hold the kinetic energy of the gas as well as its heat,
  and the valves see its total pressure. Ram and wave tuning appear: runner length moves the torque peak.
  A segment is at least 13.5 mm long in the intake and 20 mm in the exhaust, so a very short runner has fewer.
- **EGR**: exhaust plenum to intake plenum through a valve and an optional cooler; with
  the ECU on, a loop moves the valve each cycle to hold the EGR rate its map asks for, and
  shuts it when the boost sits above the exhaust pressure (the flow would go backwards).
  A diesel's ECU makes the pressure difference. With variable geometry it does it with the
  vanes, as the BMW N57 below: at part load its exhaust manifold is 0.2 to 0.35 bar above the
  intake's, the vanes 65-90 % closed and the intake throttle open. Once the valve is open the loop
  closes them beyond what the boost needs, which may take the boost up to 0.3 bar over what
  the pedal asks for (less for EGR targets under 8 %, none under 3 %) and never over the
  full-pedal map (a stage 1's leaves it more room at part pedal); then the intake throttle spends that extra boost, and the manifold never goes
  under the boost asked for. They let go in the reverse order. The driver comes first: the
  loop takes only the air the fuel asked for leaves to spare above the smoke limit, so near full
  load the EGR stays short of its target and the torque stays. After 15 cycles with
  everything spent and less than half the EGR asked for it gives up, and the vanes and the
  throttle go back to the boost, until the target changes by more than two points or the boost asked for by 0.1 bar. Without
  variable geometry there is only the intake throttle, which lets go where closing it could not
  make the gas flow before the air runs out.
- **Intake ports**: the head warms the charge on its way to the valve, with Zapf's
  correlation for flow into the cylinder (Nu = 0.214 Re^0.68 (1 − 0.765 lift/diameter))
  on 0.1 m of port per valve at 400 K: one to two points of volumetric efficiency.
- **Turbocharger**: a shaft with real inertia, integrated every step from the energy
  the turbine gives and the compressor and the bearings take. Bearing friction is viscous,
  P = kω², fitted to measurements on 40-46 mm passenger-car turbos (about 110 W at
  100 000 rpm, 400 W at 190 000; Serrano et al., Energy 2014): a few % of the turbine
  power at load, up to half of it near idle, where a fixed mechanical efficiency would
  leave the rotor almost unbraked (it coasts with a time constant of a few seconds). The turbine is a nozzle between the
  exhaust manifold and the downpipe whose efficiency follows the blade speed ratio
  (zero at standstill, peak 0.72 at U/c_s 0.7). A variable-geometry turbine's peak falls
  away from 60 % vane opening, to 0.54 shut and 0.61 fully open, and its best blade speed
  ratio drops to 0.44 as the vanes close (gas-stand maps of three passenger-car diesel
  VGTs, Serrano et al., Energy Convers. Manage. 2016). Measured over a settled cycle the
  turbo as a whole (compressor × turbine × bearings) gives about 0.45-0.5 at low speed and
  full load, the range published for such engines; at those speeds the time-mean exhaust
  manifold pressure can sit below the boost, as with efficient modern VGTs, and the
  pulses then blow back through an open high-pressure EGR valve (the ECU's loop shuts it
  when the vanes cannot turn that round, and the diagnosis notes the EGR rate it could not reach). The compressor's pressure ratio comes from
  its tip speed (Euler work λU², so the rotor turns at its real speed). The work coefficient λ
  falls along each speed line as the flow grows, as on the measured maps (backswept blades:
  λ = σ − kφ, about 0.65-0.8 by the surge line and 0.4-0.5 at the line's high-flow end), so
  at high flow the wheel spins faster for the same pressure. The efficiency
  falls away from its best flow coefficient to 58 % at the high-flow end of the measured
  speed lines (where Garrett draws the choke line, Turbo Tech 103) and to nothing within 20 %
  more flow past it (choke; as on the GT1749V's extended map). Each
  turbo picks one of three compressor families, every one from a measured map: road, wide
  map (Garrett GT1749V, backswept 49 mm wheel; Shaaban, Univ. Hannover dissertation 2004,
  Fig. A-91: λ = 0.865 − 3.9φ, peak 74 %, built to hold boost on little air for low-rpm
  torque), road, high flow (Garrett GT2052 catalogue map: λ = 0.97 − 3.0φ, peak 77 %, its
  island and surge line at about 1.5 times the flow) and racing (Garrett G25-550:
  λ = 1.06 − 3.8φ, peak 80 %, best flow and choke at higher flow
  coefficients, a maximum of 581 m/s at the tip and ball bearings, whose friction factor of one half is an
  estimate). A turbo with no kind set takes the wide road map. A turbo can also carry a compressor
  of its own: any of the figures that define a kind (the two of the work coefficient, peak
  efficiency, flow at the peak and at the end of the lines, the surge line's place, maximum
  tip speed, bearing friction) replaces the kind's, so a wheel that is not one of the three
  can be entered from its map. The trim (inducer² / exducer², %) scales every flow of the map
  against the measured wheel's, so at a given pressure ratio the flow goes with the inducer
  area: the presets take their real inducers (DW10's GTB1449VZL 36.4 / 49 mm, 1.4 TSI
  31.3 mm, 1.5 eTSI 33.85 mm). The petrol presets take the wide map too: on the GT2052's,
  the 1.4 TSI's full-load line sits past surge at 2000 rpm, which a production match never
  does. Each map's surge line, scaled to the wheel as a flow
  coefficient m/(ρ₁a₁D²), flags operating points with too little air for the pressure ratio:
  the diagnosis calls it damage, the calibration keeps 5 % of flow clear of it. An optional
  air restrictor (the FIA/WRC style brida, a diameter in mm) sits before the compressor as a
  venturi into a small plenum: the throat chokes at sonic speed (Cd 0.98, the diffuser
  recovering 85 % of the throat's pressure drop), so above that flow the compressor draws
  the plenum down and spins faster instead of passing more air. The DW10's own ECU holds
  1.2 bar to 2500 rpm and tapers it to 0.78 at 4800, which is what its rated torque and power take. A PI controller drives the wastegate, or the
  vanes of a variable-geometry turbine, on the boost pressure (a diesel's EGR loop can hold the vanes
  more closed than that, above). The target is the map's at full pedal; a petrol engine's pedal asks for a
  share of it from half pedal up, in proportion, and a diesel's by a curve: 30 / 74 / 97 % at 30 / 50 / 75 % pedal, from 30 % up
  the N57's boost against its fuel at 2000-4000 rpm. What a diesel's map asks for over the boost the engine is set up with (1.4 bar
  on the DW10; a stage 1 goes over it) only comes in from 85 to 95 % pedal, with the full-load fuel. With no boost asked for
  (petrol pedal below half, or no target above ambient) it opens the bypass at the
  actuator's speed (full stroke 0.3 s) instead of chasing a target the compressor can
  never reach (that PI crept to the same place over hundreds of cycles). Steady state means the
  shaft has stopped speeding up, as on a real dyno; the same physics gives turbo lag
  in the pedal-step transient (`pedalStep` in `src/core/analysis.ts`).
- **Starting state** of a cold run (no warm start): air box at the inlet state, intake
  side at the pressure where a part-shut throttle passes what the engine draws, rotor at
  the speed of the boost asked for. Only the path to steady state depends on it: from
  ambient everywhere, the first cycles ran near full load and the air box took hundreds of
  cycles to cool to its steady temperature, so near-closed-throttle points never settled.
- **Steady state**: imep and air within the tolerance from one cycle to the next, and the
  mass, fuel (carbon held as fuel, CO2 and CO) and energy stored in the volumes within three
  tolerances of what goes through a cycle. The balances catch slow drifts the cycle-to-cycle
  test lets through (a rich start mixture washing out of an F1 air box: +2.7 % torque).
- **Sound** (`src/ui/sound.ts`), synthesised in the time domain: each cylinder's
  exhaust pulse in its primary, with pulse-to-pulse and cylinder-to-cylinder
  combustion variation; finite-amplitude steepening (each part travels at
  c + (γ+1)/2·u, so strong pulses approach a shock) along the primaries and then the
  collector and tail; a turbine that passes 40 % of the pulsation, smoothed above
  ~900 Hz, plus the compressor whistle (shaft order and 6-blade passing frequency,
  louder with boost); radiation from the open end as dQ/dt below f = c/(2πa) and as
  Q above it; a silencer low-pass on road exhausts. Loudness follows the physical
  level, square-root compressed. The dyno tab plays a full-throttle pull through the
  sweep's points ending on the rev limiter (steady-state physics at each rpm, no
  turbo lag). Assumed: 0.5 m of collector and tail, the turbine's transmission and
  smoothing, the blade count.
- **ECU** (`src/core/ecu.ts`): maps looked up every cycle from what a real ECU
  measures: engine speed, pedal and the charge (the air the last cycle took in,
  relative to filling the displacement at ambient density). Spark and lambda over
  rpm × charge, boost target over rpm, and for diesel injection start over rpm ×
  pedal (by default later at part load, against the NOx: 2° with no pedal, 5.5° at a quarter, 5° at half and
  2.5° at three quarters) and a smoke limit over rpm. Optional for petrol: a full-pedal mixture over rpm
  that takes over from the lambda map as the pedal goes from 85 % to 95 % (power
  enrichment by throttle position, as real ECUs do). With EGR fitted, an EGR map over
  rpm × pedal sets the EGR rate the ECU aims for, and an integral loop on the measured
  rate moves the valve each cycle (production ECUs close the loop on the air-flow meter):
  with the valve on a map alone, the rate swung with the pressure across it, from 10 to
  32 % at the same opening when the turbine changed. The default asks for none at idle and
  at full pedal (a target of none shuts the valve), 35 / 20 / 5 % at 10 / 50 / 80 % pedal on
  a diesel at low speed, falling with it as on the N57 below (three quarters of that at 2000 rpm, a
  fifth at 3000, none from 4250), and 10-15 % at part load on a petrol engine. With cam phasers (`vvt`: how
  far the intake cam can advance and the exhaust cam retard from the cam card), two cam
  maps over rpm × pedal set where they sit; each cylinder takes a new position
  mid-expansion (90° after firing TDC, both valves shut), so no valve event is skipped.
  The SkyActiv-G, 1KR (intake only), 1.4 TSI and both 1.5 eTSIs have them; their default maps
  keep the cams parked at the cam card, except at full pedal and low speed on a turbo engine with
  direct injection: there both valves open together and the boost, above the exhaust pressure, blows
  the burned gas out (scavenging). The overlap, 30 / 22 / 8° between 1 mm lifts at 1500 / 2000 / 2500 rpm
  and none from 3000, is the one the US EPA measured at full load on a Honda L15B7 1.5 turbo
  (Stuhldreher et al., SAE 2018-01-0319, figs. A.5, A.6 and A.9). The default spark map is the model's own MBT
  estimate (50 % burned at 9° ATDC from its burn-duration correlation and Wiebe);
  closed-loop knock control retards it where the engine knocks. On a steady point
  it homes in on the knock limit by bisection on the settled engine; in a transient
  it works like a real one (+2° per knock event, −0.15° per clean cycle). Rev limiter
  and overrun as fuel cuts (combustion stops that cycle). Every preset ships with a
  calibration (rev limit, full-load enrichment, the 1.4 TSI's boost taper); the ECU
  tab edits the maps, explains how that base calibration is made, and goes back to it.
  Switching an engine to the other fuel gives it that fuel's default maps; the ones it had
  come back with their fuel.
- **Automatic calibration** (`src/core/calibrate.ts`): the maps calibrated by simulation,
  cell by cell across the worker pool, for a goal, like a car's drive modes: economy (least
  fuel per kWh below full pedal, all the power with it floored), power (most torque at every
  pedal) and stage 1 (power with a remap's limits on the same hardware, below). A diesel's
  fuel is set by the pedal, so best torque and least fuel per kWh coincide and its economy
  and power maps came out the same in 46 of 50 cells (measured with earlier physics): diesels get power and stage 1 only.
  With a turbo, first the full-pedal boost at each speed (petrol: tried with the rich
  full-load mixture, knock control giving it its spark; diesel: with the injection up to
  6° later too, a remapper's trade, as the sequential search, boost on the stock timing and
  then timing, left the DW10 at 369 N·m at 2000 rpm where 2.1 bar with 4° less advance gave
  426 within the same peak-pressure limit, both with the physics of that time); then each cell (rpm × pedal): petrol spark for best
  torque held 2° below the knock limit, lambda (power: best torque; economy: λ 1 with a
  catalyst, least fuel per kWh without), after the cams (a grid up to each phaser's range)
  and the EGR rate target (0, 10, 20, 30 %), chosen first with the rest of the ECU on since they
  move the charge (with the pedal floored on a turbo every try starts from the same state, since at low
  speed the turbo can end up spooled or not by where it starts, and the spark goes later if it does not spool by
  itself); diesel start of injection (best torque, which at
  the fuel the pedal sets is also least fuel) and smoke limit. Limits for economy and power: no
  damage warning from the diagnosis, and the margin warnings (exhaust above 980 °C, peak
  pressure, BMEP, visible smoke) clear, compressor tip 20 m/s below the maximum speed its maker allows
  (510 m/s on the road wheels, 561 on the racing one; the 20 m/s are about what holding the
  boost in the thinner air of 600-750 m takes, an assumption: ECUs' reserves are not published); what belongs to the
  operating point (overrun, residual gas at light load) does not count. Stage 1 keeps the
  exhaust and knock limits but goes up to just short of the diagnosis's damage thresholds:
  peak pressure 200 / 137 bar (diesel / petrol; damage at 205 / 140), BMEP 31 / 29 bar
  (32 / 30), compressor tip up to the maximum speed its maker allows (damage past it), diesel smoke λ 1.15. What it would cost (turbo
  life, clutch and dual-mass flywheel, emission approval) is not modelled. On the DW10 the
  surge line holds the stage 1 boost to 1.54 bar at 1500 rpm and the tip speed tapers it
  from 2.17 bar at 2000 to 1.12 at 4800: 401 N·m at 1500, 482 at 2000, 137 kW (186 PS) at
  4500 (the calibration within stock limits gives 431 N·m and 128 kW, 173 PS), against
  400-420 N·m and 185-190 PS for remaps of the real engine. Those run 1.6-1.7 bar at high
  rpm, which this wheel's map needs about 570 m/s for, past the 530 m/s Garrett allows the
  GT1749V the map was measured on; the real engine's own compressor map is not public (see
  the limitations). The model's cylinders also fill 6-12 % better than a measured diesel's
  (calibration section), so on a real engine these boosts would give less. While searching, a
  new value keeps a margin from those limits (exhaust 15 °C, tip 10 m/s, peak pressure,
  BMEP and the diesel smoke lambda 2 %), since blending the cells into maps moves each a little; the value the map
  already has needs only the limits themselves, except the boost. A value changes only
  if it gains more than 0.3 %. A diesel's value whose run does not settle is left out: it can be missing
  injections and burning their fuel a cycle later, which passes for torque. Where none of those tried settles, the map keeps the value it has. The petrol part-pedal cells' charges set the lambda and
  spark map rows (interpolated, held flat beyond; on a turbo the full-pedal cell's later spark
  already holds in the rows between the next cell's charge and its own, which is what lets it
  spool); the full-pedal cells' mixture goes to
  the full-pedal mixture map, so a rich full load does not leak into the part-load rows
  (on an engine without a turbo half pedal fills almost as much as full). Every cell is
  then run again with the assembled maps, so the before/after shown is what applying
  them gives.
- **Live pedal** (`src/core/drive.ts`, the road test): the engine with free speed, cycle by cycle with
  the full model. Each cycle's brake torque speeds the crankshaft up against a car in
  one gear (rolling resistance, aerodynamic drag, the car's mass seen through the
  gearing) or against nothing in neutral. The ECU adds idle speed control (a PI loop on
  the throttle bypass), overrun fuel cut and the rev limiter. Optional gear changes, at a
  set rpm or at the best point, from the full-pedal curve (the learned map's top row when
  there is one, else a sweep across the worker pool): scanning down from the rev limit,
  the highest speed where the next gear still gives more force at the wheels, so a
  torque hump in the middle of the range (the V12's) does not pull the change down to
  it. Down a gear near idle; the automatic boxes (automated manual, dual clutch, seamless)
  also kick down at 90 % pedal or more, straight to the lowest gear that stays 300 rpm under
  its change-up point. Gearbox types:
  - *manual* and *automated manual*: lift and clutch out for the change time, then the
    clutch comes back in with the pedal and slips, up to 1.4× an estimated peak torque,
    with engine and car as two bodies until their speeds meet (momentum kept at the
    lock); the automated one is slower;
  - *dual clutch*: no lift and no gap; the next gear's clutch takes over, its torque
    ramping from the engine's own to full capacity over the hand-over time, and slips
    until the engine has been pulled down to the new speed;
  - *seamless* (racing): both gears engaged for an instant, the engine snapped to the new
    speed by the dogs (momentum kept, the kinetic energy difference lost);
  - *racing sequential*: a short ignition cut with the pedal down, then the dogs;
  - *CVT*: no steps; the ratio moves within the range of the car's gears (full sweep in
    1.5 s) to hold the engine at its peak power speed at full pedal and lower with less
    pedal, with 5 % more loss than gears. The ratio change itself costs force:
    `(m + Je G² η/r²) dv/dt = Te G η/r − Je Ġ v G η/r² − F`.

  Two ECU helpers, each can be switched off. *Torque intervention* (dual clutch, changing
  up): while the next clutch pulls the engine down, the spark is retarded 30° (a diesel
  gets half the fuel), about half the torque, through a simulator input both engines
  share (TS and Rust). The clutch slips for less time and heats less (eTSI: 21.5 → 15.6 kJ
  over two changes; the V12: 27.9 → 13.8 kJ), but the cut torque is heat in the exhaust,
  not drive, so 0–100 is no quicker; a petrol turbo spins up a little from it (the
  anti-lag idea), a diesel's slows. *Throttle blip* (changing down): the throttle opens for
  the torque that would close the gap to the lower gear's speed over three cycles (the
  torque from an opening arrives over that many, the manifold filling), less what the
  engine already gave; a dual clutch or a dog box waits with the drive open (up to 0.4 s)
  until the engine is within 50 rpm, a manual's driver blips during the change time.

  The energy lost in each change (clutch slip or dog impact) is shown in a table.
  Computed in a worker
  (slower than real time, see below), then played back at real speed with sound,
  charts and gauges in step. The sound synthesiser takes each cycle's own exhaust
  pulses, so turbo lag, fuel cuts and knock retard are heard as computed. The tab's other
  half, driving in real time, runs on the learned map: see [Driving in real time](#driving-in-real-time).
- **Diagnosis** (`src/core/diagnostics.ts`, Diagnosis tab): the plausibility checks of each
  point (would it exist, run, or break) run at full pedal across the speed range on the
  worker pool, and are put together: each problem once, at its worst, with the speeds where
  it shows, what to change and why. Besides the single-point checks: knock the ECU cannot
  stop with all its retard (30°), heavy knock retard, a point that settled right at the knock
  limit (a note: the control retards a degree more), and mean effective pressure past what
  road engines carry (petrol 25/30 bar, diesel 28/32). A hot exhaust in the same speeds as the
  knock is shown as its consequence (late spark), not with the usual cure (more advance). The
  SkyActiv-G with a turbo at 2 bar: knock at full retard from 2250 rpm, exhaust above 1050 °C,
  the compressor tip past 600 m/s; a 30 % bigger compressor (cooler charge), 9:1 and 98 RON
  stop the knock.
  Alongside, the temperatures along the gas's way at each speed: outside air, after the
  compressor and the intercooler, intake manifold (mean), the charge as the intake closes,
  the peak mean cylinder gas, the peak burned gas behind the flame (spark engines; the
  diesel flame for diesels), the exhaust manifold (mean) and the walls (a setting). The
  Cycle tab shows the same list for its point.
- **Repair assistant** (`src/core/repair.ts`, Diagnosis tab): for each problem found, the
  changes a tuner would try (compression, octane, intercooler, boost, full-pedal mixture,
  spark or injection timing, turbo sizes, rev limit, overlap, EGR, valve and rod geometry),
  each simulated over the full-pedal range. Greedy: at each step it keeps the change that
  leaves the engine best (problems weighted by severity and by how many speeds they show
  at, less the power lost), if it helps. The steps are shown with before, after and why;
  applying them replays them as rules on the engine being edited.
- **Design from scratch** (`src/core/design.ts`): from a use (city, sporty, turbo petrol,
  turbo diesel, sports motorcycle, racing) and a power, rules of thumb size the engine:
  power per litre, cylinder size and count, bore/stroke, the rev limit from mean piston
  speed, rod ratio, compression for the fuel, valves to the bore, cam timings, runners
  tuned to the peak-power speed, the turbo to the airflow. Each decision says why it suits
  this engine. The draft is simulated and resized (up to twice) if its power is more than
  5 % off, then the repair assistant fixes what would stop or break it.
- **Slow points explain themselves** (`src/core/settling.ts`): `run` logs every cycle
  (mean effective pressure, air, turbo speed and wastegate, knock retard) and reports it live.
  Past 40 cycles the app shows what is still moving: a turbo spooling up or coasting down
  (fitted as a geometric approach: where it ends and in how many cycles), a turbo starved with
  the wastegate already shut, a turbo or engine swinging instead of settling (and whether the
  swing dies out), a rotor running away past its maximum speed with the wastegate wide open, knock
  control still searching. The point shown in the app is not held to the usual cycle limit:
  it runs a cycle at a time (`beginRun`/`advanceRun`/`finishRun`, the same sequence as `run`
  bit for bit) and keeps going until it settles or the user stops it, and then shows the point
  as it is, with the same notes in its diagnosis (a backstop stops it at 5000 cycles).
  With the full model it always starts from cold: a warm start from the previous point
  (`scripts/warm-survey.ts`) was up to 2.5 % off on the presets, slower when the pedal comes up,
  and could end in a different solution on engines with two steady states. The quick mode does start
  from the previous point, within the margins given in its section.
- **Textbook-to-reality ladder** (`src/core/ideal.ts`): the same trapped charge
  through an air-standard Otto (or, for diesel, Diesel) cycle, a fuel-air cycle, then incomplete
  combustion, finite burn, heat loss, gas exchange and friction.

### Quick and full computing

The app has a switch, Quick (the default) or Full, kept in the browser. Quick
(`quickOptions` in `src/core/backend.ts`) settles each steady point to 0.5 % instead of 0.1 %,
ends it on a step half as long again, halves the segments of the intake runners (except on engines
that rev past 9000 rpm, which need them all) and runs the turbo's rotor at 60 % of its inertia.
The inertia is not part of the balance a point settles in, only of how soon it gets there; it can
tip which of two steady states a turbo engine at low speed ends in, and with a much lighter rotor
the boost control of a variable turbine hunts. Each point also starts from the state the one
before it settled in, if the engine still has the same volumes (turning the turbo or the EGR on or
off starts from cold). Against the full model, `scripts/quick-check.ts` gives:

| Quick mode, eleven presets | Faster | Torque off: median | 9 in 10 under | Worst |
|---|---|---|---|---|
| A preset from cold, 66 points | 1.5–3.0× (2.1) | 0.5 % | 1.2 % | 2.2 % |
| After a change to it, 705 points | 1.8–5.6× (3.3) | 0.3 % | 1.2 % | 3.3 % |
| Dyno sweep, 294 points | 1.5–2.6× (1.9) | 0.2 % | 1.1 % | 7.2 % |

Faster is the range between engines and, in brackets, all the points together; the changes include
flooring the pedal from light load and closing the EGR. The points more than 3.3 % off are all
Formula 1 engines at 2500 rpm or less, far below where they run. Outside this set, the 1.5 TSI evo2
is 4 % off at 5750 rpm just past half pedal, where the turbo barely starts to blow.
As a point starts from the one before it, the same settings reached another way can differ within
these margins. A turbo engine at low speed can settle spooled or not: a turbo that has not spooled
hands on its gas but not its rotor speed, so that one that failed to spool does not hold back the next.
Neither does the idling rotor of a point where the pedal asked for no boost, once the next asks for some.
Dyno and spark sweeps do the first in Full too.

The quick dyno runs a point every 250 rpm (500 past 9000 rpm) instead of 100 (250), and a second
sweep starts each speed from the first one's state. In the app, on eight cores and seven presets,
the first sweep is 2.6 to 6.4 times faster than the full one, with peak torque within 3 % and peak
power within 2 %. After a change the second takes from a third less to the same time, except on the
1.5 TSI evo2: half as long again (25 s against 17), as the changed engine settles slowly at 1250 rpm
and below (23 s from cold); repeating that sweep takes 11 s. Features narrower than the
step (a turbo coming in, an intake resonance) come out smoother, up to 10 % between two points on
the DW10's boost knee. A quick point or dyno sweep offers to run again with the full model, which
never starts from an earlier run (within one dyno sweep, each speed does start from the one before).
Live pedal, turbo response, the learned maps and the routes always run full.

The ECU calibration tries the same values in Quick, but only the cells below full pedal are searched
on its options. The boost and the full-pedal cells run full, and so does, a second time, whatever a
limit decides: a cell where one ruled out a better value, and the spark where knock holds it back.
So does a diesel cell where nothing tried settles.
Against a limit, being 1 % off picks a boost a step or two lower (searched all in quick, the turbo
presets lost 5 to 10 % of torque at some speeds), and the quick options find knock 1-2° of spark
earlier. The maps are checked in full. Against the calibrations made in full, cell by cell (torque, or
fuel per kWh at part pedal for economy):

| Calibration in quick | Faster | Loss: mean | Worst cell |
|---|---|---|---|
| 1.5 eTSI, power | 2.0× | 0.02 % | 0.3 % |
| 1.5 TSI evo2, economy | 1.8× | 0.03 % | 1.3 % |
| SkyActiv-G, power | 1.6× | none | 0.4 % |
| DW10, power | not timed | under 0.01 % | 0.7 % |
| DW10, stage 1 | not timed | 0.02 % | 0.8 % |
| SR500, economy | not timed | 0.11 % | 3.2 % (5 N·m) |
| SR500, power | not timed | 0.02 % | 0.7 % |

No more cells end past the limits than in full. For economy the loss is in fuel: with other cams, the
same part pedal can give another torque for the same g/kWh (from 14 % less to 10 % more on the evo2).
The CBR600RR, 1.4 TSI, 1KR and Formula 1 engines have not been measured. Asking for a larger gain
before a value changes (0.5 % instead of 0.3) lost no less. `scripts/calibrate-presets.ts --quick`
gives the losses; the times add up those of every step, on the same machine.

Tried and left out: predicting the knock limit instead of
searching for it (up to 11 % off), leaving out the accurate step (10 %), a dyno read off the learned map
(instant, but up to 27-31 % off between map rows on the CBR600RR's resonances and the turbo
engines' low-speed boost rise), a 1° integration step (diverges at low speed), the adaptive
step (slower on the turbo engines) and an ECU calibration of fewer cells (every other rpm column and
fewer pedals interpolated, fewer candidates: 3-4 times faster but 7 % less full-load torque
and 10 % more part-load fuel than the full one on the 1.5 eTSI).

### Validation

`npm test` checks species data against tabulated values, element and energy
conservation, reversibility of adiabatic motoring, p·V^γ compression, the Otto
efficiency from its own p-V loop, first-law closure of the converged engine cycle
(exact to round-off, storage change included, turbine work included), runner tuning, EGR effects, turbocharger behaviour
(boost threshold, wastegate, variable geometry, intercooler, shaft power balance),
and that a stock engine lands in the range of real naturally aspirated engines
(BMEP, VE, efficiency, peak pressure).

### Known limitations

- Runners are a coarse acoustic discretisation (8 segments in the intake, 4 in the exhaust): resonances are
  right in frequency but approximate in shape. Against 32 and 32 the filling is off by 0.6-0.7 % rms in the road
  engines, 1.3 % in the Cosworths, 1.8 % in the CBR600RR and 3.9 % in the RA121E.
- Single-zone cylinder; the end-gas temperature for knock is estimated
  isentropically. Against a measured engine the knock limit is right at low speed and lets the
  spark go too early above 3500 rpm (see [Knock against a measured engine](#knock-against-a-measured-engine)).
- Fuel injection is lumped: port injection takes 30 % of the latent heat from
  the air (the rest from the port walls), all of it when injected up in the air box, as in the Formula 1 presets; direct injection adds liquid fuel to
  the cylinder at 60° after intake TDC and evaporates it at once. No spray, no
  wall film, no stratified charge. 'Ideal' mode keeps the premixed-vapour
  textbook assumption.
- No dissociation in the single zone's energy balance (peak temperatures slightly high);
  it is only estimated for the emissions and the flame temperatures they use.
- One turbocharger and three compressor maps: each turbo uses one of three measured
  families (GT1749V, GT2052, G25-550) with its work coefficient, efficiency island, choke
  and surge line scaled by wheel size and trim, not the map of the actual part; fixed
  turbine efficiencies, a blade speed characteristic, no turbine housing heat loss. Surge is
  a line the diagnosis checks, not modelled flow: past it the simulated compressor still
  holds its pressure. The efficiency follows a parabola in the flow coefficient, through the
  measured peak and 58 % at the lines' end, rather than the measured islands' shape, and
  the work coefficient a straight line read off drawn maps (good to about 5 %). The
  wastegate petrol presets (1.4 TSI, 1.5 eTSI first evo) run past the end of their
  compressor's map from 5000 rpm, at 31-56 % efficiency, and the diagnosis says so: the
  model engine breathes more freely at high rpm than the real one (it makes its 110 kW on
  0.3-0.6 bar of boost, where the real one needs about twice that), so the wheel turns too
  slowly to pass that air. Nothing between the compressor and the cylinder loses pressure
  here (intercooler, pipes, air filter). The DW10 preset's wheel is the real GTB1449VZL's size on the GT1749V map (no map or
  maximum speed of that turbo is public). On that assumed map its stock full-load line ends just past surge at
  1250 and 1300 rpm (2 and 3 % of flow short of the line), so whether the real one does is not known. A compressor's speed limit here is the
  maximum shaft speed its maker allows, at the wheel's tip: 530 m/s for the wide map
  (206,500 rpm for the GT1749V, taken as a 49 mm wheel; the cast 52 mm GT2052 and GT2252
  give the same, 194,700 and 195,000 rpm) and 581 m/s for the racing one (185,000 rpm, forged
  and machined 60 mm G25-550; Garrett Performance Catalog vol. 9). Past it the maker warns of
  damage and early failure (fatigue, cycle by cycle); no maker publishes the speed a car's
  compressor wheel bursts at, so the model has none, and counts running past the maximum as
  damage. The presets' smaller wheels (40-42 mm) take the same tip speed, an assumption. The diesel's mixing rate is a calibration: against the heat release measured on a
  BMW N57 (see the calibration section) the burn ends within 8° of the measured at 1500-4400
  rpm, earlier than it up to 2500 rpm, where the real engine splits its injection and the model
  injects in one shot; with no pilot injection the pressure also rises harshly (over 15 bar per
  degree, where the diagnosis warns) at full load up to 1500 rpm: 25 at 800, 15.5 at 1500. The
  turbine nozzle sizes are not from data: the wastegate petrol engines spool late (about
  170 N·m at 1500 rpm against 250). The restrictor is a choked venturi with a fixed
  discharge coefficient and pressure recovery; the ball bearings' friction factor is an
  estimate. One exhaust
  collector, so twin-scroll pulse separation is not modelled.
- V and boxer engines share one intake plenum; on the exhaust side each bank has its own
  collector (a quarter of the exhaust volume) and downpipe, joined in a Y (no crossover pipe).
  The banks are otherwise identical: no bank-to-bank differences in breathing or cooling.
- Cam phasers are ideal: any position within their range, taken in full from one cycle to
  the next (each cylinder latches it mid-expansion). Real oil-pressure phasers move at a
  few hundred crank degrees a second, need oil pressure (they stay parked at cranking and
  often at idle), and some systems have only two or three positions (early VVT, cam
  switching such as VTEC). The automatic calibration tries 0/15/30/45° only.
- The tailpipe is an orifice into the open air: gas it draws back mixes at once into the
  last exhaust volume, so at light load that volume fills with fresh air (on a naturally
  aspirated engine at closed pedal 20-80 %; the single-cylinder SR500 40-90 % even at
  full load; turbo engines 0 %, the turbine stands in the way). A plug-flow tailpipe
  (backflow returns the exhaust that just left) was measured in its limit, an endless
  pipe, over 84 points on every preset: driving points move under 1 % (most under
  0.1 %), engine braking at closed pedal by up to 2 N·m, no point converges that did
  not before. Left out. Most of what that air did was through the residual-gas estimate,
  since measured against the cylinder's own burned gas instead of the plenum's.
- Friction (Chen-Flynn) and Woschni are calibrated on road engines and extrapolated
  to 20,000 rpm for the Formula 1 presets, which land 2-14 % below their published
  power. The friction it gives there agrees with the published racing figures closest to a
  like-for-like comparison, so it was left alone. No measured heat loss of these engines was
  found to check Woschni against (see "Formula 1: friction and wall heat" below).
- Exhaust ports, manifold and downpipe lose heat by Dittus-Boelter convection to
  fixed wall temperatures, scaled by 0.6 to match measured exhaust temperatures
  (about 9 % of the fuel energy). Port injection cools the air upstream of the
  throttle, which overstates part-load air flow by about 1 %.
- Emissions are estimates layered on the single zone: thermal NO (Zeldovich) in a
  burned-gas temperature split from the mean with a two-zone mixing rule and a
  dissociation correction; CO from CO2 dissociation equilibrium frozen as the burned gas cools through 2300 K;
  HC from the combustion inefficiency. The three-way catalyst uses fixed
  conversion-vs-lambda curves and a light-off ramp; catalyst and particulate
  filter are porous elements (laminar + quadratic pressure drop).

- Diesel: one injection (no pilot, so the premixed spike of a no-pilot engine), one
  spray model for every chamber, no wall wetting. The share of the mixing time the NO flame stays hot and the soot
  constants are calibrated, not predicted: soot is the roughest estimate (its trend
  with λ, EGR and injection timing is the point).
- Rail pressure over speed and fuel, and how the default EGR rate of a diesel falls with speed, are
  those of one engine (BMW N57 for the US market, 2015, US EPA test data). The rail is a share of the maximum set,
  by fuel per litre, so an engine that makes less torque per litre than that one does not reach the
  maximum at full load at some speeds. Its EGR rate was not measured: it is estimated from the air
  the engine takes, good to a few points; the rates at low speed are typical ones, not that engine's.
- Diesel NOx at low speed is high. At 4.5 bar of BMEP the DW10's leaves the engine at 2.2 g/kWh at 2000 rpm and
  4.0 at 3000; the N57's, 1.1 and 3.5 (same data, from its dry ppm and exhaust flow, as NO2). From 4.5 to 12 bar it is
  1.3 to 2.2 times the N57's at 1750-2000 rpm, 1.1 to 1.3 times at 2500-2750 and about the same at 3000. That is another
  engine, with tighter emission rules, so how much of it is the model's error is not known.
- A diesel with this turbo control still loses its EGR above about 55 % pedal from 2000 rpm: the boost asked for there
  is some 0.2 bar over the exhaust, and too near the full-pedal map's, its ceiling, for the vanes and the throttle to turn
  that round, so its NOx doubles (3.6 to 7.5 g/kWh between 56 and 62 % pedal at 2000 rpm). The N57 still runs 7-11 % of EGR
  at that load.
- The ECU does not remember the map it came with, so what holds a remapped diesel's boost at part pedal is the boost
  the engine is set up with: 1.4 bar on the DW10, where its stock map asks for 1.2 at most and 0.78 at 4800 rpm. Between the two the
  calibrated maps still raise the boost at part pedal (0.89 to 1.04 bar asked for at 2000 rpm and half pedal). With their own
  injection timing they still give more torque there than the stock maps, at every speed.
- The learned map has no row between 88 % pedal and full, and a diesel's last fuel and any boost over its own come in from 85 to
  95 %: the road tests and driving in real time give them in a straight line between those two.
- Ignition delay: texts print the Hardenberg-Hase law in two forms, its pressure term added to the
  temperature term or multiplying it, and the second makes the delay less than half as long. The
  original paper was not seen; the model adds them, as the sources that do not copy one another do,
  and because it is what measurements bear out. Evaluated by itself (not in the simulator) against 30 published delays of
  five engines with a single injection, it is 27 % short on average, 35 % RMS (multiplied: 69 % short); in
  air alone 5 % short, 19 % RMS (11 of the 30). It does not know the oxygen, so with EGR (15-17 % O2) it is about
  40 % short: at part load the real spray lights later than here, with more premixed burn. In the
  cold it follows the temperature too weakly: 45 % short on average at 14 points of a constant-volume vessel
  at 800-807 K, but only 9 % in six cases of an engine at 835-840 K at the end of compression. Cold starts
  probably look easier than they are.
- Live pedal: a driver's clutch that comes in over a fixed 0.25 s, no tyre slip, no driveline compliance
  (no shunt). Fuel mixed upstream (port or ideal vapour) is carried from the throttle,
  so a fuel cut is modelled as no combustion rather than as an empty intake.
- Speed: with the Rust/Wasm core one engine cycle costs about 18 ms (single cylinder),
  50-70 ms (three or four cylinders, turbo or not) and 130-190 ms (Formula 1 V8-V12) on one core at
  steps of 0.5° (1440 of RK4), and 2 to 5 times that in the last cycles of a point at low rpm; the TypeScript
  simulator takes about three times as long. The live pedal is therefore in real time for the single, 1 to 4×
  slower for the cars, 5-8× for the motorcycle and 18-25× for the Formula 1 engines
  (hence the learned map for driving in real time).
  An adaptive step (Dormand-Prince 5(4), landing on every valve, spark and injection
  event; Rust option `adaptive`, off by default, `scripts/adaptive-check.ts`) was tried
  against the fixed 0.5°: 1.5-3× faster near the top of each engine's range, but 1.2-2.5×
  slower below about 4000 rpm. Below that rpm the step count hardly moves with the
  tolerance: what holds the step back is stability, the lumped exhaust runner segments
  ringing after each blowdown (tens of µs), not accuracy. It also shifts NOx by up to 15 %
  and peak pressure by 1 %, which are integrated once per step outside the ODE. Going
  faster at low rpm would need an implicit treatment of the pipe links.

## Calibration against real engines

The presets are real engines. `npx tsx scripts/compare-real-engines.ts [preset]` runs
each at full load at rating conditions (99 kPa, 25 °C) with knock-limited spark found by
a spark sweep; with `--ecu` each point runs on the preset's own ECU instead (its maps
and knock control, as in the car). Model calibration: Woschni ×1.4, friction with
accessories (the diesel: plain Woschni and 0.65 of that friction, from a measured engine, below), Douaud-Eyzat delay ×1.5, air box and filter, runner junction losses.

| Preset | Published | Simulated on its ECU |
|---|---|---|
| Yamaha SR500, single | 36 N·m @ 5500, 24 kW @ 6500 | 37-40 N·m, 22 kW (−7 %) |
| Mazda SkyActiv-G 2.0 L4 | 205 N·m @ 4000, 135 kW @ 7000 | 203 N·m (218 @ 5000), 133 kW |
| Toyota 1KR-FE L3 | 94 N·m @ 3600, 52 kW @ 6000 | 89 N·m (96 @ 4500), 48 kW (−8 %) |
| VW 1.4 TSI (150 PS) L4 | 250 N·m @ 1500-3500, 110 kW @ 5000-6000 | 247 N·m @ 1500, 237-255 N·m @ 2000-3500, 109-111 kW @ 4500-6000 |
| VW EA211 evo 1.5 eTSI L4, Otto (figures of the Cupra León ST, 2023) | 250 N·m @ 1500-3500, 110 kW @ 5000-6000 | 254 N·m @ 1500, 247-264 N·m @ 2500-3500, 108-110 kW @ 4500-6000 |
| VW EA211 evo2 1.5 TSI L4, Miller (Golf 8.5 eTSI 150, 2024) | 250 N·m @ 1500-3500, 110 kW @ 5000-6000 | 232 N·m @ 1500, 235 N·m @ 2500-3500, 110 kW @ 5500-6000 |
| PSA DW10CTED4 2.0 HDi 150 L4 (figures of the Citroën C4, 2010-2014) | 340 N·m @ 2000, 110 kW @ 3750 | 264 N·m @ 1250 (0.92 bar of boost, still spooling, just past the surge line), 326-333 N·m @ 1500-2500, 110.6 kW @ 3750 (on 1.03 bar of boost) |
| Honda CBR600RR L4 | 66 N·m @ 11,250, 88 kW @ 13,500 | 58 N·m (−12 %), 81 kW (−8 %) |
| Cosworth CA2006 V8 (Williams FW28, 2006) | 291 N·m @ 17,000, ~563 kW @ 19,250 | 258 N·m (−11 %), 510 kW (−9 %) |
| Cosworth TJ2005 V10 (Red Bull RB1, Minardi PS05, 2005) | ~680 kW @ 18,750 | 586 kW (−14 %) |
| Honda RA121E V12 (McLaren MP4/6, 1991) | 541 kW @ 13,500 | 531 kW (−2 %) |

Naturally aspirated road cars land within about 8 % on their base calibration, cams
parked (the 1KR was −10 % while its EGR stayed open at full load; the ECU now shuts it).
The automatic calibration, with the cam phasers, adds more: the SkyActiv-G at 3000 rpm
goes from 181 to 208 N·m.
The turbo petrol engines reach their torque plateau at 1500 rpm because of the scavenging in their
stock cam maps; with the cams parked the two wastegate ones had a third of their boost there and
made 161 and 167 N·m. The evo2 stays 6-7 % low. The published 250 N·m at 1500 rpm may be generous for steady running, though: the Honda, measured by the
EPA, gave 196 N·m at 1500 rpm (220 published), 232 at 1700. It also shows the price of scavenging: 287 g/kWh at
1500 rpm and full load, against 237-244 at 2250 rpm and 206-213 N·m; the first eTSI goes from 310 (at a higher
load) to 253. The 1.4 TSI's boost taper above 4000 rpm (its ECU map) holds its power at the rated 110 kW, as the
real one does. The 1.5 eTSIs keep λ 1 everywhere (no enrichment): the first evo (Otto,
10.5:1, wastegate) tapers its 0.9 bar the same way above 4000 rpm, the evo2 (Miller, 12:1,
variable geometry) holds 0.9 bar to the rev limit.
The diesel's injection start comes from its map (about 3° earlier per 1000 rpm, and later at part load); at
1250 rpm it is still spooling (0.92 of its 1.2 bar), as the real engine is. There and at 1300 rpm, already on
its 1.2 bar, the compressor is just past its surge line, on a map that is an assumption (see the limitations). The
single and the motorcycle are 7-12 % low at their rated points where their unknown pipe geometry and the
lumped wave model matter most. The two Cosworths are well short, mostly, it appears
(below), for want of air. Their figures depend on strong intake and exhaust wave tuning the lumped runners only partly
reproduce. Most of their valve sizes, cam timing and pipes are not published; the presets
use typical values.

### Formula 1: friction and wall heat

Where the fuel energy goes at full load at the published power peak (99 kPa, 25 °C):

| | CA2006, 19,250 rpm | TJ2005, 18,750 rpm | RA121E, 13,500 rpm |
|---|---|---|---|
| Mean piston speed | 25.5 m/s | 26.4 m/s | 22.3 m/s |
| Gross indicated power | 690 kW | 813 kW | 698 kW |
| Pumping | 43 kW (1.11 bar) | 54 kW (1.16 bar) | 42 kW (1.08 bar) |
| Friction | 138 kW (3.58 bar) | 173 kW (3.69 bar) | 125 kW (3.17 bar) |
| Brake power | 510 kW | 586 kW | 531 kW |
| Published less simulated | 53 kW | 94 kW | 10 kW |
| Cylinder wall heat, share of the fuel | 7.9 % | 8.1 % | 9.2 % |
| Volumetric efficiency | 1.19 | 1.15 | 1.19 |
| Brake power gained with adiabatic walls | 69 kW | 76 kW | 76 kW |

- **Friction**: the published evidence found does not justify lowering it. Blair's correlation for petrol engines
  with plain bearings (1 bar + 0.105 bar per m/s of piston speed; *Design and Simulation of
  Four-Stroke Engines*, 1999, as [tabulated here](https://hpwizard.com/fmep.html)) gives
  3.7 / 3.8 / 3.3 bar, 2-5 % above the model. His
  [MotoGP example](http://www.profblairandassociates.com/pdfs/Back_to_basics.pdf) at
  16,100 rpm and 25 m/s has 3.26 bar; the preset constants give 3.4-3.5 there. Lower figures
  exist: [Taylor (SAE 2002-01-3355)](https://www.eng.auburn.edu/~jacksr7/SAE2002013355.pdf)
  adds up 65 kW for a 3.0 V10 at 18,000 rpm (1.4 bar), which he calls a very rough analysis,
  of pistons, bearings and valve train only: no oil, scavenge or water pumps. It would more than close
  the gap of all three, but a very rough figure is no reason to take it.
- **Wall heat**: no measured heat rejection of these engines was found, nor a check of
  Woschni (or Hohenberg or Annand) at these speeds. The one published hint points the other
  way: to match the exhaust pressure of its V10, Honda doubled the cylinder heat transfer of
  its 1D model while the intake valves are shut ([F1 Special, 2009](http://f1-forecast.com/pdf/F1-Files/Honda/F1-SP2_11e.pdf),
  Table 1). Between multipliers of 1 and 2 (the presets use 1.4) the three engines move by
  +18 to +19 and -29 to -33 kW. The ×1.4 has no racing source, nor has the walls' conductance.
- **Pipe resolution** is not the main limit either. With 16 or 32 segments in every runner instead of 8 in the
  intake and 4 in the exhaust (510, 586 and 531 kW), the CA2006 gives 513 / 515 kW, the TJ2005 589 / 591 and the
  RA121E 533 / 534.
- **Filling** is. Grand Prix Engines' Note 108 suggests a volumetric efficiency of 1.3 for the CA2006 (an
  estimate from its power, not a measurement). The presets breathed
  like road cars; each step, from published racing data where there is any, at the power peak:

  | power, volumetric efficiency | CA2006 | TJ2005 | RA121E |
  |---|---|---|---|
  | breathing like a road car | 415 kW, 1.03 | 502 kW, 1.01 | 459 kW, 1.08 |
  | intake valves: lift curve, flow (CA2006: timing) | 430 kW, 1.04 | 517 kW, 1.02 | 458 kW, 1.06 |
  | CA2006: intake pipe of 150 × 50 mm, not 180 × 46 | 441 kW, 1.08 | | |
  | all the fuel evaporates in the air, not 30 % | 462 kW, 1.12 | 545 kW, 1.06 | 485 kW, 1.10 |
  | racing air filter and air box | 489 kW, 1.17 | 576 kW, 1.11 | 503 kW, 1.13 |
  | the gas in the pipes carries its momentum and kinetic energy | 471 kW, 1.13 | 575 kW, 1.11 | 478 kW, 1.08 |
  | pipe lengths inferred from the rated speed | 509 kW, 1.19 | 587 kW, 1.16 | 531 kW, 1.19 |
  | walls from a heat balance, finer intake pipes | 510 kW, 1.19 | 586 kW, 1.15 | 531 kW, 1.19 |

  - *Valves*: Honda published the intake lift curve and the 19/64° timing of its 2008 V8, the RA808E
    ([Development of Valvetrain for Formula One Engine](https://www.jstage.jst.go.jp/article/hondatechnicalreview/F1/SP/F1_2009_F1_SP_10/_supplement/_download/F1_2009_F1_SP_10_1.pdf), 2009).
    The flow through the intake valves of a high performance head of similar proportions (stroke/bore 0.431)
    was measured by [Algieri (2013)](https://doiserbia.nb.rs/img/doi/0354-9836/2013/0354-98361200221A.pdf):
    its coefficient on the curtain area falls from 0.69 to 0.41 as the valve opens, which at full lift
    lets through up to 19 % more than the 0.65 of the throat of the other presets. The gain is in that flow:
    with the same angles, Honda's curve opens more slowly than the simulator's own and gives nothing by itself.
  - *Pipe*: the one measured on a single-cylinder Formula 1 engine (Harrison and Dunkley, below). Its diameter
    stays; its length, up to the last step.
  - *Evaporation*: Honda put the injectors in the air box, above the pipes, for the fuel to cool the air
    ([Nishimori et al.](https://www.jstage.jst.go.jp/article/hondatechnicalreview/F1/SP/F1_2009_F1_SP_11/_supplement/_download/F1_2009_F1_SP_11_1.pdf), 2009).
    How much of it evaporates there is not published: taking it all is the upper bound, an assumption.
  - *Filter and air box*: a road car's cost 4 % of the pressure at this piston speed. Honda kept a filter, since dirt
    could end a race; one from mass-market cars for dusty areas cost its V10 4 kW more than its racing one, some 0.6 % (same
    paper). So most of this step would be the box and ducts, not the filter. The racing ones here take 0.65 % of the
    pressure, an order of magnitude and not a measurement; with none at all the CA2006 would give 518 kW.

  - *Momentum*: a correction of the simulator's pipes, for every engine, not a setting. It takes power off here, at the
    peak, and fills the middle of the range, where these engines had a hole the one-dimensional model lacks (below).
  - *Lengths*: not published, so inferred, not measured. A maker tunes the pipes for power at the rated speed: of all
    pairs of intake and exhaust length, the presets have the one with the most power there among those whose curve peaks
    at that speed (`scripts/tune-runners.ts`). The published power plays no part in it. They come out at 110 and 330 mm
    (CA2006), 110 and 270 (TJ2005), 150 and 450 (RA121E; 400 to 500 of exhaust are as good); of the
    handful of pairs per engine also run in the one-dimensional model, it fills best at the rated speed with the same three. The 1991 Honda
    had a [variable intake length](https://global.honda/en/POWEREDbyHONDA/1991_ra121e/) from its eleventh race; one fixed length stands for it.

  Each of the others is a setting of its own (cam shape, port flow, where the fuel goes in, air filter and box), for any engine.
  That the TJ2005 and the 1991 RA121E had the same cam shape, ports, injectors and filter is an assumption; they keep
  their own pipe diameters and valve angles, typical values.

  The remaining 53 kW of the CA2006 (11 % of the torque at 17,000 rpm, 9 % of the power at 19,250) are not explained. Its
  torque is nearly flat from 15,000 to 18,000 rpm (258-266 N·m) where the published one peaks at 17,000.
  Of everything tried one by one (exhaust valves, timing, collectors, pipe diameters, mixture, spark, compression) only the
  valves' flow weighs that much: 10 % more diameter gives 31 kW, but the diameters are the published ones and the intake flow
  is already that of a measured racing head. An intake pipe that widens towards its mouth, tried in the one-dimensional
  model from 1.15 to 1.5 times the diameter, fills no better than a straight one of the right length.
- **Consumption** agrees: Cosworth's 2013 CA used 275 g/kWh at full power
  (Race Engine Technology 73, quoted in Grand Prix Engines' Note 108) with 16.6 bar of BMEP at
  17,250 rpm. The 2006 preset gives 278 there, at 13.6 bar; with its earlier breathing, 309 at 12.1
  (two versions of the engine, so a hint and not a measurement).

### A measured diesel

The US EPA published a full bench test of a BMW N57 (3.0 L six, 190 kW, single
variable-geometry turbo; the same cylinder size as the DW10): torque, fuel and air flow,
pressures and temperatures around the turbo and the exhaust line, and the heat release.
Its full-load line and its 207 steady points over speed and load are in `scripts/data`.
`npx tsx scripts/compare-n57.ts [rpm,…]` builds that engine (bore, stroke, compression
ratio, valves and timing as BMW publishes them), imposes the measured boost, λ, rail
pressure and charge temperature at each full-load speed, times the injection for the
measured 50 % burn point and prints one measured and one modelled line (`ENERGY=1` adds
the energy balance, `TRACE=1` where the pumping work goes). What it showed:

- **Turbine**: the bench's flow, pressures and temperature give an effective nozzle area
  of about 505 mm² with the vanes open and a turbine efficiency of 0.68-0.72; with that
  area the model's pressure before the turbine is up to 0.35 bar above the measured 2.9-4.0
  bar from 2500 rpm (its flow is higher too, below). At 1500-2250 rpm the model needs less
  exhaust pressure than the real turbo (1.97 against 2.53 bar at 1500). The compressor's
  efficiency towards low flow was refitted to a measured map since (0.90 of the peak at two
  thirds of the best flow, 0.84 at 0.55), which changes little here: this engine's compressor
  is a guess (its map is not published), and the bench's own figures give it 0.59 at 1500 rpm
  where the model's has 0.69.
- **Exhaust line**: the car's (NOx trap, filter, SCR) holds 1.26 bar after the turbine at
  1500 rpm and 1.84 at 4400; the turbine's pressure ratio stays at 2.0-2.2 on top of it.
- **Friction**: the part-load points give it without stripping the engine (fuel against
  BMEP at each speed is a straight line; its intercept at zero fuel, less the measured
  pumping, is the friction): 0.8 bar at 2000 rpm, 0.95 at 3000, 1.25 at 3750, which is
  0.65 of the presets' Chen-Flynn constants.
- **Wall heat**: with the presets' Woschni ×1.4 the consumption was 5-12 % high; with plain
  Woschni and the friction above it is within 5 % from 1500 to 4250 rpm and 5.5 % low at 4400 (216 / 205 / 218 /
  224 / 224 g/kWh at 1500 / 2000 / 3000 / 3750 / 4400 against 224 / 205 / 213 / 223 / 237).
  The exhaust is then 45-70 °C hotter than the bench's thermocouple up to 3750 rpm (834 against
  785 °C at 1500, 821 against 774 at 3750) and within 30 °C of it above.
- **Burn**: with the injector's measured flow (1.5 times the model's nozzle for this
  cylinder) the 90 % burn point is within 8° of the measured (48 / 40 / 46 / 42 / 26° after
  TDC against 49 / 48 / 41 / 40 / 23) on the mixing constants as they were.
- **Filling, still wrong**: the model took in 7-14 % more air than the engine did, so its
  torque at the measured boost is that much higher. Heating in the intake ports (added for
  this, above) accounts for one to two points: the model now fills the cylinders to
  0.91-0.95 of the manifold density, the engine to 0.84-0.87, 6-12 % more air. Walls at the
  temperature of a heat balance instead of a fixed 450 K move it by less than a point. At intake
  closing the model's cylinder is at 1.05-1.18 times the manifold pressure and 35-80 °C
  above its temperature; the valve timing is BMW's. What is left has no sourced
  explanation yet (the swirl ports' flow losses and where the bench reads the manifold
  temperature are candidates), and no factor was fitted to hide it.
- The bench's indicated channels are doubtful (its IMEP is below its BMEP), so peak
  pressure (model 1-14 % higher to 4250 rpm, 34 % at 4400) and pumping (model 0.4-0.9 bar more from 3000 rpm, part of
  it from the extra air) are not held against the model.

The DW10 preset takes the wall heat and the friction from this; its boost curve was then
refitted to its rated torque and power, and sits 0.15-0.2 bar below what a real engine of
that output runs, because of the filling. With lower losses its exhaust at part load no
longer has the pressure to push EGR against the boost from 2000 rpm up by itself, which is why the
ECU closes the vanes for it and, if that is not enough, throttles the intake. With the intake throttle
alone, as the loop worked before, the 20.5 % asked for at 2000 rpm and 30 % pedal took a throttle nine tenths
closed; with the vanes it gets 19.9 % with the throttle open, and the engine-out NOx falls
from 5.2 g/kWh without EGR to 2.0.

### Wall temperature

The mean surface of piston, head and liner was a fixed 450 K (480 K in the racing engines) at every speed and
load. Measured surfaces are nothing like that: in a 2.2 four at full load the chamber goes from
130 °C at 1400 rpm to 248 °C at 5000 (Hayes, White and Peters, SAE 930217), and in a 1.0 turbo three the piston
goes from 171 °C at 20 N·m to 235 °C at 100 N·m, both at 1500 rpm, and drops 75-88 °C when its oil jets open (Yang et al.,
*Estimation of Piston Surface Temperature During Engine Transient
Operation for Emissions Reduction*, 2024).

The walls are now one mass between the gas and a coolant at 90 °C: they settle at the coolant's temperature plus
the mean heat flux over a conductance, and in a transient follow with the metal's heat capacity (the model of Roelle, 2006,
as in Turesson's thesis, *Model-Based Optimization of Combustion-Engine Control*, Lund 2018, eq. 2.17). The conductances are the ones those
measurements give with the model's own heat flux at the same points: 2.7 kW/m²K without oil jets and 3.8 with
them, averaged over piston, head and a liner near the coolant. That average is an estimate, since nobody measured
the three at once.

| | measured | model, mean wall |
|---|---|---|
| 2.2 four, full load, 1400 / 5000 rpm (chamber) | 130 / 248 °C | 151 / 247 °C |
| 1.0 turbo three, 1500 rpm, 20 / 80 / 100 N·m (piston) | 171 / 229 / 235 °C | 124 / 156 / 160 °C |
| the same at 3000 rpm, 100 N·m (piston) | 274 °C | 200 °C |
| with oil jets, 100 N·m, 1500 / 3000 rpm (piston) | 160 / 186 °C | 142 / 169 °C |

The piston is the hottest of the three surfaces, so the mean belongs below it. Full load changes little (up to 3 %);
what moves is the knock limit, below. The SR500 is air-cooled and keeps fixed walls.

### Knock against a measured engine

Southwest Research Institute measured, for the US EPA, where a 1.6 turbo with direct injection (PSA
EP6CDTx, 77 × 85.8 mm, 10.5:1, near twin of the first 1.5 eTSI) can burn before it knocks, at full load, λ 1 and
40 °C in the manifold on 96 RON petrol (Robertson et al.,
[SAE 2018-01-0161](https://www.epa.gov/sites/default/files/2018-10/documents/sae-paper-2018-01-0161.pdf), fig. 17).
`npx tsx scripts/compare-knock.ts [rpm,…]` runs the eTSI with that bore, stroke and compression ratio at the
measured loads and compares the angle at which half the fuel has burned (CA50, ° after TDC):

| rpm | 1250 | 1500 | 1750 | 2000 | 3000 | 3500 | 4000 | 4500 | 5000 |
|---|---|---|---|---|---|---|---|---|---|
| BMEP, bar | 12.5 | 17 | 20 | 20 | 20 | 20.1 | 20 | 19.4 | 18 |
| measured | 16 | 23.5 | 24.3 | 22.2 | 21.2 | 20.8 | 22.8 | 24.3 | 20.8 |
| model | 18.6 | 22.0 | 25.1 | 22.7 | 19.8 | 19.3 | 18.1 | 18.4 | 16.3 |

- Up to 3500 rpm it is within 3°, and from 4000 rpm 4-6° early: there the model lets the engine burn sooner than
  the real one did. With the walls at a fixed 450 K it was 4° late at 1250 rpm and up to 7° early (rms 4.0° against 3.2°).
- The Douaud-Eyzat delay is known to miss that trend. The authors' own model (GT-Power, the same delay) needed its activation
  energy corrected by speed, by a factor from 0.4 at 1000 rpm to 1 at 5000, and then matched within ±3°. That map
  does not carry over: put into this model it leaves no knock at all up to 2000 rpm.
- A newer delay fitted at MIT to a 2.0 turbo at 1250-2000 rpm (McKenzie and Cheng, SAE 2016-01-0699) has the same trend
  here and, without a correction, burns 10-15° too late at 1250-2000 rpm, so Douaud-Eyzat ×1.5 stays.
- The spark itself is not compared: the model's burn has no slow start, so for the same CA50 it fires
  5-7° later than a real engine.

## Routes: the fast model

Whole trips (the WLTP and NEDC cycles, a mountain pass, a steady cruise, laps of a
circuit) take hours with the full model, so the Performance & economy tab drives on a
learned map instead (`src/core/engineMap.ts`,
`roadSim.ts`, `routes.ts`):

- **Learning.** The full model, ECU active, at the idle speed (850 rpm, 9 % of the rev limit on
  engines that rev higher) and 10 rpms from 15 %
  of the rev limit up to it (with the ECU off there is no limiter: more rows go on up to a mean
  piston speed of 20 m/s if that is further), × 10 pedal positions, warm-started
  along each row: torque, fuel, air, boost, exhaust temperature and tailpipe CO, HC, NOx and
  PM. Plus the motoring torque with the fuel cut, and for turbo engines a pedal step from
  0.2 to 1 at three speeds: the torque available at once (after 0.15 s, when the manifold
  has filled) and the time to 63 % of the rest. The jobs run across the worker pool;
  `scripts/learn-map.ts <preset> public/maps/` ships a preset's map with the site.
- **Driving.** Every 0.1 s: a driver with feed-forward plus proportional control on speed,
  looking ahead to brake for slower stretches; among the gears that keep the engine above
  lugging, below 88 % of the rev limit and with 15 % torque in reserve (1.5 s between
  shifts), the highest (normal driver), the one that burns least for the power asked for
  right now (eco, from the map) or the highest above 55 % of the rev limit (sport, which
  changes up later the harder the pedal is pressed, up to 97 % of the limit flat out, and
  on a road aims at its own plan: flat out up to each limit, braking at 4 m/s²). When the
  car is faster than any gear can carry below the rev limit, it stays in top gear on the
  limiter. Every route is driven all three ways and compared: eco is within about 1 % of the normal driver
  (changing up early already keeps the engine at low speed and wide throttle, where it
  pumps and rubs least), sport burns 15–60 % more; clutch slip at launch, idle in neutral when stopped, overrun fuel cut, brakes for
  the rest. Turbo engines get a first-order spool state between the immediate and the full
  torque. Drag uses the standard atmosphere at the route's altitude; naturally aspirated
  engines scale with ambient pressure, turbo engines are taken to make it up.
- **Circuit.** Straights, each followed by a corner (radius and angle), for a number of laps
  with no speed limit. Corner speeds and braking come from the tyres' grip and the
  downforce, m v²/R = μ (m g + ½ ρ C_L A v²): the normal and eco drivers use 0.4 of the
  grip, the sport driver 95 % and flat out. Standing start, flying laps, lap times and the
  best lap.
- **Listening.** The drive plays in real time: full-pedal cycles of the full model at the
  map's speeds give the exhaust pulses (once per engine, on the worker pool), scaled along
  the route by the air the map gives at each moment, with its exhaust temperature and
  boost. A click on any chart plays from there.
- **Outputs.** l/100 km, CO₂ from the fuel's carbon, pollutants in mg/km, per phase, and the
  operating points over the efficiency map.
- **Performance** (`performance.ts`), in milliseconds from the map: 0–100 km/h, the standing
  400 m, 80–120 km/h in each of the top three gears (from a steady 80, the turbo at the
  cruising pedal), top speed and the steepest climb each gear holds. Full pedal with the
  map's turbo lag, launch with the clutch slipping at the speed of most torque (once it grips it
  stays locked: in 80–120 the engine pulls with the torque of its own speed), changes up
  at the best points with 0.3 s of no drive, and the tyres passing at most a share of the
  weight (0.6 for a car, 0.9 for a motorcycle: wheelspin and wheelie). The vehicles are
  generic (compact, city car, diesel saloon, motorcycle, two Formula 1 cars with tyre grip
  1.4 and 4 m² of downforce area) except the 1.5 eTSIs' (the evo2 goes in the same car, to
  compare them), a Cupra León ST 1.5 eTSI 150 DSG (2023): 1441 kg, 225/40 R18, DQ200 seven-speed ratios, drag
  area fitted to the 216 km/h top speed. It gives 0–100 km/h in 9.4 s (published 8.9), 215 km/h
  and 5.93 l/100 km, 136 g/km on the WLTP (published 6.1, 137 g/km; no mild hybrid in the model;
  figures from MAP_PHYSICS 8, when the preset still had the Miller cam).
- **CVT on the line of least fuel** (road test, with the map): the pedal asks for power;
  the ECU picks the engine speed that makes it on the least fuel and the throttle that gives
  it at the current speed (torque-based control). On these maps it saves 0–3 % over holding
  speeds proportional to the pedal: their efficiency is flat across the speeds a CVT can
  choose from.

### Driving in real time

The Live pedal tab drives on the same map (`src/core/liveDrive.ts`), for the engines that have one:
the presets bring theirs, a changed engine is learned first, and a map of another engine or of older
physics is never used. The state moves in fixed steps of 1 ms, as many as fit in the time that has
passed, so the result does not depend on the screen's frame rate.

- **Engine.** Torque, fuel, boost and exhaust temperature from the map at the engine speed and
  pedal; the motoring torque with the fuel cut (limiter with 100 rpm of hysteresis, overrun); the
  turbo as in the routes, a first-order lag from what the engine gives at once. The work comes out
  one crank turn after its charge was decided (from the middle of the intake stroke to the middle of
  the power stroke), a quarter of a turn after the injection in a diesel. An idle governor
  gives the fuel that holds the idle speed and fades to a full cut 350 rpm above it.
  Without the ECU there is no limiter, as in the road test: the map goes on to a mean piston speed of 20 m/s (or to the
  switched-off limit, if that is further), the box changes up as late as there, and there the fuel is cut, because
  nothing is known of the engine beyond. The changes come at the same engine speeds as in the full model. Flat out from
  first for 12 s, the 1.4 TSI changes at 2.33 and 6.92 s, against 2.30 and 6.96, and both end at 143 km/h. The diesel, with its
  limiter at 4800 rpm and its map up to 6800, fades past the limiter as the full model does, and both change first near 5200 rpm; but it
  gets there in 2.19 s against 3.10, because the full model's turbo takes some 2 s to build its boost from 1900 rpm, and
  is at 122 km/h after 12 s against 117
  (`ECU=off npx tsx scripts/live-check.ts vw_14tsi,psa_dw10cted4` measures them).
- **Clutch.** Automatic, so the engine does not stall: out below idle + 100 rpm; pulling away it
  passes more torque the faster the engine turns, up to the full-pedal torque at the launch speed of the
  performance figures. Engine and car are two bodies while it slips, one when it has locked.
- **Gears.** By hand or automatic, with the drive open for the change time: 0.3 s and a clutch that
  slips back in, or on the racing cars 0.05 s of cut and dogs. Changing down the throttle blips. A lower gear
  that would take the engine past its limit is refused: the wheels would drag it there, and
  no limiter can stop that, since cutting the fuel does not slow an engine the car is pushing.
  The automatic box changes up at the best points of the road test at full pedal and earlier the
  lighter the pedal, and down when the lower gear is well under its own point. How much earlier, how
  long a change waits and where the clutch bites (`LIVE` in the code) are choices of how it should feel to
  drive, not published figures of any gearbox.
- **Tyres.** The driven wheels pass at most the vehicle's traction share of its weight (and
  downforce) and the engine is held back to it, as traction control does; the brakes, all the grip. No reversing.
- **Sound.** The same synthesis as the rest of the app, a sample at a time in an audio worklet
  (`src/ui/live/liveSynth.ts`) with its state carried on, so it follows the pedal instead of a
  finished run. The exhaust pulses are full-pedal cycles of the full model at the map's speeds,
  computed once per engine while one already drives, silently until they are ready.
  In Chrome on a desktop computer with several cores that takes 1 to 3 s for the engines without a turbo, 7 to 10 s
  for the turbo and racing ones and the CBR. A second of sound costs 7 to 37 ms of computing (up to 0.2 s on a processor four times
  slower); past half of real time it gives up its oversampling, and past 70 % for four seconds in a row it turns itself off, says so
  and can be tried again. From the pedal to a
  louder engine, 13 to 50 ms plus the 40 ms of the sound output; the diesel, whose air does not
  change with the pedal, 0.13 s, and the SR500 at low speed up to 0.11 s, as its next pulse may be that far off.
- **Drawing.** Outside React, on canvases, and the engine's own animation, which draws the whole page again
  every frame, waits meanwhile: some 0.4 ms of script a frame (4.6 with that animation, not driving) at 60 frames a second,
  and 53 to 57 of them on a processor four times slower.

How much that loses, measured by driving the same manoeuvres with both models
(`npx tsx scripts/live-check.ts all src/ui/live/precision.json`; the panel shows these figures for
its engine). Torque is the root mean square of the difference, in % of the engine's peak: at a steady
part pedal, over all the manoeuvres in gear (flooring it, half pedal in and out, a steady foot, full
pedal through the gears) and with blips in neutral. Both models run here as the road test does, with no limit to what the
tyres pass, no inertia of the wheels and one idle speed for all the engines; the panel has all three. The rest is full model / real time: speed at the end
of the run through the gears, time to 80 % of the gain, and time from flooring the pedal to 90 % of the
pull. Fuel is the total of all of them, and the run it comes out worst in: `floor` (flooring it in one gear), `tip`
(half pedal in and out), `part` (a steady quarter pedal), `gears` (full pedal through them) or `neutral`. The Formula 1 engines and the CBR do shorter runs.

| Engine | Steady pedal | In gear | Neutral | Speed, km/h | Time, s | Response, s | Fuel, all | Fuel, worst run |
|---|---|---|---|---|---|---|---|---|
| Yamaha SR500 | 0.8 % | 8.5 % | 19.0 % | 110 / 110 | 5.33 / 5.32 | 0.04 / 0.04 | -0.5 % | +5.7 %, neutral |
| Mazda SkyActiv-G 2.0 | 0.5 % | 9.2 % | 40.0 % | 118 / 118 | 5.44 / 5.46 | 0.12 / 0.02 | +1.2 % | +10.5 %, neutral |
| Toyota 1KR-FE | 0.9 % | 6.0 % | 25.3 % | 88 / 88 | 5.81 / 5.87 | 0.13 / 0.01 | -2.0 % | -11.1 %, neutral |
| VW 1.4 TSI | 0.2 % | 8.2 % | 21.2 % | 111 / 111 | 5.33 / 5.38 | 1.33 / 1.48 | -2.6 % | -15.1 %, floor |
| VW 1.5 eTSI | 0.4 % | 7.1 % | 23.3 % | 104 / 105 | 5.80 / 5.65 | 1.32 / 1.22 | -1.6 % | -10.2 %, floor |
| VW 1.5 TSI evo2 | 0.3 % | 9.3 % | 18.3 % | 103 / 104 | 5.84 / 5.66 | 1.65 / 1.51 | -1.5 % | -13.5 %, neutral |
| PSA DW10CTED4 (diesel) | 0.2 % | 12.5 % | 23.2 % | 102 / 104 | 5.82 / 5.53 | 1.14 / 0.88 | +1.9 % | -9.8 %, floor |
| Honda CBR600RR | 3.4 % | 10.1 % | 10.4 % | 140 / 140 | 3.46 / 3.49 | 0.01 / 0.01 | -3.3 % | -10.4 %, neutral |
| Cosworth CA2006 | 15.1 % | 21.8 % | 31.9 % | 174 / 179 | 1.74 / 1.67 | 0.01 / 0.01 | +5.9 % | +33.5 %, part |
| Cosworth TJ2005 | 3.2 % | 23.9 % | 36.9 % | 185 / 192 | 1.73 / 1.61 | 0.68 / 0.65 | +1.0 % | -14.8 %, neutral |
| Honda RA121E | 3.8 % | 20.0 % | 35.8 % | 189 / 194 | 1.70 / 1.62 | 0.06 / 0.06 | -1.3 % | -23.3 %, neutral |

Full pedal through the gears comes out close, because what counts there is mostly the settled engine, and that is
what the map holds: the speed at the end within about 2 % on the road engines and 3 to 4 % higher on the Formula 1 ones; the
time within 1 % on the engines without a turbo and the 1.4 TSI, 3 to 5 % shorter on the other three turbo ones and 4 to 7 %
shorter on the Formula 1 ones. In a single gear, floored, the turbo ones end 1 to 3 % slower and the CA2006 8 % faster. The torque
differences are mostly a matter of when.

Fuel is close over all the manoeuvres together (within 6 %), but not one by one: in most engines some come out high and others low, and the total hides it (the 1KR-FE and the CBR600RR burn less in all five).

- Flooring it in one gear, the turbo engines burn 9 to 15 % less (1.4 TSI -15.1 %, eTSI -10.2 %, evo2 -9.3 %, diesel -9.8 %):
  the full model's boost goes past its settled value for a second or so, and the fuel with it.
- With half pedal in and out, the diesel burns 5.2 % more: its full model takes 0.6 s longer to reach nine tenths of the pull, and burns less until then.
- The CA2006 burns 33.5 % more at a steady quarter pedal and 26 % more floored, because both runs cross the dip described below,
  which the map does not have. The TJ2005, with a shallower one there, burns 6.4 % more at the quarter pedal.
- In neutral the engine picks up sooner, so it burns more at first. Those that reach their limiter in the second blip (all but
  the SR500 and the CBR600RR) then burn less, already cut while the full model still climbs. Which of the two wins depends on the
  engine: -23.3 % on the RA121E, +10.5 % on the Mazda.
- The CBR600RR burns 10.4 % less in neutral without coming near its limiter: what it lacks is the filling of the intake. With port
  injection the full model's fuel comes in with the air through the throttle, and the overrun leaves the intake nearly empty and
  without fuel; filling it again takes in some 0.13 g that real time does not count, most of the 0.17 g between them. (With half the intake
  volume the full model burned 5 % less, with twice 10 % more: measured once, with MAP_PHYSICS 21.) The SR500 has the same, but there turning faster weighs more: +5.7 %.

What a map cannot hold:

- The first cycles after the pedal moves. The full model takes a few more to fill the intake and settle
  the mixture (and, in the diesel, the air), so real time mostly answers sooner: by up to 0.15 s floored (0.26 s the diesel), and 0.6 s in the diesel at half pedal. Not always: the
  1.4 TSI takes 1.48 s to its pull instead of 1.33. It shows most in neutral, where a light engine gains hundreds of rpm in that time: the second blip of the
  SR500 reaches 5970 rpm instead of 4950. After a racing gear change the full model takes about a
  dozen cycles to pull again, which is part of why the Formula 1 cars are faster here.
- The boost overshoot. Flooring the pedal, the full model's turbo goes past its settled pressure for a second or so
  (the diesel to 1.9 bar, against 1.2 on the map) and the pull with it; the map only has the settled one.
- What lies between its eleven engine speeds. The CA2006 has a deep dip near 7900 rpm (90 N·m at a quarter pedal)
  that falls between two of them, where the map reads 155; hence its 15 % at a steady pedal.
- The waves of each cycle and knock as it happens.

The routes read the same map, but not at idle: standing still they charge the whole fuel of the
map's lightest pedal, and here the engine burns only the share of it that holds the speed, so a stop
uses less.

The WLTC class 3b speed trace is from UN GTR 15 (as distributed in the JRC `wltp`
package, EUPL); the NEDC is built from its ECE-15 and EUDC operations. Not modelled: cold
start and catalyst light-off, start-stop, gear-shift indicators of the regulation.

## Pipe waves: a one-dimensional lab

The Pipe waves tab shows a pressure pulse travelling along one pipe, bouncing at its ends and
changing sign at an open one. It is there to learn how intake and exhaust tuning works: the
engine simulator does not use it (its runners stay lumped, above), and neither do the maps or
the calibrations.

`rust/wave-lab` solves the Euler equations for a perfect gas in a pipe of changing section:
finite volumes, MUSCL with van Leer's limiter, HLLC fluxes (Toro, *Riemann Solvers and
Numerical Methods for Fluid Dynamics*). A shut end is a wall; an open one is Benson's
quasi-steady boundary (gas leaves at the outside pressure, air comes in from rest without
losses). It has no TypeScript twin: `cargo test --release` in its folder checks it against
exact solutions (Sod's shock tube, the quarter- and half-wave notes of a pipe, reflection at
a wall, at an open end and at a change of section, the speed of a strong pulse, mass and energy kept
to round-off).

Left out: bends, the shape of junctions, the end correction of an open mouth, and sudden steps of
section (a change has to span several cells). The tab's pipe has no wall friction or heat.

`cylinder.rs` and `network.rs` make engines of it: every runner is a one-dimensional pipe, and the
runners meet in the plenum and in the collectors (two joined by downpipes on engines with two
banks), which are volumes with one pressure each. In the app, "Check with 1D" in the Cycle tab runs
the point on screen with it (petrol, no turbo, no EGR). One orifice stands for all there is before
the plenum and another for all after the collector, adjusted until the mean pressures are the
simulator's. The valves are Benson's quasi-steady constant-pressure ones; lift law, crank, Wiebe
burn, Woschni wall heat, port heat (Zapf) and pipe friction are the simulator's, and the exhaust pipe loses heat
by plain Dittus-Boelter. One perfect gas stands for air and burned gas, and fuel vapour takes no
room. The tests check it against steady nozzle flow both ways, Fanno's flow with friction, the
heating of a steady flow, the isentrope of a sealed cylinder, the filling of a very slow engine
(its swept volume), how a junction of three pipes splits a pulse (-1/3 back, 2/3 on), and the mass
and energy balances of a cycle, with one cylinder and with several.

`cargo run --release --example sr500` prints the filling of the Yamaha SR500 preset by speed as
each loss is added. With the pipes open to the air (in the simulator, 50 L volumes at both ends),
at 5500 rpm:

| intake / exhaust pipe | simulator | one-dimensional |
|---|---|---|
| 5 cm / 5 cm | 0.84 | 0.87 |
| 30 cm / 5 cm | 0.98 | 1.04 |
| 5 cm / 80 cm | 0.89 | 0.93 |
| 30 cm / 80 cm (the preset) | 1.02 | 1.08 |

Almost without pipes the two agree within 4 %; with them the one-dimensional model tunes more
strongly.

`cargo run --release --example naca935` runs a measured engine: the 5 x 7 in single of Boden and
Schecter (NACA TN 935, measured about 1936, published in 1944), at 1600 and 1220 rpm with 21 inlet lengths from 1.1 to 3 m. The note
gives indicated mean pressure, here a stand-in for the air drawn in, each series over its mean. The
valve size and rod are scaled off a drawing; lift law, flow coefficient, exhaust pipe and wall
temperatures are assumed. Nothing was adjusted to fit.

| against the measurements | simulator | one-dimensional |
|---|---|---|
| filling by length, 1600 rpm: rms error, correlation | 3.4 %, 0.69 | 3.6 %, 0.75 |
| filling by length, 1220 rpm | 3.2 %, 0.68 | 4.0 %, 0.60 |
| pressure swing in the inlet pipe, 1600 rpm (7.0 psi on average) | 1.9 psi, 0.70 | 1.0 psi, 0.96 |

The measured mean pressure itself varies by only 3.5 % rms, so neither model predicts filling much
better than a constant would. The one-dimensional model follows the pressure wave clearly better
(12 % too strong on average) but not the filling. Nor does this slow engine tell whether the simulator's pipes should carry
momentum: before they did it was 2.9 % and 3.1 %.

`cargo run --release --example osu2006` runs a modern one: the 495 cc four-valve research single of
Mariucci's thesis (*An Experimental and Computational Investigation of the Effect of Primary Intake
Runner Geometry on the Performance of a Single Cylinder Engine*, The Ohio State University, 2006),
one cylinder of a Jaguar 3.0 V6, at full pedal and 18 speeds from 1500 to 5500 rpm. Here the air was
measured (fuel flow times air-fuel ratio): 81 to 111 % of the swept volume. Geometry and valve timing
are the thesis's; the valve sizes are those sold for the Ford engine of the same bore and stroke;
lift law, flow coefficient, cylinder wall temperature and the end of the exhaust are assumed.
Nothing was adjusted to fit. The simulator was given the same figures, with 100 L volumes at both ends.

| against the measurements | simulator | one-dimensional |
|---|---|---|
| mean filling (measured 96.3 %) | 99.0 % | 104.7 % |
| rms error, points of filling | 5.0 | 8.9 |
| rms error of the shape (each curve over its mean; a constant would give 8.8 %) | 4.5 % | 3.1 % |
| correlation | 0.86 | 0.94 |
| pressure swing in the runner at 3000, 3750, 4750 rpm (measured 0.46, 0.62, 0.79 bar) | 0.48, 0.63, 0.82 | 0.49, 0.62, 0.81 |

So the one-dimensional model follows the ups and downs with speed better, and the simulator gets the
amount of air better: the other reads 9 % too much, and why is not known. Its correlation stays
between 0.90 and 0.96 with other flow coefficients (0.55, 0.75), friction, wall heat or exhaust
lengths, and the excess between 6 and 10 %. The pressure wave of the simulator was too weak (0.42, 0.60, 0.68 bar) until its
pipes carried momentum and kinetic energy. With 16 segments a runner the simulator
itself reaches 3.0 % and 0.94 with a mean of 99.0 %. That gain comes from the exhaust, 4.9 m long
here: 16 segments in the exhaust alone give 2.9 % and 0.95, in the intake alone 4.4 % and 0.87. The presets,
with exhausts of 0.15 to 0.8 m, are the other way round: 8 segments in the intake take away a third to a half of
the difference with 32 in five of the seven (7 and 18 % in the RA121E and the CBR600RR) for 20-40 % more time, and 8 in
the exhaust much less, so they have 8 and 4.

A racing engine: Harrison and Dunkley (*The acoustics of racing engine intake systems*, Journal of
Sound and Vibration 271, 2004) measured the intake port and cylinder pressures of a single-cylinder
Formula 1 engine at full pedal. They give its intake pipe (150 mm by 50 mm, on a 30 L plenum) and valve
events, not the rest, taken here from the TJ2005; eight combinations of the unknown ones (valve
timing as given or 20° wider at each end, pipe end correction, exhaust length) were run. At 13,000 rpm and 40° after BDC the cylinder was at 1.57 bar: the
simulator gives 1.47 and the one-dimensional model 1.53 on average, against 1.06 measured and 1.09 and 1.08
at 7000. The momentum and kinetic energy the simulator's pipes now carry brought its port pressure closer to the measured one
(0.144 to 0.113 bar rms during the intake at 13,000 rpm; the one-dimensional model 0.115) and left the cylinder's nearly where it was (1.44).

Filling of the naturally aspirated presets at full pedal, simulator / one-dimensional:

| preset | rpm: simulator / one-dimensional |
|---|---|
| Yamaha SR500 | 3000: 0.87 / 0.88, 4500: 0.89 / 0.89, 5500: 0.92 / 0.90, 6500: 0.86 / 0.88 |
| Mazda SkyActiv-G 2.0 | 2000: 0.89 / 0.85, 4000: 1.03 / 0.99, 6000: 1.11 / 1.09, 7000: 1.02 / 1.00 |
| Toyota 1KR (EGR shut) | 2000: 0.89 / 0.90, 3600: 0.96 / 0.96, 5000: 1.01 / 1.05, 6000: 0.89 / 0.94 |
| Honda CBR600RR | 6000: 0.85 / 0.86, 9000: 0.77 / 0.82, 11250: 1.03 / 1.04, 13500: 1.05 / 1.08 |
| Cosworth CA2006 | 12000: 0.90 / 0.85, 15000: 1.15 / 1.16, 17500: 1.17 / 1.20, 19250: 1.19 / 1.26 |
| Cosworth TJ2005 | 12000: 0.89 / 0.93, 15000: 1.12 / 1.18, 17000: 1.13 / 1.18, 18750: 1.15 / 1.23 |
| Honda RA121E | 8000: 0.79 / 0.83, 10000: 1.01 / 1.08, 12000: 1.13 / 1.24, 13500: 1.19 / 1.26 |

The road engines and the CBR600RR agree within 6 %, the racing ones within 9 %, the simulator mostly on
the low side. Until its pipes carried momentum and kinetic energy, the racing ones, with the lengths they had then, filled up to a
quarter less than the one-dimensional model in the middle of their range (CA2006 at 12,000 rpm: 0.88 / 1.14; with
both, and those same lengths, 1.06).

## Layout

```
src/core/        physics, no UI dependencies
  thermo/          species data, fuels, gas mixture model
  models/          swappable submodels (combustion, heat transfer, friction, knock)
  engines/         engine presets (data)
  config.ts        EngineConfig, the parameters and their defaults
  geometry.ts      slider-crank kinematics; valves.ts lift curves; flow.ts restrictions
  simulator.ts     volume network, ODE system, cycle convergence
  emissions.ts     NO, CO, HC, soot; catalyst and particulate filter
  settling.ts      what a slow point is still doing (turbo spool, knock search…)
  ideal.ts         ideal cycles and loss ladder
  analysis.ts      dyno sweep, spark sweep, pedal step (turbo lag)
  ecu.ts           ECU maps, knock control, default calibration
  calibrate.ts     automatic ECU calibration for a goal
  diagnostics.ts   plausibility checks of a point and of the full-pedal range
  repair.ts        the repair assistant: a tuner's changes, kept when they help
  design.ts        an engine designed from its use and power
  layout.ts        inline, V and boxer: banks and the firing the crank gives
  balance.ts       free forces and moments, crank torque and speed swing
  drive.ts         road test: free engine speed against a vehicle or in neutral
  engineMap.ts     the fast model: maps learned from the full model
  roadSim.ts       routes driven on the map: driver, gear strategies, brakes, consumption
  liveDrive.ts     driving on the map in real time: a pure step from state and pedals to state
  performance.ts   0–100, 400 m, 80–120, top speed and gradeability from the map
  routes.ts        WLTP, NEDC, mountain pass, cruise and circuit routes (wltc.ts: the WLTC trace)
  backend.ts       picks the simulator: Rust/Wasm when loaded, TypeScript otherwise
  wasmSim.ts       the Rust simulator behind the EngineSimulator API (JSON across the boundary)
  wasm/            the compiled core (scripts/build-wasm.sh)
rust/engine-core/ the Rust port of simulator.ts and its models, same operations in the same order
public/maps/     learned maps of the presets
public/calibrations/  precalculated ECU calibrations of the presets, one per goal
src/ui/          React app, workers (sweeps and calibration split across a pool), charts, drawings,
                 sound, translations (en, es)
  chat/            the chat assistant: providers (Anthropic, OpenRouter) and its tools on the app
  simple/          the simple mode: its screen, its experiments and what it says of a result
  live/            the real-time driving panel, its sound (an audio worklet) and its measured precision
scripts/         map learning, preset calibration, checks and benchmarks (npx tsx scripts/<name>.ts)
tests/           vitest
```

New engines are configs (`EngineConfig`), new physics are new components or
models. Roadmap: a crossover pipe between the banks, twin turbos, pilot injection,
real routes from a GPS track.

## Development

```
npm install
npm run dev        # http://localhost:5173
npm test           # includes the Rust/TypeScript parity test (tests/wasm.test.ts)
npm run build:wasm # Rust → src/core/wasm (needs rustup target wasm32-unknown-unknown)
npm run build      # build:wasm + type check + bundle
scripts/publish-local.sh       # build and copy dist/ to PUBLISH_DIR (or ~/.config/engine-sim/publish-dir)
scripts/publish-cloudflare.sh  # build and deploy as a static Cloudflare Worker (settings: see its header)
```

Notes for contributors and coding agents (the rules that keep the two cores and the shipped
maps consistent) are in [AGENTS.md](AGENTS.md).

The Rust core imports `exp`, `log`, `pow`, `sin`, `cos` and `cbrt` from JavaScript's
`Math` (feature `js-math`): that is what makes it bit-identical to the TypeScript
simulator, and it is faster than Rust's software libm in WebAssembly. Any change to the
physics goes into both; `npx tsx scripts/wasm-parity.ts [presets]` (`MODE=step|drive|run`)
compares them field by field and times them, `scripts/wasm-bench.ts` times the
steady-state setup with each.

## License

Copyright (C) 2026 Rafa Campos

Engine lab is free software: you can redistribute it and/or modify it under the terms of the
[GNU Affero General Public License](LICENSE) as published by the Free Software Foundation, version 3.
It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty
of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the license for details.

Set `VITE_SOURCE_URL` when building a public copy: the "About the model" panel then links to the
source, as the AGPL asks of a modified version offered to users over a network.

Real engines and makes appear only as reference data (published specifications to compare the
simulation against); this project has no connection with their makers. Third-party data: the WLTC
speed trace from UN GTR No. 15 (as tabulated in the JRC `wltp` package, EUPL), NASA polynomial
coefficients from GRI-Mech 3.0.
