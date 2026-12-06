'use strict';

// Plugin loader: manifest validation, folder scan, on/off state that survives a restart, and the skill/MCP shapes the
// existing systems consume. No Electron, no real servers — just the rules.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Plugins = require('../desktop/plugin-loader.js');

const results = [];
let failed = false;
async function check(name, fn) {
 try { await fn(); results.push(`ok   ${name}`); }
 catch (error) { failed = true; results.push(`FAIL ${name}: ${error.message}`); }
}

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const clean = folder => { try { fs.rmSync(folder, { recursive: true, force: true }); } catch {} };
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2)); };

async function main() {
 await check('a skill manifest is accepted when its SKILL.md exists', () => {
  const dir = temp('og-plugin-');
  try {
   write(path.join(dir, 'SKILL.md'), '---\nname: demo\ndescription: Demo skill.\n---\nDo the thing.');
   const result = Plugins.parseManifest({ id: 'demo', name: 'Demo', version: '1.0.0', author: 'Me', type: 'skill', description: 'Demo skill.' }, dir);
   assert.equal(result.error, undefined);
   assert.equal(result.plugin.id, 'demo');
   assert.equal(result.plugin.type, 'skill');
   assert.equal(result.plugin.skillFile, path.join(dir, 'SKILL.md'));
  } finally { clean(dir); }
 });

 await check('a skill manifest without SKILL.md is refused', () => {
  const dir = temp('og-plugin-');
  try {
   const result = Plugins.parseManifest({ id: 'demo', name: 'Demo', type: 'skill' }, dir);
   assert.match(result.error, /SKILL\.md/);
  } finally { clean(dir); }
 });

 await check('an MCP manifest is accepted for stdio and remote transports', () => {
  const dir = temp('og-plugin-');
  try {
   const stdio = Plugins.parseManifest({ id: 'local', name: 'Local', type: 'mcp', transport: 'stdio', command: 'node server.js' }, dir);
   assert.equal(stdio.error, undefined);
   assert.equal(stdio.plugin.command, 'node server.js');
   const http = Plugins.parseManifest({ id: 'remote', name: 'Remote', type: 'mcp', transport: 'http', url: 'https://example.com/mcp' }, dir);
   assert.equal(http.error, undefined);
   assert.equal(http.plugin.url, 'https://example.com/mcp');
  } finally { clean(dir); }
 });

 await check('an MCP manifest rejects bad transport, missing command and plain remote http', () => {
  const dir = temp('og-plugin-');
  try {
   assert.match(Plugins.parseManifest({ id: 'x', name: 'X', type: 'mcp', transport: 'websocket', url: 'wss://x' }, dir).error, /transport/);
   assert.match(Plugins.parseManifest({ id: 'x', name: 'X', type: 'mcp', transport: 'stdio' }, dir).error, /command/);
   assert.match(Plugins.parseManifest({ id: 'x', name: 'X', type: 'mcp', transport: 'http', url: 'http://example.com/mcp' }, dir).error, /https/);
   assert.equal(Plugins.parseManifest({ id: 'x', name: 'X', type: 'mcp', transport: 'http', url: 'http://127.0.0.1:8080/mcp' }, dir).error, undefined);
  } finally { clean(dir); }
 });

 await check('unknown types and missing ids are refused (no code execution path)', () => {
  const dir = temp('og-plugin-');
  try {
   assert.match(Plugins.parseManifest({ id: 'x', name: 'X', type: 'js', entry: 'index.js' }, dir).error, /type/);
   assert.match(Plugins.parseManifest({ name: 'X', type: 'skill' }, dir).error, /id|SKILL/); // missing id falls back to folder name; but missing SKILL matters
   const noId = Plugins.parseManifest({ name: 'No id', type: 'mcp', transport: 'stdio', command: 'node x' }, path.join(dir, '   '));
   assert.match(noId.error, /id/);
  } finally { clean(dir); }
 });

 const root = temp('og-plugins-root-');
 const state = path.join(root, 'state.json');
 const pluginsDir = path.join(root, 'plugins');
 try {
  write(path.join(pluginsDir, 'alpha', 'plugin.json'), { id: 'alpha', name: 'Alpha', version: '1.2.3', author: 'A', type: 'skill', description: 'Alpha skill', enabled: true });
  write(path.join(pluginsDir, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill.\n---\nAlpha body.');
  write(path.join(pluginsDir, 'bravo', 'plugin.json'), { id: 'bravo', name: 'Bravo', type: 'mcp', transport: 'stdio', command: 'node bravo.js', enabled: true });
  write(path.join(pluginsDir, 'broken', 'plugin.json'), { id: 'broken', name: 'Broken', type: 'skill' }); // no SKILL.md
  fs.mkdirSync(path.join(pluginsDir, '.hidden'), { recursive: true });
  write(path.join(pluginsDir, '.hidden', 'plugin.json'), { id: 'hidden', name: 'Hidden', type: 'skill' });

  const manager = Plugins.createManager({ roots: [pluginsDir], statePath: state });
  const list = manager.start();

  await check('scan finds valid plugins and reports broken ones, ignoring dotfolders', () => {
   assert.deepEqual(list.map(item => item.id), ['alpha', 'bravo', 'broken']);
   assert.equal(list.find(item => item.id === 'alpha').enabled, true);
   assert.equal(list.find(item => item.id === 'broken').error.includes('SKILL.md'), true);
  });

  await check('enabled skill plugins become skill dirs; disabled ones disappear', () => {
   assert.deepEqual(manager.skillDirs().map(item => item.dir), [path.join(pluginsDir, 'alpha')]);
   const off = manager.setEnabled('alpha', false);
   assert.equal(off.ok, true);
   assert.deepEqual(manager.skillDirs(), []);
   assert.equal(manager.list().find(item => item.id === 'alpha').enabled, false);
  });

  await check('enabled state is persisted and wins over manifest default on restart', () => {
   const again = Plugins.createManager({ roots: [pluginsDir], statePath: state });
   again.start();
   assert.equal(again.list().find(item => item.id === 'alpha').enabled, false); // persisted off
   assert.equal(again.list().find(item => item.id === 'bravo').enabled, true);  // default
  });

  await check('MCP plugin defs are shaped for the MCP client and follow enabled state', () => {
   const defs = manager.mcpServers();
   assert.equal(defs.length, 1);
   assert.equal(defs[0].id, 'plugin-bravo');
   assert.equal(defs[0].plugin, true);
   assert.equal(defs[0].pluginId, 'bravo');
   assert.equal(defs[0].transport, 'stdio');
   assert.equal(defs[0].command, 'node bravo.js');
   assert.equal(defs[0].enabled, true);
   manager.setEnabled('bravo', false);
   assert.equal(manager.mcpServers()[0].enabled, false);
  });

  await check('unknown plugin toggle is refused', () => {
   assert.match(manager.setEnabled('nope', true).error, /Unknown/);
  });
 } finally {
  clean(root);
 }

 for (const line of results) console.log(line);
 const bad = results.filter(line => line.startsWith('FAIL'));
 if (bad.length) { console.log(`\n${bad.length} failed`); process.exitCode = 1; }
 else console.log(`\n${results.length} checks passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });