'use strict';

// Voice input for Skydive-style computer control: one global key combination (Ctrl+Shift+V by default) starts and
// stops listening in the main window, and the page turns the speech into a chat message. This module keeps the
// settings (userData/voice.json), registers only its own shortcut, and passes the toggle to the window. It never calls
// globalShortcut.unregisterAll, so the quick chat's and the overlay's shortcuts stay as they are.
const { app, BrowserWindow, globalShortcut, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SHORTCUT = 'Ctrl+Shift+V';
const SHORTCUT = DEFAULT_SHORTCUT;
// How long a pause in speech waits before the words are sent, and how long "Try voice" listens at most.
const SILENCE_MS = 2000;
const TEST_MS = 10000;
// The languages the speech recognizer may listen in. 'auto' follows the computer's own language in the page.
const LANGUAGES = [
 { code: 'auto', name: 'Auto (system language)' },
 { code: 'en-US', name: 'English (United States)' },
 { code: 'en-GB', name: 'English (United Kingdom)' },
 { code: 'en-IN', name: 'English (India)' },
 { code: 'hi-IN', name: 'Hindi (India)' },
 { code: 'es-ES', name: 'Spanish (Spain)' },
 { code: 'fr-FR', name: 'French (France)' },
 { code: 'de-DE', name: 'German (Germany)' },
 { code: 'it-IT', name: 'Italian (Italy)' },
 { code: 'pt-BR', name: 'Portuguese (Brazil)' },
 { code: 'ru-RU', name: 'Russian (Russia)' },
 { code: 'zh-CN', name: 'Chinese (Mandarin)' },
 { code: 'ja-JP', name: 'Japanese (Japan)' },
];
const DEFAULTS = { on: true, shortcut: DEFAULT_SHORTCUT, language: 'en-US', continuous: true, threshold: 15 };
// What a combination is made of, as Electron names it (the same grammar as the quick chat's shortcut).
const MODS = ['Command', 'Control', 'Ctrl', 'Alt', 'Option', 'Shift', 'Super', 'Meta', 'CommandOrControl', 'CmdOrCtrl'];
const KEY = /^([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|[`\-=\[\]\\;',./])$/;

const clamp = (value, low, high) => Math.min(Math.max(low, high), Math.max(low, value));

// A combination is one key with at least one of Ctrl, Alt, Shift or the system key; a function key may stand alone.
function valid(shortcut) {
 if (typeof shortcut !== 'string' || shortcut.length > 60) return false;
 const parts = shortcut.split('+'), key = parts.pop();
 return KEY.test(key) && parts.every(part => MODS.includes(part)) && new Set(parts).size === parts.length && (parts.length > 0 || /^F\d+$/.test(key));
}

// Anything read from disk comes back as the full, safe set of settings.
function sanitize(saved) {
 const data = saved && typeof saved === 'object' ? saved : {};
 const threshold = Number(data.threshold);
 return {
  on: data.on !== false,
  shortcut: valid(data.shortcut) ? data.shortcut : DEFAULT_SHORTCUT,
  language: LANGUAGES.some(item => item.code === data.language) ? data.language : DEFAULTS.language,
  continuous: data.continuous !== false,
  threshold: Number.isFinite(threshold) ? Math.round(clamp(threshold, 0, 100)) : DEFAULTS.threshold,
 };
}

let host = null;
let config = { ...DEFAULTS };
let failed = false;
let bound = '';
let dataDir = '';

const file = () => path.join(dataDir || app.getPath('userData'), 'voice.json');
const keep = () => { try { fs.writeFileSync(file(), JSON.stringify(config)); } catch {} };

function read() {
 let saved = {};
 try { saved = JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch {}
 return sanitize(saved);
}

const state = () => ({
 on: config.on,
 shortcut: config.shortcut,
 language: config.language,
 continuous: config.continuous,
 threshold: config.threshold,
 failed,
 languages: LANGUAGES.map(item => ({ ...item })),
 silenceMs: SILENCE_MS,
 testMs: TEST_MS,
 platform: process.platform,
});

// Only this module's own combination is ever registered or unregistered here.
function bind() {
 if (bound) { try { globalShortcut.unregister(bound); } catch {} bound = ''; }
 failed = false;
 if (!config.on) return;
 try {
  const ok = globalShortcut.register(config.shortcut, toggle);
  failed = !ok;
  if (ok) bound = config.shortcut;
 } catch { failed = true; }
}

// The shortcut asks the main window to start or stop listening; minimized or hidden, the window is brought back first.
function toggle() {
 if (!config.on) return;
 if (host?.showMain) {
  host.showMain(main => { if (main && !main.isDestroyed?.()) main.webContents.send('voice:toggle'); });
  return;
 }
 const win = host?.window?.();
 if (win && !win.isDestroyed?.()) win.webContents.send('voice:toggle');
}

function changed() {
 const view = state();
 for (const each of BrowserWindow.getAllWindows()) {
  if (!each.isDestroyed?.()) each.webContents.send('voice:changed', view);
 }
}

function apply(next) {
 const before = config.shortcut;
 if (next && typeof next === 'object') {
  if (typeof next.on === 'boolean') config.on = next.on;
  if (valid(next.shortcut)) config.shortcut = next.shortcut;
  if (typeof next.language === 'string' && LANGUAGES.some(item => item.code === next.language)) config.language = next.language;
  if (typeof next.continuous === 'boolean') config.continuous = next.continuous;
  if (next.threshold !== undefined && Number.isFinite(Number(next.threshold))) config.threshold = Math.round(clamp(Number(next.threshold), 0, 100));
 }
 bind();
 // A combination the system would not give is not kept: the one before it comes back.
 const refused = failed && config.on && config.shortcut !== before ? config.shortcut : '';
 if (refused) {
  config.shortcut = before;
  bind();
 }
 keep();
 changed();
 return refused ? { ...state(), refused } : state();
}

function teardown() {
 if (bound) { try { globalShortcut.unregister(bound); } catch {} bound = ''; }
}

function setup(options) {
 host = options || {};
 dataDir = typeof host.dir === 'string' && host.dir ? host.dir : '';
 config = read();
 bound = '';
 bind();
 const fromApp = host.fromApp || (() => true);
 ipcMain.handle('voice:get', event => fromApp(event) ? state() : null);
 ipcMain.handle('voice:set', (event, next) => fromApp(event) && next && typeof next === 'object' ? apply(next) : null);
 ipcMain.on('voice:status', (event, on) => {
  if (!fromApp(event)) return;
  if (typeof host.listening === 'function') host.listening(!!on);
 });
 app.on('will-quit', teardown);
 return state();
}

module.exports = {
 setup, state, apply, bind, teardown, toggle, valid, sanitize, read,
 LANGUAGES, DEFAULTS, DEFAULT_SHORTCUT, SHORTCUT, SILENCE_MS, TEST_MS,
};
