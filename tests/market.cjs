'use strict';
// Market prices and their two consumers, with the doors answered by a stub fetch: the shapes the skills read
// (gold-api, Binance 24hr, Yahoo chart) parse into one quote shape; the MCP server lists its four tools, refuses
// callers without the token and answers them with it; and an alert fires once when its price crosses, stands
// down, re-arms on resume, and survives being read back from disk. No live network is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Market = require('../desktop/market');
const McpServer = require('../desktop/mcp-server');
const Alerts = require('../desktop/alerts');

let count = 0;
const check = (name, value) => { assert.ok(value, name); count++; console.log('ok  ' + name); };
const eq = (name, got, want) => { assert.deepEqual(got, want, name + ': got ' + JSON.stringify(got)); count++; console.log('ok  ' + name); };

const seen = [];
const stubFetch = async url => {
 seen.push(String(url));
 const json = body => ({ ok: true, status: 200, json: async () => body });
 if (url.includes('gold-api.com')) return json({ price: 2611.5, currency: 'USD', updatedAt: '2026-12-15T00:00:00Z' });
 if (url.includes('api.binance.com')) {
  const symbol = /symbol=(\w+)/.exec(url)?.[1] || 'BTCUSDT';
  const base = symbol.replace('USDT', '');
  const prices = { BTC: 97400, ETH: 3410, SOL: 214 };
  return json({ symbol, lastPrice: String(prices[base] || 1), priceChangePercent: '2.5', highPrice: '99000', lowPrice: '95000', quoteVolume: '1' });
 }
 if (url.includes('query1.finance.yahoo.com')) {
  const symbol = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
  const prices = { 'RELIANCE.NS': 2450, '^NSEI': 26100, '^BSESN': 85800 };
  return json({ chart: { result: [{ meta: { regularMarketPrice: prices[symbol] || 100, chartPreviousClose: (prices[symbol] || 100) * 0.99, currency: 'INR', exchangeName: 'NSE' } }] } });
 }
 return { ok: false, status: 404, json: async () => ({}) };
};
const noFetch = async () => { throw new Error('offline'); };

async function callMcp(port, token, body) {
 return new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const request = http.request({
   host: '127.0.0.1', port, path: '/mcp', method: 'POST',
   headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  }, response => {
   const chunks = [];
   response.on('data', chunk => chunks.push(chunk));
   response.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { const line = text.split('\n').find(each => each.startsWith('data:')); if (line) parsed = JSON.parse(line.slice(5)); }
    resolve({ status: response.statusCode, body: parsed, text });
   });
  });
  request.on('error', reject);
  request.end(data);
 });
}

