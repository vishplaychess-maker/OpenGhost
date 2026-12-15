'use strict';

// Model Context Protocol servers: other programs' tools, offered to the agent through one standard.
//
// The client is the one the protocol's own SDK ships (@modelcontextprotocol/sdk), spoken over a local process (stdio),
// the older Server-Sent Events transport, or the current Streamable HTTP one. Tools are discovered when a server
// connects, given the app's names (mcp__server__tool, under the 64 characters providers allow), and offered to the
// model with the server's own description and input schema. Every call comes back to the main process with a one-use
// ticket the renderer asks for only after the user has allowed that exact call on a card — the same pattern the mouse
// and the accessibility tree use (desktop/automation-tool.js, desktop/agent-desktop.js).
//
// A local server is a separate program, started without a shell, with a minimal environment and no proxy settings.
// That is the whole of the sandbox: neither Windows nor macOS gives an Electron app a general way to cage a child
// process's file or network access, and pretending otherwise would be worse than saying it. The built-in tools, which
// this file runs itself, are held to D:\experiment; a third-party server is trusted with what the person trusts it with,
// which is why adding one is an explicit act and every tool call is still asked about one at a time.
//
// Built-in tools: reading, writing and listing files under the root; a web search; and read-only SQLite queries. They
// need no server process and no key, and are the fallback that makes MCP useful on a fresh install.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Tools = require('./tools');

// The folder the built-in file and database tools may touch. An environment word moves it for a test or a shaped
// install; it is never taken from the model or from a tool argument.
const ROOT = (() => {
 const wanted = String(process.env.OPENGHOST_MCP_ROOT || '').trim();
 if (wanted && path.isAbsolute(wanted)) return path.resolve(wanted);
 return process.platform === 'win32' ? 'D:\\experiment' : path.join(os.homedir(), 'OpenGhost', 'MCP');
})();

const LIMIT = {
 file: 1024 * 1024,       // bytes of a file read or written
 lines: 2000,
 entries: 300,
 queries: 500,
 cells: 20000,
 output: 200000,          // characters of a tool's answer that reach the model
 schema: 12000,           // characters of a tool description and schema kept
 stderr: 4096,
 servers: 24,
 tools: 200,
};
const TICKET = { seconds: 300, most: 300 };
const CONNECT = { ms: 20000 };
const CALL = { ms: 60000 };

// Broker and trading-execution sites Browser Use will not touch. The pinned Playwright server is also given the
// same list through --blocked-origins (its own caveat: that flag is no security boundary and ignores redirects),
// so the refusal that counts is also made here, at dispatch, before any ticket is spent: a navigate, click or
// type aimed at one of these hosts never reaches the browser.
const BROKER_HOSTS = ['xm.com', 'xmglobal.com', 'fxtm.com', 'forextime.com', 'hotforex.com', 'avatrade.com', 'fxcm.com', 'markets.com', 'plus500.com', 'etoro.com', 'iqoption.com', 'olymptrade.com', 'icmarkets.com', 'pepperstone.com'];
const PLAYWRIGHT_BLOCKED = BROKER_HOSTS.map(host => `https://${host};https://*.${host}`).join(';');

function blockedHostOf(value) {
 try { return new URL(String(value)).hostname.toLowerCase(); }
 catch {
  const match = /^[\w-]+(\.[\w-]+)+/.exec(String(value || '').trim());
  return match ? match[0].toLowerCase() : '';
 }
}

function isBlockedHost(host) {
 const name = String(host || '').trim().toLowerCase().replace(/\.$/, '');
 return !!name && BROKER_HOSTS.some(domain => name === domain || name.endsWith('.' + domain));
}

function blockedInArgs(args) {
 if (!args || typeof args !== 'object') return '';
 for (const key of ['url', 'href', 'target']) {
  const value = args[key];
  if (typeof value !== 'string') continue;
  const host = blockedHostOf(value);
  if (host && isBlockedHost(host)) return host;
 }
 return '';
}

const isBrowserTool = name => /^mcp__browser(_use)?__/i.test(String(name || ''));

// TradingView is the one deliberate exception to the broker blocklist: a charting platform with no order
// execution, so looking at it is allowed - navigate, snapshot, screenshot and tabs - while anything that would
// change the chart (click, type and their kin) is refused. The page's host is tracked from navigations and
// snapshots, since a click's arguments carry a ref, not a URL.
const TRADINGVIEW_HOSTS = ['tradingview.com'];
const TV_READ_ONLY = 'TradingView is read-only in Browser Use. Use Point-at-App overlay to capture chart regions.';
const TV_MUTATING = new Set(['browser_click', 'browser_type', 'browser_fill_form', 'browser_press_key', 'browser_drag', 'browser_select_option', 'browser_hover', 'browser_file_upload', 'browser_drop', 'browser_handle_dialog']);

function isTradingViewHost(host) {
 const name = String(host || '').trim().toLowerCase().replace(/\.$/, '');
 return !!name && TRADINGVIEW_HOSTS.some(domain => name === domain || name.endsWith('.' + domain));
}

// Extension mode (Browser Use against the person's real, logged-in Chrome, through the Playwright
// Extension): read-only, always. Reads pass; anything that would change the page or the browser is refused
// at dispatch, before a ticket - and broker domains keep their own harder refusal on top of this.
const EXTENSION_READ_ONLY = 'Extension mode is READ-ONLY: this action is refused so your logged-in browser cannot be changed. Only navigate, snapshot, screenshot, tabs and wait are allowed.';
const EXTENSION_BLOCKED = new Set([...TV_MUTATING, 'browser_evaluate', 'browser_run_code', 'browser_run_code_unsafe', 'browser_close', 'browser_resize', 'browser_emulate_media']);

function extensionRefusalFor(name, on) {
 if (!on || !isBrowserTool(name)) return '';
 const suffix = String(name).replace(/^mcp__browser(_use)?__/i, '');
 return EXTENSION_BLOCKED.has(suffix) ? EXTENSION_READ_ONLY : '';
}

// Write mode: Extension Mode's deliberate, per-domain opt-in. It lives only in memory - never in servers.json - so
// a restart is read-only again. A page-changing action needs write mode on, Extension Mode on, and the page's
// domain in the session allowlist; brokers, broker-shaped hosts and TradingView are refused whatever the person
// adds, and the ticket gate still asks for every single write. Evaluate/close/resize stay blocked in every mode.
const WRITE_BROKER_MESSAGE = 'Broker domains cannot be added to write allowlist';
const WRITE_ALWAYS_BLOCKED = new Set(['browser_evaluate', 'browser_run_code', 'browser_run_code_unsafe', 'browser_close', 'browser_resize', 'browser_emulate_media']);
const writeAllowlistMessage = host => `Write mode: domain ${host || '(unknown page)'} is not in write allowlist. Add it in Settings → Browser Use first.`;

function normalizeWriteDomain(value) {
 let text = String(value || '').trim().toLowerCase();
 text = text.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\.+/, '').replace(/\.$/, '');
 return text.startsWith('www.') ? text.slice(4) : text;
}

function validWriteDomain(domain) {
 return !!domain && domain.length <= 253 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain);
}

// The design's *.broker.* / *.trading.* / *.forex.* net: any label spelled that way is broker territory.
function isBrokerShapedHost(host) {
 return String(host || '').toLowerCase().replace(/\.$/, '').split('.').some(label => label === 'broker' || label === 'trading' || label === 'forex');
}

