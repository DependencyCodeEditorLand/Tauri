// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Land patch boundary: CORS preflight cache policy for the custom-protocol IPC endpoint.
//!
//! Upstream answers every `OPTIONS` preflight with only `Access-Control-Allow-Headers: *`
//! (and `Access-Control-Allow-Origin: *` from the shared response path). Chromium then
//! caches that preflight for its 5 second default, so every frequently invoked command
//! URL pays an extra custom-protocol round trip before its `POST`.
//!
//! Every custom-protocol IPC request carries non-safelisted headers (`Tauri-Callback`,
//! `Tauri-Error`, `Tauri-Invoke-Key`), so the preflight is required; only its lifetime is
//! being raised here. The allowed origin, methods and headers are static, so caching the
//! preflight cannot make a previously rejected request succeed.
//!
//! This module is the whole Land patch for the preflight policy: removing the fork patch
//! is deleting this file, the `mod preflight;` line and the `preflight::cache_headers`
//! call in `protocol.rs`. Upstreaming it is a self-contained PR to `tauri-apps/tauri`.

use http::header::{ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_MAX_AGE};
use http::{HeaderMap, HeaderValue};

/// Methods the IPC endpoint accepts. `GET`/`HEAD` are not routed by the handler, so
/// advertising only the two routed methods is sufficient for the preflight check.
pub(crate) const ALLOWED_METHODS: &str = "POST, OPTIONS";

/// How long (in seconds) the webview may cache a successful IPC preflight.
///
/// Ten minutes: long enough that the workbench's hot command URLs stop re-preflighting,
/// short enough that a browser restart or policy change is picked up without waiting
/// for a long-lived cache entry to expire.
pub(crate) const PREFLIGHT_MAX_AGE_SECONDS: &str = "600";

/// Adds the preflight cache headers to an `OPTIONS` response.
///
/// Inserts `Access-Control-Allow-Methods` and `Access-Control-Max-Age`. Other headers
/// already on `headers` (for example `Access-Control-Allow-Headers` set by the caller)
/// are left untouched.
pub(crate) fn cache_headers(headers: &mut HeaderMap) {
  headers.insert(
    ACCESS_CONTROL_ALLOW_METHODS,
    HeaderValue::from_static(ALLOWED_METHODS),
  );
  headers.insert(
    ACCESS_CONTROL_MAX_AGE,
    HeaderValue::from_static(PREFLIGHT_MAX_AGE_SECONDS),
  );
}

#[cfg(test)]
mod tests {
  use super::*;
  use http::header::{HeaderName, ACCESS_CONTROL_ALLOW_HEADERS};

  #[test]
  fn inserts_preflight_cache_headers() {
    let mut headers = HeaderMap::new();
    cache_headers(&mut headers);

    assert_eq!(
      headers
        .get(ACCESS_CONTROL_ALLOW_METHODS)
        .and_then(|value| value.to_str().ok()),
      Some("POST, OPTIONS")
    );
    assert_eq!(
      headers
        .get(ACCESS_CONTROL_MAX_AGE)
        .and_then(|value| value.to_str().ok()),
      Some("600")
    );
  }

  #[test]
  fn preserves_existing_headers() {
    let mut headers = HeaderMap::new();
    headers.insert(ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("*"));
    cache_headers(&mut headers);

    assert_eq!(
      headers
        .get(ACCESS_CONTROL_ALLOW_HEADERS)
        .and_then(|value| value.to_str().ok()),
      Some("*")
    );
    assert!(headers.contains_key(HeaderName::from_static("access-control-max-age")));
  }

  #[test]
  fn max_age_is_a_positive_whole_number_of_seconds() {
    assert!(PREFLIGHT_MAX_AGE_SECONDS
      .parse::<u64>()
      .is_ok_and(|seconds| seconds > 0));
  }
}
