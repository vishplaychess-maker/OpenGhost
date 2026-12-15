'use strict';
// Extension Mode for Browser Use: off by default with the sandbox command; turning it on persists and swaps the
// pinned server to --extension (never --isolated, still broker-blocked); and while it is on, every mutating
// tool is refused read-only at dispatch - before any ticket - while reads pass the gate as before. No real
// browser is connected here; the extension connection itself is the user's Chrome to make.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Client = require('../desktop/mcp-client.js');

const results = [];
let failed = false;
async function check(name, fn) {
 try { await fn(); results.push(`ok   ${name}`); }
 catch (error) { failed = true; results.push(`FAIL ${name}: ${error.message}`); }
}

async function main() {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openghost-ext-mode-'));
 const config = path.join(dir, 'servers.json');
 const root = path.join(dir, 'root');
 fs.mkdirSync(root, { recursive: true });
 const manager = Client.createManager({ configPath: config, root, onUpdate: () => {} });
 const row = () => manager.list().servers.find(server => server.id === 'curated-playwright-mcp');

 await check('extension mode is off by default and the sandbox command stands', () => {
  assert.equal(row().extension, false);
  assert.ok(row().command.includes('--isolated'), row().command);
  assert.ok(!row().command.includes('--extension'), row().command);
 });

 await check('the read-only refusal names only reads as allowed', () => {
  for (const tool of ['browser_click', 'browser_type', 'browser_fill_form', 'browser_press_key', 'browser_drag', 'browser_select_option', 'browser_hover', 'browser_file_upload', 'browser_drop', 'browser_handle_dialog', 'browser_evaluate', 'browser_run_code_unsafe', 'browser_close', 'browser_resize'])
   assert.match(Client.extensionRefusalFor(`mcp__browser_use__${tool}`, true), /READ-ONLY/, tool);
  for (const tool of ['browser_navigate', 'browser_snapshot', 'browser_take_screenshot', 'browser_tabs', 'browser_wait_for'])
   assert.equal(Client.extensionRefusalFor(`mcp__browser_use__${tool}`, true), '', tool);
  assert.equal(Client.extensionRefusalFor('mcp__browser_use__browser_click', false), '');
  assert.equal(Client.extensionRefusalFor('mcp__builtin__read_file', true), '');
 });

 await check('turning extension mode on persists and swaps the command to --extension', async () => {
  const answer = await manager.update('curated-playwright-mcp', { extension: true });
  assert.ok(!answer.error, answer.error);
  assert.equal(row().extension, true);
  assert.ok(row().command.includes('--extension'), row().command);
  assert.ok(!row().command.includes('--isolated'), row().command);
  assert.ok(row().command.includes('--blocked-origins'), 'broker origins stay blocked: ' + row().command);
  const saved = JSON.parse(fs.readFileSync(config, 'utf8'));
  assert.equal(saved.curated['curated-playwright-mcp'].extension, true);
 });

 await check('a fresh manager reads the same extension state back', () => {
  const again = Client.createManager({ configPath: config, root, onUpdate: () => {} });
  const fresh = again.list().servers.find(server => server.id === 'curated-playwright-mcp');
  assert.equal(fresh.extension, true);
  assert.ok(fresh.command.includes('--extension'), fresh.command);
 });

 await check('dispatch: clicks are refused read-only before any ticket, reads are not', async () => {
  const click = await manager.call('e1', 'mcp__browser_use__browser_click', { target: '@e1' }, '', 1);
  assert.match(click.error || '', /READ-ONLY/);
  assert.ok(!/not approved/i.test(click.error || ''), click.error);
  const grant = manager.authorize('mcp__browser_use__browser_type', { target: '@e1', text: 'x' }, 1);
  assert.match(grant.error || '', /READ-ONLY/);
  const nav = await manager.call('e2', 'mcp__browser_use__browser_navigate', { url: 'https://example.com' }, '', 1);
  assert.ok(!/READ-ONLY/.test(nav.error || ''), nav.error);
  assert.match(nav.error || '', /not approved|unknown/i);
 });

 await check('dispatch: broker domains stay blocked in extension mode', async () => {
  const nav = await manager.call('e3', 'mcp__browser_use__browser_navigate', { url: 'https://www.xm.com/trading' }, '', 1);
  assert.match(nav.error || '', /broker/i);
 });

 await check('turning it back off restores the sandbox command', async () => {
  await manager.update('curated-playwright-mcp', { extension: false });
  assert.equal(row().extension, false);
  assert.ok(row().command.includes('--isolated'), row().command);
  const click = await manager.call('e4', 'mcp__browser_use__browser_click', { target: '@e1' }, '', 1);
  assert.ok(!/READ-ONLY/.test(click.error || ''), click.error);
 });

 console.log(results.join('\n'));
 const bad = results.filter(line => line.startsWith('FAIL')).length;
 console.log(`\n${results.length - bad}/${results.length} checks passed`);
 process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });