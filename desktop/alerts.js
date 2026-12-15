'use strict';

// Price alerts: a symbol, a side (above/below) and a threshold, watched once a minute through the same market
// reads everything else uses (desktop/market.js). When the measured price crosses, the alert fires once - a
// desktop notification and a message in a chat of its own - and stands down until it is resumed. Resuming re-arms
// it; pausing stops the watching; deleting takes it away. The list lives in store/alerts.json under the app's
// data folder, so it survives restarts.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Market = require('./market');

let electron = null;
try { electron = require('electron'); } catch {}
const appOf = () => electron && typeof electron === 'object' && electron.app && typeof electron.app.getPath === 'function' ? electron.app : null;

const POLL_MS = 60000;
const CONDITIONS = ['above', 'below'];
// The sound a crossing makes, kept beside the alerts themselves in the same file: on, at 70%, until changed.
const DEFAULT_SOUND = { on: true, volume: 70 };

let host = null;
let rows = [];
let soundPrefs = { ...DEFAULT_SOUND };
let timer = null;
let polling = false;

const alertsFile = () => path.join(host?.dataDir || (appOf() ? appOf().getPath('userData') : path.join(require('node:os').homedir(), '.openghost')), 'store', 'alerts.json');

function load() {
 try {
  const saved = JSON.parse(fs.readFileSync(alertsFile(), 'utf8'));
  rows = Array.isArray(saved?.alerts) ? saved.alerts.filter(valid) : [];
  soundPrefs = soundOf(saved?.sound);
 } catch { rows = []; soundPrefs = { ...DEFAULT_SOUND }; }
}

function soundOf(value) {
 const volume = Math.round(Number(value?.volume));
 return {
  on: value?.on !== false,
  volume: Number.isFinite(volume) ? Math.min(100, Math.max(0, volume)) : DEFAULT_SOUND.volume,
 };
}

const soundView = () => ({ ...soundPrefs });

function setSound(next = {}) {
 soundPrefs = soundOf({ ...soundPrefs, ...(typeof next.on === 'boolean' ? { on: next.on } : {}), ...(next.volume !== undefined ? { volume: next.volume } : {}) });
 keep();
 changed();
 return { sound: soundView(), alerts: list() };
}

function keep() {
 try { fs.mkdirSync(path.dirname(alertsFile()), { recursive: true }); } catch {}
 try { fs.writeFileSync(alertsFile(), JSON.stringify({ alerts: rows, sound: soundView() }, null, 1)); } catch {}
}

function valid(row) {
 return !!row && typeof row === 'object' && typeof row.id === 'string' && typeof row.symbol === 'string' && row.symbol
  && CONDITIONS.includes(row.condition) && Number.isFinite(Number(row.threshold));
}

const view = row => ({ ...row });
const list = () => rows.map(view);

// The crossing itself: at or past the threshold, on the side the person asked for.
function crossed(alert, price) {
 const value = Number(price), threshold = Number(alert?.threshold);
 if (!Number.isFinite(value) || !Number.isFinite(threshold)) return false;
 return alert.condition === 'above' ? value >= threshold : value <= threshold;
}

function messageFor(alert, quote) {
 const price = Number(quote?.price);
 const shown = Number.isFinite(price) ? price.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(quote?.price ?? '');
 return `Price alert: ${alert.symbol} is ${shown} ${quote?.currency || ''}, ${alert.condition} ${Number(alert.threshold).toLocaleString('en-US', { maximumFractionDigits: 2 })}.`;
}

function add(input = {}) {
 const symbol = String(input.symbol || '').trim().toUpperCase();
 const condition = String(input.condition || '').trim().toLowerCase();
 const threshold = Number(input.threshold);
 if (!symbol || symbol.length > 24) return { error: 'Give the alert a symbol, such as BTC, XAU/USD or RELIANCE.' };
 if (!Market.kindOf(symbol)) return { error: 'Give the alert a symbol, such as BTC, XAU/USD or RELIANCE.' };
 if (!CONDITIONS.includes(condition)) return { error: 'Choose whether the price must go above or below the threshold.' };
 if (!Number.isFinite(threshold) || threshold <= 0) return { error: 'The threshold must be a number above zero.' };
 const row = {
  id: crypto.randomBytes(8).toString('hex'),
  symbol, condition, threshold,
  enabled: true, triggered: false, triggeredAt: null, lastPrice: null,
  createdAt: Date.now(),
 };
 rows.push(row);
 keep();
 changed();
 return { alert: view(row), alerts: list() };
}