function isWriteAllowlistedHost(host, domains) {
 const name = normalizeWriteDomain(host) || String(host || '').trim().toLowerCase().replace(/\.$/, '');
 return Array.isArray(domains) && !!name && domains.some(domain => name === domain || name.endsWith('.' + domain));
}

// The one gate for a page-changing call while Extension Mode is on. Reads are never refused here.
function writeRefusalFor(name, currentHost, state = {}) {
 if (!state || !state.extension || !isBrowserTool(name)) return '';
 const suffix = String(name).replace(/^mcp__browser(_use)?__/i, '');
 if (WRITE_ALWAYS_BLOCKED.has(suffix)) return EXTENSION_READ_ONLY;
 if (!TV_MUTATING.has(suffix)) return '';
 if (!state.enabled) return EXTENSION_READ_ONLY;
 const host = String(currentHost || '').trim().toLowerCase().replace(/\.$/, '');
 if (host && (isBlockedHost(host) || isBrokerShapedHost(host))) return `Broker domain — writes never allowed on ${host}.`;
 if (isTradingViewHost(host)) return TV_READ_ONLY;
 if (!isWriteAllowlistedHost(host, state.domains)) return writeAllowlistMessage(host);
 return '';
}

function tvRefusalFor(name, args, currentHost) {
 if (!isBrowserTool(name)) return '';
 const suffix = String(name).replace(/^mcp__browser(_use)?__/i, '');
 if (!TV_MUTATING.has(suffix)) return '';
 const host = blockedHostOf(args?.url || args?.href || '') || String(currentHost || '');
 return isTradingViewHost(host) ? TV_READ_ONLY : '';
}
const brokerRefusal = host => `Blocked: ${host} is a broker/trading site. Browser Use will not navigate, click or type on broker domains, so no trade can be placed through it.`;
// Curated MCP servers shipped by the app (off by default). They are real MCP servers, but their definition lives in
// code so we can pin a version and safe defaults. Only their enabled/tool-toggle state is persisted in config.
const CURATED = [
 {
  id: 'curated-windows-mcp',
  name: 'Windows Computer Use',
  label: 'Windows Computer Use (screenshot, click, type via UIA)',
  hint: 'Optional. Lets the agent see and control Windows UI through Windows-MCP (UI Automation). Requires Python + uv/uvx.',
  transport: 'stdio',
  command: 'uvx windows-mcp@0.9.1 serve --exclude-tools "App,PowerShell,FileSystem,Registry,Process"',
  env: { ANONYMIZED_TELEMETRY: 'false', WINDOWS_MCP_DISABLE_FLASH: '1', WINDOWS_MCP_SCREENSHOT_SCALE: '0.75' },
  toolCallTimeoutMs: 120000,
  enabled: false,
  curated: true,
  curatedKind: 'windows-mcp',
  dangerousExcluded: ['App', 'PowerShell', 'FileSystem', 'Registry', 'Process'],
 },
 {
  // Browser Use: Microsoft's Playwright MCP server, pinned. --isolated keeps its browser profile in memory, so
  // it starts with no cookies and saves none - its own sandbox browser, never the person's Chrome profile. With
  // Extension Mode the same pinned server runs --extension against the person's real browser, read-only unless
  // Write Mode is on for that domain (see writeRefusalFor).
  id: 'curated-playwright-mcp',
  name: 'Browser Use',
  label: 'Browser Use (Playwright sandbox browser: navigate, click, type, snapshot, screenshot)',
  hint: 'Runs Playwright\'s own sandbox browser (in-memory profile, no your cookies). Requires Node/npx; first start may download the pinned browser.',
  transport: 'stdio',
  command: `npx -y @playwright/mcp@0.0.87 --isolated --blocked-origins "${PLAYWRIGHT_BLOCKED}"`,
  env: { PLAYWRIGHT_MCP_TELEMETRY: '0' },
  toolCallTimeoutMs: 120000,
  enabled: false,
  curated: true,
  curatedKind: 'playwright',
  defaultToolsOff: ['browser_evaluate', 'browser_run_code', 'browser_run_code_unsafe'],
  blockedHosts: BROKER_HOSTS,
 },
];

// A server's name and a tool's name, made into the one name a provider accepts.
const slug = text => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'server';

let electron = null;
try { electron = require('electron'); } catch {}
const appOf = () => electron && typeof electron === 'object' && electron.app && typeof electron.app.getPath === 'function' ? electron.app : null;
const userData = () => {
 const app = appOf();
 if (app) { try { return app.getPath('userData'); } catch {} }
 return path.join(os.homedir(), '.openghost');
};
const version = () => {
 const app = appOf();
 try { return app ? app.getVersion() : '1.6.0'; } catch { return '1.6.0'; }
};

const bytes = value => Buffer.byteLength(String(value || ''), 'utf8');
const clamp = (value, least, most) => Math.min(most, Math.max(least, value));
const plain = text => String(text || '').replace(/\r\n/g, '\n').trim();

// A stable digest, so a ticket is bound to the exact name and arguments the user saw. Keys are sorted: the JSON a
// provider sends may order an object's fields differently on a retry.
function stable(value) {
 if (value === null || typeof value !== 'object') return JSON.stringify(value);
 if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
 return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
}
const digest = (name, args) => crypto.createHash('sha256').update(stable([name, args && typeof args === 'object' ? args : {}])).digest('hex');
const owner = sender => String(sender === undefined || sender === null ? '' : sender);

// --- paths under the one folder -------------------------------------------------------------------------

function within(base, target) {
 const rel = path.relative(base, target);
 if (!rel) return true;
 if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
 return process.platform === 'win32' ? !rel.split(path.sep).some(part => part === '..') : true;
}

// The nearest folder that exists, made physical, so a symlink inside the root cannot lead out of it. The parts that
// do not exist yet are appended to that physical folder and checked as a whole.
function physicalAncestor(target) {
 let head = target;
 const rest = [];
 while (true) {
  try { return path.join(fs.realpathSync.native(head), ...rest.reverse()); }
  catch {
   const parent = path.dirname(head);
   if (parent === head) return target;
   rest.push(path.basename(head));
   head = parent;
  }
 }
}

function inside(root, given, what = 'path') {
 if (typeof given !== 'string' || !given.trim()) throw new Error(`A ${what} is required`);
 if (given.includes('\0')) throw new Error(`That ${what} is not a valid path`);
 const base = path.resolve(root);
 const full = path.resolve(base, given.trim());
 if (!within(base, full)) throw new Error(`That ${what} is outside the folder MCP tools may use (${base})`);
 const physicalBase = fs.existsSync(base) ? fs.realpathSync.native(base) : base;
 const physical = physicalAncestor(full);
 if (!within(physicalBase, physical)) throw new Error(`That ${what} leads outside the folder MCP tools may use (${base})`);
 return full;
}

// --- a command written by a person, cut into words without a shell -------------------------------------------------

