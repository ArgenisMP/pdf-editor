#!/bin/sh
# Builds js/scan/folio_scan.wasm, which is committed so that running the app
# needs no Rust. Needs: rustup target add wasm32-unknown-unknown
# simd128: a browser too old for it fails to load the file and the app falls
# back to the JavaScript in js/scan.
set -e
cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/folio_scan.wasm ../js/scan/folio_scan.wasm
