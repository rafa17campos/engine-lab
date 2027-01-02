# Engine lab: notes for coding agents

An engine simulator that runs entirely in the browser: a 0D crank-angle model in
TypeScript, a bit-identical Rust/Wasm port of it, and a React UI. There is no server.
`README.md` explains the physics. Read the section on the part you are changing before
you change it.

## Commands

```
npm install
npm run dev          # Vite dev server, http://localhost:5173
npm test             # vitest: physics checks, presets, road model, Rust/TS parity
npx vitest run tests/road.test.ts      # one file; prefer this while iterating
npm run typecheck    # tsc, the app and tests and then scripts/
npm run build:wasm   # Rust -> src/core/wasm (rustup target add wasm32-unknown-unknown)
npm run build        # build:wasm + typecheck + vite build
```

A few tests run the full model for many cycles. On a busy machine they can take over a
minute (`tests/drive.test.ts` gearboxes, `tests/turbo.test.ts` diesel at idle); the limit,
in `vite.config.ts`, is four. If one of them times out, run that file on its own before you treat it as a
failure.

## Where things live

- `src/core/`: physics, with no UI imports. `simulator.ts` (volume network, ODE, cycle
  convergence), `models/` (combustion, heat transfer, friction, knock), `thermo/`,
  `engines/presets.ts`, `ecu.ts`, `calibrate.ts`, `drive.ts` (road test), `engineMap.ts`
  + `roadSim.ts` + `routes.ts` + `performance.ts` (the fast model behind the Routes tab),
  `liveDrive.ts` (driving in real time on the same map; its panel and sound in `src/ui/live/`, and
  `precision.json` there, made by `scripts/live-check.ts` against the full model. If the maps,
  `liveDrive.ts`, the default vehicles or the manoeuvres change, `tests/livePrecision.test.ts` fails,
  names the presets whose figures no longer hold and gives the command to measure them again;
  the rows it prints go in the README's table. A change of the full model shows there in
  the maps and in two samples: a second of `drive.ts` on a one-cylinder engine, and some cycles of `simulator.ts`
  (its Rust port) on each engine with a turbo, the diesel among them, through a gear change's speeds and pedals. What they do
  not cover leaves old figures and a passing test: what `drive.ts` does only for a turbo or a diesel, and what
  the simulator does between steady points only with several cylinders and no turbo. After a change of those, or of
  how `live-check.ts` works its figures out, measure again without waiting for the test:
  `npx tsx scripts/live-check.ts all src/ui/live/precision.json`).
- `rust/engine-core/`: the Rust port of `simulator.ts` and its models.
- `rust/wave-lab/`: the one-dimensional pipes behind the Pipe waves tab and the Cycle tab's 1D check (`src/ui/waves/`). Rust only.
- `src/ui/`: the React app, its workers, and `i18n.ts` (every user-facing string).
- `src/ui/simple/`: the simple mode, one screen for people who know nothing about engines. Its texts
  (`simple` in `i18n.ts`) state facts about the engines: `experiments.ts` is checked against the model
  by `tests/simpleExperiments.test.ts`, and `explain.ts` must not contradict `diagnostics.ts`
  (`tests/simpleGrid.test.ts`). After a physics or preset change that breaks a text, change the text
  or the experiment. It shares the loaded engine with the complete mode: code there that puts another
  engine in its place (not an edit) starts from `originalEngine`, so that the visitor's own engine is
  kept (`simpleState.ts`), and goes through `place` and not `setUi` (`App.tsx`), so that a test of the one before stops. Its driving screen (`DriveScreen.tsx`) is the live panel with `plain`: what is
  added to the panel for the complete mode goes behind `!plain`. It never drives an engine without
  that very engine's map.
- `public/maps/`, `public/calibrations/`: generated data shipped with the site.
- `scripts/`: generators, checks and benchmarks, run with `npx tsx scripts/<name>.ts`.
  Each script says what it does in its header comment.
- `tests/`: vitest. Those of the screen run in jsdom (first line `// @vitest-environment jsdom`) with `screen.ts`,
  or with `appScreen.ts` for the whole app: its workers run no engine and wait for the test to answer. CI splits the files over four machines by the seconds listed in
  `tests/shardByTime.ts`: add a line there for a new file that takes more than half a minute.

## Rules

- **TypeScript and Rust stay bit-identical.** Any change to the simulator or its models
  goes into both, with the same operations in the same order. The Rust core takes `exp`,
  `log`, `pow`, `sin`, `cos` and `cbrt` from JavaScript's `Math` (feature `js-math`).
  Rebuild with `npm run build:wasm`, commit `src/core/wasm/engine_core.wasm`, and check
  with `tests/wasm.test.ts` and `npx tsx scripts/wasm-parity.ts [presets]`
  (`MODE=step|drive|run`).
- **The wave lab is the exception: Rust only.** Do not port `rust/wave-lab` to TypeScript. Its
  reference is the exact solutions in `rust/wave-lab/tests` (`cargo test --release` there). It
  does not feed the engine simulator, the maps or the calibrations, so a change to it needs no
  `MAP_PHYSICS` bump. `npm run build:wasm` builds it too; commit `src/ui/waves/wave_lab.wasm`.
- **Physics changes invalidate the learned maps and calibrations.** When a change alters
  what the full model returns, describe it in the comment above `MAP_PHYSICS` in
  `src/core/engineMap.ts` under the next number, and give that number to the constant of each
  kind of engine it changes: `MAP_PHYSICS_DIESEL`, `MAP_PHYSICS_PETROL_TURBO`,
  `MAP_PHYSICS_NO_TURBO`, `MAP_PHYSICS_SHORT_RUNNER` (a later change to the others must move this one
  too). The maps are found by those four; `MAP_PHYSICS` is the highest of them. Then regenerate the affected presets with
  `npx tsx scripts/learn-map.ts <preset> public/maps/` and
  `npx tsx scripts/calibrate-presets.ts [preset,…] [goal,…]`. A map whose key does not
  match is skipped without a warning, so stale files look like they work.
  After touching the compressor or turbine model, or a turbo preset, run
  `npx tsx scripts/turbo-check.ts` before relearning anything: it shows where each turbo
  preset's compressor works at full pedal and fails if a stock engine leaves its map.
- **Code in English.** Identifiers, comments, commit messages and docs are in English.
  The UI is translated: add every string to both `en` and `es` in `src/ui/i18n.ts`, and
  never hard-code text in components.
- **Physics with sources.** Model a real effect, name it in a comment (the correlation,
  the paper, the published figure), and add a test that pins the behaviour. Do not tune
  constants until a number matches. When the model deliberately leaves something out,
  say so in the README.
- **Presets are data.** A new engine is an `EngineConfig` in `engines/presets.ts`. New
  physics goes into a new component or submodel, not into special cases for one preset.
  Preset ids are stored in visitors' browsers and in the files they export: one renamed or
  removed is an engine of theirs that no longer opens.
- **The chat uses keys the visitor brings (BYOK).** The key stays in the visitor's browser
  and goes only to the provider they choose. Never add a server, a proxy, telemetry or a
  stored key. `public/_headers` lets the published page run only its own code and talk only to
  those providers: another one needs its address there (`tests/headers.test.ts`). The one exception
  is the visit counter Cloudflare adds to the published page (Web Analytics).
- **Nothing personal or deployment-specific goes in the repository**: no hostnames, IPs,
  account IDs, tokens or home paths. Deployment scripts read their settings from
  `~/.config/engine-sim/` (see `scripts/publish-*.sh`).