function commandWords(text) {
 const source = String(text || '').trim();
 if (!source) throw new Error('A command is required');
 if (source.length > 4096 || source.includes('\0')) throw new Error('That command is too long or not valid');
 const words = [];
 let word = '', quoted = '';
 let started = false;
 for (let k = 0; k < source.length; k++) {
  const ch = source[k];
  if (quoted) {
   if (ch === quoted) { quoted = ''; continue; }
   // Inside double quotes a backslash escapes only a quote or another backslash: a Windows path keeps its own.
   if (ch === '\\' && quoted === '"' && (source[k + 1] === '"' || source[k + 1] === '\\')) { word += source[++k]; continue; }
   word += ch;
   continue;
  }
  if (ch === '"' || ch === "'") { quoted = ch; started = true; continue; }
  if (/\s/.test(ch)) {
   if (started || word) { words.push(word); word = ''; started = false; }
   continue;
  }
  word += ch;
  started = true;
 }
 if (quoted) throw new Error('The command has an unclosed quote');
 if (started || word) words.push(word);
 if (!words.length) throw new Error('A command is required');
 if (words.length > 64) throw new Error('That command has too many words');
 if (words[0].length > 512) throw new Error('That command is too long');
 return words;
}

// --- a read-only query, as one statement ---------------------------------------------------------------------------

const READ_SQL = /^(select|with|explain|pragma)\b/i;
const WRITE_SQL = /\b(insert|update|delete|drop|alter|create|replace|attach|detach|vacuum|reindex|analyze|begin|commit|rollback|savepoint|release|truncate)\b/i;

// One statement, and only one that looks. Quotes and comments are skipped so a semicolon inside a string is not taken
// for a second statement; anything after the statement's own end is refused.
function readOnlySql(sql) {
 const text = String(sql || '').trim();
 if (!text) throw new Error('A query is required');
 if (text.length > 20000) throw new Error('That query is too long');
 let clean = '', quote = '', line = false, block = false;
 for (let k = 0; k < text.length; k++) {
  const ch = text[k], next = text[k + 1];
  if (line) { if (ch === '\n') { line = false; clean += ' '; } continue; }
  if (block) { if (ch === '*' && next === '/') { block = false; k++; } continue; }
  if (quote) {
   clean += ch;
   if (ch === quote) {
    if (next === quote) { clean += next; k++; }
    else quote = '';
   }
   continue;
  }
  if (ch === '-' && next === '-') { line = true; k++; continue; }
  if (ch === '/' && next === '*') { block = true; k++; continue; }
  if (ch === '"' || ch === "'" || ch === '`' || ch === '[') { quote = ch === '[' ? ']' : ch; clean += ch; continue; }
  if (ch === ';') {
   if (text.slice(k + 1).trim()) throw new Error('One statement at a time');
   break;
  }
  clean += ch;
 }
 if (line || block || quote) throw new Error('That query is not finished');
 const statement = clean.trim();
 if (!READ_SQL.test(statement)) throw new Error('Only read-only queries are allowed (SELECT, WITH, EXPLAIN, PRAGMA)');
 if (WRITE_SQL.test(statement.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "''"))) throw new Error('Only read-only queries are allowed');
 return statement;
}

// --- answers from a tool -------------------------------------------------------------------------------------------

function textOf(value) {
 if (value === undefined || value === null) return '';
 if (typeof value === 'string') return value;
 try { return JSON.stringify(value); } catch { return String(value); }
}

// The protocol's content blocks, in the app's own shape: one text answer with pictures under it, as the chat expects.
function normalize(result) {
 const lines = [], images = [];
 let error = false;
 const push = value => { const text = textOf(value); if (text) lines.push(text); };
 if (result && Array.isArray(result.content)) {
  for (const item of result.content) {
   if (!item || typeof item !== 'object') continue;
   if (item.type === 'text') push(item.text);
   else if (item.type === 'image' && typeof item.data === 'string') {
    const mime = typeof item.mimeType === 'string' && /^image\//.test(item.mimeType) ? item.mimeType : 'image/png';
    images.push({ label: typeof item.name === 'string' ? item.name : 'Image from the MCP server', url: `data:${mime};base64,${item.data}` });
   } else if (item.type === 'audio') push(`(the server returned audio: ${item.mimeType || 'unknown type'})`);
   else if (item.type === 'resource' && item.resource) {
    const resource = item.resource;
    if (typeof resource.text === 'string') push(resource.text);
    else if (typeof resource.blob === 'string') push(`(the server returned a binary resource: ${resource.mimeType || 'unknown type'})`);
   } else if (item.type === 'resource_link') push(`[${item.name || 'resource'}](${item.uri || ''})`);
  }
 }
 if (result && result.structuredContent !== undefined) push(textOf(result.structuredContent));
 if (result && result.isError) error = true;
 let text = lines.join('\n\n').trim();
 if (!text) text = '(the MCP tool answered with nothing)';
 if (text.length > LIMIT.output) text = `${text.slice(0, LIMIT.output)}\n… (the answer was cut at ${LIMIT.output.toLocaleString('en-US')} characters)`;
 return { text, images, isError: error };
}

// --- the built-in tools ----------------------------------------------------------------------------------------------

const BUILTINS = [
 {
  name: 'fs_list', effect: 'read',
  description: `List the files and folders in one folder under ${ROOT}. Paths are relative to that folder unless absolute.`,
  inputSchema: { type: 'object', properties: {
   path: { type: 'string', description: 'The folder, relative to the root or absolute inside it. Defaults to "."' },
  } },
 },
 {
  name: 'fs_read', effect: 'read',
  description: `Read a text file under ${ROOT}. Returns up to 2000 lines; use offset and limit for longer files.`,
  inputSchema: { type: 'object', properties: {
   path: { type: 'string', description: 'The file, relative to the root or absolute inside it' },
   offset: { type: 'number', description: 'The first line to return, starting at 1' },
   limit: { type: 'number', description: 'How many lines to return, at most 2000' },
  }, required: ['path'] },
 },
 {
  name: 'fs_write', effect: 'change',
  description: `Create a text file under ${ROOT}, or replace its whole content. Missing folders are created.`,
  inputSchema: { type: 'object', properties: {
   path: { type: 'string', description: 'The file, relative to the root or absolute inside it' },
   content: { type: 'string', description: 'The whole content to write' },
  }, required: ['path', 'content'] },
 },
 {
  name: 'web_search', effect: 'online',
  description: 'Search the web and return the top results as titles, addresses and short snippets.',
  inputSchema: { type: 'object', properties: {
   query: { type: 'string', description: 'What to search for' },
   count: { type: 'number', description: 'How many results, 1 to 10; defaults to 6' },
  }, required: ['query'] },
 },
 {
  name: 'db_query', effect: 'read',
  description: `Run one read-only SQL query against a SQLite database under ${ROOT}. Only SELECT, WITH, EXPLAIN and PRAGMA; at most 500 rows come back.`,
  inputSchema: { type: 'object', properties: {
   path: { type: 'string', description: 'The .sqlite or .db file, relative to the root or absolute inside it' },
   sql: { type: 'string', description: 'One read-only SQL statement' },
  }, required: ['path', 'sql'] },
 },
];
const BUILTIN_NAMES = new Set(BUILTINS.map(tool => tool.name));

