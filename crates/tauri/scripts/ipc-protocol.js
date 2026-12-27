// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

// Land rewrite of Tauri 2.13.1's IPC transport bootstrap.
//
// Upstream sends every invoke through `fetch(<scheme>://ipc.localhost/<cmd>)`
// and, when that promise rejects, logs
// "IPC custom protocol failed, Tauri will now use the postMessage interface
// instead" before replaying the call over postMessage. That is right for a
// broken custom protocol, but not for a document that is being unloaded:
// navigation aborts every in-flight fetch, so each pending call rejects and is
// misreported as a transport failure. Replaying the call is also wrong - the
// document's callbacks are gone and backend work (for example Land's
// `test.poll` / `quickInput.poll` long-polls) would run for a dead page.
//
// This version:
// - tracks `pagehide` / `pageshow` so rejections while unloading are silent
//   and never replayed;
// - warns at most once per document when the custom protocol genuinely fails,
//   then falls back to postMessage for every call;
// - selects postMessage up-front on HTTPS pages (mixed content blocks the
//   custom protocol endpoint) and on Android;
// - still honours Land's `__LAND_FORCE_POSTMESSAGE_IPC__` flag used by the Sky
//   bridge cleanup pass;
// - is idempotent: a second injection is a no-op instead of throwing on the
//   non-configurable `postMessage` property.

;(function () {
  /**
   * A runtime generated key to ensure an IPC call comes from an initialized frame.
   *
   * This is declared outside the `window.__TAURI_INVOKE__` definition to prevent
   * the key from being leaked by `window.__TAURI_INVOKE__.toString()`.
   */
  const __TAURI_INVOKE_KEY__ = __TEMPLATE_invoke_key__

  const processIpcMessage = __RAW_process_ipc_message_fn__
  const osName = __TEMPLATE_os_name__
  const fetchChannelDataCommand = __TEMPLATE_fetch_channel_data_command__

  if (
    typeof window === 'undefined' ||
    !window.__TAURI_INTERNALS__ ||
    'postMessage' in window.__TAURI_INTERNALS__
  ) {
    return
  }

  // Set once a custom-protocol request genuinely fails. From then on every
  // call in this document uses postMessage directly.
  let customProtocolIpcFailed = false

  // True from `pagehide` until a bfcache restore (`pageshow` with persisted).
  // During this window the document is being torn down and fetch rejections
  // are expected navigation aborts, not IPC transport failures.
  let documentUnloading = false

  // on Android we never use it because Android does not have support to reading the request body.
  // A page served over HTTPS (the live dev server) cannot fetch the
  // `http://ipc.localhost` custom protocol endpoint either: WebKit/Chromium
  // block it as mixed content, so use the postMessage interface directly
  // there instead of a request that is always refused.
  const pageProtocol =
    typeof window.location !== 'undefined' && window.location
      ? window.location.protocol
      : ''
  const isAndroid = osName === 'android'
  const canUseCustomProtocol = !isAndroid && pageProtocol !== 'https:'

  if (typeof window.addEventListener === 'function') {
    window.addEventListener(
      'pagehide',
      () => {
        documentUnloading = true
      },
      { capture: true }
    )
    window.addEventListener(
      'pageshow',
      (event) => {
        // A persisted pageshow means the document was restored from the
        // back/forward cache and is live again.
        if (event.persisted) {
          documentUnloading = false
        }
      },
      { capture: true }
    )
  }

  // Land: during `pagehide` the document is being torn down and the webview
  // aborts every in-flight fetch to the IPC custom protocol. The Sky bridge
  // sets this flag for its synchronous cleanup pass so the unlisten commands
  // use the synchronous postMessage transport instead of starting fetches
  // that are guaranteed to reject and warn once per listener.
  function shouldForcePostMessage() {
    return window.__LAND_FORCE_POSTMESSAGE_IPC__ === true
  }

  function isUnloading() {
    return documentUnloading || shouldForcePostMessage()
  }

  function sendViaPostMessage(message, customProtocolIpcBlocked) {
    const { cmd, callback, error, payload, options } = message
    const { data } = processIpcMessage({
      cmd,
      callback,
      error,
      options: {
        ...options,
        customProtocolIpcBlocked
      },
      payload,
      __TAURI_INVOKE_KEY__
    })
    // `window.ipc.postMessage` came from `tauri-runtime-wry` > `wry` [`with_ipc_handler`](https://github.com/tauri-apps/wry/blob/a0403b9e2f1ff9d73be7dce1184f058afcaa1d82/src/lib.rs#L1130)
    window.ipc.postMessage(data)
  }

  function fallbackToPostMessage(message, error) {
    // The navigation aborted this request while tearing the document down.
    // Stay silent and do not replay: there is no live callback to receive the
    // response, and re-sending commands such as long-polls would leave the
    // backend working for a document that no longer exists.
    if (isUnloading()) {
      return
    }

    if (!customProtocolIpcFailed) {
      customProtocolIpcFailed = true
      console.warn(
        'IPC custom protocol failed, Tauri will now use the postMessage interface instead',
        error
      )
    }

    sendViaPostMessage(message, true)
  }

  function sendIpcMessage(message) {
    const { cmd, callback, error, payload, options } = message

    // Android cannot read request bodies over the custom protocol, but the
    // channel-data fetch has no payload and must stay on it there. On an
    // HTTPS page the endpoint is mixed content for every command, so do not
    // make an exception for the channel-data fetch.
    const useCustomProtocol =
      canUseCustomProtocol ||
      (isAndroid && cmd === fetchChannelDataCommand)

    if (!customProtocolIpcFailed && !isUnloading() && useCustomProtocol) {
      const { contentType, data } = processIpcMessage(payload)

      const headers = new Headers((options && options.headers) || {})
      headers.set('Content-Type', contentType)
      headers.set('Tauri-Callback', callback)
      headers.set('Tauri-Error', error)
      headers.set('Tauri-Invoke-Key', __TAURI_INVOKE_KEY__)

      let request
      try {
        request = fetch(window.__TAURI_INTERNALS__.convertFileSrc(cmd, 'ipc'), {
          method: 'POST',
          body: data,
          headers
        })
      } catch (e) {
        // Some webviews throw synchronously for a blocked scheme instead of
        // returning a rejected promise. Treat it like a rejected fetch.
        fallbackToPostMessage(message, e)
        return
      }

      request
        .then((response) => {
          const callbackId =
            response.headers.get('Tauri-Response') === 'ok' ? callback : error
          // we need to split here because on Android the content-type gets duplicated
          switch ((response.headers.get('content-type') || '').split(',')[0]) {
            case 'application/json':
              return response.json().then((r) => [callbackId, r])
            case 'text/plain':
              return response.text().then((r) => [callbackId, r])
            default:
              return response.arrayBuffer().then((r) => [callbackId, r])
          }
        })
        .then(
          ([callbackId, data]) => {
            // The document may have started unloading after the response
            // arrived but before this microtask ran. Its callback map is on
            // the way out; do not report a stale callback for it.
            if (documentUnloading) {
              return
            }
            window.__TAURI_INTERNALS__.runCallback(callbackId, data)
          },
          (e) => {
            fallbackToPostMessage(message, e)
          }
        )
    } else {
      sendViaPostMessage(message, customProtocolIpcFailed)
    }
  }

  Object.defineProperty(window.__TAURI_INTERNALS__, 'postMessage', {
    value: sendIpcMessage
  })
})()
