'use strict';
// Point at App as the desktop uses it: the floating button renders, the shortcut's own toggle puts up the
// selection window, a drag comes back as a rectangle, the capture (answered here by a loopback stand-in for the
// automation engine's region read) opens a chat carrying the picture and the OCR words, and Esc cancels a second
// selection without sending anything. Settings shows the section, the shortcut, and a working enable switch.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-overlay-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost overlay check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;
const TINY = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';
const report = { out, checks: [], errors: [], captures: [] };
let win, ended = false, js = () => Promise.resolve('');
const pause = ms => new Promise(r => setTimeout(r, ms));
function finish(error) {
 if (ended) return; ended = true;
 if (error) report.error = String(error.stack || error);
 try { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); } catch {}
 console.log(JSON.stringify({ checks: report.checks.length, error: report.error || null, captures: report.captures, rendererErrors: report.errors.slice(0, 5) }, null, 1));
 app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(Error('Overlay UI timeout')), 240000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

// The region read, stood in for: the same shape desktop/automation-tool.js captureRegion returns, recording the
// physical rectangle it was asked to crop.
const Automation = require(path.join(root, 'desktop/automation-tool'));
Automation.captureRegion = async rect => {
 report.captures.push(rect);
 return { image: TINY, width: 120, height: 80, text: 'Overlay OCR words', rect };
};
const Overlay = require(path.join(root, 'desktop/overlay'));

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
 const until = async (fn, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await pause(50); } return false; };
 await wait(`typeof chat!=='undefined'&&!!library.home`);
 await js(`library.ready.then(()=>null)`);
 await wait(`!document.documentElement.classList.contains('is-splash')`);
 await js(`(()=>{const t=document.querySelector('.tour');document.querySelector('.tour-skip')?.click();[...t?.querySelectorAll('button')||[]].find(b=>/skip|salta|ignorer|пропустить/i.test(b.textContent))?.click()})()`);
 await wait(`!document.querySelector('dialog.tour')&&!document.querySelector('.tour')`);

 // A ready local model stands in the picker, so the chat a capture opens can be sent.
 await js(`(() => {
  const plain = { free: false, vision: false, tools: true, efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
  settings.keys.local = 'http://127.0.0.1:9';
  settings.catalog.local = [{ id: 'local:anchor', provider: 'local', api: 'anchor', name: 'Anchor', context: 131072, output: 4096, ...plain }];
  settings.collect(); settings.onModels?.(); syncAll();
 })()`);
 await pause(400);

 // The floating button: made, shown, with the app's glyph in it.
 assert.ok(await until(() => Overlay.launcherWindow() && !Overlay.launcherWindow().isDestroyed() && Overlay.launcherWindow().isVisible()), 'the launcher is shown');
 const launcherJs = code => Overlay.launcherWindow().webContents.executeJavaScript(code);
 assert.ok(await until(async () => launcherJs(`!!document.querySelector('#point img')`)), 'the launcher page loaded');
 await check('The launcher shows the OpenGhost glyph in its button', `true`);
 report.checks.push('The floating launcher renders with the glyph');
 assert.equal(Overlay.state().shortcut, 'Ctrl+Alt+G', 'the shortcut is Ctrl+Alt+G');
 assert.equal(Overlay.state().on, true, 'the overlay is on by default');

 // The shortcut's own toggle enters selection mode.
 Overlay.toggle();
 assert.ok(await until(() => Overlay.state().selecting && Overlay.selectWindows().some(w => w.isVisible())), 'selection windows are up');
 report.checks.push('Ctrl+Alt+G (-overlay toggle) enters selection mode');
 const selectWin = Overlay.selectWindows()[0];
 assert.ok(selectWin, 'a selection window exists per display');
 const selectJs = code => selectWin.webContents.executeJavaScript(code);
 assert.ok(await until(async () => selectJs(`document.querySelector('#hint')?.textContent.includes('Drag')`)), 'the selection page loaded');

 // Drag a rectangle and let go: it comes back, is cropped, and opens a chat with the picture and OCR words.
 await selectJs(`(()=>{const c=document.querySelector('#shade');
  const fire=(type,x,y)=>c.dispatchEvent(new PointerEvent(type,{clientX:x,clientY:y,button:0,pointerId:7,bubbles:true,composed:true}));
  fire('pointerdown',20,20); fire('pointermove',140,100); fire('pointerup',140,100); return true})()`);
 assert.ok(await until(() => !Overlay.state().selecting), 'selection closed after the drag');
 assert.ok(await until(() => report.captures.length === 1), 'the region was captured');
 const rect = report.captures[0];
 assert.ok(rect && rect.width >= 100 && rect.height >= 70, 'the capture rectangle is the dragged size, got ' + JSON.stringify(rect));
 report.checks.push('A drag returns its rectangle and captures that region');
 assert.ok(await until(async () => js(`!!document.querySelector('.message.is-user img')`)), 'the chat shows the captured picture');
 const sent = await js(`(()=>{const m=document.querySelector('.message.is-user'); return m ? m.textContent : ''})()`);
 assert.ok(/What's on this part of my screen/.test(sent), 'the chat carries the capture question');
 assert.ok(/Overlay OCR words/.test(sent), 'the chat carries the OCR text');
 report.checks.push('The chat opens with the image and the OCR text as context');

 // Esc cancels a second selection and sends nothing more.
 Overlay.toggle();
 assert.ok(await until(() => Overlay.state().selecting), 'selection is up again');
 const again = Overlay.selectWindows()[0];
 await again.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`).catch(() => true);
 assert.ok(await until(() => !Overlay.state().selecting), 'Esc closed the selection');
 await pause(600);
 assert.equal(report.captures.length, 1, 'Esc captured nothing');
 report.checks.push('Esc cancels selection mode');

 // Settings: the Desktop overlay section, its shortcut, and switches that reach the main process.
 await js(`settings.open(); settings.page('providers', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await js(`settings.service('overlay'), void 0`);
 await wait(`document.querySelector('.provider[data-provider="overlay"]').hidden===false`);
 await check('Settings has the Desktop overlay section with the shortcut shown', `(()=>{const s=document.querySelector('.provider[data-provider="overlay"]');
  return /Desktop overlay/.test(s.textContent)&&/Ctrl\\+Alt\\+G/.test(s.querySelector('[data-overlay-shortcut]')?.textContent||'')
  &&!!s.querySelector('[data-overlay="enabled"]')&&!!s.querySelector('[data-overlay="hidden"]')})()`);
 await js(`document.querySelector('[data-overlay="enabled"]').click(), void 0`);
 assert.ok(await until(() => Overlay.state().on === false), 'the enable switch reached the main process');
 await js(`document.querySelector('[data-overlay="enabled"]').click(), void 0`);
 assert.ok(await until(() => Overlay.state().on === true), 'the enable switch turned it back on');
 report.checks.push('Settings enable switch turns the overlay off and on');

 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
 const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
 if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
 finish(error);
});