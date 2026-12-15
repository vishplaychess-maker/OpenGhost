'use strict';
// Browser Use in Settings → MCP Servers: the curated card is there, off, with its npx/browser status line, the
// sandbox explanation and the broker warning; its switch starts the real pinned server (tools appear, the
// JS-eval tools among them switched off), and the switch again stops it. The card has no remove button.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-browser-use-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost Browser Use check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;
const report = { out, checks: [], errors: [] };
let win, ended = false, js = () => Promise.resolve('');
const pause = ms => new Promise(r => setTimeout(r, ms));
function finish(error) {
 if (ended) return; ended = true;
 if (error) report.error = String(error.stack || error);
 try { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); } catch {}
 console.log(JSON.stringify({ checks: report.checks.length, error: report.error || null, rendererErrors: report.errors.slice(0, 5) }, null, 1));
 app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(Error('Browser Use UI timeout')), 300000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

const McpClient = require(path.join(root, 'desktop/mcp-client'));
let getWin = () => null;
const Update = require(path.join(root, 'desktop/update.js')), setup = Update.setup;
Update.setup = host => { getWin = host.window; return setup(host); };
require(path.join(root, 'desktop/main.js'));

app.whenReady().then(async () => {
 for (let n = 0; n < 300; n++) { win = getWin(); if (win && !win.webContents.isLoading()) break; await pause(40); }
 assert.ok(win, 'the application window');
 win.setContentSize(1280, 900); win.webContents.setBackgroundThrottling(false); win.show(); win.focus();
 js = code => win.webContents.executeJavaScript(code);
 await js(`window.addEventListener('error', e => { (window.__stacks ||= []).push(String(e.error && e.error.stack || e.message)); })`);
 const wait = async (code, ms = 30000) => { const until = Date.now() + ms; while (Date.now() < until) { if (await js(code)) return; await pause(50); } throw Error('Not ready: ' + code.slice(0, 160)); };
 const check = async (name, code) => { assert.ok(await js(code), name); report.checks.push(name); };
 const until = async (fn, ms = 120000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await pause(100); } return false; };
 await wait(`typeof chat!=='undefined'&&!!library.home`);
 await js(`library.ready.then(()=>null)`);
 await wait(`!document.documentElement.classList.contains('is-splash')`);
 await js(`(()=>{const t=document.querySelector('.tour');document.querySelector('.tour-skip')?.click();[...t?.querySelectorAll('button')||[]].find(b=>/skip|salta|ignorer|пропустить/i.test(b.textContent))?.click()})()`);
 await wait(`!document.querySelector('dialog.tour')&&!document.querySelector('.tour')`);

 await js(`settings.open(); settings.page('mcp', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await wait(`!!document.querySelector('[data-id="curated-playwright-mcp"]')`);
 await check('The Browser Use card is there, off, with no remove button', `(()=>{const c=document.querySelector('[data-id="curated-playwright-mcp"]');
  return /Browser Use/.test(c.textContent)&&c.querySelector('[data-act="enabled"]')?.getAttribute('aria-checked')==='false'
  &&!c.querySelector('[data-act="remove"]')})()`);
 await check('Its status line names npx and a browser', `(()=>{const c=document.querySelector('[data-id="curated-playwright-mcp"]');
  return /npx detected/.test(c.textContent)&&/Chrome\\/Edge present/.test(c.textContent)})()`);
 await check('It explains the sandbox browser and warns about broker sites', `(()=>{const c=document.querySelector('[data-id="curated-playwright-mcp"]');
  return /Sandbox browser/.test(c.textContent)&&/in-memory profile/.test(c.textContent)&&/broker/i.test(c.textContent)&&/xm\\.com/.test(c.textContent)})()`);
 const manager = McpClient.get();
 assert.equal(manager.list().servers.find(s => s.id === 'curated-playwright-mcp').enabled, false, 'off by default');

 // Turn it on: the real pinned server connects and its tools fill the card.
 await js(`document.querySelector('[data-id="curated-playwright-mcp"] [data-act="enabled"]').click(), void 0`);
 assert.ok(await until(() => manager.list().servers.find(s => s.id === 'curated-playwright-mcp').status === 'connected'), 'the pinned server connected');
 report.checks.push('Enabling connects the pinned Playwright server');
 await check('Its browsing tools appear with switches', `(()=>{const c=document.querySelector('[data-id="curated-playwright-mcp"]');
  return /browser_navigate/.test(c.textContent)&&/browser_snapshot/.test(c.textContent)&&/browser_take_screenshot/.test(c.textContent)})()`);
 await check('The JS-eval tools are listed but switched off', `(()=>{const c=document.querySelector('[data-id="curated-playwright-mcp"]');
  const sw=t=>c.querySelector('[data-tool="'+t+'"]')?.getAttribute('aria-checked');
  return sw('browser_evaluate')==='false'&&sw('browser_run_code_unsafe')==='false'&&sw('browser_navigate')==='true'})()`);
 const schemas = manager.schemas.map(s => s.name).filter(n => n.startsWith('mcp__browser_use__'));
 assert.ok(!schemas.some(n => /evaluate|run_code/.test(n)), 'eval tools are not offered: ' + schemas.join(','));
 report.checks.push('Eval tools are not offered to the model by default');

 // And off again, leaving nothing running.
 await js(`document.querySelector('[data-id="curated-playwright-mcp"] [data-act="enabled"]').click(), void 0`);
 assert.ok(await until(() => manager.list().servers.find(s => s.id === 'curated-playwright-mcp').enabled === false), 'the card switch turned it off');
 report.checks.push('Disabling stops the server');

 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
 const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
 if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
 finish(error);
});