#!/usr/bin/env bash
# Build the Rust physics core (rust/engine-core) to WebAssembly and copy it into src/core/wasm.
# Built with JavaScript's Math (feature js-math): same numbers as the TypeScript simulator,
# and faster than Rust's software libm in Wasm.
set -euo pipefail
cd "$(dirname "$0")/.."
# The compiler writes the path of the crates it builds into the binary: not this machine's.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
cargo build --manifest-path rust/engine-core/Cargo.toml --release --target wasm32-unknown-unknown --features js-math
mkdir -p src/core/wasm
cp rust/engine-core/target/wasm32-unknown-unknown/release/engine_core.wasm src/core/wasm/engine_core.wasm
