'use strict';

// What the MCP connector must hold to: a real server over stdio and one over SSE, tools discovered and called through
// the same one-use ticket the mouse and the accessibility tree use, a ticket bound to the exact call, and the built-in
// file and database tools that cannot be walked out of their folder. Run with `node tests/mcp.cjs`.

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

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const clean = folder => { try { fs.rmSync(folder, { recursive: true, force: true }); } catch {} };

// A one-use permission, then the call it was given for.
async function call(manager, name, args, sender = 1) {
 const grant = manager.authorize(name, args, sender);
 assert.ok(grant.ticket, grant.error || `no ticket for ${name}`);
 return manager.call(`call-${Math.random()}`, name, args, grant.ticket, sender);
}

async function main() {
 // --- the words of a command ---------------------------------------------------------------------------------
 await check('a Windows path inside quotes keeps its backslashes', () => {
  assert.deepEqual(Client.commandWords('"C:\\Program Files\\node.exe" "C:\\a b\\x.cjs"'), ['C:\\Program Files\\node.exe', 'C:\\a b\\x.cjs']);
 });
 await check('a quote inside quotes is escaped, and nothing reaches a shell', () => {
  assert.deepEqual(Client.commandWords('"say \\"hi\\"" plain'), ['say "hi"', 'plain']);
 });
 await check('an unclosed quote is refused', () => {
  assert.throws(() => Client.commandWords('"not closed'), /unclosed/);
 });

 // --- the folder the built-in tools live in ------------------------------------------------------------------
 await check('a path outside the root is refused, before anything is read', () => {
  const root = temp('openghost-mcp-path-');
  try {
   assert.throws(() => Client.inside(root, '../outside.txt'), /outside/);
   assert.throws(() => Client.inside(root, 'C:\\Windows\\win.ini'), /outside/);
   assert.equal(Client.inside(root, 'notes/today.txt'), path.join(root, 'notes', 'today.txt'));
  } finally { clean(root); }
 });

 // --- a read-only query --------------------------------------------------------------------------------------
 await check('only one read-only statement is accepted', () => {
  assert.match(Client.readOnlySql('select * from t'), /^select/i);
  assert.match(Client.readOnlySql('-- note\nwith x as (select 1) select * from x'), /^with/i);
  assert.throws(() => Client.readOnlySql('delete from t'), /read-only/);
  assert.throws(() => Client.readOnlySql('select 1; select 2'), /One statement/);
  assert.match(Client.readOnlySql("select 'drop' as word"), /drop/);
  assert.match(Client.readOnlySql("select 'a;b' as text"), /a;b/);
 });

 // --- an answer from a server --------------------------------------------------------------------------------
 await check('text, pictures and errors are shaped for the chat', () => {
  const answer = Client.normalize({ content: [
   { type: 'text', text: 'first' },
   { type: 'image', mimeType: 'image/png', data: 'AAAA' },
   { type: 'text', text: 'second' },
  ] });
  assert.equal(answer.text, 'first\n\nsecond');
  assert.equal(answer.images.length, 1);
  assert.match(answer.images[0].url, /^data:image\/png;base64,/);
  assert.equal(Client.normalize({ content: [{ type: 'text', text: 'no' }], isError: true }).isError, true);
  assert.match(Client.normalize({ content: [] }).text, /nothing/);
 });

 // --- the built-in tools -------------------------------------------------------------------------------------
 const root = temp('openghost-mcp-root-');
 const config = path.join(root, 'servers.json');
 const manager = Client.createManager({ configPath: config, root, onUpdate: () => {} });
 try {
  await manager.start();

  await check('the built-in server is there with five tools', () => {
   const builtin = manager.list().servers.find(server => server.builtin);
   assert.ok(builtin, 'no built-in server');
   assert.equal(builtin.status, 'connected');
   assert.equal(builtin.tools.length, 5);
   assert.ok(manager.schemas.every(tool => /^[A-Za-z0-9_-]{1,64}$/.test(tool.name)));
  });

  await check('a file is written, read and listed under the root', async () => {
   const wrote = await call(manager, 'mcp__builtin__fs_write', { path: 'notes/a.txt', content: 'hello MCP' });
   assert.equal(wrote.error, undefined, wrote.error);
   assert.equal(fs.readFileSync(path.join(root, 'notes', 'a.txt'), 'utf8'), 'hello MCP');
   const read = await call(manager, 'mcp__builtin__fs_read', { path: 'notes/a.txt' });
   assert.match(read.text, /hello MCP/);
   const listed = await call(manager, 'mcp__builtin__fs_list', { path: 'notes' });
   assert.match(listed.text, /a\.txt/);
  });

  await check('a path out of the root is refused by the tool itself', async () => {
   const answer = await call(manager, 'mcp__builtin__fs_read', { path: '../outside.txt' });
   assert.match(answer.error, /outside/);
  });

  await check('a database is read, and a write to it is refused', async () => {
   const { DatabaseSync } = require('node:sqlite');
   const db = new DatabaseSync(path.join(root, 'people.db'));
   db.exec('create table people(name text, age integer)');
   db.exec("insert into people values ('Ada', 36), ('Grace', 85)");
   db.close();
   const rows = await call(manager, 'mcp__builtin__db_query', { path: 'people.db', sql: 'select * from people order by age' });
   assert.match(rows.text, /"name": "Ada"/);
   assert.match(rows.text, /2 rows/);
   const refused = await call(manager, 'mcp__builtin__db_query', { path: 'people.db', sql: 'delete from people' });
   assert.match(refused.error, /read-only/);
  });

  await check('a call without a ticket never runs', async () => {
   const answer = await manager.call('no-ticket', 'mcp__builtin__fs_read', { path: 'notes/a.txt' }, '', 1);
   assert.match(answer.error, /not approved/);
  });

  await check('a ticket is bound to the exact call', async () => {
   const grant = manager.authorize('mcp__builtin__fs_read', { path: 'notes/a.txt' }, 1);
   const changed = await manager.call('changed', 'mcp__builtin__fs_read', { path: 'notes/other.txt' }, grant.ticket, 1);
   assert.match(changed.error, /changed after it was approved/);
   const spent = await manager.call('reuse', 'mcp__builtin__fs_read', { path: 'notes/a.txt' }, grant.ticket, 1);
   assert.match(spent.error, /not approved/);
  });

  await check('a ticket belongs to the window that was asked', async () => {
   const grant = manager.authorize('mcp__builtin__fs_read', { path: 'notes/a.txt' }, 1);
   const elsewhere = await manager.call('elsewhere', 'mcp__builtin__fs_read', { path: 'notes/a.txt' }, grant.ticket, 2);
   assert.match(elsewhere.error, /another window/);
  });

  await check('a built-in tool turned off leaves the model’s list and cannot be called', async () => {
   await manager.builtinUpdate({ fs_write: false });
   assert.ok(!manager.schemas.some(tool => tool.name === 'mcp__builtin__fs_write'));
   const grant = manager.authorize('mcp__builtin__fs_write', { path: 'notes/b.txt', content: 'x' }, 1);
   assert.equal(grant.error, 'Unknown MCP tool mcp__builtin__fs_write');
   await manager.builtinUpdate({ fs_write: true });
   assert.ok(manager.schemas.some(tool => tool.name === 'mcp__builtin__fs_write'));
  });

  // --- a real server over stdio -------------------------------------------------------------------------------
  const serverPath = path.join(__dirname, 'mcp-echo-server.cjs');
  const command = `"${process.execPath}" "${serverPath}"`;

  await check('a local server connects and its tools are offered', async () => {
   const added = await manager.add({ name: 'Echo Test', transport: 'stdio', command });
   assert.equal(added.ok, true, added.error);
   assert.equal(added.status, 'connected', added.error);
   const server = manager.list().servers.find(item => item.id === added.id);
   assert.equal(server.tools.length, 2);
   const names = manager.schemas.map(tool => tool.name);
   assert.ok(names.includes('mcp__echo_test__echo'), names.join(','));
   assert.ok(names.includes('mcp__echo_test__add'));
  });

  await check('a tool of another program runs through its ticket', async () => {
   const answer = await call(manager, 'mcp__echo_test__echo', { text: 'hello' });
   assert.equal(answer.text, 'Echo: hello');
   assert.equal(answer.isError, false);
   const sum = await call(manager, 'mcp__echo_test__add', { a: 2, b: 3 });
   assert.equal(sum.text, '5');
  });

  await check('a server tool turned off goes away with its server still connected', async () => {
   const server = manager.list().servers.find(item => item.name === 'Echo Test');
   await manager.update(server.id, { tools: { echo: false } });
   assert.ok(!manager.schemas.some(tool => tool.name === 'mcp__echo_test__echo'));
   assert.ok(manager.schemas.some(tool => tool.name === 'mcp__echo_test__add'));
   assert.match(manager.authorize('mcp__echo_test__echo', { text: 'x' }, 1).error, /Unknown MCP tool/);
   const answer = await manager.call('off', 'mcp__echo_test__echo', { text: 'x' }, '', 1);
   assert.match(answer.error, /not approved/);
   await manager.update(server.id, { tools: { echo: true } });
  });

  await check('a server is disconnected and let go', async () => {
   const server = manager.list().servers.find(item => item.name === 'Echo Test');
   await manager.update(server.id, { enabled: false });
   assert.ok(!manager.schemas.some(tool => tool.name === 'mcp__echo_test__echo'));
   assert.match(manager.authorize('mcp__echo_test__echo', { text: 'x' }, 1).error, /Unknown MCP tool/);
   const answer = await manager.call('off-server', 'mcp__echo_test__echo', { text: 'x' }, '', 1);
   assert.match(answer.error, /not approved/);
   await manager.update(server.id, { enabled: true });
   const back = await call(manager, 'mcp__echo_test__echo', { text: 'again' });
   assert.equal(back.text, 'Echo: again');
  });

  await check('what was added is kept for the next start', async () => {
   const saved = JSON.parse(fs.readFileSync(config, 'utf8'));
   assert.equal(saved.servers.length, 1);
   assert.equal(saved.servers[0].name, 'Echo Test');
   assert.equal(saved.servers[0].transport, 'stdio');
  });

  await check('a removed server is gone from the file and the list', async () => {
   const server = manager.list().servers.find(item => item.name === 'Echo Test');
   await manager.remove(server.id);
   assert.ok(!manager.list().servers.some(item => item.name === 'Echo Test'));
   const saved = JSON.parse(fs.readFileSync(config, 'utf8'));
   assert.equal(saved.servers.length, 0);
  });

  // Put the server back, so the next start has something to bring up.
  await manager.add({ name: 'Echo Test', transport: 'stdio', command });

  await check('a remote address must be https, or localhost', async () => {
   assert.match((await manager.add({ name: 'Plain', transport: 'http', url: 'http://example.com/mcp' })).error, /https/);
   assert.match((await manager.add({ name: 'Ftp', transport: 'sse', url: 'ftp://example.com' })).error, /not a valid URL|https/);
  });

 } finally {
  await manager.stop();
 }

 // --- what was saved, read by a new start ---------------------------------------------------------------------
 const second = Client.createManager({ configPath: config, root, onUpdate: () => {} });
 try {
  await check('a saved server is connected again at the next start', async () => {
   await second.start();
   const server = second.list().servers.find(item => item.name === 'Echo Test');
   assert.ok(server, 'the saved server is missing');
   assert.equal(server.status, 'connected', server.error);
   const answer = await call(second, 'mcp__echo_test__echo', { text: 'saved' });
   assert.equal(answer.text, 'Echo: saved');
  });
 } finally {
  await second.stop();
 }

 // --- a real server over SSE ---------------------------------------------------------------------------------
 const express = require('express');
 const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
 const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
 const { z } = require('zod');
 const network = temp('openghost-mcp-sse-');
 const sseConfig = path.join(network, 'servers.json');
 const sseRoot = temp('openghost-mcp-sse-root-');
 let http = null;
 let sse = null;
 try {
  await check('a server over SSE connects, lists and answers', async () => {
   const server = new McpServer({ name: 'sse-echo', version: '1.0.0' });
   server.registerTool('echo', { description: 'Echo the text back', inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: 'text', text: `SSE: ${text}` }] }));
   const app = express();
   app.use(express.json());
   let transport = null;
   app.get('/sse', async (request, response) => {
    transport = new SSEServerTransport('/messages', response);
    await server.connect(transport);
   });
   app.post('/messages', async (request, response) => {
    if (!transport) { response.status(400).end(); return; }
    await transport.handlePostMessage(request, response, request.body);
   });
   http = app.listen(0, '127.0.0.1');
   await new Promise(resolve => http.once('listening', resolve));
   const port = http.address().port;
   sse = Client.createManager({ configPath: sseConfig, root: sseRoot, onUpdate: () => {} });
   await sse.start();
   const added = await sse.add({ name: 'Remote Echo', transport: 'sse', url: `http://127.0.0.1:${port}/sse` });
   assert.equal(added.ok, true, added.error);
   assert.equal(added.status, 'connected', added.error);
   const answer = await call(sse, 'mcp__remote_echo__echo', { text: 'hey' });
   assert.equal(answer.text, 'SSE: hey');
  });
 } finally {
  if (sse) await sse.stop();
  if (http) { http.closeAllConnections?.(); await new Promise(resolve => http.close(resolve)); }
  clean(network);
  clean(sseRoot);
  clean(root);
 }

 for (const line of results) console.log(line);
 const bad = results.filter(line => line.startsWith('FAIL'));
 if (bad.length) { console.log(`\n${bad.length} failed`); process.exitCode = 1; }
 else console.log(`\n${results.length} checks passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });