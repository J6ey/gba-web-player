# GBA Web Player

Play Game Boy Advance games in the browser, powered by [mGBA](https://mgba.io) compiled to WebAssembly.

**No games are included.** Bring your own `.gba` file. Nothing is uploaded to a server, and nothing is stored in the browser.

## Where saves go
- **Open Folder** (Chrome or Edge on a computer): pick the folder that holds your ROM. The player lists the ROMs in it,
  and writes the game's saves right next to the ROM: `<rom name>.sav` for in-game saves and `<rom name>.ss0` for save
  states. Next visit, **Reopen “folder”** asks for access again with one click (only the folder handle is remembered).
- **Load ROM** (any browser): plays a single file. Browsers without folder access keep the save in memory, so use
  **Export Save** to download it and **Import Save** to bring it back.
- **Reload ROM** (F2) reads the ROM file again from disk and restarts it with the current save, which is handy after
  re-patching a ROM.
- Saves made by the earlier version of this player (kept in the browser) are copied into the ROM's folder the first time
  you open that ROM from a folder.

## Features
- Full-speed emulation (mGBA core, threaded WASM)
- In-game saves and save states written next to the ROM on your disk
- Save and load state (F1 / F4), fast forward (hold Space or toggle ×2/×4), volume, fullscreen
- On-screen touch controls on phones and tablets: a thumb stick (slide for all 8 directions) and A/B you can slide
  between, with the middle pressing both

## Controls
Defaults are below. Click **Keys** to change any of them (GBA buttons and the save/load state, reload and
fast-forward hotkeys); your choices are remembered in this browser.

| GBA | Keyboard |
|---|---|
| D-Pad | Arrow keys |
| A / B | X / Z |
| L / R | A / S |
| Start / Select | Enter / Backspace |
| Save / load state | F1 / F4 |
| Reload ROM | F2 |
| Fast forward | Hold Space |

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
