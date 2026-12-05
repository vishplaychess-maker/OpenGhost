'use strict';

// The MCP page as the app draws it: the built-in tools with a switch each, a local server added through the main
// process and shown at once, a tool turned off disappearing from the agent's own list, an approved call answered, the
// approval rules holding in every mode, and no renderer error along the way. The server is the same fixture the unit
// test uses, so the whole path from the settings page to another program and back is exercised.

const { app, shell, BrowserWindow } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-mcp-ui-');
for (const d of ['profile', 'session', 'workspace', 'mcp-root']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost MCP check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
process.env.OPENGHOST_MCP_ROOT = path.join(out, 'mcp-root');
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
setTimeout(() => finish(Error('MCP UI timeout')), 180000);
app.on('browser-window-created', (_event, window) => window.webContents.on('console-message', event => { if (event.level === 'error') report.errors.push(event.message); }));

require(path.join(root, 'desktop/main.js'));

const COMMAND = 'node ' + JSON.stringify(path.join(root, 'tests', 'mcp-echo-server.cjs'));

app.whenReady().then(async () => {
 let win = null;
 for (let step = 0; step < 400; step++) {
  const windows = BrowserWindow.getAllWindows().filter(item => !item.isDestroyed() && item.webContents.getURL().includes('index.html') && !item.webContents.isLoading());
  // The quick chat is the same page in another window; this check is about the main one.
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

 // The page itself, opened as a person opens it.
 await js(`settings.open(); settings.page('mcp', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await wait(`!!document.querySelector('#settings-mcp .mcp-item')`);
 await check('Settings has an MCP page with a tab of its own', `(() => {
  const tab = document.querySelector('.settings-tab[data-page="mcp"]');
  const title = document.querySelector('.settings-page-title');
  return !!tab && /MCP/.test(tab.textContent) && document.querySelector('#settings-mcp')?.hidden === false && /MCP/.test(title.textContent);
 })()`);
 await check('The built-in server shows its five tools, each with a switch', `(() => {
  const panel = document.querySelector('#settings-mcp');
  const builtin = panel.querySelector('.mcp-item[data-builtin="true"]');
  const tools = [...panel.querySelectorAll('[data-builtin="true"] .mcp-tool')];
  return !!builtin && tools.length === 5 && tools.every(tool => tool.querySelector('.memory-switch[role="switch"]'))
   && /Built-in tools/.test(panel.textContent) && /read-only SQLite/.test(panel.textContent);
 })()`);
 await check('The page says where the built-in tools may work', `(() => {
  const line = document.querySelector('#settings-mcp .mcp-root');
  return !!line && line.textContent.includes(${JSON.stringify(path.join(out, 'mcp-root'))});
 })()`);
 await check('The add form asks for a name, a connection and a command or an address', `(() => {
  const form = document.querySelector('#settings-mcp [data-add]');
  return !!form?.querySelector('input[name="name"]') && !!form.querySelector('select[name="transport"]')
   && !!form.querySelector('input[name="command"]') && !!form.querySelector('input[name="url"]');
 })()`);

 // A local program added through the main process, then shown by the page at once.
 const added = JSON.parse(await js(`window.openghost.mcp.add({ name: 'Ui Echo', transport: 'stdio', command: ${JSON.stringify(COMMAND)} }).then(answer => JSON.stringify(answer))`));
 assert.equal(added.ok, true, added.error);
 assert.equal(added.status, 'connected', added.error);
 await wait(`[...document.querySelectorAll('#settings-mcp .mcp-item h4')].some(head => head.textContent === 'Ui Echo')`);
 await check('A local server appears with its tools and its state', `(() => {
  const item = [...document.querySelectorAll('#settings-mcp .mcp-item')].find(card => card.querySelector('h4')?.textContent === 'Ui Echo');
  const tools = [...item.querySelectorAll('.mcp-tool-name')].map(name => name.textContent);
  return !!item && item.querySelector('.mcp-dot.is-connected') && item.querySelector('.mcp-badge')?.textContent === 'Connected'
   && tools.includes('echo') && tools.includes('add');
 })()`);
 await check('The settings page is told whenever a server changes', `!!window.openghost.mcp.onChange`);

 // The same call through the bridge the agent uses, with the one-use ticket.
 await check('An approved call reaches the other program', `(async () => {
  const grant = await window.openghost.mcp.authorize('mcp__ui_echo__echo', { text: 'ui' });
  const answer = await window.openghost.mcp.call('ui-1', 'mcp__ui_echo__echo', { text: 'ui' }, grant.ticket);
  return answer.text === 'Echo: ui';
 })()`);
 await check('Without a ticket the same call never runs', `(async () => {
  const answer = await window.openghost.mcp.call('ui-2', 'mcp__ui_echo__echo', { text: 'ui' }, '');
  return /not approved/.test(answer.error || '');
 })()`);

 // The agent loop's own view: the tools offered, the card always asked, the ticket always needed.
 await check('The agent is offered the server’s tools', `AgentTools.schemas.some(tool => tool.function.name === 'mcp__ui_echo__echo')
  && AgentTools.schemas.some(tool => tool.function.name === 'mcp__builtin__fs_read')`);
 await check('An MCP tool asks on a card in Full access too', `AgentTools.needsApproval('mcp__ui_echo__echo', { text: 'x' }, { mode: 'full', cwd: 'D:\\\\experiment' }) === true`);
 await check('An MCP tool always takes the one-use ticket', `AgentTools.needsTicket('mcp__ui_echo__echo') === true`);
 await check('The card says which server and tool, and what it does', `(() => {
  const card = AgentTools.describe('mcp__ui_echo__echo', { text: 'x' }, 'D:\\\\experiment');
  return card.effect === 'run' && /Ui Echo/.test(card.quote) && /echo/i.test(card.quote) && !!card.code;
 })()`);
 await check('The agent’s own path runs an approved MCP call', `(async () => {
  const grant = await AgentTools.authorize('mcp__ui_echo__echo', { text: 'loop' });
  return await AgentTools.run('mcp__ui_echo__echo', { text: 'loop' }, { id: 'ui-loop', ticket: grant.ticket }) === 'Echo: loop';
 })()`);

 // A tool turned off leaves the list the model is shown, at once.
 const serverId = await js(`window.openghost.mcp.list().then(view => view.servers.find(server => server.name === 'Ui Echo').id)`);
 await js(`window.openghost.mcp.update(${JSON.stringify(serverId)}, { tools: { echo: false } })`);
 await wait(`!AgentTools.schemas.some(tool => tool.function.name === 'mcp__ui_echo__echo')`);
 await check('A tool turned off is no longer offered to the agent', `!AgentTools.schemas.some(tool => tool.function.name === 'mcp__ui_echo__echo')
  && AgentTools.schemas.some(tool => tool.function.name === 'mcp__ui_echo__add')`);
 await check('A tool turned off cannot be approved either', `(async () => (await window.openghost.mcp.authorize('mcp__ui_echo__echo', {})).error)()
  .then(error => /Unknown MCP tool/.test(error))`);

 // Let the server go before the window does, so no child program outlives the check.
 await js(`window.openghost.mcp.remove(${JSON.stringify(serverId)})`);
 await wait(`!document.querySelector('#settings-mcp .mcp-item h4') || [...document.querySelectorAll('#settings-mcp .mcp-item h4')].every(head => head.textContent !== 'Ui Echo')`);
 await check('A removed server leaves the page at once', `[...document.querySelectorAll('#settings-mcp .mcp-item h4')].every(head => head.textContent !== 'Ui Echo')`);

 await pause(300);
 assert.deepEqual(report.errors, [], 'the renderer reported no errors');
 report.checks.push('The renderer reported no errors');
 finish();
}).catch(finish);