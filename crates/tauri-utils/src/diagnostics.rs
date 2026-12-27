// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Best-effort diagnostic output for Tauri's pre-logger paths.
//!
//! Land patch boundary: a GUI launcher may close the inherited stdout/stderr handles, and
//! `eprintln!` panics when the write fails (with `panic = "abort"` that aborts the host on its
//! next diagnostic line). These helpers write the formatted message and ignore the result,
//! mirroring Land's `Hosted::Stdio` contract: a closed diagnostic pipe must never abort the
//! process. They are the single helper for the fork's `eprintln!` replacements in `tauri` and
//! `tauri-runtime-wry`; removing the fork patch is deleting this module and restoring the
//! upstream `eprintln!` call sites.

use std::fmt;

/// Writes `args` to standard error, ignoring a closed or broken pipe.
///
/// Appends nothing: callers own the exact text and line ending, exactly like `eprintln!`'s
/// arguments (pass a trailing `\n` when a newline is wanted).
pub fn best_effort_stderr(args: fmt::Arguments<'_>) {
  let _ = std::io::Write::write_fmt(&mut std::io::stderr(), args);
}

/// Writes `args` to standard output, ignoring a closed or broken pipe.
///
/// Appends nothing: callers own the exact text and line ending.
pub fn best_effort_stdout(args: fmt::Arguments<'_>) {
  let _ = std::io::Write::write_fmt(&mut std::io::stdout(), args);
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn accepts_formatted_arguments_without_panicking() {
    let value = 7;
    best_effort_stderr(format_args!("diagnostic value: {value}\n"));
    best_effort_stdout(format_args!("diagnostic value: {value}\n"));
  }
}
