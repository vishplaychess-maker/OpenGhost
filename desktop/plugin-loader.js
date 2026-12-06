'use strict';

// Plugins: a small, safe layer on top of the skills and MCP systems the app already has.
//
// A plugin is a folder under ~/.agents/plugins/ (and, when one is given, a project's .agents/plugins/) that contains a
// plugin.json manifest. Only two kinds exist: `skill` (a SKILL.md the existing skill loader reads) and `mcp` (a normal
// MCP server config, spoken through the existing MCP client). No JavaScript is loaded or executed from a plugin.
//
// The on/off state is kept in userData/store/plugins/state.json so it survives a restart. Turning a plugin off hides its
// skill from the agent or disconnects its MCP server; nothing is deleted.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain } = require('electron');

const HOME = process.env.OPENGHOST_PLUGINS_HOME || path.join(os.homedir(), '.agents', 'plugins');
const TYPES = new Set(['skill', 'mcp']);
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

const userData = () => {
 try { return app.getPath('userData'); } catch { return path.join(os.homedir(), '.openghost'); }
};

const plain = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const cleanId = value => { const id = plain(value); return ID.test(id) ? id : ''; };
const cleanName = (value, fallback) => plain(value).slice(0, 80) || fallback;
const cleanText = (value, max = 500) => plain(value).slice(0, max);

function readJson(file) {
 try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJson(file, value) {
 fs.mkdirSync(path.dirname(file), { recursive: true });
 const temporary = `${file}.${process.pid}.tmp`;
 fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8');
 fs.renameSync(temporary, file);
}

function readState(file) {
 const saved = readJson(file);
 return saved && typeof saved === 'object' && saved.enabled && typeof saved.enabled === 'object' ? { enabled: { ...saved.enabled } } : { enabled: {} };
}

// A manifest as it comes from disk, made safe. Anything unknown is ignored; anything missing that matters makes it
// invalid. The manifest never names code to run: a skill is markdown, an MCP server is a command or URL validated the
// same way the MCP settings do.
function parseManifest(raw, dir) {
 if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'plugin.json must be a JSON object' };
 const type = plain(raw.type).toLowerCase();
 if (!TYPES.has(type)) return { error: 'type must be "skill" or "mcp"' };
 const id = cleanId(raw.id) || cleanId(path.basename(dir));
 if (!id) return { error: 'id is required (letters, numbers, . _ -)' };
 const name = cleanName(raw.name, id);
 const description = cleanText(raw.description, 500);
 const version = cleanText(raw.version, 40);
 const author = cleanText(raw.author, 80);
 const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
 const plugin = { id, name, version, author, type, description, enabled, dir, manifest: path.join(dir, 'plugin.json') };
 if (type === 'skill') {
  const file = path.join(dir, 'SKILL.md');
  try { fs.accessSync(file, fs.constants.R_OK); }
  catch { return { error: 'a skill plugin needs a SKILL.md file' }; }
  plugin.skillFile = file;
 }
 if (type === 'mcp') {
  const transport = ['stdio', 'sse', 'http'].includes(plain(raw.transport).toLowerCase()) ? plain(raw.transport).toLowerCase() : '';
  if (!transport) return { error: 'an MCP plugin needs transport: "stdio", "sse" or "http"' };
  plugin.transport = transport;
  if (transport === 'stdio') {
   const command = typeof raw.command === 'string' ? raw.command.trim() : '';
   if (!command || command.length > 4096) return { error: 'an MCP plugin with stdio transport needs a command' };
   plugin.command = command;
  } else {
   const url = typeof raw.url === 'string' ? raw.url.trim() : '';
   let parsed;
   try { parsed = new URL(url); } catch { return { error: 'an MCP plugin needs a valid URL' }; }
   if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname))) {
    return { error: 'remote MCP plugin URLs must use https (http is allowed only for localhost)' };
   }
   plugin.url = parsed.href;
  }
 }
 return { plugin };
}

// One root folder scanned for plugin folders (one level deep). A broken manifest is reported, not thrown: one bad
// plugin never hides the rest.
function scanRoot(root) {
 const found = [];
 let entries = [];
 try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return found; }
 for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
  if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
  if (entry.name.startsWith('.')) continue;
  const dir = path.join(root, entry.name);
  const manifest = path.join(dir, 'plugin.json');
  let stat;
  try { stat = fs.statSync(manifest); } catch { continue; }
  if (!stat.isFile()) continue;
  const raw = readJson(manifest);
  const result = parseManifest(raw, dir);
  if (result.plugin) found.push(result.plugin);
  else found.push({ id: cleanId(entry.name) || entry.name, name: entry.name, version: '', author: '', type: '', description: '', enabled: false, dir, manifest, error: result.error || 'invalid plugin' });
 }
 return found;
}

