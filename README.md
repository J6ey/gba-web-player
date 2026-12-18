# GBA Web Player

Play Game Boy Advance games in the browser, powered by [mGBA](https://mgba.io) compiled to WebAssembly.

**No games are included.** Use **Load ROM** to pick a `.gba` file from your own device. The file is copied into your
browser's IndexedDB so it appears in the **Library** menu next time. It is never uploaded to a server.

## Features
- Full-speed emulation (mGBA core, threaded WASM)
- Battery saves are kept automatically in the browser
- Save and load state (F1 / F4), fast forward (hold Space or toggle ×2/×4), volume, fullscreen
- On-screen touch controls on phones and tablets

## Controls
| GBA | Keyboard |
|---|---|
| D-Pad | Arrow keys |
| A / B | X / Z |
| L / R | A / S |
| Start / Select | Enter / Backspace |

## Running it
It's a static site with no build step. The emulator uses threads, so the page must be cross-origin isolated.
`coi-serviceworker.min.js` handles this on hosts that can't set headers (e.g. GitHub Pages).

**GitHub Pages:** Settings → Pages → Deploy from branch → `main` / root.

**Locally:**
```bash
npx serve .        # or any static server
```
Then open the printed URL. `localhost` counts as a secure context, so the service worker works.

## Licenses
The emulator core in `vendor/mgba/` is mGBA (MPL-2.0); see `vendor/mgba/NOTICE.md`.
