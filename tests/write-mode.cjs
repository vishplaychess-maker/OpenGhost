'use strict';
// Write Mode for Extension Mode: memory-only, per-domain, per-session. The gate is checked at dispatch before any
// ticket; broker-shaped domains, the broker list and TradingView can never be allowlisted; turning Extension Mode
// off (or restarting the app) drops write mode and its domains. No real browser is connected here.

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
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openghost-write-mode-'));
 const config = path.join(dir, 'servers.json');
 const root = path.join(dir, 'root');
 fs.mkdirSync(root, { recursive: true });
 const manager = Client.createManager({ configPath: config, root, onUpdate: () => {} });
 const state = () => manager.list().write;

 await check('write mode starts off, in memory, with no domains', () => {
  assert.deepEqual(state(), { enabled: false, extension: false, domains: [], resetsOnRestart: true });
  assert.equal(fs.existsSync(config), false, 'nothing is written before a change');
 });

 await check('write mode cannot be turned on without Extension Mode', async () => {
  const answer = await manager.write({ enabled: true });
  assert.match(answer.error || '', /Extension Mode/i);
  assert.equal(state().enabled, false);
 });

 await check('Extension Mode on, then write mode on, keeps this session only', async () => {
  await manager.update('curated-playwright-mcp', { extension: true, enabled: true });
  const answer = await manager.write({ enabled: true });
  assert.ok(!answer.error, answer.error);
  assert.equal(state().enabled, true);
  assert.equal(state().extension, true);
  const saved = fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : '';
  assert.ok(!/writeMode|writeDomains|writeAllowlist/.test(saved), 'no write state is persisted: ' + saved);
 });

 await check('broker domains and broker-shaped hosts cannot be allowlisted', async () => {
  for (const domain of ['xm.com', 'https://www.plus500.com/trade', 'trading.example.com', 'broker.foo.net', 'forex.org']) {
   const answer = await manager.write({ add: domain });
   assert.match(answer.error || '', /Broker domains cannot be added to write allowlist/, domain);
  }
  assert.deepEqual(state().domains, []);
 });

 await check('TradingView can never be allowlisted', async () => {
  const answer = await manager.write({ add: 'tradingview.com' });
  assert.match(answer.error || '', /TradingView/i);
  assert.deepEqual(state().domains, []);
 });

 await check('a normal domain is normalized and added once', async () => {
  const answer = await manager.write({ add: 'https://WWW.GitHub.com/some/page' });
  assert.ok(!answer.error, answer.error);
  assert.deepEqual(answer.domains, ['github.com']);
  await manager.write({ add: 'github.com' });
  await manager.write({ add: 'www.github.com' });
  assert.deepEqual(state().domains, ['github.com']);
 });

 await check('the write gate: allowlisted hosts pass, others and brokers are refused', () => {
  const on = { extension: true, enabled: true, domains: ['github.com'] };
  for (const host of ['github.com', 'www.github.com', 'gist.github.com']) assert.equal(Client.writeRefusalFor('mcp__browser_use__browser_click', host, on), '', host);
  assert.match(Client.writeRefusalFor('mcp__browser_use__browser_click', 'example.com', on), /not in write allowlist/);
  assert.match(Client.writeRefusalFor('mcp__browser_use__browser_click', '', on), /not in write allowlist/);
  assert.match(Client.writeRefusalFor('mcp__browser_use__browser_type', 'www.xm.com', on), /Broker domain/);
  assert.match(Client.writeRefusalFor('mcp__browser_use__browser_click', 'tradingview.com', on), /TradingView/);
  assert.equal(Client.writeRefusalFor('mcp__browser_use__browser_snapshot', 'example.com', on), '', 'reads stay open');
  assert.match(Client.writeRefusalFor('mcp__browser_use__browser_click', 'github.com', { ...on, enabled: false }), /READ-ONLY/);
  assert.match(Client.writeRefusalFor('mcp__browser_use__browser_evaluate', 'github.com', on), /READ-ONLY/, 'evaluate stays blocked even in write mode');
  assert.equal(Client.writeRefusalFor('mcp__browser_use__browser_click', 'github.com', { ...on, extension: false }), '', 'no Extension Mode, no extension gate');
  assert.equal(Client.writeRefusalFor('mcp__builtin__read_file', 'github.com', on), '');
 });

 await check('dispatch: writes fall through to the ticket gate only for allowlisted hosts', async () => {
  const den = await manager.call('w1', 'mcp__browser_use__browser_click', { target: '@e1' }, '', 1);
  assert.match(den.error || '', /not in write allowlist/);
  const evaluate = await manager.call('w2', 'mcp__browser_use__browser_evaluate', { function: '1' }, '', 1);
  assert.match(evaluate.error || '', /READ-ONLY/);
  const nav = await manager.call('w3', 'mcp__browser_use__browser_navigate', { url: 'https://github.com' }, '', 1);
  assert.ok(!/READ-ONLY|write allowlist/.test(nav.error || ''), nav.error);
  assert.match(nav.error || '', /not approved|unknown/i);
  const grant = manager.authorize('mcp__browser_use__browser_type', { target: '@e1', text: 'hi' }, 1);
  assert.match(grant.error || '', /not in write allowlist/);
 });

 await check('removing a domain closes the gate again', async () => {
  await manager.write({ remove: 'github.com' });
  assert.deepEqual(state().domains, []);
  assert.match(Client.writeRefusalFor('mcp__browser_use__browser_click', 'github.com', { extension: true, enabled: true, domains: [] }), /not in write allowlist/);
 });

 await check('turning Extension Mode off turns write mode off and empties the list', async () => {
  await manager.write({ add: 'github.com' });
  await manager.update('curated-playwright-mcp', { extension: false });
  assert.deepEqual(state(), { enabled: false, extension: false, domains: [], resetsOnRestart: true });
 });

 await check('a fresh manager (a restart) starts read-only with no domains', () => {
  const again = Client.createManager({ configPath: config, root, onUpdate: () => {} });
  assert.deepEqual(again.list().write, { enabled: false, extension: false, domains: [], resetsOnRestart: true });
 });

 console.log(results.join('\n'));
 const bad = results.filter(line => line.startsWith('FAIL')).length;
 console.log(`\n${results.length - bad}/${results.length} checks passed`);
 process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });