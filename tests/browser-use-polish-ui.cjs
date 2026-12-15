'use strict';
// Browser Use polish in the real app: TradingView navigates but refuses clicks as read-only; a chart-looking
// screenshot in the thread grows an Analyze Chart button whose press sends the trading prompt with the picture;
// and the Browser Tabs panel in the card lists the sandbox browser's tabs and switches/closes them. The pinned
// Playwright server runs for real; prices and models are stood in for at the edges only.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-browser-polish-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost Browser Use polish check');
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
setTimeout(() => finish(Error('Browser Use polish UI timeout')), 420000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

const McpClient = require(path.join(root, 'desktop/mcp-client'));
let getWin = () => null;
const Update = require(path.join(root, 'desktop/update.js')), setup = Update.setup;
Update.setup = host => { getWin = host.window; return setup(host); };
require(path.join(root, 'desktop/main.js'));
let manager = null;
async function callTool(name, args = {}) {
 const grant = manager.authorize(name, args, 1);
 if (!grant.ticket) return { error: grant.error };
 return manager.call('polish-' + Date.now() + '-' + Math.random(), name, args, grant.ticket, 1);
}

app.whenReady().then(async () => {
 manager = McpClient.get();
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

 // A ready local model stands in, so the analyze press can send its message.
 await js(`(() => {
  const plain = { free: false, vision: false, tools: true, efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
  settings.keys.local = 'http://127.0.0.1:9';
  settings.catalog.local = [{ id: 'local:anchor', provider: 'local', api: 'anchor', name: 'Anchor', context: 131072, output: 4096, ...plain }];
  settings.collect(); settings.onModels?.(); syncAll();
 })()`);
 await pause(400);

 await manager.update('curated-playwright-mcp', { enabled: true });
 assert.ok(await until(() => manager.list().servers.find(s => s.id === 'curated-playwright-mcp').status === 'connected'), 'the pinned server connected');
 report.checks.push('Browser Use connected');

 // Feature 1: TradingView navigates, then refuses clicks as read-only.
 const tvNav = await callTool('mcp__browser_use__browser_navigate', { url: 'https://www.tradingview.com/chart/' });
 assert.ok(!tvNav.error, 'TradingView navigate failed: ' + tvNav.error);
 report.checks.push('TradingView navigate is allowed');
 const tvClickAuth = manager.authorize('mcp__browser_use__browser_click', { target: '@e1' }, 1);
 assert.equal(tvClickAuth.error, 'TradingView is read-only in Browser Use. Use Point-at-App overlay to capture chart regions.');
 const tvTypeAuth = manager.authorize('mcp__browser_use__browser_type', { target: '@e1', text: 'x' }, 1);
 assert.match(tvTypeAuth.error || '', /TradingView is read-only/);
 report.checks.push('Click and type on TradingView are refused read-only, at authorize');

 // Back to a plain page for the chart button.
 const exNav = await callTool('mcp__browser_use__browser_navigate', { url: 'https://example.com' });
 assert.ok(!exNav.error, 'example navigate failed: ' + exNav.error);

 // Feature 2: a chart-looking screenshot in the thread grows the button; pressing it sends the prompt.
 await js(`(()=>{const c=document.createElement('canvas'); c.width=240; c.height=160; const g=c.getContext('2d');
  g.fillStyle='#1a1c22'; g.fillRect(0,0,240,160);
  for(let i=0;i<24;i++){ const x=8+i*9; g.fillStyle=i%3===2?'#c43434':(i%2?'#14b06a':'#1dbb74'); const top=30+(i%5)*9, h=60+(i%4)*14; g.fillRect(x,top,5,h); }
  const img=document.createElement('img'); img.src=c.toDataURL('image/png'); img.alt='chart fixture';
  const wrap=document.createElement('div'); wrap.append(img);
  const msg=document.createElement('div'); msg.className='message'; msg.append(wrap);
  chat.newChat(); chat.active.list.append(msg); return true})()`);
 assert.ok(await until(async () => js(`!!document.querySelector('.chart-analyze-btn')`)), 'the Analyze button appeared');
 report.checks.push('A chart-looking screenshot grows an Analyze Chart button');
 await js(`document.querySelector('.chart-analyze-dismiss')?.click(), void 0`);
 await pause(300);
 await check('Dismissing hides it for that screenshot', `!document.querySelector('.chart-analyze-btn')`);
 // A second chart screenshot (not dismissed) whose button sends the prompt.
 await js(`(()=>{const img=document.querySelector('img[alt="chart fixture"]'); img.dataset.analyzeDone=''; img.dataset.analyzeDismissed=''; window.ChartAnalyze.scan(document); return true})()`);
 assert.ok(await until(async () => js(`!!document.querySelector('.chart-analyze-btn')`)), 'the button came back for the fresh screenshot');
 await js(`document.querySelector('.chart-analyze-btn').click(), void 0`);
 assert.ok(await until(async () => js(`[...document.querySelectorAll('.message.is-user')].some(m=>/Analyze this trading chart/.test(m.textContent)&&/pattern/.test(m.textContent))`)), 'the trading prompt was sent with the picture');
 report.checks.push('Analyze Chart sends the trading prompt with the image');

 // Feature 3: the tabs panel lists, switches and closes.
 const opened = await callTool('mcp__browser_use__browser_tabs', { action: 'new', url: 'https://example.org' });
 assert.ok(!opened.error, 'opening a tab failed: ' + opened.error);
 await js(`settings.open(); settings.page('mcp', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await wait(`!!document.querySelector('[data-id="curated-playwright-mcp"] [data-btabs-list]')`);
 await js(`document.querySelector('[data-btabs-refresh]').click(), void 0`);
 const listedTabs = await until(async () => { const n = await js(`[...document.querySelectorAll('[data-btabs-list] [data-tab-index]')].length`); if (n < 2) await js(`document.querySelector('[data-btabs-refresh]')?.click(), void 0`).catch(() => {}); return n >= 2; });
 if (!listedTabs) console.log('PANEL>>>', (await js(`document.querySelector('[data-btabs-list]')?.textContent`)).slice(0, 300));
 assert.ok(listedTabs, 'the tabs panel listed both tabs');
 report.checks.push('The Browser Tabs panel renders the open tabs');
 await check('Rows show titles and URLs', `(()=>{const t=document.querySelector('[data-btabs-list]').textContent; return /Example Domain/.test(t)&&/example\\.org/.test(t)})()`);
 const orgIndex = await js(`(()=>{const row=[...document.querySelectorAll('[data-btabs-list] [data-tab-index]')].find(r=>/example\\.org/.test(r.textContent)); return row ? row.dataset.tabIndex : null})()`);
 assert.ok(orgIndex !== null && orgIndex !== undefined, 'the example.org row is listed');
 const rowsBefore = await js(`document.querySelectorAll('[data-btabs-list] [data-tab-index]').length`);
 await js(`document.querySelector('[data-btab-switch="${orgIndex}"]')?.click(), void 0`);
 assert.ok(await until(async () => js(`document.querySelector('[data-tab-index="${orgIndex}"] .mcp-badge')?.textContent==='Active'`)), 'switching made the example.org tab active');
 report.checks.push('Switching a tab brings it to front (marked Active)');
 await js(`document.querySelector('[data-btab-close="${orgIndex}"]')?.click(), void 0`);
 const closedOne = await until(async () => js(`document.querySelectorAll('[data-btabs-list] [data-tab-index]').length===${rowsBefore-1}`));
 if (!closedOne) { const raw = await callTool('mcp__browser_use__browser_tabs', { action: 'list' }); console.log('CLOSE-PANEL>>>', (await js(`document.querySelector('[data-btabs-list]')?.textContent`)).slice(0, 300), '\nCLOSE-RAW>>>', String(raw.text || raw.error || '').slice(0, 300)); }
 assert.ok(closedOne, 'closing removed the tab');
 report.checks.push('Closing a tab removes it from the list');

 await manager.update('curated-playwright-mcp', { enabled: false });
 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
 const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
 if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
 finish(error);
});