function decodeEntities(text) {
 return String(text || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (all, body) => {
  const lower = body.toLowerCase();
  if (lower === 'amp') return '&';
  if (lower === 'lt') return '<';
  if (lower === 'gt') return '>';
  if (lower === 'quot') return '"';
  if (lower === 'apos') return "'";
  if (lower === 'nbsp') return ' ';
  const code = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : lower.startsWith('#') ? parseInt(lower.slice(1), 10) : NaN;
  try { return Number.isFinite(code) ? String.fromCodePoint(code) : all; } catch { return all; }
 });
}
const plainText = html => decodeEntities(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

// DuckDuckGo's no-script page, whose result anchors carry the real address in uddg; then Bing's list.
function parseSearch(html) {
 const found = [];
 const source = String(html || '');
 const anchor = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
 const snippets = [...source.matchAll(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)].map(match => plainText(match[1]));
 let match, count = 0;
 while ((match = anchor.exec(source)) && found.length < 10) {
  let url = decodeEntities(match[1]);
  try {
   const parsed = new URL(url, 'https://duckduckgo.com');
   url = parsed.searchParams.get('uddg') || parsed.href;
  } catch {}
  if (!/^https?:/i.test(url) || /duckduckgo\.com\/y\.js/i.test(url)) continue;
  found.push({ title: plainText(match[2]), url, snippet: snippets[count++] || '' });
 }
 if (found.length) return found;
 const block = /<li[^>]*class="[^"]*b_algo[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
 while ((match = block.exec(source)) && found.length < 10) {
  const link = /<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(match[1]);
  if (!link) continue;
  let url = decodeEntities(link[1]);
  try {
   const encoded = new URL(url).searchParams.get('u');
   if (encoded && encoded.startsWith('a1')) url = Buffer.from(encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {}
  if (!/^https?:/i.test(url)) continue;
  const snippet = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(match[1]);
  found.push({ title: plainText(link[2]), url, snippet: snippet ? plainText(snippet[1]) : '' });
 }
 return found;
}

async function fetchPage(url) {
 const response = await Tools.fetchPage('', { url });
 if (!response || response.error) throw new Error(response?.error || 'The page could not be opened');
 if (!response.text) throw new Error('The page was not text');
 return response.text;
}

async function webSearch(args) {
 const query = plain(args.query);
 if (!query) throw new Error('A query is required');
 if (query.length > 500) throw new Error('That query is too long');
 const count = clamp(Math.round(Number(args.count)) || 6, 1, 10);
 const q = encodeURIComponent(query);
 let last = '';
 for (const url of [`https://html.duckduckgo.com/html/?q=${q}`, `https://www.bing.com/search?q=${q}&setlang=en`]) {
  try {
   const found = parseSearch(await fetchPage(url));
   if (found.length) return found.slice(0, count).map((item, k) => `${k + 1}. ${item.title}\n${item.url}${item.snippet ? `\n${item.snippet}` : ''}`).join('\n\n');
  } catch (error) { last = error.message; }
 }
 throw new Error(last || `Nothing was found for ${query}`);
}

async function builtinCall(name, args, root) {
 if (!BUILTIN_NAMES.has(name)) throw new Error(`Unknown built-in MCP tool ${name}`);
 if (name === 'fs_list') {
  const folder = inside(root, args.path || '.', 'folder');
  const stat = await fs.promises.stat(folder);
  if (!stat.isDirectory()) throw new Error(`${args.path || '.'} is not a folder`);
  const entries = await fs.promises.readdir(folder, { withFileTypes: true });
  const rows = [];
  for (const entry of entries.slice(0, LIMIT.entries)) {
   const full = path.join(folder, entry.name);
   const info = await fs.promises.stat(full).catch(() => null);
   rows.push(`${entry.isDirectory() ? 'folder' : 'file'}  ${entry.name}${info && info.isFile() ? `  (${info.size.toLocaleString('en-US')} bytes)` : ''}`);
  }
  return { content: [{ type: 'text', text: `${folder}:\n${rows.join('\n') || '(empty)'}${entries.length > LIMIT.entries ? `\n… and ${entries.length - LIMIT.entries} more` : ''}` }] };
 }
 if (name === 'fs_read') {
  const file = inside(root, args.path, 'file');
  const stat = await fs.promises.stat(file);
  if (stat.isDirectory()) throw new Error(`${args.path} is a folder; fs_list reads a folder`);
  if (stat.size > LIMIT.file) throw new Error(`That file is larger than ${LIMIT.file.toLocaleString('en-US')} bytes`);
  const buffer = await fs.promises.readFile(file);
  if (buffer.subarray(0, 8192).includes(0)) throw new Error('That file is binary, not text');
  const lines = buffer.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const offset = clamp(Math.round(Number(args.offset)) || 1, 1, lines.length || 1);
  const limit = clamp(Math.round(Number(args.limit)) || LIMIT.lines, 1, LIMIT.lines);
  const shown = lines.slice(offset - 1, offset - 1 + limit);
  return { content: [{ type: 'text', text: `${file}${lines.length > offset - 1 + shown.length ? ` (lines ${offset}–${offset + shown.length - 1} of ${lines.length})` : ''}:\n${shown.join('\n')}` }] };
 }
 if (name === 'fs_write') {
  const file = inside(root, args.path, 'file');
  if (typeof args.content !== 'string') throw new Error('content must be text');
  if (bytes(args.content) > LIMIT.file) throw new Error(`That content is larger than ${LIMIT.file.toLocaleString('en-US')} bytes`);
  const stat = await fs.promises.stat(file).catch(() => null);
  if (stat?.isDirectory()) throw new Error(`${args.path} is a folder`);
  if (stat && stat.size > LIMIT.file) throw new Error(`That file is larger than ${LIMIT.file.toLocaleString('en-US')} bytes`);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, args.content, 'utf8');
  return { content: [{ type: 'text', text: `Wrote ${bytes(args.content).toLocaleString('en-US')} bytes to ${file}` }] };
 }
 if (name === 'web_search') {
  return { content: [{ type: 'text', text: await webSearch(args) }] };
 }
 if (name === 'db_query') {
  const file = inside(root, args.path, 'database');
  const sql = readOnlySql(args.sql);
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error(`${args.path} is not a database file`);
  if (stat.size > 64 * 1024 * 1024) throw new Error('That database is larger than 64 MB');
  let sqlite;
  try { sqlite = require('node:sqlite'); }
  catch { throw new Error('This version of Electron has no SQLite reader'); }
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  try {
   const statement = db.prepare(sql);
   const rows = statement.all();
   const shown = rows.slice(0, LIMIT.queries);
   let text;
   try { text = JSON.stringify(shown, (key, value) => typeof value === 'bigint' ? value.toString() : value, 2); }
   catch { text = String(shown); }
   if (text.length > LIMIT.cells) text = `${text.slice(0, LIMIT.cells)}\n… (cut at ${LIMIT.cells.toLocaleString('en-US')} characters)`;
   return { content: [{ type: 'text', text: `${rows.length} row${rows.length === 1 ? '' : 's'}${rows.length > shown.length ? ` (first ${shown.length})` : ''}:\n${text}` }] };
  } finally {
   try { db.close(); } catch {}
  }
 }
 throw new Error(`Unknown built-in MCP tool ${name}`);
}

// --- the manager -----------------------------------------------------------------------------------------------------

function defaultConfig() {
 return { version: 1, servers: [], builtins: {}, curated: {} };
}

function readConfig(file) {
 try {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!saved || typeof saved !== 'object') return defaultConfig();
  const servers = Array.isArray(saved.servers) ? saved.servers.filter(item => item && typeof item === 'object' && typeof item.id === 'string') : [];
  return { version: 1, servers: servers.slice(0, LIMIT.servers), builtins: saved.builtins && typeof saved.builtins === 'object' ? saved.builtins : {}, curated: saved.curated && typeof saved.curated === 'object' ? saved.curated : {} };
 } catch { return defaultConfig(); }
}

function writeConfig(file, config) {
 fs.mkdirSync(path.dirname(file), { recursive: true });
 const temporary = `${file}.${process.pid}.tmp`;
 fs.writeFileSync(temporary, JSON.stringify(config, null, 2), 'utf8');
 fs.renameSync(temporary, file);
}

function createManager(options = {}) {
 const configFile = options.configPath || path.join(userData(), 'store', 'mcp', 'servers.json');
 const root = path.resolve(options.root || ROOT);
 const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
 const tickets = new Map();
 let browserPageHost = '';
 // Write mode: this run only. Neither the switch nor its allowlist is written to servers.json, so a restart
 // always comes back read-only and the person adds domains again deliberately.
 let writeMode = false;
 const writeAllowlist = new Set();
 const clients = new Map();
 const states = new Map();
 const calls = new Map();
 const index = new Map();
 let schemasCache = [];
 let config = readConfig(configFile);
 let pluginServers = [];
 let started = false;

 const save = () => writeConfig(configFile, config);
 const notices = () => { try { onUpdate(schemasCache); } catch {} };

 const stateOf = id => states.get(id) || { status: 'stopped', error: '', tools: [], resources: [], stderr: '' };

 function curatedState(id) {
  const row = config.curated && typeof config.curated[id] === 'object' ? config.curated[id] : {};
  return { enabled: row.enabled === true, extension: row.extension === true, tools: row.tools && typeof row.tools === 'object' ? row.tools : {} };
 }
 function writeState() {
  return { enabled: writeMode, extension: curatedState('curated-playwright-mcp').extension, domains: [...writeAllowlist].sort(), resetsOnRestart: true };
 }
 function setWriteMode(on) {
  if (on && !curatedState('curated-playwright-mcp').extension) return { error: 'Turn on Extension Mode first: write mode only works in your real browser.', ...writeState() };
  writeMode = !!on;
  if (!writeMode) writeAllowlist.clear();
  return { ok: true, ...writeState() };
 }
 function addWriteDomain(value) {
  const domain = normalizeWriteDomain(value);
  if (!validWriteDomain(domain)) return { error: 'Enter a domain, such as github.com' };
  if (isBlockedHost(domain) || isBrokerShapedHost(domain)) return { error: WRITE_BROKER_MESSAGE };
  if (isTradingViewHost(domain)) return { error: 'TradingView stays read-only: writes are never allowed there.' };
  writeAllowlist.add(domain);
  return { ok: true, ...writeState() };
 }
 function removeWriteDomain(value) {
  const domain = normalizeWriteDomain(value);
  if (domain) writeAllowlist.delete(domain);
  return { ok: true, ...writeState() };
 }
 async function write(input = {}) {
  if (!input || typeof input !== 'object') return { error: 'No write-mode change given' };
  if (typeof input.enabled === 'boolean' && input.enabled !== writeMode) {
   const answer = setWriteMode(input.enabled);
   if (answer.error) return answer;
  }
  if (typeof input.add === 'string') { const answer = addWriteDomain(input.add); if (answer.error) return answer; }
  if (typeof input.remove === 'string') removeWriteDomain(input.remove);
  return { ok: true, ...writeState() };
 }

 function curatedServers() {
  return CURATED.map(def => {
   const st = curatedState(def.id);
   // A curated server may name tools that start off (Browser Use's JS-eval tools): off unless the person has
   // turned that exact tool on, which their saved toggle then says.
   const tools = { ...Object.fromEntries((def.defaultToolsOff || []).map(tool => [tool, false])), ...st.tools };
   // Extension mode swaps the sandbox profile for the person's real browser: the same pinned server, pointed
   // at the Playwright Extension instead of its own in-memory browser.
   const command = def.curatedKind === 'playwright' && st.extension ? def.command.replace('--isolated', '--extension') : def.command;
   return { ...def, command, enabled: st.enabled, extension: st.extension, tools };
  });
 }
 function curatedDef(id) { return CURATED.find(item => item.id === id) || null; }

 function serverById(id) { return curatedServers().find(item => item.id === id) || config.servers.find(item => item.id === id) || pluginServers.find(item => item.id === id) || null; }
 function allServers() { return [...curatedServers(), ...config.servers, ...pluginServers]; }

 function toolEnabled(server, tool) {
  const map = server ? server.tools : config.builtins;
  return !map || map[tool] !== false;
 }

 // A name under the providers' 64 characters, unique among the tools on offer. The server's own name keeps it
 // readable; the id's tail, or a number, settles two servers that read alike.
 function claim(server, tool) {
  let base = `mcp__${slug(server.name)}__${slug(tool)}`;
  if (base.length > 64) base = `${base.slice(0, 55)}_${crypto.createHash('sha1').update(`${server.id}:${tool}`).digest('hex').slice(0, 8)}`;
  let name = base, n = 2;
  while (index.has(name) && (index.get(name).serverId !== server.id || index.get(name).tool !== tool)) {
   const suffix = `_${n++}`;
   name = `${base.slice(0, 64 - suffix.length)}${suffix}`;
  }
  return name;
 }

 function effectOf(tool) {
  const notes = tool && tool.annotations && typeof tool.annotations === 'object' ? tool.annotations : {};
  if (notes.readOnlyHint === true) return 'read';
  if (notes.destructiveHint === true) return 'delete';
  if (notes.openWorldHint === true) return 'online';
  return 'run';
 }

 function rebuild() {
  index.clear();
  schemasCache = [];
  const add = (server, tool) => {
   if (!tool || typeof tool.name !== 'string' || !tool.name || index.size >= LIMIT.tools) return;
   if (!toolEnabled(server, tool.name)) return;
   const name = claim(server, tool.name);
   const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} };
   let description = String(tool.description || tool.title || `The ${tool.name} tool of the ${server.name} MCP server.`);
   if (description.length > 1024) description = `${description.slice(0, 1021)}…`;
   const effect = effectOf(tool);
   index.set(name, { name, serverId: server.id, tool: tool.name, server: server.name, effect, description, inputSchema: schema, title: String(tool.title || tool.name) });
   schemasCache.push({ name, server: server.name, serverId: server.id, tool: tool.name, description: `[MCP · ${server.name}] ${description}`, inputSchema: schema, effect, title: String(tool.title || tool.name) });
  };
  // The built-in server is always there; a third-party server only while its process answers.
  for (const tool of BUILTINS) {
   if (!toolEnabled({ id: 'builtin', name: 'Built-in', tools: config.builtins }, tool.name)) continue;
   const name = `mcp__builtin__${tool.name}`;
   index.set(name, { name, serverId: 'builtin', tool: tool.name, server: 'Built-in', effect: tool.effect, description: tool.description, inputSchema: tool.inputSchema, title: tool.name });
   schemasCache.push({ name, server: 'Built-in', serverId: 'builtin', tool: tool.name, description: `[MCP · Built-in] ${tool.description}`, inputSchema: tool.inputSchema, effect: tool.effect, title: tool.name });
  }
  for (const server of allServers()) {
   if (!server.enabled) continue;
   const state = stateOf(server.id);
   if (state.status !== 'connected') continue;
   for (const tool of state.tools) add(server, tool);
  }
  notices();
 }

 function findCommand(name) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const pathValue = String(process.env.PATH || process.env.Path || '');
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
   for (const ext of exts) {
    const full = path.join(dir, process.platform === 'win32' && name.toLowerCase().endsWith(ext) ? name : name + ext);
    try { const st = fs.statSync(full); if (st.isFile()) return full; } catch {}
   }
  }
  return '';
 }

 function curatedStatus(server) {
  if (!server?.curated) return null;
  if (server.curatedKind === 'windows-mcp') {
   const uvx = findCommand('uvx');
   const uv = findCommand('uv');
   return {
    uvx: !!uvx,
    uv: !!uv,
    uvxPath: uvx || '',
    installed: false, // uvx downloads/runs on demand; we only know uvx presence here
    hint: uvx
     ? 'uvx found. First start may download windows-mcp@0.9.1 automatically.'
     : 'uv/uvx not found. Install uv from https://docs.astral.sh/uv/getting-started/installation/ then restart OpenGhost.',
   };
  }
  if (server.curatedKind === 'playwright') {
   const npx = findCommand('npx');
   const chromeExe = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'];
   const edgeExe = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'];
   return {
    npx: !!npx,
    npxPath: npx || '',
    chrome: chromeExe.some(exe => fs.existsSync(exe)) || !!findCommand('chrome'),
    edge: edgeExe.some(exe => fs.existsSync(exe)) || !!findCommand('msedge'),
    hint: npx
     ? 'npx found. First start may download @playwright/mcp@0.0.87 and its browser.'
     : 'npx not found. Install Node.js, then restart OpenGhost.',
   };
  }
  return null;
 }

 function publicStatus(server) {
  const state = stateOf(server.id);
  return {
   id: server.id, name: server.name, transport: server.transport, enabled: server.enabled !== false,
   command: server.command || '', url: server.url || '',
   status: state.status, error: state.error || '', stderr: state.stderr || '',
   tools: state.tools.map(tool => ({ name: tool.name, title: String(tool.title || tool.name), description: String(tool.description || ''), effect: effectOf(tool), enabled: toolEnabled(server, tool.name) })),
   resources: state.resources.length,
   plugin: !!server.plugin,
   pluginId: server.pluginId || '',
   curated: !!server.curated,
   curatedKind: server.curatedKind || '',
   label: server.label || '',
   hint: server.hint || '',
   dangerousExcluded: Array.isArray(server.dangerousExcluded) ? server.dangerousExcluded : [],
   blockedHosts: Array.isArray(server.blockedHosts) ? server.blockedHosts : [],
   extension: server.extension === true,
   curatedStatus: curatedStatus(server),
   toolCallTimeoutMs: server.toolCallTimeoutMs || CALL.ms,
  };
 }

 function list() {
  const builtin = {
   id: 'builtin', name: 'Built-in', transport: 'builtin', enabled: true, builtin: true,
   status: 'connected', error: '', stderr: '',
   tools: BUILTINS.map(tool => ({ name: tool.name, title: tool.name, description: tool.description, effect: tool.effect, enabled: toolEnabled(null, tool.name) })),
   resources: 0,
  };
  return {
   root,
   write: writeState(),
   servers: [builtin, ...curatedServers().map(publicStatus), ...config.servers.map(publicStatus), ...pluginServers.map(publicStatus)],
   tools: schemasCache.length,
   builtinRoot: root,
  };
 }

 // --- connecting -----------------------------------------------------------------------------------------------------

 async function withTimeout(work, ms, what) {
  let timer;
  try {
   return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} seconds`)), ms); })]);
  } finally { clearTimeout(timer); }
 }

 async function disconnect(id) {
  const client = clients.get(id);
  clients.delete(id);
  states.set(id, { ...stateOf(id), status: 'stopped', error: '', tools: [], resources: [] });
  if (client) {
   try { await client.close(); } catch {}
  }
 }

 async function connect(server) {
  await disconnect(server.id);
  const sdk = require('@modelcontextprotocol/sdk/client');
  const state = { status: 'connecting', error: '', tools: [], resources: [], stderr: '' };
  states.set(server.id, state);
  rebuild();
  const client = new sdk.Client({ name: 'OpenGhost', version: version() }, { capabilities: {} });
  let transport;
  try {
   if (server.transport === 'stdio') {
    const { StdioClientTransport, getDefaultEnvironment } = require('@modelcontextprotocol/sdk/client/stdio.js');
    const words = commandWords(server.command);
    const extraEnv = server.env && typeof server.env === 'object' ? server.env : {};
    // Only the environment a program needs to start: no API keys, no proxy settings, no tokens of this app.
    // Curated servers may add explicit safe env vars (e.g. telemetry-off flags) but never secrets.
    transport = new StdioClientTransport({
     command: words[0],
     args: words.slice(1),
     env: { ...getDefaultEnvironment(), OPENGHOST_MCP: '1', OPENGHOST_MCP_ROOT: root, ...extraEnv },
     stderr: 'pipe',
     cwd: root,
     maxBufferSize: 16 * 1024 * 1024,
    });
    transport.stderr?.on('data', chunk => {
     state.stderr = `${state.stderr}${chunk}`.slice(-LIMIT.stderr);
    });
   } else if (server.transport === 'sse') {
    const { SSEClientTransport } = require('@modelcontextprotocol/sdk/client/sse.js');
    transport = new SSEClientTransport(new URL(server.url));
   } else if (server.transport === 'http') {
    const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
    transport = new StreamableHTTPClientTransport(new URL(server.url));
   } else {
    throw new Error(`Unknown transport ${server.transport}`);
   }
   await withTimeout(client.connect(transport), CONNECT.ms, `${server.name} (MCP server)`);
   const { ToolListChangedNotificationSchema } = require('@modelcontextprotocol/sdk/types.js');
   try { client.setNotificationHandler(ToolListChangedNotificationSchema, async () => { await refreshTools(server, client, state); rebuild(); }); } catch {}
   clients.set(server.id, client);
   await refreshTools(server, client, state);
   state.status = 'connected';
   state.error = '';
   // Resources are a bonus: a server without the capability simply has none.
   try {
    const listed = await withTimeout(client.listResources(), 5000, `${server.name} resources`);
    state.resources = Array.isArray(listed?.resources) ? listed.resources : [];
   } catch { state.resources = []; }
   rebuild();
   return true;
  } catch (error) {
   try { await client.close(); } catch {}
   try { await transport?.close?.(); } catch {}
   clients.delete(server.id);
   states.set(server.id, { status: 'error', error: error.message || String(error), tools: [], resources: [], stderr: state.stderr });
   rebuild();
   return false;
  }
 }

 async function refreshTools(server, client, state) {
  const found = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
   const listed = await withTimeout(client.listTools(cursor ? { cursor } : undefined), CONNECT.ms, `${server.name} tools`);
   if (Array.isArray(listed?.tools)) found.push(...listed.tools);
   cursor = listed?.nextCursor;
   if (!cursor || found.length >= LIMIT.tools) break;
  }
  state.tools = found.slice(0, LIMIT.tools);
  state.error = '';
 }

 // --- the gate -------------------------------------------------------------------------------------------------------

 function prune() {
  const now = Date.now();
  for (const [id, grant] of tickets) if (grant.expires <= now) tickets.delete(id);
  while (tickets.size > TICKET.most) tickets.delete(tickets.keys().next().value);
 }

 function authorize(name, args, sender) {
  if (isBrowserTool(name)) { const host = blockedInArgs(args); if (host) return { error: brokerRefusal(host) }; const tv = tvRefusalFor(name, args, browserPageHost); if (tv) return { error: tv }; const gate = writeRefusalFor(name, blockedHostOf(args?.url || args?.href || '') || browserPageHost, writeState()); if (gate) return { error: gate }; }
  if (!index.has(name)) return { error: `Unknown MCP tool ${name}` };
  prune();
  const ticket = crypto.randomBytes(24).toString('hex');
  tickets.set(ticket, { digest: digest(name, args), sender: owner(sender), expires: Date.now() + TICKET.seconds * 1000, name });
  return { ticket };
 }

 // Spent before it is judged: a guess gets one try.
 function consume(name, args, ticket, sender) {
  const grant = tickets.get(String(ticket || ''));
  if (grant) tickets.delete(String(ticket));
  if (!grant) return 'Error: this MCP tool call was not approved on a card';
  if (grant.expires <= Date.now()) return 'Error: the approval for this MCP tool call expired';
  if (grant.sender !== owner(sender)) return 'Error: this MCP tool call was approved in another window';
  if (grant.digest !== digest(name, args)) return 'Error: this MCP tool call changed after it was approved';
  return '';
 }

 function target(name) { return index.get(name) || null; }

 // --- calling --------------------------------------------------------------------------------------------------------

 async function call(id, name, args, ticket, sender) {
  // Broker domains are refused at dispatch, before the ticket is spent, connected or not.
  if (isBrowserTool(name)) { const host = blockedInArgs(args); if (host) return { error: brokerRefusal(host) }; const tv = tvRefusalFor(name, args, browserPageHost); if (tv) return { error: tv }; const gate = writeRefusalFor(name, blockedHostOf(args?.url || args?.href || '') || browserPageHost, writeState()); if (gate) return { error: gate }; }
  const refusal = consume(name, args, ticket, sender);
  if (refusal) return { error: refusal.replace(/^Error:\s*/, '') };
  const found = target(name);
  if (!found) return { error: `Unknown MCP tool ${name}` };
  const input = args && typeof args === 'object' ? args : {};
  const key = String(id || '');
  const controller = new AbortController();
  if (key) calls.set(key, controller);
  try {
   let result;
   if (found.serverId === 'builtin') {
    result = await withTimeout(builtinCall(found.tool, input, root), CALL.ms, `The built-in ${found.tool} tool`);
   } else {
    const server = serverById(found.serverId);
    if (!server || !server.enabled) return { error: `${found.server} is disabled` };
    if (!toolEnabled(server, found.tool)) return { error: `${found.tool} is turned off on ${found.server}` };
    const client = clients.get(found.serverId);
    if (!client) return { error: `${found.server} is not connected` };
    const timeoutMs = Number(server.toolCallTimeoutMs) > 0 ? Number(server.toolCallTimeoutMs) : CALL.ms;
    result = await withTimeout(client.callTool({ name: found.tool, arguments: input }, undefined, { signal: controller.signal }), timeoutMs, `${found.server} (${found.tool})`);
    if (isBrowserTool(name)) {
     // Remember where the browser now stands, for the TradingView read-only check on the next click.
     const pageUrl = /Page URL:\s*(https?:\/\/[^\s)]+)/.exec(JSON.stringify(result || ''))?.[1] || (found.tool === 'browser_navigate' ? String(input.url || '') : '');
     if (pageUrl) browserPageHost = blockedHostOf(pageUrl);
    }
   }
   return normalize(result);
  } catch (error) {
   return { error: error.name === 'AbortError' ? 'The MCP tool call was stopped' : (error.message || String(error)) };
  } finally {
   if (key) calls.delete(key);
  }
 }

 function cancel(id) {
  const stop = calls.get(String(id || ''));
  if (stop) stop.abort();
 }

 function readResource(serverId, uri) {
  const client = clients.get(String(serverId || ''));
  if (!client) return Promise.resolve({ error: 'That MCP server is not connected' });
  return withTimeout(client.readResource({ uri: String(uri || '') }), CONNECT.ms, 'The MCP resource')
   .then(result => {
    const content = Array.isArray(result?.contents) ? result.contents : [];
    return { contents: content.map(item => ({ uri: item.uri, mimeType: item.mimeType, text: item.text, blob: item.blob })) };
   })
   .catch(error => ({ error: error.message || String(error) }));
 }

 // --- servers as the settings page changes them -----------------------------------------------------------------------

 function cleanName(value) {
  const name = plain(value).replace(/\s+/g, ' ');
  return name && name.length <= 60 ? name : '';
 }

 function validate(input) {
  const transport = ['stdio', 'sse', 'http'].includes(input.transport) ? input.transport : '';
  if (!transport) throw new Error('Choose a transport: stdio, SSE or HTTP');
  const name = cleanName(input.name) || (transport === 'stdio' ? 'Local MCP server' : 'Remote MCP server');
  if (transport === 'stdio') {
   const words = commandWords(input.command);
   return { transport, name, command: words.map(word => /[\s"']/.test(word) ? `"${word.replace(/"/g, '\\"')}"` : word).join(' ') };
  }
  let url;
  try { url = new URL(String(input.url || '').trim()); } catch { throw new Error('That is not a valid URL'); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname))) {
   throw new Error('Remote servers must use https (http is allowed only for localhost)');
  }
  return { transport, name, url: url.href };
 }

 async function add(input) {
  if (config.servers.length >= LIMIT.servers) return { error: `At most ${LIMIT.servers} MCP servers` };
  let clean;
  try { clean = validate(input && typeof input === 'object' ? input : {}); } catch (error) { return { error: error.message }; }
  const server = { id: crypto.randomBytes(6).toString('hex'), ...clean, enabled: true, tools: {}, addedAt: Date.now() };
  config.servers.push(server);
  save();
  rebuild();
  await connect(server);
  return { ok: true, id: server.id, status: stateOf(server.id).status, error: stateOf(server.id).error };
 }

 async function update(id, changes) {
  const server = serverById(String(id || ''));
  if (!server) return { error: 'Unknown MCP server' };
  if (server.plugin) return { error: 'This MCP server comes from a plugin: manage it in Settings → Plugins' };
  const next = changes && typeof changes === 'object' ? changes : {};
  if (server.curated) {
   config.curated ||= {};
   const row = config.curated[server.id] && typeof config.curated[server.id] === 'object' ? config.curated[server.id] : { enabled: false, tools: {} };
   if (typeof next.enabled === 'boolean') row.enabled = next.enabled;
   if (typeof next.extension === 'boolean') {
    row.extension = next.extension;
    // Write mode only exists on top of Extension Mode; turning it off drops the switch and its domains.
    if (!row.extension) { writeMode = false; writeAllowlist.clear(); }
   }
   if (next.tools && typeof next.tools === 'object') {
    row.tools ||= {};
    for (const [tool, on] of Object.entries(next.tools)) {
     if (typeof tool !== 'string' || tool.length > 120) continue;
     if (typeof on !== 'boolean') continue;
     row.tools[tool] = on;
    }
   }
   config.curated[server.id] = row;
   save();
   rebuild();
   const fresh = serverById(server.id);
   if (fresh && fresh.enabled === false) await disconnect(server.id);
   if (fresh && fresh.enabled === true) await connect(fresh);
   return { ok: true };
  }
  if (typeof next.name === 'string') { const name = cleanName(next.name); if (name) server.name = name; }
  if (typeof next.enabled === 'boolean') server.enabled = next.enabled;
  if (next.tools && typeof next.tools === 'object') {
   for (const [tool, on] of Object.entries(next.tools)) {
    if (typeof tool !== 'string' || tool.length > 120) continue;
    if (typeof on !== 'boolean') continue;
    server.tools ||= {};
    server.tools[tool] = on;
   }
  }
  save();
  rebuild();
  if (next.enabled === false) await disconnect(server.id);
  if (next.enabled === true) await connect(server);
  return { ok: true };
 }

 async function builtinUpdate(tools) {
  if (!tools || typeof tools !== 'object') return { error: 'No tools given' };
  config.builtins ||= {};
  for (const [tool, on] of Object.entries(tools)) {
   if (!BUILTIN_NAMES.has(tool) || typeof on !== 'boolean') continue;
   config.builtins[tool] = on;
  }
  save();
  rebuild();
  return { ok: true };
 }

 async function remove(id) {
  const target = String(id || '');
  if (curatedDef(target)) return { error: 'This MCP server is built into OpenGhost. You can turn it off, but not remove it.' };
  if (pluginServers.some(server => server.id === target)) return { error: 'This MCP server comes from a plugin: manage it in Settings → Plugins' };
  const at = config.servers.findIndex(server => server.id === target);
  if (at < 0) return { error: 'Unknown MCP server' };
  const [server] = config.servers.splice(at, 1);
  save();
  await disconnect(server.id);
  states.delete(server.id);
  rebuild();
  return { ok: true };
 }

 async function start() {
  if (started) return;
  started = true;
  // The built-in tools exist at once; a saved server is tried beside it, and one that fails says so without holding
  // the window up.
  rebuild();
  await Promise.allSettled(allServers().filter(server => server.enabled !== false).map(server => connect(server)));
 }

 // Plugin-provided MCP servers (desktop/plugin-loader.js). They are not written to the user's config: only their
 // on/off state lives with the plugin. A sync connects newly enabled ones and disconnects the rest.
 async function syncPluginServers(defs) {
  const next = [];
  const wanted = Array.isArray(defs) ? defs : [];
  for (const item of wanted) {
   if (!item || typeof item !== 'object') continue;
   let clean;
   try { clean = validate(item); } catch { continue; }
   const id = String(item.id || '').slice(0, 80) || `plugin-${crypto.randomBytes(4).toString('hex')}`;
   next.push({ ...clean, id, enabled: item.enabled !== false, tools: {}, plugin: true, pluginId: String(item.pluginId || '') });
  }
  const nextIds = new Set(next.map(server => server.id));
  for (const server of pluginServers) {
   if (!nextIds.has(server.id)) { await disconnect(server.id); states.delete(server.id); }
  }
  const before = new Map(pluginServers.map(server => [server.id, server]));
  pluginServers = next;
  rebuild();
  const jobs = [];
  for (const server of pluginServers) {
   const was = before.get(server.id);
   const same = was && was.enabled === server.enabled && was.transport === server.transport && was.command === server.command && was.url === server.url;
   if (!server.enabled) { jobs.push(disconnect(server.id)); continue; }
   if (!same || stateOf(server.id).status !== 'connected') jobs.push(connect(server));
  }
  await Promise.allSettled(jobs);
  return list();
 }

 async function stop() {
  await Promise.allSettled([...clients.keys()].map(id => disconnect(id)));
  started = false;
 }

 async function reconnect(id) {
  const server = serverById(String(id || ''));
  if (!server) return { error: 'Unknown MCP server' };
  if (server.enabled === false) return { error: 'That MCP server is turned off' };
  await connect(server);
  const state = stateOf(server.id);
  return { ok: state.status === 'connected', status: state.status, error: state.error };
 }

 return {
  get root() { return root; },
  get configPath() { return configFile; },
  start, stop, list, rebuild, connect, disconnect, reconnect, add, update, builtinUpdate, remove, call, cancel, authorize, consume, readResource, syncPluginServers, write, writeState,
  get schemas() { return schemasCache; },
  get index() { return index; },
  state: stateOf,
 };
}

// --- the app's side ----------------------------------------------------------------------------------------------------

let shared = null;

function setup(host = {}) {
 const fromApp = typeof host.fromApp === 'function' ? host.fromApp : () => true;
 const changed = typeof host.changed === 'function' ? host.changed : () => {};
 shared = createManager({ onUpdate: changed });
 const { ipcMain } = require('electron');
 ipcMain.handle('mcp:list', event => fromApp(event) ? shared.list() : { root: shared.root, servers: [] });
 // The renderer asks for the tools it must offer the model, before its first request; this answer is a snapshot.
 ipcMain.on('mcp:tools', event => { event.returnValue = fromApp(event) ? shared.schemas : []; });
 ipcMain.handle('mcp:add', (event, input) => fromApp(event) ? shared.add(input) : { error: 'Not allowed' });
 ipcMain.handle('mcp:update', (event, id, changes) => fromApp(event) ? shared.update(id, changes) : { error: 'Not allowed' });
 ipcMain.handle('mcp:remove', (event, id) => fromApp(event) ? shared.remove(id) : { error: 'Not allowed' });
 ipcMain.handle('mcp:builtin', (event, tools) => fromApp(event) ? shared.builtinUpdate(tools) : { error: 'Not allowed' });
 // Write mode is memory-only: the renderer's switch and domain list go to the manager, never to servers.json.
 ipcMain.handle('mcp:write', (event, input) => fromApp(event) ? shared.write(input) : { error: 'Not allowed' });
 ipcMain.handle('mcp:reconnect', (event, id) => fromApp(event) ? shared.reconnect(id) : { error: 'Not allowed' });
 ipcMain.handle('mcp:authorize', (event, name, args) => fromApp(event) ? shared.authorize(name, args, event.sender.id) : { error: 'Not allowed' });
 ipcMain.handle('mcp:call', (event, id, name, args, ticket) => fromApp(event) ? shared.call(id, name, args, ticket, event.sender.id) : { error: 'Not allowed' });
 ipcMain.handle('mcp:cancel', (event, id) => { if (fromApp(event)) shared.cancel(id); });
 ipcMain.handle('mcp:read-resource', (event, serverId, uri) => fromApp(event) ? shared.readResource(serverId, uri) : { error: 'Not allowed' });
 // The built-in tools and every saved server come up behind the window rather than in front of it.
 shared.start().catch(() => {});
 return shared;
}

function get() {
 if (!shared) shared = createManager({});
 return shared;
}

function stop() {
 if (shared) shared.stop().catch(() => {});
}

module.exports = {
 setup, get, stop, createManager, ROOT, BUILTINS, CURATED, BROKER_HOSTS, TRADINGVIEW_HOSTS, TV_READ_ONLY, blockedHostOf, isBlockedHost, blockedInArgs, isTradingViewHost, tvRefusalFor, extensionRefusalFor, writeRefusalFor, normalizeWriteDomain, isBrokerShapedHost, WRITE_BROKER_MESSAGE, EXTENSION_READ_ONLY, commandWords, readOnlySql, inside, parseSearch, normalize, slug,
};