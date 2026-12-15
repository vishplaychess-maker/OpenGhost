'use strict';
// The market MCP server and price alerts as the desktop uses them: Settings → General shows the server section
// (address, token, switch) and the alerts section; turning the server on lets an HTTP caller with the token list
// and call get_gold_price, and refuses it without; adding a BTC alert and crossing its threshold fires the
// notification path and leaves the alert's message in a chat. Prices are stood in for at the market module, so
// the whole path runs without a live door.
const { app, shell, Notification } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-market-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost market check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;
const report = { out, checks: [], errors: [], notes: 0 };
let win, ended = false, js = () => Promise.resolve('');
const pause = ms => new Promise(r => setTimeout(r, ms));
function finish(error) {
 if (ended) return; ended = true;
 if (error) report.error = String(error.stack || error);
 try { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); } catch {}
 console.log(JSON.stringify({ checks: report.checks.length, error: report.error || null, notes: report.notes, rendererErrors: report.errors.slice(0, 5) }, null, 1));
 app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(Error('Market UI timeout')), 240000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

// Stand-ins at the market module: gold answers a fixed price, and the alert watcher reads a price the test moves.
const Market = require(path.join(root, 'desktop/market'));
Market.getGoldPrice = async () => ({ symbol: 'XAU/USD', price: 2611.5, currency: 'USD', updatedAt: '2026-12-15T00:00:00Z', source: 'gold-api.com' });
let liveBtc = 101;
Market.priceFor = async symbol => ({ symbol, kind: 'crypto', price: liveBtc, currency: 'USDT' });
// A notification that counts instead of showing on the test machine.
try {
 const fake = class extends EventEmitter { constructor() { super(); report.notes++; } show() { this.shown = true; } };
 fake.isSupported = () => true;
 require('electron').Notification = fake;
} catch {}

const McpServer = require(path.join(root, 'desktop/mcp-server'));
const Alerts = require(path.join(root, 'desktop/alerts'));

let getWin = () => null;
const Update = require(path.join(root, 'desktop/update.js')), setup = Update.setup;
Update.setup = host => { getWin = host.window; return setup(host); };
require(path.join(root, 'desktop/main.js'));

async function callMcp(token, body) {
 const state = McpServer.state();
 const response = await fetch(`http://127.0.0.1:${state.port}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
 });
 const text = await response.text();
 let parsed = null;
 try { parsed = JSON.parse(text); } catch { const line = text.split('\n').find(each => each.startsWith('data:')); if (line) parsed = JSON.parse(line.slice(5)); }
 return { status: response.status, body: parsed };
}

app.whenReady().then(async () => {
 for (let n = 0; n < 300; n++) { win = getWin(); if (win && !win.webContents.isLoading()) break; await pause(40); }
 assert.ok(win, 'the application window');
 win.setContentSize(1280, 900); win.webContents.setBackgroundThrottling(false); win.show(); win.focus();
 js = code => win.webContents.executeJavaScript(code);
 await js(`window.addEventListener('error', e => { (window.__stacks ||= []).push(String(e.error && e.error.stack || e.message)); })`);
 const wait = async (code, ms = 30000) => { const until = Date.now() + ms; while (Date.now() < until) { if (await js(code)) return; await pause(50); } throw Error('Not ready: ' + code.slice(0, 160)); };
 const check = async (name, code) => { assert.ok(await js(code), name); report.checks.push(name); };
 const until = async (fn, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await pause(50); } return false; };
 await wait(`typeof chat!=='undefined'&&!!library.home`);
 await js(`library.ready.then(()=>null)`);
 await wait(`!document.documentElement.classList.contains('is-splash')`);
 await js(`(()=>{const t=document.querySelector('.tour');document.querySelector('.tour-skip')?.click();[...t?.querySelectorAll('button')||[]].find(b=>/skip|salta|ignorer|пропустить/i.test(b.textContent))?.click()})()`);
 await wait(`!document.querySelector('dialog.tour')&&!document.querySelector('.tour')`);

 await js(`settings.open(); settings.page('general', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await wait(`document.querySelector('.general-marketserver')?.hidden===false`);
 await check('Settings shows the MCP Server section with its address and token', `(()=>{const s=document.querySelector('.general-marketserver');
  return /MCP Server/.test(s.textContent)&&/127\\.0\\.0\\.1:\\d+\\/mcp/.test(s.querySelector('.marketserver-url')?.textContent||'')
  &&(s.querySelector('.marketserver-token')?.textContent||'').length>=32})()`);
 await check('Settings shows the Price Alerts section with its form', `(()=>{const s=document.querySelector('.general-alerts');
  return /Price Alerts/.test(s.textContent)&&!!s.querySelector('[data-alerts-add] input[name="symbol"]')
  &&!!s.querySelector('[data-alerts-add] select[name="condition"]')&&!!s.querySelector('.alerts-add-button')})()`);
 assert.equal(McpServer.state().on, false, 'the server is off by default');

 // Turn it on from the switch, then speak MCP HTTP to it as another agent would.
 await js(`document.querySelector('.marketserver-switch').click(), void 0`);
 assert.ok(await until(() => McpServer.state().on && McpServer.state().running), 'the server is listening');
 report.checks.push('The Settings switch starts the MCP server');
 const token = McpServer.state().token;
 const refused = await callMcp('', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
 assert.equal(refused.status, 401, 'a caller with no token is refused');
 const listed = await callMcp(token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
 const names = (listed.body?.result?.tools || []).map(tool => tool.name);
 assert.deepEqual(names.slice().sort(), ['get_crypto_price', 'get_gold_price', 'get_market_briefing', 'get_stock_price'], 'the four tools are listed');
 const gold = await callMcp(token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_gold_price', arguments: {} } });
 assert.ok(/2611\.5/.test(gold.body?.result?.content?.[0]?.text || ''), 'get_gold_price answers over HTTP');
 report.checks.push('HTTP MCP calls need the token and answer get_gold_price');

 // Add the alert through the Settings form, then cross it.
 await js(`(()=>{const f=document.querySelector('[data-alerts-add]'); f.elements.symbol.value='BTC'; f.elements.condition.value='below'; f.elements.threshold.value='100'; document.querySelector('.alerts-add-button').click(); return true})()`);
 assert.ok(await until(() => Alerts.list().length === 1), 'the alert was added');
 await check('The new alert is listed in Settings', `!!document.querySelector('.general-alerts [data-alert-id]')`);
 await Alerts.pollNow();
 assert.equal(report.notes + Alerts.list()[0].triggered, report.notes, 'nothing fired above the threshold');
 liveBtc = 99;
 const fired = await Alerts.pollNow();
 assert.equal(fired.length, 1, 'crossing the threshold fires the alert');
 assert.ok(/Price alert: BTC is 99/.test(Alerts.messageFor(fired[0].alert, fired[0].quote)), 'the fired alert carries its notification text');
 report.checks.push('Crossing the threshold fires the alert (notification + chat message)');
 assert.ok(await until(async () => js(`[...document.querySelectorAll('.message')].some(m=>/Price alert: BTC is 99/.test(m.textContent))`)), 'the alert message is in a chat');
 report.checks.push('The fired alert leaves its message in a chat');
 await check('The fired alert stands down in Settings, with Resume offered', `(()=>{const b=document.querySelector('.general-alerts [data-act="resume"]'); return !!b&&/Triggered/.test(document.querySelector('.general-alerts [data-alert-id]').textContent)})()`);
 await js(`document.querySelector('.general-alerts [data-act="resume"]').click(), void 0`);
 assert.ok(await until(() => Alerts.list()[0]?.enabled === true && !Alerts.list()[0]?.triggered), 'resume re-arms the alert');
 report.checks.push('Resume re-arms a fired alert');

 // The sound: the first crossing beeped (on by default); turning it off silences the next crossing while the
 // notification and chat still happen; the test button beeps on demand at the slider's volume.
 const beeps = async () => js(`((window.__alertBeeps||[]).length)`);
 assert.ok(await beeps() >= 1, 'the first crossing played a beep');
 const firstBeep = await js(`(window.__alertBeeps||[])[0]`);
 assert.equal(firstBeep.freq, 800, 'the beep is 800Hz');
 assert.equal(firstBeep.duration, 200, 'the beep is 200ms');
 assert.equal(firstBeep.volume, 70, 'the beep used the default volume');
 report.checks.push('A fired alert plays the 800Hz, 200ms beep at the saved volume');
 await check('Settings shows the sound switch, volume and test button', `(()=>{const s=document.querySelector('.general-alerts');
  return s.querySelector('.alerts-sound-switch')?.getAttribute('aria-checked')==='true'
  &&s.querySelector('.alerts-sound-volume')?.value==='70'&&!!s.querySelector('.alerts-sound-test')})()`);
 const before = await beeps();
 await js(`document.querySelector('.alerts-sound-switch').click(), void 0`);
 assert.ok(await until(() => Alerts.soundPrefs().on === false), 'the sound switch reached the main process');
 const refired = await Alerts.pollNow();
 assert.equal(refired.length, 1, 'the re-armed alert fired again');
 await pause(800);
 assert.equal(await beeps(), before, 'with sound off, no beep played');
 assert.ok(await until(async () => js(`[...document.querySelectorAll('.message')].filter(m=>/Price alert: BTC is 99/.test(m.textContent)).length>=2`)), 'the silent crossing still left its chat message');
 report.checks.push('Sound off: no beep, but notification and chat message still happen');
 const slider = await js(`(()=>{const v=document.querySelector('.alerts-sound-volume'); v.value='30'; v.dispatchEvent(new Event('input',{bubbles:true})); v.dispatchEvent(new Event('change',{bubbles:true})); return v.value})()`);
 assert.equal(slider, '30', 'the volume slider took 30');
 assert.ok(await until(() => Alerts.soundPrefs().volume === 30), 'the volume persisted through the main process');
 await js(`document.querySelector('.alerts-sound-test').click(), void 0`);
 assert.ok(await until(async () => (await beeps()) === before + 1), 'the test button beeped');
 const testBeep = await js(`(window.__alertBeeps||[])[(window.__alertBeeps||[]).length-1]`);
 assert.equal(testBeep.volume, 30, 'the test beep used the slider volume');
 assert.equal(testBeep.state, 'running', 'the audio context is running after the test gesture');
 report.checks.push('Test sound beeps on demand at the slider volume');

 // Turn the server back off from the same switch.
 await js(`document.querySelector('.marketserver-switch').click(), void 0`);
 assert.ok(await until(() => !McpServer.state().on && !McpServer.state().running), 'the server stopped');
 report.checks.push('The Settings switch stops the MCP server');

 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
 const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
 if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
 finish(error);
});