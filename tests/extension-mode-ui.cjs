'use strict';
// Extension Mode in Settings → MCP Servers (Browser Use card): the section explains itself, enabling it asks
// the warning first and then persists extension mode with its READ-ONLY badge showing, and turning it off
// restores the sandbox. No real Chrome extension is connected in this check - the connection itself is the
// user's browser to make; the read-only dispatch rules are covered in tests/extension-mode.cjs.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-ext-mode-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost Extension Mode check');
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
setTimeout(() => finish(Error('Extension Mode UI timeout')), 300000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

const McpClient = require(path.join(root, 'desktop/mcp-client'));
let getWin = () => null;
const Update = require(path.join(root, 'desktop/update.js')), setup = Update.setup;
Update.setup = host => { getWin = host.window; return setup(host); };
require(path.join(root, 'desktop/main.js'));

app.whenReady().then(async () => {
 const manager = McpClient.get();
 const rowOf = () => manager.list().servers.find(s => s.id === 'curated-playwright-mcp');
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
 await wait(`!!document.querySelector('[data-id="curated-playwright-mcp"] [data-browser-extension]')`);
 await check('The Extension Mode section is there, off, with its enable button', `(()=>{const c=document.querySelector('[data-browser-extension]');
  return /Extension Mode/.test(c.textContent)&&/sandbox browser/.test(c.textContent)&&!c.querySelector('[data-ext-badge]')
  &&c.querySelector('[data-ext-toggle]')?.textContent==='Enable Extension Mode'})()`);
 assert.equal(rowOf().extension, false, 'extension mode starts off');
 assert.ok(rowOf().command.includes('--isolated'), 'the sandbox command stands while off');

 // Declining the warning changes nothing.
 await js(`window.__asked = []; window.confirm = text => { window.__asked.push(text); return false; }; void 0`);
 await js(`document.querySelector('[data-ext-toggle]').click(), void 0`);
 await pause(600);
 await check('The warning is shown, word for word, and declining keeps it off', `window.__asked.length===1&&/real browser with logged-in sessions/.test(window.__asked[0])&&/READ-ONLY/.test(window.__asked[0])&&/Broker domains/.test(window.__asked[0])`);
 assert.equal(rowOf().extension, false, 'declining left extension mode off');

 // Accepting: persisted on, badge READ-ONLY, status explains the extension step.
 await js(`window.confirm = () => true; void 0`);
 await js(`document.querySelector('[data-ext-toggle]').click(), void 0`);
 assert.ok(await until(() => rowOf().extension === true), 'extension mode persisted on');
 assert.ok(await until(async () => js(`!!document.querySelector('[data-ext-badge]')`)), 'the badge painted');
 await check('The READ-ONLY badge and status show once on', `(()=>{const c=document.querySelector('[data-browser-extension]');
  return c.querySelector('[data-ext-badge]')?.textContent==='READ-ONLY'&&/READ-ONLY/.test(c.querySelector('[data-ext-status]').textContent)
  &&/Playwright Extension/.test(c.querySelector('[data-ext-status]').textContent)})()`);
 assert.ok(rowOf().command.includes('--extension'), 'the command swapped to --extension');
 report.checks.push('Enabling after the warning turns on READ-ONLY extension mode');

 // Off again: sandbox command and badge gone.
 await js(`document.querySelector('[data-ext-toggle]').click(), void 0`);
 assert.ok(await until(() => rowOf().extension === false), 'extension mode turned back off');
 assert.ok(rowOf().command.includes('--isolated'), 'the sandbox command is restored');
 report.checks.push('Turning it off restores the sandbox browser');

 await manager.update('curated-playwright-mcp', { enabled: false }).catch(() => {});
 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
 const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
 if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
 finish(error);
});