# Device-aware layout profiles

Approved 2026-12-30. TradeMirror has one React/Tauri codebase and two supported
development environments. The device identity and current layout dimensions
are separate concepts.

| Identifier | Default native OS | Reference display |
|---|---|---|
| `DESKTOP` | Windows | 16:9 (1920 × 1080 test viewport) |
| `MACBOOK` | macOS | 1710 × 1107 effective pixels, approximately 1.545:1 |

The native backend resolves the OS using Rust's target OS and reads an optional
machine-local override before the application renders. Other OSes fall back to
`DESKTOP`; only the two environments above are supported. The frontend receives
the resolved identifier through `get_device_profile`, applies it to
`document.documentElement.dataset.device`, then renders the shared application.
Both native startup and the frontend console report `[device] IDENTIFIER (source)`.
Browser-only previews use their platform default; the native file override is
not available in a regular browser. Machine identity does not change when a
window is resized or moved to another monitor.

## Persistent override (optional)

The resolver reads `~/.trademirror/device.json` (Windows:
`%USERPROFILE%\.trademirror\device.json`). To override the automatically detected
profile, create this local file with either of the following JSON values:

```json
{"device":"MACBOOK"}
```

or `{"device":"DESKTOP"}`. The identifiers are case-sensitive. Restart the app
after changing the file; remove the override file to restore automatic selection.
Missing configuration uses the OS default. Invalid/unreadable configuration
falls back safely and the log reports `invalid-override` or `unreadable-override`.
The resolver never logs file contents. Do not include this file in Git or import
it from another machine as part of a shared preference export. No override file
was created during development. Native app startup remains separately authorized.

## Layout architecture

- `src-tauri/src/device_profile.rs`: native resolver, validated identifiers and
  isolated unit tests; `lib.rs` registers the resolved profile and read-only IPC.
- `src/lib/deviceProfile.ts` and `src/main.tsx`: pre-render initialization and
  profile-aware viewport clamping of existing fixed chart menus.
- `src/device-layout.css`: MACBOOK-scoped sizing tokens, aspect-ratio/height
  media queries, safe card container queries and panel-local overflow. Existing
  desktop defaults remain in the original components / shared base styles. No
  chart, risk, broker or indicator logic is duplicated.
- Dashboard preserves the twelve-column grid and panel assignments. MACBOOK
  uses fractional row heights, more compact gaps and local scrolling when
  necessary. Sidebar favorites and account/portfolio content can scroll in
  their own regions. Existing manual collapse remains available.
- Analytics V3 reflows the actual chart toolbar, retains single/quad chart modes,
  uses the chart's existing resize observers, and allocates the right-side panel
  from remaining space. Existing popovers are constrained to the visible viewport
  on MACBOOK; scrollable content keeps controls accessible. The existing planning
  action is a fixed footer of its own Trade panel while the form scrolls, with its
  original disabled state, handler and risk checks. DESKTOP retains its original
  action placement. Trade Log and Settings retain their original structures.

## Validation

Use `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml --lib
device_profile::tests --offline` and `node tools/device_layout/check.mjs` from
the repository root. The browser check requires Node 24+ with built-in SQLite
and an installed Chromium/Edge browser; set `TRADEMIRROR_TEST_BROWSER` to its
executable if it is not detected. It uses an isolated temporary build and browser
profile, in-memory synthetic SQLite, mocked Tauri commands/candles, and no real
broker/alert/database access. It is not a native WebView2/WKWebView acceptance test.

2026-12-30 Windows verification: four Rust device-selection tests passed (OS
defaults, cross-profile overrides, invalid/unreadable fallback, isolated local
override file). TypeScript and production build passed; Vite reported large
existing application chunks. The actual React application passed the isolated
Chromium checks: DESKTOP 1920 × 1080 baseline geometry, MACBOOK 1710 × 1107,
1440 × 900 and 1200 × 700 responsive Dashboard/Analytics geometry, bounded
indicator menu, single/quad chart toolbar, visible planning action when form
scrolls, mocked fullscreen/resize and Trade Log/Settings navigation. Native
Windows and macOS runtime acceptance is not established by these fixtures.

For both native devices, once safe startup is explicitly authorized, inspect
the startup log, check the detected/overridden identifier and actual viewport,
and validate Dashboard (including calendar and risk calculator), Analytics
single and quad modes, chart menus, drawing controls, Trade panel including risk
messages and the planning action, Trade Log forms and Settings. Check resize,
fullscreen and keyboard access. Never submit a live trade or trigger delivery
as part of UI validation. DESKTOP must preserve its original appearance; MACBOOK
must have no unintended page overflow and all essential controls must be
accessible (panel-local scrolling is intentional). Record native results rather
than assuming the test viewport or browser engine proves physical-device parity.
