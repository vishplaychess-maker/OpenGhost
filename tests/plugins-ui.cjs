'use strict';

// Plugins UI: the dummy plugin appears in Settings → Plugins, its skill is offered to the agent, and toggling it off
// hides the skill at once. Runs against a temp profile and a temp plugins folder.

const { app, shell, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-plugins-ui-');
for (const d of ['profile', 'session', 'workspace', 'plugins']) fs.mkdirSync(path.join(out, d), { recursive: true });
const pluginDir = path.join(out, 'plugins', 'test-plugin');
fs.mkdirSync(pluginDir, { recursive: true });
fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({
  id: 'test-plugin', name: 'Test Plugin', version: '1.0.0', author: 'OpenGhost', type: 'skill',
  description: 'A dummy plugin used to verify the Plugins settings tab.', enabled: true
}, null, 2));
fs.writeFileSync(path.join(pluginDir, 'SKILL.md'), '---\nname: test-plugin\ndescription: A dummy test plugin that proves the plugin system loads skills.\n---\n\n# Test Plugin\n\nWhen the user asks for the test plugin, reply with: TEST_PLUGIN_LOADED.\n');

app.setName('OpenGhost Plugins check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
process.env.OPENGHOST_PLUGINS_HOME = path.join(out, 'plugins');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;

const report = { out, checks: [], errors: [] };
let ended = false;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function finish(error) {
 if (ended) return; ended = true;
 if (error) report.error = String(error.stack || error);
 try { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); } catch {}
 console.log(JSON.stringify({ checks: report.checks.length, error: report.error || null, rendererErrors: report.errors.slice(0, 8) }, null, 1));
 app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(Error('Plugins UI timeout')), 180000);
app.on('browser-window-created', (_event, window) => window.webContents.on('console-message', event => { if (event.level === 'error') report.errors.push(event.message); }));

require(path.join(root, 'desktop/main.js'));

app.whenReady().then(async () => {
 let win = null;
 for (let step = 0; step < 2000; step++) {
  const windows = BrowserWindow.getAllWindows().filter(item => !item.isDestroyed() && item.webContents.getURL().includes('index.html') && !item.webContents.isLoading());
  for (const item of windows) {
   const quick = await item.webContents.executeJavaScript(`document.documentElement.classList.contains('is-quick')`).catch(() => true);
   if (!quick) { win = item; break; }
  }
  if (win) break;
  await pause(40);
 }
 assert.ok(win, 'the application window');
 win.setContentSize(1280, 900);
 win.webContents.setBackgroundThrottling(false);
 win.show();
 win.focus();
 const js = code => win.webContents.executeJavaScript(code);
 const wait = async (code, ms = 30000) => { const until = Date.now() + ms; while (Date.now() < until) { if (await js(code)) return; await pause(50); } throw Error('Not ready: ' + code.slice(0, 160)); };
 const check = async (name, code) => { const value = await js(code); assert.ok(value, name); report.checks.push(name); };

 await wait(`typeof chat !== 'undefined' && !!library.home`);
 await js(`library.ready.then(() => null)`);
 await wait(`!document.documentElement.classList.contains('is-splash')`);
 await js(`(() => { const tour = document.querySelector('.tour'); tour?.querySelector('.tour-skip')?.click(); [...(tour?.querySelectorAll('button') || [])].find(button => /skip|salta|ignorer|пропустить|atla/i.test(button.textContent))?.click(); })()`);
 await wait(`!document.querySelector('dialog.tour') && !document.querySelector('.tour')`);

 // The skill is loaded before we even open settings (plugin is enabled).
 await wait(`window.openghost.skills.list(null).then(list => list.some(item => item.name === 'test-plugin'))`);
 await check('The plugin skill is offered to the agent while enabled', `(async () => {
  const list = await window.openghost.skills.list(null);
  const found = list.find(item => item.name === 'test-plugin');
  if (!found || found.from !== 'plugin') return false;
  const read = await window.openghost.skills.read('test-plugin', null);
  return !!read && /TEST_PLUGIN_LOADED/.test(read.body || '');
 })()`);

 // The Plugins settings page.
 await js(`settings.open(); settings.page('plugins', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await wait(`!!document.querySelector('#settings-plugins .plugin-item')`);
 await check('Settings has a Plugins tab next to Providers', `(() => {
  const tabs = [...document.querySelectorAll('.settings-tab')];
  const p = tabs.findIndex(tab => tab.dataset.page === 'plugins');
  const prov = tabs.findIndex(tab => tab.dataset.page === 'providers');
  return p >= 0 && prov === p + 1 && /Plugins/.test(tabs[p].textContent);
 })()`);
 await check('The test plugin is listed with name, description, version and a toggle', `(() => {
  const card = document.querySelector('#settings-plugins .plugin-item[data-id="test-plugin"]');
  if (!card) return false;
  const text = card.textContent;
  const toggle = card.querySelector('.memory-switch[role="switch"]');
  return /Test Plugin/.test(text) && /dummy plugin/i.test(text) && /v1\\.0\\.0/.test(text) && /OpenGhost/.test(text)
   && /Skill/.test(text) && !!toggle && toggle.getAttribute('aria-checked') === 'true';
 })()`);

 // Toggle off: the skill must disappear from the agent's list.
 await js(`document.querySelector('#settings-plugins .plugin-item[data-id="test-plugin"] .memory-switch')?.click()`);
 await wait(`document.querySelector('#settings-plugins .plugin-item[data-id="test-plugin"] .memory-switch')?.getAttribute('aria-checked') === 'false'`);
 await wait(`window.openghost.skills.list(null).then(list => !list.some(item => item.name === 'test-plugin'))`);
 await check('Toggling a plugin off hides its skill from the agent', `(async () => {
  const list = await window.openghost.skills.list(null);
  return !list.some(item => item.name === 'test-plugin');
 })()`);

 // Toggle back on: it comes back.
 await js(`document.querySelector('#settings-plugins .plugin-item[data-id="test-plugin"] .memory-switch')?.click()`);
 await wait(`document.querySelector('#settings-plugins .plugin-item[data-id="test-plugin"] .memory-switch')?.getAttribute('aria-checked') === 'true'`);
 await wait(`window.openghost.skills.list(null).then(list => list.some(item => item.name === 'test-plugin'))`);
 await check('Toggling a plugin back on restores its skill', `(async () => {
  const list = await window.openghost.skills.list(null);
  return list.some(item => item.name === 'test-plugin');
 })()`);

 await pause(300);
 assert.deepEqual(report.errors, [], 'the renderer reported no errors');
 report.checks.push('The renderer reported no errors');
 finish();
}).catch(finish);