async function main() {
 // The price shapes, as the skills read them.
 eq('gold parses to a USD price with its time', await Market.getGoldPrice(stubFetch),
  { symbol: 'XAU/USD', price: 2611.5, currency: 'USD', updatedAt: '2026-12-15T00:00:00Z', source: 'gold-api.com' });
 eq('BTC parses with its 24h change', await Market.getCryptoPrice('BTC', stubFetch),
  { symbol: 'BTC/USDT', base: 'BTC', price: 97400, change24hPercent: 2.5, high24h: 99000, low24h: 95000, source: 'Binance' });
 check('SOL is a crypto the tools name', (await Market.getCryptoPrice('sol', stubFetch)).price === 214);
 let refused = false;
 try { await Market.getCryptoPrice('DOGE', stubFetch); } catch { refused = true; }
 check('an unnamed crypto is refused before any fetch', refused && !seen.some(url => url.includes('DOGE')));
 eq('a bare stock symbol is read as NSE, with its move on the previous close', await Market.getStockPrice('RELIANCE', stubFetch),
  { symbol: 'RELIANCE.NS', price: 2450, currency: 'INR', exchange: 'NSE', changePercent: 1.01, source: 'Yahoo Finance' });
 check('an index symbol stands as given', (await Market.getStockPrice('^NSEI', stubFetch)).symbol === '^NSEI');
 check('a suffixed symbol is not suffixed twice', Market.yahooSymbol('RELIANCE.BO') === 'RELIANCE.BO' && Market.yahooSymbol('TCS') === 'TCS.NS');
 eq('routing: XAU/USD spellings are gold, bare tickers are crypto, the rest stocks',
  [Market.kindOf('XAU/USD'), Market.kindOf('gold'), Market.kindOf('ETHUSDT'), Market.kindOf('TCS')],
  ['gold', 'gold', 'crypto', 'stock']);
 eq('priceFor routes gold', await Market.priceFor('XAUUSD', stubFetch), { symbol: 'XAU/USD', kind: 'gold', price: 2611.5, currency: 'USD' });
 const briefing = await Market.getBriefing(stubFetch);
 check('the briefing carries gold, BTC, ETH and both indices', briefing.gold.price === 2611.5 && briefing.crypto.BTC.price === 97400 && briefing.crypto.ETH.price === 3410 && briefing.indices.NIFTY.price === 26100 && briefing.indices.SENSEX.price === 85800);
 const dark = await Market.getBriefing(noFetch);
 check('a door that will not answer says so in the briefing instead of sinking it', !!dark.gold.error && !!dark.crypto.BTC.error && !!dark.indices.NIFTY.error);

 // The alerts: crossing, standing down, re-arming, persisting.
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-alerts-'));
 const fired = [];
 Alerts.setup({ dataDir: dir, onFire: (alert, quote) => fired.push({ symbol: alert.symbol, price: quote.price, text: Alerts.messageFor(alert, quote) }) });
 let livePrice = 101;
 const realPriceFor = Market.priceFor;
 Market.priceFor = async symbol => ({ symbol, kind: 'crypto', price: livePrice, currency: 'USDT' });
 check('an alert with no symbol is refused', !!Alerts.add({ condition: 'below', threshold: 100 }).error);
 check('an alert with no threshold is refused', !!Alerts.add({ symbol: 'BTC', condition: 'below' }).error);
 check('an alert with a sideways condition is refused', !!Alerts.add({ symbol: 'BTC', condition: 'near', threshold: 100 }).error);
 const added = Alerts.add({ symbol: 'btc', condition: 'below', threshold: 100 });
 check('a valid alert is stored watching, with its symbol as named', !!added.alert && added.alert.symbol === 'BTC' && added.alert.enabled === true && added.alert.threshold === 100);
 check('below means at or under, above means at or over', Alerts.crossed({ condition: 'below', threshold: 100 }, 100) && !Alerts.crossed({ condition: 'below', threshold: 100 }, 101) && Alerts.crossed({ condition: 'above', threshold: 100 }, 100) && !Alerts.crossed({ condition: 'above', threshold: 100 }, 99));
 await Alerts.pollNow();
 check('no fire while the price has not crossed', fired.length === 0);
 livePrice = 99;
 await Alerts.pollNow();
 check('crossing fires once, with the message that names the price and threshold', fired.length === 1 && /BTC is 99/.test(fired[0].text) && /below 100/.test(fired[0].text));
 const stoodDown = Alerts.list()[0];
 check('a fired alert stands down', stoodDown.triggered === true && stoodDown.enabled === false && !!stoodDown.triggeredAt);
 await Alerts.pollNow();
 check('a stood-down alert does not fire again', fired.length === 1);
 Alerts.update(stoodDown.id, { enabled: true });
 await Alerts.pollNow();
 check('resuming re-arms it, and the same crossing fires it once more', fired.length === 2);
 livePrice = 150;
 Alerts.update(stoodDown.id, { enabled: false });
 await Alerts.pollNow();
 check('a paused alert watches nothing', fired.length === 2);
 check('the alerts file is on disk where Settings keeps the store', fs.existsSync(path.join(dir, 'store', 'alerts.json')));
 Alerts.setup({ dataDir: dir, onFire: () => {} });
 check('alerts read back after a restart', Alerts.list().length === 1 && Alerts.list()[0].symbol === 'BTC');
 Alerts.remove(stoodDown.id);
 check('deleting takes the alert away', Alerts.list().length === 0);
 // The sound preferences: on at 70% by default, clamped, and kept in the same file as the alerts.
 eq('sound is on at 70% by default', Alerts.soundPrefs(), { on: true, volume: 70 });
 eq('a volume past the slider clamps to its end', Alerts.setSound({ volume: 150 }).sound, { on: true, volume: 100 });
 eq('sound can be turned off and set quieter', Alerts.setSound({ on: false, volume: 30 }).sound, { on: false, volume: 30 });
 const stored = JSON.parse(fs.readFileSync(path.join(dir, 'store', 'alerts.json'), 'utf8'));
 check('the sound preferences persist beside the alerts', stored.sound?.on === false && stored.sound?.volume === 30 && Array.isArray(stored.alerts));
 Alerts.setup({ dataDir: dir, onFire: () => {} });
 eq('sound preferences read back after a restart', Alerts.soundPrefs(), { on: false, volume: 30 });
 Alerts.setSound({ on: true, volume: 70 });
 Market.priceFor = realPriceFor;

 // The MCP server: off until enabled, token-gated, four tools, live-shaped answers.
 const mdir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-mcp-'));
 McpServer.setup({ dataDir: mdir });
 check('the server is off by default', McpServer.state().on === false && McpServer.state().running === false);
 check('a token was made for Settings to show', McpServer.state().token.length >= 32);
 const realFetch = globalThis.fetch;
 globalThis.fetch = stubFetch;
 try {
  await McpServer.apply({ on: true, port: 0 });
  const { port, token } = McpServer.state();
  check('enabling listens on a localhost port', McpServer.state().running === true && port > 0);
  const noToken = await callMcp(port, '', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  check('a call with no token is refused', noToken.status === 401);
  const wrong = await callMcp(port, 'wrong-token', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  check('a call with the wrong token is refused', wrong.status === 401);
  const init = await callMcp(port, token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  check('initialize answers with the token', init.status === 200 && !!init.body?.result);
  const listed = await callMcp(port, token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = listed.body?.result?.tools?.map(tool => tool.name) || [];
  eq('the four market tools are offered', names.sort(), ['get_crypto_price', 'get_gold_price', 'get_market_briefing', 'get_stock_price']);
  const gold = await callMcp(port, token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_gold_price', arguments: {} } });
  const goldText = gold.body?.result?.content?.[0]?.text || '';
  check('get_gold_price answers with the measured price', gold.status === 200 && /2611\.5/.test(goldText));
  const btc = await callMcp(port, token, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_crypto_price', arguments: { symbol: 'ETH' } } });
  check('get_crypto_price answers for ETH', /3410/.test(btc.body?.result?.content?.[0]?.text || ''));
  const stock = await callMcp(port, token, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_stock_price', arguments: { symbol: 'RELIANCE' } } });
  check('get_stock_price answers for an NSE symbol', /2450/.test(stock.body?.result?.content?.[0]?.text || ''));
  const brief = await callMcp(port, token, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_market_briefing', arguments: {} } });
  const briefText = brief.body?.result?.content?.[0]?.text || '';
  check('get_market_briefing answers with every leg', /2611\.5/.test(briefText) && /26100/.test(briefText) && /97400/.test(briefText));
  await McpServer.apply({ on: false });
  check('turning it off closes the door', McpServer.state().running === false);
 } finally {
  globalThis.fetch = realFetch;
  await McpServer.stop().catch(() => {});
 }

 console.log(count + ' checks passed');
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });