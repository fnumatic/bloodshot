# Schiffe versenken

A Battleship game for the browser. The complete game engine is written in
[Blood](https://github.com/anomalyco/blood) and compiled to freestanding
WebAssembly (`wasm32-unknown-unknown`). A small vanilla JavaScript host renders
the board and forwards clicks; there is no framework, no bundler and no runtime
dependency.

**Play online:** <https://fnumatic.github.io/bloodshot/>

The interface is in German (`Schiffe versenken`). The engine and browser host
share no state: Blood owns the game, JavaScript only draws the JSON view it
gets back.

## Game rules

- 10 × 10 board per side, five ships: Flugzeugträger (5), Schlachtschiff (4),
  Kreuzer (3), U-Boot (3), Zerstörer (2).
- Ships may not overlap and may not touch, not even diagonally. The engine
  rejects invalid placements and the browser previews them in colour.
- The player places ships manually (click, rotate with `R`), randomly, or
  clears the fleet and starts over. The enemy fleet is generated randomly from
  the game seed with the same rules.
- The player shoots first. Each shot is answered immediately by the AI:
  - hunt mode scans one checkerboard colour while no ship is hit;
  - after a hit it targets open orthogonal neighbours;
  - after two collinear hits it extends the open end of the line;
  - sunk ships are ignored, already-shot cells are never fired at twice.
- The game ends when all five ships of one side are sunk. The result overlay
  shows shots, hits and accuracy.

## How it works

```
+---------------------------+        JSON state + action       +----------------------+
|  site/app.js (browser)    | ------------------------------> |  site/game.wasm      |
|  DOM, input, animation    | <------------------------------ |  Blood engine        |
+---------------------------+    state JSON + view JSON       +----------------------+
```

- The Blood package is a pure state machine over a `Game` struct. Every action
  (`PLACE`, `REMOVE`, `CLEAR`, `RANDOM`, `START`, `SHOOT`) takes the old state
  JSON, applies the rules and returns the new state JSON plus a `View` JSON for
  rendering.
- `g_new(seed, state_out, view_out)` starts a game; `g_action(state, action,
  a, b, state_out, view_out)` applies an action and returns `0` on success or a
  negative error code (`-1` argument, `-2` bounds, `-3` overlap, `-4` touch,
  `-5` wrong phase, `-6` incomplete fleet, `-7` cell already shot, `-8` bad
  state).
- Slices cross the wasm C ABI as pointer + length. The module has **zero host
  imports** and no `unsafe`; JS allocates two scratch buffers once with
  `blood_alloc` and reuses them.
- The enemy fleet cells are only included in the view once a ship is sunk, so
  the rendered state does not contain hidden fleet positions.
- Randomness is a seeded xorshift64* inside Blood; tests pass fixed seeds.

## Fullscreen and Android

- The header button `Vollbild` or the key `F` toggles the browser Fullscreen API.
  It works on desktop browsers and Android Chrome. On iPhone Safari, which has no
  element fullscreen API, the button is hidden.
- While fullscreen is active the page requests a screen wake lock where supported
  and releases it again on exit. On touch devices it also asks for landscape
  orientation.
- Landscape phones get a compact layout: both boards side by side and the fleet
  lists in two columns, so a 844 × 390 viewport fits without scrolling. Portrait
  phones stack the boards as before.
- `manifest.webmanifest` sets `display: fullscreen` and ships 192/512 px icons
  plus a maskable icon. Installing the page via Chrome's "Zum Startbildschirm
  hinzufügen" starts it without browser chrome, the closest a web app gets to
  an Android game mode.
- Android's system Game Mode (Game Dashboard / performance profiles) cannot be
  switched on by a website. The player enables it in Android settings for the
  browser or the installed web app.

## Layout

```
game.blood           engine, AI, JSON view and wasm exports
game_tests.blood     native Blood tests (14 tests)
package.blood        Blood package manifest
site/                static GitHub Pages site
  index.html         page skeleton
  style.css          theme, fullscreen/landscape layout and animations
  app.js             wasm loader, renderer, input, fullscreen and wake lock
  manifest.webmanifest  installable web app manifest (display: fullscreen)
  game.wasm          release build of game.blood (committed for Pages)
  favicon.svg, icon-192.png, icon-512.png, icon-maskable-512.png
scripts/build.sh     check, test and rebuild site/game.wasm
.github/workflows/   GitHub Pages deployment from site/
docs/review.md       self-review notes
```

## Build and test

Requirements:

- Blood 0.0.23 (the repository was built with `blood 0.0.23`);
- an LLVM Clang with the `wasm32` target and `wasm-ld` (for example
  `clang-22` + `lld-22` on Ubuntu 24.04);
- no other dependencies.

```sh
blood check
blood test                                   # 14 tests
blood build schiffe.root \
  --target wasm32-unknown-unknown --emit cdylib --release \
  -o site/game.wasm
```

or simply `scripts/build.sh`, which runs all three steps. If Blood is installed
through `mise` without a default version, the script falls back to
`mise x http:blood@0.0.23 -- blood`. Point the compiler at a specific toolchain
when needed:

```sh
BLOOD_CC=clang-22 BLOOD_WASM_LD=/usr/lib/llvm-22/bin/wasm-ld scripts/build.sh
```

Preview locally (the wasm module is fetched, so `file://` does not work):

```sh
python3 -m http.server 8765 --directory site
# open http://127.0.0.1:8765/
```

## Publishing

The `Deploy Pages` workflow uploads `site/` as a GitHub Pages artifact on every
push to `main`. The built `site/game.wasm` is committed because the site does
not run the Blood compiler in CI.

## License

MIT. See [LICENSE](LICENSE).
