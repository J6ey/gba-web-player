import mGBA from './vendor/mgba/mgba.wrapper.js';

// Game files (in-game saves and save states) live next to the ROM, in the folder the user opened.
// Nothing is written to browser storage: the emulator's file system is kept in memory only.
// The one thing remembered between visits is the folder *handle* (a permission pointer, no data),
// so "Reopen folder" can ask for access again with one click.

const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const overlay = $('overlay');
const status = $('status');
const hint = $('hint');
const romInput = $('rom-input');
const saveInput = $('save-input');
const romSelect = $('rom-select');
const btnFolder = $('btn-folder');
const btnReopen = $('btn-reopen');
const btnRom = $('btn-rom');
const btnReload = $('btn-reload');
const btnPause = $('btn-pause');
const btnSave = $('btn-save');
const btnLoad = $('btn-load');
const btnFF = $('btn-ff');
const btnExport = $('btn-export');
const btnImport = $('btn-import');
const volume = $('volume');
const where = $('where');

const ROM_EXT = /\.(gba|gbc|gb)$/i;
const canUseFolders = 'showDirectoryPicker' in window;

let emu = null;
let paths = null;
let running = false;
let paused = false;
let ff = 1;

let dir = null;         // FileSystemDirectoryHandle of the opened folder (folder mode)
let romFile = null;     // File the current game was loaded from (single-file mode, used by Reload)
let romName = null;     // file name of the current ROM
const base = (name) => name.replace(/\.[^.]+$/, '');
const memSaves = new Map(); // single-file mode: saves kept in memory per ROM name
let lastSave = null;        // save bytes as last written out (to detect new in-game saves)

// ---------- UI helpers
function setStatus(text, show = true, sub = '') {
  status.textContent = text;
  hint.textContent = sub;
  overlay.classList.toggle('hidden', !show);
}
let toastTimer;
function flash(msg) {
  setStatus(msg, true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => running && setStatus('', false), 1100);
}
function setControls() {
  for (const b of [btnPause, btnSave, btnLoad, btnFF, btnReload, btnExport, btnImport]) b.disabled = !running;
}
function showWhere() {
  // Export/Import are needed whenever saves aren't going to a folder (single-file mode, or no folder support).
  btnExport.hidden = btnImport.hidden = !!dir && canUseFolders;
  where.textContent = dir
    ? `Folder “${dir.name}”: saves are written next to ${romName}`
    : romName
      ? 'Saves are kept in memory only. Use Export Save before closing the page.'
      : '';
}

// ---------- in-memory emulator file system (no IndexedDB mount)
function memMkdirs() {
  for (const p of ['/data', '/data/games', '/data/saves', '/data/states', '/data/cheats',
                   '/data/screenshots', '/data/patches', '/autosave']) {
    try { emu.FS.mkdir(p); } catch { /* exists */ }
  }
}
function memClear(dirPath) {
  for (const f of emu.FS.readdir(dirPath)) if (f !== '.' && f !== '..') emu.FS.unlink(`${dirPath}/${f}`);
}
const memRead = (path) => (emu.FS.analyzePath(path).exists ? emu.FS.readFile(path) : null);

// ---------- folder access
async function ensurePermission(handle) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}
async function readFolderFile(name) {
  try { return new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer()); }
  catch { return null; }
}
async function writeFolderFile(name, bytes) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
}
async function listFolder() {
  const roms = [], files = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== 'file') continue;
    files.push(name);
    if (ROM_EXT.test(name)) roms.push(name);
  }
  return { roms: roms.sort((a, b) => a.localeCompare(b)), files };
}

