'use strict';
// Write Mode in Settings → MCP Servers (Browser Use card): it is unavailable until Extension Mode is on, it
// demands a typed "I UNDERSTAND" before enabling, paints the red WRITABLE badge with the restart warning, adds
// and removes per-session domains, refuses broker domains, and turns off cleanly. The dispatch gate itself is
// covered in tests/write-mode.cjs; no real logged-in browser is connected here.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-write-mode-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost Write Mode check');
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
setTimeout(() => finish(Error('Write Mode UI timeout')), 360000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

const McpClient = require(path.join(root, 'desktop/mcp-client'));
let getWin = () => null;
const Update = require(path.join(root, 'desktop/update.js')), setup = Update.setup;
Update.setup = host => { getWin = host.window; return setup(host); };
require(path.join(root, 'desktop/main.js'));

app.whenReady().then(async () => {
 const manager = McpClient.get();
 const rowOf = () => manager.list().servers.find(s => s.id === 'curated-playwright-mcp');
 const writeOf = () => manager.list().write;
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
 await wait(`!!document.querySelector('[data-id="curated-playwright-mcp"] [data-browser-write]')`);

 await check('Write Mode is off until Extension Mode is on, and says so', `(()=>{const w=document.querySelector('[data-browser-write]');
  const button=[...w.querySelectorAll('button')].find(b=>/Enable Write Mode/.test(b.textContent));
  return /turn on Extension Mode first/.test(w.querySelector('[data-write-status]').textContent)&&!w.querySelector('[data-write-badge]')
  &&button&&button.disabled})()`);
 assert.equal(writeOf().enabled, false);

 // Extension Mode on first (the existing toggle), then the write section becomes usable.
 await js(`window.confirm = () => true; void 0`);
 await js(`document.querySelector('[data-ext-toggle]').click(), void 0`);
 assert.ok(await until(() => rowOf().extension === true), 'extension mode on');
 assert.ok(await until(async () => js(`!!document.querySelector('[data-write-request]')`)), 'the write request button painted');
 await check('Once Extension Mode is on, Write Mode offers READ-ONLY and an enabled request', `(()=>{const w=document.querySelector('[data-browser-write]');
  const button=w.querySelector('[data-write-request]');
  return /READ-ONLY/.test(w.querySelector('[data-write-status]').textContent)&&button&&!button.disabled&&!w.querySelector('[data-write-badge]')})()`);

 // The warning, and a wrong answer changes nothing.
 await js(`document.querySelector('[data-write-request]').click(), void 0`);
 await wait(`!document.querySelector('[data-write-confirm]').hidden`);
 await check('The warning lists the safety rules and asks for I UNDERSTAND', `(()=>{const c=document.querySelector('[data-write-confirm]');
  return /click, type, and interact/.test(c.textContent)&&/Broker\\/trading domains/.test(c.textContent)
  &&/explicit approval/.test(c.textContent)&&/resets when you restart/.test(c.textContent)
  &&/Type I UNDERSTAND to continue/.test(c.textContent)})()`);
 await js(`(()=>{const i=document.querySelector('[data-write-input]');i.value='yes';document.querySelector('[data-write-confirm-btn]').click()})()`);
 await pause(500);
 await check('A wrong answer shows the mistake and leaves write mode off', `!document.querySelector('[data-write-mistake]').hidden&&!!document.querySelector('[data-write-request]')`);
 assert.equal(writeOf().enabled, false);

 // The typed confirmation enables it, with the red badge and the restart warning.
 await js(`(()=>{const i=document.querySelector('[data-write-input]');i.value='I UNDERSTAND';document.querySelector('[data-write-confirm-btn]').click()})()`);
 assert.ok(await until(() => writeOf().enabled === true), 'write mode enabled');
 assert.ok(await until(async () => js(`!!document.querySelector('[data-write-badge]')`)), 'the WRITABLE badge painted');
 await check('WRITABLE, the active warning and no domains yet', `(()=>{const w=document.querySelector('[data-browser-write]');
  return w.querySelector('[data-write-badge]')?.textContent==='WRITABLE'
  &&/WRITE MODE ACTIVE/.test(w.querySelector('[data-write-status]').textContent)
  &&/resets when OpenGhost restarts/.test(w.querySelector('[data-write-status]').textContent)
  &&!!w.querySelector('[data-write-domain]')&&!!w.querySelector('[data-write-empty]')})()`);
 report.checks.push('Typing I UNDERSTAND turns on WRITABLE write mode');

 // A broker domain is refused with the designed words.
 await js(`(()=>{const i=document.querySelector('[data-write-domain]');i.value='xm.com';document.querySelector('[data-write-add]').click()})()`);
 await wait(`!document.querySelector('[data-write-error]').hidden`);
 await check('A broker domain is refused and not added', `(()=>{const w=document.querySelector('[data-browser-write]');
  return w.querySelector('[data-write-error]').textContent==='Broker domains cannot be added to write allowlist'
  &&!w.querySelector('[data-write-domain-row="xm.com"]')})()`);
 assert.deepEqual(writeOf().domains, []);

 // A normal domain is added.
 await js(`(()=>{const i=document.querySelector('[data-write-domain]');i.value='https://www.github.com/settings';document.querySelector('[data-write-add]').click()})()`);
 assert.ok(await until(() => writeOf().domains.includes('github.com')), 'github.com added');
 assert.ok(await until(async () => js(`!!document.querySelector('[data-write-domain-row="github.com"]')`)), 'the domain row painted');
 await check('A normal domain is added, normalized, and listed', `(()=>{const w=document.querySelector('[data-browser-write]');
  return !!w.querySelector('[data-write-domain-row="github.com"]')&&/WRITE MODE ACTIVE — github\\.com/.test(w.querySelector('[data-write-status]').textContent)})()`);
 report.checks.push('A normal domain can be added to the session allowlist');

 // Remove it again.
 await js(`document.querySelector('[data-write-domain-row="github.com"] [data-write-remove]').click(), void 0`);
 assert.ok(await until(() => writeOf().domains.length === 0), 'github.com removed');
 assert.ok(await until(async () => js(`!!document.querySelector('[data-write-empty]')`)), 'the empty list painted');
 await check('Removing a domain empties the list', `!!document.querySelector('[data-write-empty]')&&!/github\\.com/.test(document.querySelector('[data-write-status]').textContent)`);

 // Off again: no badge, no domains, read-only wording.
 await js(`document.querySelector('[data-write-off]').click(), void 0`);
 assert.ok(await until(() => writeOf().enabled === false), 'write mode off');
 assert.ok(await until(async () => js(`!document.querySelector('[data-write-badge]')`)), 'the badge gone');
 await check('Turning it off restores READ-ONLY with no domains', `(()=>{const w=document.querySelector('[data-browser-write]');
  return /READ-ONLY/.test(w.querySelector('[data-write-status]').textContent)&&!w.querySelector('[data-write-badge]')})()`);
 assert.deepEqual(writeOf().domains, []);

 // Memory-only: the store never learns about write mode.
 const stored = (() => { try { return fs.readFileSync(manager.configPath, 'utf8'); } catch { return ''; } })();
 assert.ok(!/writeMode|writeDomains|writeAllowlist/.test(stored), 'write mode never reached servers.json');
 report.checks.push('Write mode stays out of servers.json (memory-only)');

 await manager.update('curated-playwright-mcp', { enabled: false }).catch(() => {});
 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
 const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
 if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
 finish(error);
});