function update(id, changes = {}) {
 const row = rows.find(each => each.id === String(id || ''));
 if (!row) return { error: 'That alert is no longer there.' };
 if (typeof changes.enabled === 'boolean') {
  row.enabled = changes.enabled;
  // Resuming a fired alert re-arms it; pausing leaves its history as it stands.
  if (changes.enabled && row.triggered) { row.triggered = false; row.triggeredAt = null; }
 }
 keep();
 changed();
 return { alert: view(row), alerts: list() };
}

function remove(id) {
 const before = rows.length;
 rows = rows.filter(each => each.id !== String(id || ''));
 if (rows.length === before) return { error: 'That alert is no longer there.' };
 keep();
 changed();
 return { alerts: list() };
}

function changed() {
 const { BrowserWindow } = electron && typeof electron === 'object' ? electron : {};
 if (BrowserWindow) {
  const viewAll = list();
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('alerts:changed', { alerts: viewAll, sound: soundView() });
 }
}

function defaultFire(alert, quote) {
 const text = messageFor(alert, quote);
 const payload = { alert: view(alert), price: quote?.price, currency: quote?.currency || '', text, sound: soundView() };
 try {
  const { Notification } = electron && typeof electron === 'object' ? electron : {};
  if (Notification?.isSupported?.()) {
   const note = new Notification({ title: 'OpenGhost price alert', body: text, icon: host?.icon });
   note.on('click', () => host?.showMain?.(main => main.webContents.send('alerts:fired', payload)));
   note.show();
  }
 } catch {}
 const { BrowserWindow } = electron && typeof electron === 'object' ? electron : {};
 const wins = BrowserWindow ? BrowserWindow.getAllWindows().filter(win => !win.isDestroyed()) : [];
 const main = wins.find(win => host?.window?.() === win) || wins[0];
 if (main) main.webContents.send('alerts:fired', payload);
 else host?.showMain?.(win => win.webContents.send('alerts:fired', payload));
 changed();
}

// One pass over the watching alerts. A price that cannot be measured leaves the alert as it is.
async function pollNow() {
 if (polling) return [];
 polling = true;
 const fired = [];
 try {
  for (const row of rows) {
   if (!row.enabled || row.triggered) continue;
   let quote;
   try { quote = await Market.priceFor(row.symbol); }
   catch { continue; }
   row.lastPrice = Number(quote.price);
   if (!crossed(row, quote.price)) continue;
   row.triggered = true;
   row.triggeredAt = Date.now();
   row.enabled = false;
   fired.push({ alert: view(row), quote });
  }
  if (fired.length) keep();
  for (const { alert, quote } of fired) {
   try { (host?.onFire || defaultFire)(alert, quote); }
   catch {}
  }
  if (fired.length) changed();
  return fired;
 } finally { polling = false; }
}

function setup(options = {}) {
 host = options;
 load();
 try { electron?.app?.on?.('will-quit', () => { if (timer) clearInterval(timer); timer = null; }); } catch {}
 const { ipcMain } = electron && typeof electron === 'object' ? electron : {};
 if (ipcMain?.handle && options.fromApp) {
  ipcMain.handle('alerts:list', event => options.fromApp(event) ? { alerts: list(), sound: soundView() } : null);
  ipcMain.handle('alerts:add', (event, input) => options.fromApp(event) && input && typeof input === 'object' ? add(input) : { error: 'Bad alert.' });
  ipcMain.handle('alerts:update', (event, id, changes) => options.fromApp(event) ? update(id, changes || {}) : { error: 'Bad alert.' });
  ipcMain.handle('alerts:remove', (event, id) => options.fromApp(event) ? remove(id) : { error: 'Bad alert.' });
  ipcMain.handle('alerts:sound', (event, next) => options.fromApp(event) && next && typeof next === 'object' ? setSound(next) : { error: 'Bad sound settings.' });
 }
 if (!timer) {
  timer = setInterval(() => { pollNow().catch(() => {}); }, POLL_MS);
  timer.unref?.();
 }
 return { alerts: list(), sound: soundView() };
}

module.exports = { setup, list, add, update, remove, pollNow, crossed, messageFor, setSound, soundPrefs: soundView, POLL_MS };