// Remember the folder handle (not its contents) so it can be reopened next visit.
function handleStore(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('gba-player-folder', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('h');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('h', mode);
      const r = fn(tx.objectStore('h'));
      tx.oncomplete = () => { db.close(); resolve(r && r.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}
const rememberFolder = (h) => handleStore('readwrite', (s) => s.put(h, 'dir')).catch(() => {});
const recallFolder = () => handleStore('readonly', (s) => s.get('dir')).catch(() => null);

// The previous version of the player kept saves in IndexedDB ("/data"). When a ROM has no save
// file in its folder yet, the old save is copied into the folder once so no progress is lost.
function legacyFile(path) {
  return new Promise((resolve) => {
    let req;
    try { req = indexedDB.open('/data'); } catch { return resolve(null); }
    req.onerror = () => resolve(null);
    req.onupgradeneeded = () => req.transaction.abort(); // no old database: don't create one
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('FILE_DATA')) { db.close(); return resolve(null); }
      const get = db.transaction('FILE_DATA').objectStore('FILE_DATA').get(path);
      get.onsuccess = () => { db.close(); resolve(get.result?.contents ? new Uint8Array(get.result.contents) : null); };
      get.onerror = () => { db.close(); resolve(null); };
    };
  });
}

async function openFolder(handle) {
  if (!(await ensurePermission(handle))) { setStatus('Folder access was not granted'); return; }
  await flushSave();
  dir = handle;
  romFile = null;
  await rememberFolder(handle);
  btnReopen.hidden = true;
  const { roms } = await listFolder();
  romSelect.innerHTML = '';
  if (!roms.length) {
    romSelect.hidden = true;
    setStatus(`No ROMs in “${dir.name}”`, true, 'Pick the folder that contains your .gba file.');
    return;
  }
  for (const name of roms) romSelect.add(new Option(name, name));
  romSelect.hidden = false;
  const last = localStorage.getItem('lastRom');
  const pick = roms.includes(last) ? last : roms[0];
  romSelect.value = pick;
  await startFromFolder(pick);
}

// ---------- starting / reloading games
function bootRom(name, romBytes, saveBytes, stateFiles) {
  if (running) { emu.quitGame(); running = false; }
  memClear(paths.gamePath);
  memClear(paths.savePath);
  memClear(paths.saveStatePath);
  emu.FS.writeFile(`${paths.gamePath}/${name}`, romBytes);
  if (saveBytes) emu.FS.writeFile(`${paths.savePath}/${base(name)}.sav`, saveBytes);
  for (const [fname, bytes] of stateFiles) emu.FS.writeFile(`${paths.saveStatePath}/${fname}`, bytes);

  if (!emu.loadGame(`${paths.gamePath}/${name}`)) {
    romName = null;
    setControls();
    setStatus(`Could not load ${name}`);
    return false;
  }
  romName = name;
  lastSave = memRead(`${paths.savePath}/${base(name)}.sav`)?.slice() ?? null;
  running = true;
  paused = false;
  btnPause.textContent = 'Pause';
  setControls();
  setStatus('', false);
  emu.setVolume(Number(volume.value) / 100);
  if (ff !== 1) emu.setFastForwardMultiplier(ff);
  localStorage.setItem('lastRom', name);
  showWhere();
  canvas.focus();
  return true;
}

async function startFromFolder(name) {
  await flushSave();
  setStatus(`Loading ${name}…`);
  const rom = await readFolderFile(name);
  if (!rom) { setStatus(`Could not read ${name}`); return false; }
  const b = base(name);
  const { files } = await listFolder();
  let save = await readFolderFile(`${b}.sav`);
  let moved = false;
  if (!save) {
    save = await legacyFile(`/data/saves/${b}.sav`);
    if (save) { await writeFolderFile(`${b}.sav`, save); moved = true; }
  }
  const states = [];
  for (const f of files) if (f.startsWith(`${b}.ss`)) states.push([f, await readFolderFile(f)]);
  if (!states.length) {
    const old = await legacyFile(`/data/states/${b}.ss0`);
    if (old) { await writeFolderFile(`${b}.ss0`, old); states.push([`${b}.ss0`, old]); }
  }
  const ok = bootRom(name, rom, save, states);
  if (ok && moved) flash(`Moved your old browser save into “${dir.name}”`);
  return ok;
}

async function startFromFile(file) {
  await flushSave();
  dir = null;
  romFile = file;
  romSelect.hidden = true;
  setStatus(`Loading ${file.name}…`);
  const rom = new Uint8Array(await file.arrayBuffer());
  const save = memSaves.get(file.name) ?? (await legacyFile(`/data/saves/${base(file.name)}.sav`));
  return bootRom(file.name, rom, save, []);
}

// Reload re-reads the ROM file from disk (so a re-patched ROM is picked up) and restarts it
// with the current save file.
async function reloadRom() {
  if (!romName) return;
  const ok = dir ? await startFromFolder(romName) : romFile ? await startFromFile(romFile) : false;
  if (ok) flash('ROM reloaded');
}

// ---------- persisting game files
let saveTimer = null;
function onSaveData() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => persistSave().catch((e) => { console.error(e); flash('Could not write the save file'); }), 400);
}
const sameBytes = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
async function persistSave() {
  if (!romName) return;
  const bytes = memRead(`${paths.savePath}/${base(romName)}.sav`);
  if (!bytes || sameBytes(bytes, lastSave)) return;
  lastSave = bytes.slice();
  if (dir) {
    await writeFolderFile(`${base(romName)}.sav`, bytes);
    if (running) flash(`Saved ${base(romName)}.sav to “${dir.name}”`);
  } else {
    memSaves.set(romName, bytes);
  }
}
async function flushSave() {
  if (!running) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  await persistSave().catch(console.error);
}
// The core does not always report save writes, so also check for a changed save file every second.
let writing = false;
setInterval(async () => {
  if (!running || writing) return;
  writing = true;
  try { await persistSave(); } catch (e) { console.error(e); flash('Could not write the save file'); }
  finally { writing = false; }
}, 1000);
async function persistStates() {
  if (!dir) return;
  const b = base(romName);
  for (const f of emu.FS.readdir(paths.saveStatePath)) {
    if (f.startsWith(`${b}.ss`)) await writeFolderFile(f, emu.FS.readFile(`${paths.saveStatePath}/${f}`));
  }
}

