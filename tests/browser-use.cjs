'use strict';
// Browser Use (the curated Playwright MCP server): its row is pinned, off, sandbox-isolated and not removable;
// JS-eval tools start off; the broker blocklist refuses by host before a ticket is even looked at, while an
// allowed address still needs its one-use approval ticket to do anything. No browser is launched here - the
// live navigate/snapshot/click path is verified separately against the real server.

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
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openghost-browser-use-'));
 const config = path.join(dir, 'servers.json');
 const manager = Client.createManager({ configPath: config, root: dir, onUpdate: () => {} });

 await check('the curated row is there: Browser Use, stdio, off by default, pinned', () => {
  const row = manager.list().servers.find(server => server.id === 'curated-playwright-mcp');
  assert.ok(row, 'no curated-playwright-mcp row');
  assert.equal(row.name, 'Browser Use');
  assert.equal(row.transport, 'stdio');
  assert.equal(row.enabled, false, 'must start off');
  assert.equal(row.curated, true);
  assert.ok(row.command.includes('@playwright/mcp@'), row.command);
  assert.ok(row.command.includes('--isolated'), 'sandbox profile must be in-memory: ' + row.command);
  assert.ok(row.command.includes('--blocked-origins'), 'server-side blocklist flag: ' + row.command);
  assert.ok(row.command.includes('xm.com'), 'xm.com must be in the server-side blocklist: ' + row.command);
  assert.equal(row.toolCallTimeoutMs, 120000);
 });

 await check('the pinned browser download is not the user profile: no extension/CDP path is wired', () => {
  const row = manager.list().servers.find(server => server.id === 'curated-playwright-mcp');
  assert.ok(!row.command.includes('--extension'), row.command);
  assert.ok(!row.command.includes('--cdp-endpoint'), row.command);
  assert.ok(!row.command.includes('--profile'), row.command);
 });

 await check('it cannot be removed, only turned off', async () => {
  const removed = await manager.remove('curated-playwright-mcp');
  assert.match(removed.error || '', /turn it off, but not remove/i);
 });

 await check('JS-eval tools start off; the browsing tools start on', () => {
  const def = Client.CURATED.find(row => row.id === 'curated-playwright-mcp');
  assert.ok(def, 'CURATED export');
  const off = def.defaultToolsOff || [];
  assert.ok(off.includes('browser_evaluate'), 'browser_evaluate must default off');
  assert.ok(off.includes('browser_run_code'), 'browser_run_code must default off');
  assert.ok(off.includes('browser_run_code_unsafe'), 'browser_run_code_unsafe (its name in 0.0.87) must default off');
  const kept = ['browser_navigate', 'browser_click', 'browser_type', 'browser_snapshot', 'browser_tabs', 'browser_wait'];
  for (const tool of kept) assert.ok(!off.includes(tool), tool + ' must stay available by default');
 });

 await check('the child environment carries no keys, tokens or proxies', () => {
  const def = Client.CURATED.find(row => row.id === 'curated-playwright-mcp');
  for (const key of Object.keys(def.env || {})) assert.ok(!/key|token|secret|proxy|password/i.test(key), key);
 });

 await check('broker hosts are named, xm first', () => {
  assert.ok(Array.isArray(Client.BROKER_HOSTS) && Client.BROKER_HOSTS.includes('xm.com'));
  assert.ok(Client.BROKER_HOSTS.length >= 5, 'a blocklist of brokers, not one domain');
 });

 await check('host matching is by domain: subdomains blocked, lookalikes not', () => {
  assert.equal(Client.blockedHostOf('https://www.xm.com/trade'), 'www.xm.com');
  assert.equal(Client.isBlockedHost('login.xm.com'), true);
  assert.equal(Client.isBlockedHost('xm.com'), true);
  assert.equal(Client.isBlockedHost('XM.COM'), true);
  assert.equal(Client.isBlockedHost('notxm.com'), false);
  assert.equal(Client.isBlockedHost('xm.com.evil.example'), false);
  assert.equal(Client.isBlockedHost('example.com'), false);
 });

 await check('a navigate at a broker is refused by its URL, before any ticket', async () => {
  const answer = await manager.call('t1', 'mcp__browser_use__browser_navigate', { url: 'https://www.xm.com/trading' }, '', 1);
  assert.match(answer.error || '', /broker|blocked/i);
  assert.ok(!/not approved/i.test(answer.error || ''), 'the block speaks before the ticket: ' + answer.error);
 });

 await check('a click/type with no broker URL still needs its ticket', async () => {
  const answer = await manager.call('t2', 'mcp__browser_use__browser_click', { target: '@e3' }, '', 1);
  assert.match(answer.error || '', /not approved|unknown/i);
 });

 await check('an allowed navigation with no ticket is refused as unapproved, not blocked', async () => {
  const answer = await manager.call('t3', 'mcp__browser_use__browser_navigate', { url: 'https://example.com' }, '', 1);
  assert.ok(!/broker|blocked/i.test(answer.error || ''), answer.error);
  assert.match(answer.error || '', /not approved|unknown/i);
 });

 await check('the status line knows about npx and a browser', () => {
  const row = manager.list().servers.find(server => server.id === 'curated-playwright-mcp');
  assert.ok(row.curatedStatus, 'curatedStatus missing');
  assert.equal(typeof row.curatedStatus.npx, 'boolean');
  assert.ok(row.curatedStatus.chrome || row.curatedStatus.edge, 'a Chrome or Edge is present on this machine');
  assert.ok(String(row.curatedStatus.hint || '').length > 10);
 });

 console.log(results.join('\n'));
 const bad = results.filter(line => line.startsWith('FAIL')).length;
 console.log(`\n${results.length - bad}/${results.length} checks passed`);
 process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });