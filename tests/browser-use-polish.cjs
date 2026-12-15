'use strict';
// Browser Use polish, each piece checked on its own: TradingView is a read-only allowlist island (navigate and
// look, never click or type), a chart-looking screenshot earns an Analyze button that a dismissed one does not,
// and the browser_tabs answer parses into rows a settings panel can act on. No browser is launched here.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Client = require('../desktop/mcp-client.js');

const results = [];
let failed = false;
async function check(name, fn) {
 try { await fn(); results.push(`ok   ${name}`); }
 catch (error) { failed = true; results.push(`FAIL ${name}: ${error.message}`); }
}

const pixels = (w, h, paint) => {
 const data = new Uint8ClampedArray(w * h * 4);
 for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const at = (y * w + x) * 4;
  const [r, g, b] = paint(x, y);
  data[at] = r; data[at + 1] = g; data[at + 2] = b; data[at + 3] = 255;
 }
 return data;
};
// A candle chart in miniature: near-black ground, green candles rising, red candles falling, each with its own shade.
const candles = pixels(96, 64, (x, y) => {
 const bar = Math.floor(x / 8);
 if (x % 8 >= 2 && x % 8 <= 5) {
  if (bar % 3 !== 2 && y > 14 + (bar % 5) * 3 && y < 44 + (bar % 4) * 4) return [20 + bar * 4, 165 + (bar % 7) * 9, 84];
  if (bar % 3 === 2 && y > 24 && y < 58) return [196 - (bar % 5) * 6, 52, 52];
 }
 return [26, 28, 34];
});
const solid = pixels(32, 32, () => [40, 90, 200]);
const gradient = pixels(64, 64, (x, y) => { const v = 60 + Math.floor((x + y) / 2); return [v, v, v]; });

async function main() {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openghost-browser-polish-'));
 const manager = Client.createManager({ configPath: path.join(dir, 'servers.json'), root: dir, onUpdate: () => {} });
 const READ_ONLY = 'TradingView is read-only in Browser Use. Use Point-at-App overlay to capture chart regions.';

 // --- Feature 1: TradingView read-only ---------------------------------------------------------------
 await check('tradingview.com and its subdomains are the read-only allowlist', () => {
  assert.equal(Client.isTradingViewHost('tradingview.com'), true);
  assert.equal(Client.isTradingViewHost('www.tradingview.com'), true);
  assert.equal(Client.isTradingViewHost('de.tradingview.com'), true);
  assert.equal(Client.isTradingViewHost('nottradingview.com'), false);
  assert.equal(Client.isTradingViewHost('tradingview.com.evil.example'), false);
  assert.equal(Client.isTradingViewHost('example.com'), false);
 });

 await check('navigate/snapshot/screenshot/tabs on TradingView are not refused', () => {
  for (const tool of ['browser_navigate', 'browser_snapshot', 'browser_take_screenshot', 'browser_tabs', 'browser_wait_for'])
   assert.equal(Client.tvRefusalFor(`mcp__browser_use__${tool}`, { url: 'https://www.tradingview.com/chart/' }, ''), '', tool);
 });

 await check('click and type on a TradingView URL are refused with the read-only message', () => {
  for (const tool of ['browser_click', 'browser_type', 'browser_fill_form', 'browser_press_key', 'browser_drag'])
   assert.equal(Client.tvRefusalFor(`mcp__browser_use__${tool}`, { url: 'https://www.tradingview.com/chart/' }, ''), READ_ONLY, tool);
 });

 await check('click/type with no URL are refused once the page IS TradingView', () => {
  assert.equal(Client.tvRefusalFor('mcp__browser_use__browser_click', { target: '@e3' }, 'www.tradingview.com'), READ_ONLY);
  assert.equal(Client.tvRefusalFor('mcp__browser_use__browser_click', { target: '@e3' }, 'example.com'), '');
  assert.equal(Client.tvRefusalFor('mcp__browser_use__browser_click', { target: '@e3' }, ''), '');
 });

 await check('dispatch: a TradingView click is refused before any ticket; navigate is not', async () => {
  const click = await manager.call('p1', 'mcp__browser_use__browser_click', { url: 'https://www.tradingview.com/chart/' }, '', 1);
  assert.equal(click.error, READ_ONLY);
  const nav = await manager.call('p2', 'mcp__browser_use__browser_navigate', { url: 'https://www.tradingview.com/chart/' }, '', 1);
  assert.ok(!/read-only/.test(nav.error || ''), nav.error);
  assert.match(nav.error || '', /not approved|unknown/i);
 });

 await check('dispatch: TradingView still is not a broker - its navigate is not broker-blocked', async () => {
  const nav = await manager.call('p3', 'mcp__browser_use__browser_navigate', { url: 'https://www.tradingview.com/' }, '', 1);
  assert.ok(!/broker/i.test(nav.error || ''), nav.error);
 });

 // --- Feature 2: chart heuristic + eligibility ---------------------------------------------------------
 const ChartAnalyze = require('../chart-analyze.js');
 await check('candlestick pixels read as a chart', () => assert.equal(ChartAnalyze.looksLikeChartPixels(candles, 96, 64), true));
 await check('a solid colour does not', () => assert.equal(ChartAnalyze.looksLikeChartPixels(solid, 32, 32), false));
 await check('a grey gradient does not', () => assert.equal(ChartAnalyze.looksLikeChartPixels(gradient, 64, 64), false));

 await check('the button shows for a chart from Browser Use or Point-at-App, unless dismissed', () => {
  assert.equal(ChartAnalyze.eligible({ source: 'browser-use', chartlike: true }), true);
  assert.equal(ChartAnalyze.eligible({ source: 'point-at-app', chartlike: true }), true);
  assert.equal(ChartAnalyze.eligible({ source: 'browser-use', chartlike: true, dismissed: true }), false);
  assert.equal(ChartAnalyze.eligible({ source: 'upload', chartlike: true }), false);
  assert.equal(ChartAnalyze.eligible({ source: 'browser-use', chartlike: false }), false);
  assert.equal(ChartAnalyze.eligible({ source: 'browser-use', chartlike: false, forced: true }), true);
 });

 // --- Feature 3: tab list parsing ------------------------------------------------------------------------
 await check('the browser_tabs answer parses into titled rows with an active mark', () => {
  const context = { window: {}, console, I18n: { t: key => key } };
  context.window.window = context.window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'settings-mcp.js'), 'utf8'), context);
  const parse = context.window.parseBrowserTabs;
  assert.equal(typeof parse, 'function', 'settings-mcp.js exports parseBrowserTabs');
  const rows = parse('### Result\n- 0: [Example Domain](https://example.com/)\n- 1: (current) [TradingView Chart](https://www.tradingview.com/chart/)\n- 2: [New Tab](about:blank)');
  assert.equal(JSON.stringify(rows.map(row => [row.index, row.title, row.url, row.active])),
   JSON.stringify([[0, 'Example Domain', 'https://example.com/', false], [1, 'TradingView Chart', 'https://www.tradingview.com/chart/', true], [2, 'New Tab', 'about:blank', false]]));
  assert.equal(JSON.stringify(parse('no tabs here')), '[]');
 });

 console.log(results.join('\n'));
 const bad = results.filter(line => line.startsWith('FAIL')).length;
 console.log(`\n${results.length - bad}/${results.length} checks passed`);
 process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });