// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

// `tauri::generate_context!` writes its output to `OUT_DIR`, which Cargo only sets for the doc tests
// of packages that have a build script.
fn main() {
  // `src/pattern/isolation.js` is embedded at compile time through
  // `serialize_to_javascript`'s `#[default_template]` (`include_str!`). Track
  // it explicitly so an edit always invalidates this crate.
  println!("cargo:rerun-if-changed=src/pattern/isolation.js");
}
