import mGBA from './vendor/mgba/mgba.wrapper.js';

const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const overlay = $('overlay');
const status = $('status');
const romInput = $('rom-input');
const library = $('library');
const btnPause = $('btn-pause');
const btnSave = $('btn-save');
const btnLoad = $('btn-load');
const btnFF = $('btn-ff');
const volume = $('volume');

let emu = null;
let running = false;
let paused = false;
let ff = 1;

function setStatus(text, show = true) {
  status.textContent = text;
  overlay.classList.toggle('hidden', !show);
}

function setControls(enabled) {
  for (const b of [btnPause, btnSave, btnLoad, btnFF]) b.disabled = !enabled;
}

function refreshLibrary() {
  const roms = emu.listRoms().filter((f) => f !== '.' && f !== '..');
  library.innerHTML = '<option value="">Library…</option>';
  for (const name of roms) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    library.appendChild(opt);
  }
}

let syncTimer = null;
function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => emu.FSSync().catch(console.error), 500);
}

function startGame(name) {
  if (running) emu.quitGame();
  const path = `${emu.filePaths().gamePath}/${name}`;
  const ok = emu.loadGame(path);
  if (!ok) {
    setStatus(`Could not load ${name}`);
    running = false;
    setControls(false);
    return;
  }
  running = true;
  paused = false;
  btnPause.textContent = 'Pause';
  setControls(true);
  setStatus('', false);
  emu.setVolume(Number(volume.value) / 100);
  localStorage.setItem('lastRom', name);
  canvas.focus();
}

async function init() {
  if (!crossOriginIsolated) {
    setStatus('Enabling cross-origin isolation… (reload if this persists)');
    return; // coi-serviceworker will reload the page
  }
  try {
    emu = await mGBA({ canvas });
    await emu.FSInit();
  } catch (err) {
    console.error(err);
    setStatus('Failed to start emulator: ' + err.message);
    return;
  }

  // Keyboard bindings (SDL key names -> GBA buttons)
  const binds = { X: 'A', Z: 'B', A: 'L', S: 'R', Return: 'Start', Backspace: 'Select', Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right' };
  for (const [key, btn] of Object.entries(binds)) emu.bindKey(key, btn);

  emu.addCoreCallbacks({
    saveDataUpdatedCallback: scheduleSync,
    coreCrashedCallback: () => setStatus('The emulator core crashed. Reload the page.'),
  });

  refreshLibrary();
  const last = localStorage.getItem('lastRom');
  if (last && emu.listRoms().includes(last)) {
    library.value = last;
    setStatus(`Press any key or click to resume ${last}`);
    const resume = () => {
      window.removeEventListener('keydown', resume);
      overlay.removeEventListener('click', resume);
      startGame(last);
    };
    window.addEventListener('keydown', resume);
    overlay.addEventListener('click', resume);
  } else {
    setStatus('Load a ROM to start');
  }
}

romInput.addEventListener('change', () => {
  const file = romInput.files[0];
  if (!file || !emu) return;
  setStatus(`Loading ${file.name}…`);
  emu.uploadRom(file, async () => {
    await emu.FSSync().catch(console.error);
    refreshLibrary();
    library.value = file.name;
    startGame(file.name);
  });
  romInput.value = '';
});

library.addEventListener('change', () => {
  if (library.value) startGame(library.value);
});

btnPause.addEventListener('click', () => {
  paused = !paused;
  if (paused) emu.pauseGame(); else emu.resumeGame();
  btnPause.textContent = paused ? 'Resume' : 'Pause';
});

function saveState() {
  if (!running) return;
  emu.saveState(0) ? (flash('State saved'), scheduleSync()) : flash('Save failed');
}
function loadState() {
  if (!running) return;
  flash(emu.loadState(0) ? 'State loaded' : 'No saved state');
}
btnSave.addEventListener('click', saveState);
btnLoad.addEventListener('click', loadState);

function setFF(mult) {
  ff = mult;
  emu.setFastForwardMultiplier(ff);
  btnFF.textContent = `FF ×${ff}`;
}
btnFF.addEventListener('click', () => setFF(ff >= 4 ? 1 : ff * 2));

volume.addEventListener('input', () => emu && emu.setVolume(Number(volume.value) / 100));

$('btn-full').addEventListener('click', () => {
  const el = $('screen-wrap');
  document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen?.();
});

let toastTimer;
function flash(msg) {
  setStatus(msg, true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => running && setStatus('', false), 900);
}

window.addEventListener('keydown', (e) => {
  if (!running) return;
  if (e.key === 'F1') { e.preventDefault(); saveState(); }
  if (e.key === 'F4') { e.preventDefault(); loadState(); }
  if (e.code === 'Space' && !e.repeat) { e.preventDefault(); emu.setFastForwardMultiplier(4); }
});
window.addEventListener('keyup', (e) => {
  if (running && e.code === 'Space') emu.setFastForwardMultiplier(ff);
});

// Persist saves when the tab is hidden/closed
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && emu) emu.FSSync().catch(() => {});
});

// Touch controls
for (const b of document.querySelectorAll('#touch button')) {
  const name = b.dataset.btn;
  const down = (e) => { e.preventDefault(); b.classList.add('on'); emu?.buttonPress(name); };
  const up = (e) => { e.preventDefault(); b.classList.remove('on'); emu?.buttonUnpress(name); };
  b.addEventListener('pointerdown', down);
  b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', up);
  b.addEventListener('pointerleave', up);
}

init();
