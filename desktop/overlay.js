'use strict';

// Point at App: a small floating button over whatever is on screen (overlay.html), and the key combination
// Ctrl+Alt+G, both of which put up a full-screen selection window (overlay-select.html) on every display. The user
// drags a rectangle; the part of the screen inside it is captured and read by the automation engine's own tools
// (desktop/automation-tool.js: captureRegion), and a chat opens in the main window with the picture and the words
// read from it. The capture is a read the user asked for by dragging, so it needs no approval ticket; anything the
// agent then does on the desktop still goes through that engine's tickets, unchanged.
//
// The overlay windows are helpers, not reasons to live: they are in none of the tests that keep the app in the tray
// (desktop/main.js), they are taken down on quit, and only this module's own shortcut is unregistered on the way out -
// the quick chat's binding is its own (desktop/quick.js) and unregisterAll is never called here.
const { app, BrowserWindow, Menu, globalShortcut, ipcMain, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const Automation = require('./automation-tool');

const SIZE = 64;
const SHORTCUT = 'Ctrl+Alt+G';
const PROMPT = "What's on this part of my screen? Describe it and note anything actionable.";
const MIN_SIZE = 8;
const MARGIN = 16;
const ROOT = path.join(__dirname, '..');
const DEFAULTS = { on: true, hidden: false, shortcut: SHORTCUT };

const clamp = (value, low, high) => Math.min(Math.max(low, high), Math.max(low, value));

// A drag between two points, either way round, as a rectangle with its corner at the smaller of each pair.
function normalizeRect(a, b) {
 const x = Math.round(Math.min(Number(a?.x) || 0, Number(b?.x) || 0));
 const y = Math.round(Math.min(Number(a?.y) || 0, Number(b?.y) || 0));
 const right = Math.round(Math.max(Number(a?.x) || 0, Number(b?.x) || 0));
 const bottom = Math.round(Math.max(Number(a?.y) || 0, Number(b?.y) || 0));
 return { x, y, width: right - x, height: bottom - y };
}

// A rectangle in CSS pixels on one display, as physical pixels: the display's own origin and scale say where its
// points land on the whole screen, which is what the screen grab is cropped by.
function toPhysical(rect, display) {
 const scale = Number(display?.scaleFactor) || 1;
 const bounds = display?.bounds || { x: 0, y: 0, width: 0, height: 0 };
 return {
  x: Math.round(bounds.x * scale + (Number(rect?.x) || 0) * scale),
  y: Math.round(bounds.y * scale + (Number(rect?.y) || 0) * scale),
  width: Math.max(1, Math.round((Number(rect?.width) || 0) * scale)),
  height: Math.max(1, Math.round((Number(rect?.height) || 0) * scale)),
 };
}

// A physical rectangle kept inside one display's physical bounds, so a drag that ends at an edge stays a rectangle
// on that screen and never half of it.
function clampRect(rect, display) {
 const scale = Number(display?.scaleFactor) || 1;
 const bounds = display?.bounds || { x: 0, y: 0, width: 0, height: 0 };
 const left = bounds.x * scale, top = bounds.y * scale;
 const right = left + bounds.width * scale, bottom = top + bounds.height * scale;
 const x = clamp(Math.round(Number(rect?.x) || 0), left, right - 1);
 const y = clamp(Math.round(Number(rect?.y) || 0), top, bottom - 1);
 return {
  x, y,
  width: clamp(Math.round(Number(rect?.width) || 0), 1, right - x),
  height: clamp(Math.round(Number(rect?.height) || 0), 1, bottom - y),
 };
}

// The message the capture opens: the question, and under it the text the OCR read on that part of the screen.
function buildMessage(text) {
 const read = String(text || '').trim();
 return read ? `${PROMPT}\n\nText read on this part of the screen:\n${read}` : PROMPT;
}

let host = null;
let config = { ...DEFAULTS };
let failed = false;
let bound = '';
let launcher = null;
let launcherHeld = null;
const selects = new Map();

const file = () => path.join(app.getPath('userData'), 'overlay.json');
const keep = () => fs.promises.writeFile(file(), JSON.stringify(config)).catch(() => {});

function read() {
 let saved = {};
 try { saved = JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch {}
 return {
  on: saved.on !== false,
  hidden: !!saved.hidden,
  shortcut: typeof saved.shortcut === 'string' && saved.shortcut ? saved.shortcut : SHORTCUT,
 };
}

const state = () => ({ on: config.on, hidden: config.hidden, shortcut: config.shortcut, failed, selecting: selects.size > 0, shown: !!(launcher && !launcher.isDestroyed() && launcher.isVisible()) });

// Only this overlay's own combination is ever registered or unregistered here.
function bind() {
 if (bound) { try { globalShortcut.unregister(bound); } catch {} bound = ''; }
 failed = false;
 if (!config.on) return;
 try {
  failed = !globalShortcut.register(config.shortcut, toggle);
  if (!failed) bound = config.shortcut;
 } catch { failed = true; }
}

function spot() {
 const area = screen.getPrimaryDisplay().workArea;
 return {
  x: Math.round(area.x + area.width - SIZE - MARGIN),
  y: Math.round(area.y + area.height - SIZE - MARGIN),
  width: SIZE, height: SIZE,
 };
}

function createLauncher() {
 if (launcher && !launcher.isDestroyed()) return launcher;
 launcher = new BrowserWindow({
  ...spot(),
  show: false,
  frame: false,
  transparent: true,
  hasShadow: false,
  backgroundColor: '#00000000',
  resizable: false,
  maximizable: false,
  minimizable: false,
  fullscreenable: false,
  skipTaskbar: true,
  alwaysOnTop: true,
  title: 'OpenGhost',
  icon: host?.icon,
  webPreferences: {
   preload: path.join(__dirname, 'overlay-preload.js'),
   contextIsolation: true,
   sandbox: true,
  },
 });
 launcher.setAlwaysOnTop(true, 'floating');
 if (process.platform === 'darwin') launcher.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
 launcher.on('closed', () => { launcher = null; launcherHeld = null; });
 launcher.webContents.on('context-menu', () => {
  Menu.buildFromTemplate([
   { label: 'Open OpenGhost', click: () => host?.showMain?.() },
   { label: 'Selection mode', click: () => startSelection() },
   { label: 'Hide', click: () => setHidden(true) },
  ]).popup({ window: launcher });
 });
 launcher.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
 launcher.loadFile(path.join(ROOT, 'overlay.html'));
 return launcher;
}

function showLauncher() {
 if (!config.on || config.hidden) return;
 createLauncher();
 if (launcher.webContents.isLoading()) launcher.webContents.once('did-finish-load', () => launcher?.show());
 else launcher.show();
}

function hideLauncher() {
 if (launcher && !launcher.isDestroyed()) launcher.hide();
}

function setHidden(hidden) {
 config.hidden = !!hidden;
 keep();
 if (config.hidden) hideLauncher();
 else showLauncher();
 changed();
}

function createSelect(display) {
 const win = new BrowserWindow({
  ...display.bounds,
  show: false,
  frame: false,
  transparent: true,
  hasShadow: false,
  backgroundColor: '#00000000',
  resizable: false,
  maximizable: false,
  minimizable: false,
  fullscreenable: false,
  skipTaskbar: true,
  alwaysOnTop: true,
  title: 'OpenGhost',
  icon: host?.icon,
  webPreferences: {
   preload: path.join(__dirname, 'overlay-preload.js'),
   contextIsolation: true,
   sandbox: true,
  },
 });
 win.setAlwaysOnTop(true, 'screen-saver');
 if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
 selects.set(win.id, { win, display });
 win.on('closed', () => selects.delete(win.id));
 win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
 win.loadFile(path.join(ROOT, 'overlay-select.html'));
 return win;
}

function startSelection() {
 if (!config.on || selects.size) return;
 hideLauncher();
 const ready = [];
 for (const display of screen.getAllDisplays()) {
  const win = createSelect(display);
  ready.push(new Promise(resolve => {
   if (win.webContents.isLoading()) win.webContents.once('did-finish-load', resolve);
   else resolve();
  }));
 }
 Promise.all(ready).then(() => {
  for (const { win } of selects.values()) { win.show(); win.focus(); }
 });
}

function cancelSelection() {
 for (const { win } of [...selects.values()]) if (!win.isDestroyed()) win.close();
 selects.clear();
 showLauncher();
}

function toggle() {
 if (selects.size) cancelSelection();
 else startSelection();
}

async function picked(cssRect, display) {
 const rect = clampRect(toPhysical(cssRect, display), display);
 for (const { win } of [...selects.values()]) if (!win.isDestroyed()) win.close();
 selects.clear();
 let shot = { error: 'That part of the screen could not be read.' };
 try { shot = await Automation.captureRegion(rect); } catch {}
 showLauncher();
 if (shot.error || !shot.image) return;
 const payload = { image: shot.image, width: shot.width || rect.width, height: shot.height || rect.height, text: shot.text || '', rect };
 host?.showMain?.(main => main.webContents.send('overlay:open', payload));
}

function changed() {
 const view = state();
 for (const win of BrowserWindow.getAllWindows()) {
  if (win.isDestroyed() || win === launcher || [...selects.keys()].includes(win.id)) continue;
  win.webContents.send('overlay:changed', view);
 }
}

function apply(next) {
 if (next && typeof next === 'object') {
  if (typeof next.on === 'boolean') config.on = next.on;
  if (typeof next.hidden === 'boolean') config.hidden = next.hidden;
  if (typeof next.shortcut === 'string' && next.shortcut) config.shortcut = next.shortcut;
 }
 bind();
 keep();
 if (!config.on) { cancelSelection(); hideLauncher(); }
 else if (config.hidden) hideLauncher();
 else showLauncher();
 changed();
 return state();
}

// Dragging the button: the page says how far the pointer has gone since it took hold, and the window follows.
function dragLauncher(phase, dx, dy) {
 if (!launcher || launcher.isDestroyed()) return;
 if (phase === 'start') { launcherHeld = launcher.getBounds(); return; }
 if (!launcherHeld) return;
 if (phase !== 'move') {
  launcherHeld = null;
  return;
 }
 launcher.setBounds({
  x: Math.round(launcherHeld.x + (Number(dx) || 0)),
  y: Math.round(launcherHeld.y + (Number(dy) || 0)),
  width: SIZE, height: SIZE,
 });
}

function teardown() {
 if (bound) { try { globalShortcut.unregister(bound); } catch {} bound = ''; }
 for (const { win } of [...selects.values()]) if (!win.isDestroyed()) win.destroy();
 selects.clear();
 if (launcher && !launcher.isDestroyed()) launcher.destroy();
 launcher = null;
 launcherHeld = null;
}

function setup(options) {
 host = options;
 config = read();
 bind();
 const fromApp = options.fromApp;
 const mine = event => fromApp(event) && !!launcher && event.sender === launcher.webContents;
 const selecting = event => {
  const row = [...selects.values()].find(each => event.sender === each.win.webContents);
  return fromApp(event) && row ? row : null;
 };
 ipcMain.handle('overlay:get', event => fromApp(event) ? state() : null);
 ipcMain.handle('overlay:set', (event, next) => fromApp(event) && next && typeof next === 'object' ? apply(next) : null);
 ipcMain.on('overlay:select', event => { if (mine(event)) startSelection(); });
 ipcMain.on('overlay:drag', (event, phase, dx, dy) => { if (mine(event)) dragLauncher(phase, dx, dy); });
 ipcMain.on('overlay:picked', (event, rect) => {
  const row = selecting(event);
  if (row && rect && typeof rect === 'object') picked(rect, row.display);
 });
 ipcMain.on('overlay:cancel', event => { if (selecting(event)) cancelSelection(); });
 app.on('will-quit', teardown);
 if (config.on && !config.hidden) showLauncher();
}

module.exports = {
 setup, state, apply, bind, startSelection, cancelSelection, toggle, teardown,
 createLauncher, showLauncher, hideLauncher, setHidden,
 launcherWindow: () => launcher,
 selectWindows: () => [...selects.values()].map(row => row.win),
 normalizeRect, toPhysical, clampRect, buildMessage,
 SHORTCUT, PROMPT, MIN_SIZE, SIZE,
};