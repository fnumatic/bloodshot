# Self-review — Schiffe versenken (Blood → WebAssembly)

Date: 2026-12-27. Scope: initial build before the first push.

## What works well

- **Clean boundary.** Blood owns the whole game state and rules; JavaScript only
  parses the view JSON and renders it. No rule is duplicated except the
  placement preview, which is cosmetic and mirrors the engine's no-touch rule.
- **Zero host imports, zero `unsafe`.** `WebAssembly.Module.imports` is empty and
  the engine uses ordinary Blood slices and structs. The wasm ABI is plain
  integers and pointer/length slices, so the JS bridge is short.
- **Testable core.** All 14 tests run natively under `blood test`, including a
  60-seed auto-play loop and targeted AI scenarios (single hit, line extension,
  sunk ships ignored, checkerboard hunt).
- **Small surface.** No dependencies, no build step for the page, one 116 KB wasm
  file. The theme and responsive layout are hand-written CSS.
- **Finds a fair AI.** Hunt/parity plus neighbour targeting is strong enough to
  beat a naive sequential scan but still loses to systematic play; in the UI
  run it won after 62 player shots with 10 hits (16 % accuracy).

## Trade-offs and limits

- **JSON state per action.** Every click encodes and decodes a ~1 KB JSON
  snapshot. This is negligible for a turn-based game and buys a state-machine
  API that is trivial to test; a pointer-based handle would be faster but needs
  raw memory access.
- **Enemy view leaks sunk-only cells.** Unsunk enemy ships carry their cell count
  in `hits` (not positions) and no cells. For a local single-player game this is
  acceptable; a competitive server version would strip it.
- **Wasm file committed.** GitHub Pages does not build Blood in CI, so
  `site/game.wasm` is checked in. Rebuild with `scripts/build.sh`; the commit
  message should mention when it changes.
- **Preview logic in JS.** If the engine rules for touching ever change, the
  preview in `site/app.js` must follow. The engine remains authoritative on
  click.
- **Toolchain not pinned in CI.** Builds were verified with Blood 0.0.23 and
  lld-22 locally; the workflow only deploys the static `site/` folder.

## Verification evidence

- `blood check`: ok.
- `blood test`: 14 passed, 0 failed.
- Node smoke test of the wasm exports: new game → random placement → battle →
  shoot loop ends in a consistent phase.
- agent-browser run (desktop 1280 px and mobile 390 px): placement, rotation via
  `R`, invalid placement toast, hover preview (5 valid / 4 invalid cells), pick
  up placed ship, random placement (17 ship cells), battle start, shot exchange,
  full game to the defeat overlay, rematch reset, no console errors.
- Fullscreen follow-up: the `Vollbild` button and the `F` key enter and leave
  fullscreen in Chromium; the button label and `aria-pressed` follow the state.
  At 844 × 390 (landscape phone) placement and battle both fit in exactly one
  viewport without scrolling. `manifest.webmanifest` and all three PNG icons are
  served with HTTP 200 and the right content types. Android's system Game Mode
  is outside web control; landscape lock and wake lock could only be tested for
  graceful fallback in headless Chromium, not on a real Android device.