function saveState() {
  if (!running) return;
  if (!emu.saveState(0)) return flash('Save state failed');
  persistStates()
    .then(() => flash(dir ? `State saved to “${dir.name}”` : 'State saved (memory only)'))
    .catch((e) => { console.error(e); flash('Could not write the state file'); });
}
function loadState() {
  if (!running) return;
  flash(emu.loadState(0) ? 'State loaded' : 'No saved state');
}

function exportSave() {
  const bytes = memRead(`${paths.savePath}/${base(romName)}.sav`);
  if (!bytes) return flash('No save yet');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes]));
  a.download = `${base(romName)}.sav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importSave(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // The imported file wins: stop the current in-memory save from being written back over it.
  clearTimeout(saveTimer);
  saveTimer = null;
  lastSave = memRead(`${paths.savePath}/${base(romName)}.sav`)?.slice() ?? null;
  if (dir) await writeFolderFile(`${base(romName)}.sav`, bytes);
  else memSaves.set(romName, bytes);
  const ok = dir ? await startFromFolder(romName) : await startFromFile(romFile);
  if (ok) flash('Save imported');
}

// ---------- start-up
async function init() {
  if (!crossOriginIsolated) {
    setStatus('Enabling cross-origin isolation… (reload if this persists)');
    return; // coi-serviceworker will reload the page
  }
  try {
    emu = await mGBA({ canvas });
    paths = emu.filePaths();
    memMkdirs();
  } catch (err) {
    console.error(err);
    setStatus('Failed to start emulator: ' + err.message);
    return;
  }

  // Keyboard is handled by the page (see Key bindings below), not by the emulator's own key map.
  emu.toggleInput(false);

  emu.addCoreCallbacks({
    saveDataUpdatedCallback: onSaveData,
    coreCrashedCallback: () => setStatus('The emulator core crashed. Reload the page.'),
  });

  btnFolder.hidden = !canUseFolders;
  btnExport.hidden = btnImport.hidden = canUseFolders;
  setControls();
  if (canUseFolders) {
    const remembered = await recallFolder();
    if (remembered) {
      btnReopen.hidden = false;
      btnReopen.textContent = `Reopen “${remembered.name}”`;
      btnReopen.onclick = () => openFolder(remembered).catch((e) => setStatus('Could not open folder: ' + e.message));
    }
    setStatus('Open the folder that contains your ROM', true,
      'In-game saves and save states are written to that same folder, next to the ROM. Nothing is uploaded or kept in the browser.');
  } else {
    setStatus('Load a ROM to start', true,
      'This browser can’t write to folders, so use Export Save to keep your progress. Chrome or Edge on a computer saves next to the ROM automatically.');
  }
}

// ---------- events
btnFolder.addEventListener('click', async () => {
  try { await openFolder(await window.showDirectoryPicker({ id: 'gba-roms', mode: 'readwrite' })); }
  catch (e) { if (e.name !== 'AbortError') { console.error(e); setStatus('Could not open folder: ' + e.message); } }
});
btnRom.addEventListener('click', () => romInput.click());
romInput.addEventListener('change', () => {
  const file = romInput.files[0];
  romInput.value = '';
  if (file && emu) startFromFile(file).catch(console.error);
});
romSelect.addEventListener('change', () => dir && startFromFolder(romSelect.value).catch(console.error));
btnReload.addEventListener('click', () => reloadRom().catch(console.error));
btnExport.addEventListener('click', exportSave);
btnImport.addEventListener('click', () => saveInput.click());
saveInput.addEventListener('change', () => {
  const file = saveInput.files[0];
  saveInput.value = '';
  if (file && romName) importSave(file).catch(console.error);
});

btnPause.addEventListener('click', () => {
  paused = !paused;
  if (paused) emu.pauseGame(); else emu.resumeGame();
  btnPause.textContent = paused ? 'Resume' : 'Pause';
});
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

// ---------- key bindings (remappable, kept in localStorage)
const ACTIONS = [
  ['Up', 'Up', 'ArrowUp'], ['Down', 'Down', 'ArrowDown'], ['Left', 'Left', 'ArrowLeft'], ['Right', 'Right', 'ArrowRight'],
  ['A', 'A', 'KeyX'], ['B', 'B', 'KeyZ'], ['L', 'L', 'KeyA'], ['R', 'R', 'KeyS'],
  ['Start', 'Start', 'Enter'], ['Select', 'Select', 'Backspace'],
  ['saveState', 'Save state', 'F1'], ['loadState', 'Load state', 'F4'], ['reload', 'Reload ROM', 'F2'],
  ['fastForward', 'Fast forward (hold)', 'Space'],
];
const GBA_BUTTONS = new Set(['Up', 'Down', 'Left', 'Right', 'A', 'B', 'L', 'R', 'Start', 'Select']);
const DEFAULT_KEYS = Object.fromEntries(ACTIONS.map(([id, , code]) => [id, code]));
let keys = { ...DEFAULT_KEYS };
try { Object.assign(keys, JSON.parse(localStorage.getItem('keyBindings') || '{}')); } catch { /* ignore bad data */ }
let codeToAction = new Map();
function rebuildKeyMap() {
  codeToAction = new Map(Object.entries(keys).filter(([, c]) => c).map(([id, c]) => [c, id]));
  renderBindings();
}
function keyLabel(code) {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) return { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[code];
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code.replace(/(Left|Right)$/, ' ($1)');
}

const held = new Set();
function releaseAll() {
  for (const id of held) if (GBA_BUTTONS.has(id)) emu?.buttonUnpress(id);
  if (held.has('fastForward') && emu) emu.setFastForwardMultiplier(ff);
  held.clear();
}
const typing = (t) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;

window.addEventListener('keydown', (e) => {
  if (capturing) return;
  const id = codeToAction.get(e.code);
  if (!id || !running || typing(e.target) || bindDialog.open) return;
  e.preventDefault();
  if (e.repeat) return;
  held.add(id);
  if (GBA_BUTTONS.has(id)) emu.buttonPress(id);
  else if (id === 'saveState') saveState();
  else if (id === 'loadState') loadState();
  else if (id === 'reload') reloadRom().catch(console.error);
  else if (id === 'fastForward') emu.setFastForwardMultiplier(4);
});
window.addEventListener('keyup', (e) => {
  const id = codeToAction.get(e.code);
  if (!id || !held.has(id)) return;
  held.delete(id);
  if (GBA_BUTTONS.has(id)) emu.buttonUnpress(id);
  else if (id === 'fastForward') emu.setFastForwardMultiplier(ff);
});
window.addEventListener('blur', releaseAll);

// Key bindings dialog
const bindDialog = $('bind-dialog');
const bindList = $('bind-list');
let capturing = null; // action id waiting for a key
function renderBindings() {
  bindList.innerHTML = '';
  for (const [id, label] of ACTIONS) {
    const row = document.createElement('div');
    row.className = 'bind-row';
    const name = document.createElement('span');
    name.textContent = label;
    const btn = document.createElement('button');
    btn.className = 'btn bind-key' + (capturing === id ? ' capturing' : '');
    btn.textContent = capturing === id ? 'Press a key…' : keyLabel(keys[id]);
    btn.title = 'Click, then press the new key (Esc cancels)';
    btn.addEventListener('click', () => { capturing = id; renderBindings(); });
    row.append(name, btn);
    bindList.append(row);
  }
  $('help-keys').innerHTML = ACTIONS.map(([id, label]) => `<tr><td>${label}</td><td>${keyLabel(keys[id])}</td></tr>`).join('');
}
window.addEventListener('keydown', (e) => {
  if (!capturing) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.code !== 'Escape') {
    // A key can only do one thing: take it away from any other action.
    for (const [id, c] of Object.entries(keys)) if (c === e.code && id !== capturing) keys[id] = '';
    keys[capturing] = e.code;
    localStorage.setItem('keyBindings', JSON.stringify(keys));
  }
  capturing = null;
  rebuildKeyMap();
}, true);
$('btn-keys').addEventListener('click', () => { releaseAll(); capturing = null; renderBindings(); bindDialog.showModal(); });
$('bind-reset').addEventListener('click', () => {
  keys = { ...DEFAULT_KEYS };
  localStorage.removeItem('keyBindings');
  capturing = null;
  rebuildKeyMap();
});
bindDialog.addEventListener('close', () => { capturing = null; canvas.focus(); });
bindDialog.addEventListener('cancel', (e) => { if (capturing) e.preventDefault(); }); // Esc while capturing only cancels the capture
rebuildKeyMap();

// Give keyboard focus back to the game after using a toolbar control, so Enter/Space don't re-press it.
$('toolbar').addEventListener('click', (e) => { if (e.target.closest('button') && !bindDialog.open) canvas.focus(); });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
});
window.addEventListener('beforeunload', (e) => {
  // Single-file mode keeps saves in memory: warn before they are lost.
  if (!dir && romName && memSaves.has(romName)) { e.preventDefault(); e.returnValue = ''; }
});

// Touch controls: plain buttons for L/R/Start/Select
for (const b of document.querySelectorAll('#touch button')) {
  const name = b.dataset.btn;
  const down = (e) => { e.preventDefault(); b.classList.add('on'); emu?.buttonPress(name); };
  const up = (e) => { e.preventDefault(); b.classList.remove('on'); emu?.buttonUnpress(name); };
  b.addEventListener('pointerdown', down);
  b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', up);
  b.addEventListener('pointerleave', up);
}

// A touch zone that follows each finger while it slides, and keeps the emulator's pressed buttons
// in step with what the fingers are over. pick(x, y, rect) returns the set of buttons for one finger.
function slideZone(el, pick, { onMove = () => {}, onEnd = () => {}, onChange = () => {} } = {}) {
  const fingers = new Map(); // pointerId -> Set of buttons
  let pressed = new Set();
  const sync = () => {
    const now = new Set([...fingers.values()].flatMap((f) => [...f]));
    for (const b of pressed) if (!now.has(b)) emu?.buttonUnpress(b);
    let added = false;
    for (const b of now) if (!pressed.has(b)) { emu?.buttonPress(b); added = true; }
    if (added && navigator.vibrate) navigator.vibrate(8);
    pressed = now;
    onChange(now);
  };
  const move = (e) => {
    if (!fingers.has(e.pointerId)) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    fingers.set(e.pointerId, pick(e.clientX - r.left, e.clientY - r.top, r));
    onMove(e, r);
    sync();
  };
  const end = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    e.preventDefault();
    if (!fingers.size) onEnd();
    sync();
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId); // keep receiving moves even when the finger leaves the zone
    fingers.set(e.pointerId, new Set());
    move(e);
  });
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
}

// Thumb stick: 8 directions, with a small dead zone in the middle.
const stick = $('stick');
const knob = $('stick-knob');
slideZone(stick, (x, y, r) => {
  const dx = x - r.width / 2, dy = y - r.height / 2;
  const len = Math.hypot(dx, dy);
  const dirs = new Set();
  if (len < r.width * 0.12) return dirs;
  const nx = dx / len, ny = dy / len, t = 0.383; // sin 22.5°: splits the circle into 8 slices
  if (nx > t) dirs.add('Right'); else if (nx < -t) dirs.add('Left');
  if (ny > t) dirs.add('Down'); else if (ny < -t) dirs.add('Up');
  return dirs;
}, { onMove: (e, r) => {
  stick.classList.add('active');
  let dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
  const max = r.width / 2 - knob.offsetWidth / 2, len = Math.hypot(dx, dy);
  if (len > max) { dx *= max / len; dy *= max / len; }
  knob.style.transform = `translate(${dx}px, ${dy}px)`;
}, onEnd: () => {
  stick.classList.remove('active');
  knob.style.transform = '';
} });

// A/B: slide between them; the strip halfway between presses both.
const abZone = $('ab-zone');
const abEls = [...abZone.children];
slideZone(abZone, (x, y) => {
  const zr = abZone.getBoundingClientRect();
  const [a, b] = ['A', 'B'].map((n) => {
    const r = abZone.querySelector(`[data-btn="${n}"]`).getBoundingClientRect();
    return Math.hypot(x - (r.left - zr.left + r.width / 2), y - (r.top - zr.top + r.height / 2));
  });
  const gap = Math.abs(a - b);
  if (gap < 18 && Math.max(a, b) < 90) return new Set(['A', 'B']);
  return new Set([a < b ? 'A' : 'B']);
}, { onChange: (now) => { for (const el of abEls) el.classList.toggle('on', now.has(el.dataset.btn)); } });

// Handy for debugging from the console: gbaPlayer.emu.FS etc.
window.gbaPlayer = { get emu() { return emu; } };

init();
