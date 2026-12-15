'use strict';

// The OpenGhost MCP server: the market prices this app can measure (desktop/market.js, the same doors the market
// skills use), offered to other agents - Claude Code, Codex, Cursor - over the Model Context Protocol on
// localhost. It speaks the SDK's own Server and StreamableHTTP transport (@modelcontextprotocol/sdk, the same
// package the client side uses in desktop/mcp-client.js), stateless: every POST is one complete JSON-RPC
// exchange, so any HTTP client with the token can call it.
//
// Off until the person turns it on in Settings. Every call needs the token Settings shows (a bearer token,
// generated once and kept beside the app's other settings); a missing or wrong one is a 401 before the protocol
// is even looked at. The tools only read public prices - they change nothing.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const Market = require('./market');

let electron = null;
try { electron = require('electron'); } catch {}
const appOf = () => electron && typeof electron === 'object' && electron.app && typeof electron.app.getPath === 'function' ? electron.app : null;

const PORT = 18924;
const DEFAULTS = { on: false, port: PORT };
const VERSION = '1.6.0';

const TOOLS = [
 {
  name: 'get_gold_price',
  description: 'Current spot gold price (XAU/USD, USD per troy ounce) from gold-api.com.',
  inputSchema: { type: 'object', properties: {} },
 },
 {
  name: 'get_crypto_price',
  description: 'Current crypto price on Binance (USDT pair, with the 24h change). Symbol is BTC, ETH or SOL.',
  inputSchema: { type: 'object', properties: { symbol: { type: 'string', enum: ['BTC', 'ETH', 'SOL'], description: 'BTC, ETH or SOL' } }, required: ['symbol'] },
 },
 {
  name: 'get_stock_price',
  description: 'Current price of an NSE/BSE stock or Indian index from Yahoo Finance. A bare symbol is read as an NSE listing (RELIANCE); give ^NSEI / ^BSESN for the indices, or a suffixed symbol (RELIANCE.BO) to choose.',
  inputSchema: { type: 'object', properties: { symbol: { type: 'string', description: 'e.g. RELIANCE, TCS, ^NSEI' } }, required: ['symbol'] },
 },
 {
  name: 'get_market_briefing',
  description: 'One consolidated briefing: gold, BTC and ETH, and the Nifty and Sensex, each measured now.',
  inputSchema: { type: 'object', properties: {} },
 },
];

let host = null;
let config = { ...DEFAULTS, token: '' };
let httpServer = null;
let actualPort = 0;
let failure = '';
const transports = new Set();

const configFile = () => path.join(host?.dataDir || (appOf() ? appOf().getPath('userData') : path.join(require('node:os').homedir(), '.openghost')), 'market-mcp.json');

function read() {
 let saved = {};
 try { saved = JSON.parse(fs.readFileSync(configFile(), 'utf8')) || {}; } catch {}
 return {
  on: saved.on === true,
  port: Number.isInteger(saved.port) && saved.port >= 0 && saved.port <= 65535 ? saved.port : PORT,
  token: typeof saved.token === 'string' && saved.token ? saved.token : crypto.randomBytes(24).toString('hex'),
 };
}

function keep() {
 try { fs.mkdirSync(path.dirname(configFile()), { recursive: true }); } catch {}
 try { fs.writeFileSync(configFile(), JSON.stringify({ on: config.on, port: config.port, token: config.token })); } catch {}
}

const state = () => ({
 on: config.on,
 port: actualPort || config.port,
 configuredPort: config.port,
 token: config.token,
 running: !!(httpServer && httpServer.listening),
 error: failure,
});

async function createMcpServer() {
 const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
 const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
 const server = new Server({ name: 'openghost-market', version: VERSION }, { capabilities: { tools: {} } });
 server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
 server.setRequestHandler(CallToolRequestSchema, async request => {
  const name = request.params?.name;
  const args = request.params?.arguments || {};
  try {
   let result;
   if (name === 'get_gold_price') result = await Market.getGoldPrice();
   else if (name === 'get_crypto_price') result = await Market.getCryptoPrice(args.symbol);
   else if (name === 'get_stock_price') result = await Market.getStockPrice(args.symbol);
   else if (name === 'get_market_briefing') result = await Market.getBriefing();
   else return { content: [{ type: 'text', text: `Unknown tool ${name}` }], isError: true };
   return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }], structuredContent: result };
  } catch (error) {
   return { content: [{ type: 'text', text: String(error?.message || error) }], isError: true };
  }
 });
 return server;
}

function allowed(request) {
 const header = String(request.headers.authorization || '');
 const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
 const given = bearer || String(request.headers['x-openghost-token'] || '').trim();
 if (!given || !config.token) return false;
 const a = Buffer.from(given), b = Buffer.from(config.token);
 return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function start() {
 if (httpServer) return state();
 failure = '';
 const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
 httpServer = http.createServer(async (request, response) => {
  if (!allowed(request)) {
   response.writeHead(401, { 'Content-Type': 'application/json' });
   response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'A valid OpenGhost MCP token is required.' }, id: null }));
   return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body;
  try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined; }
  catch { response.writeHead(400, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null })); return; }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  transports.add(transport);
  transport.onclose = () => transports.delete(transport);
  try {
   const mcp = await createMcpServer();
   await mcp.connect(transport);
   await transport.handleRequest(request, response, body);
  } catch (error) {
   if (!response.headersSent) { response.writeHead(500, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: String(error?.message || error) }, id: null })); }
  }
 });
 httpServer.on('error', error => { failure = String(error?.message || error); });
 await new Promise(resolve => {
  httpServer.once('error', resolve);
  httpServer.listen(config.port, '127.0.0.1', () => { actualPort = httpServer.address()?.port || config.port; resolve(); });
 });
 if (failure) { try { httpServer.close(); } catch {} httpServer = null; actualPort = 0; }
 changed();
 return state();
}

async function stop() {
 for (const transport of [...transports]) { try { await transport.close(); } catch {} }
 transports.clear();
 if (httpServer) { const closing = httpServer; httpServer = null; actualPort = 0; await new Promise(resolve => closing.close(() => resolve())); }
 changed();
 return state();
}

function changed() {
 const { BrowserWindow } = electron && typeof electron === 'object' ? electron : {};
 if (!BrowserWindow) return;
 const view = state();
 for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('market:changed', view);
}

async function apply(next = {}) {
 if (typeof next.on === 'boolean') config.on = next.on;
 if (Number.isInteger(next.port) && next.port >= 0 && next.port <= 65535) config.port = next.port;
 if (next.regenerate === true) config.token = crypto.randomBytes(24).toString('hex');
 keep();
 if (config.on) await start();
 else await stop();
 changed();
 return state();
}

function setup(options = {}) {
 host = options;
 config = read();
 keep();
 try { electron?.app?.on?.('will-quit', () => { stop().catch(() => {}); }); } catch {}
 const { ipcMain } = electron && typeof electron === 'object' ? electron : {};
 if (ipcMain?.handle && options.fromApp) {
  ipcMain.handle('market:get', event => options.fromApp(event) ? state() : null);
  ipcMain.handle('market:set', async (event, next) => options.fromApp(event) && next && typeof next === 'object' ? apply(next) : null);
 }
 if (config.on) start().catch(() => {});
 return state();
}

module.exports = { setup, state, apply, start, stop, TOOLS, PORT };