function createManager(options = {}) {
 const roots = Array.isArray(options.roots) && options.roots.length ? options.roots : [HOME];
 const stateFile = options.statePath || path.join(userData(), 'store', 'plugins', 'state.json');
 const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
 let state = readState(stateFile);
 let plugins = [];

 const save = () => writeJson(stateFile, state);

 function enabled(id, fallback) {
  return typeof state.enabled[id] === 'boolean' ? state.enabled[id] : !!fallback;
 }

 function scan() {
  const seen = new Set();
  const next = [];
  for (const root of roots) {
   for (const plugin of scanRoot(root)) {
    if (seen.has(plugin.id)) {
     next.push({ ...plugin, id: `${plugin.id}-${seen.size}`, error: `duplicate plugin id "${plugin.id}"` });
     continue;
    }
    seen.add(plugin.id);
    next.push({ ...plugin, enabled: enabled(plugin.id, plugin.enabled) });
   }
  }
  plugins = next;
  return plugins;
 }

 function list() {
  return plugins.map(plugin => ({
   id: plugin.id, name: plugin.name, version: plugin.version, author: plugin.author,
   type: plugin.type, description: plugin.description, enabled: !!plugin.enabled && !plugin.error,
   error: plugin.error || '', dir: plugin.dir,
  }));
 }

 function get(id) { return plugins.find(plugin => plugin.id === id) || null; }

 function setEnabled(id, on) {
  const plugin = get(String(id || ''));
  if (!plugin) return { error: 'Unknown plugin' };
  if (plugin.error) return { error: plugin.error };
  plugin.enabled = !!on;
  state.enabled[plugin.id] = !!on;
  save();
  try { onChange(list(), plugin); } catch {}
  return { ok: true, id: plugin.id, enabled: plugin.enabled };
 }

 // Skill plugins that are on: each is a folder the skill loader can read (it already knows how to read SKILL.md).
 function skillDirs() {
  return plugins.filter(plugin => !plugin.error && plugin.enabled && plugin.type === 'skill' && plugin.skillFile)
   .map(plugin => ({ dir: plugin.dir, from: 'plugin', id: plugin.id }));
 }

 // MCP plugins as server definitions the MCP client can connect to. The id is stable so a toggle reconnects the same
 // logical server; the definition is never written to the user's MCP config file.
 function mcpServers() {
  return plugins.filter(plugin => !plugin.error && plugin.type === 'mcp')
   .map(plugin => {
    const server = {
     id: `plugin-${plugin.id}`,
     plugin: true,
     pluginId: plugin.id,
     name: plugin.name,
     transport: plugin.transport,
     enabled: !!plugin.enabled,
     tools: {},
    };
    if (plugin.transport === 'stdio') server.command = plugin.command;
    else server.url = plugin.url;
    return server;
   });
 }

 function start() {
  scan();
  try { onChange(list(), null); } catch {}
  return list();
 }

 function refresh() {
  scan();
  try { onChange(list(), null); } catch {}
  return list();
 }

 return { start, refresh, scan, list, get, setEnabled, skillDirs, mcpServers, stateFile, roots };
}

let shared = null;

function setup(host = {}) {
 const fromApp = typeof host.fromApp === 'function' ? host.fromApp : () => true;
 const onChange = typeof host.onChange === 'function' ? host.onChange : () => {};
 shared = createManager({ roots: host.roots, statePath: host.statePath, onChange });
 ipcMain.handle('plugins:list', event => fromApp(event) ? shared.list() : []);
 ipcMain.handle('plugins:set', (event, id, enabled) => fromApp(event) ? shared.setEnabled(id, enabled) : { error: 'Not allowed' });
 ipcMain.handle('plugins:refresh', event => fromApp(event) ? shared.refresh() : []);
 return shared;
}

function get() {
 if (!shared) shared = createManager({});
 return shared;
}

module.exports = { setup, get, createManager, parseManifest, scanRoot, readState, HOME };