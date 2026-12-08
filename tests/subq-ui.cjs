'use strict';
// SubQ as the desktop uses it: its own key row in Settings with the subq.ai link, a key refused and then taken, the
// public catalogue arriving from the engine over IPC, the picker's pill with a FREE badge on every row while the
// promotion runs, and the free-only look. Both doors are answered by a loopback server, so the whole path from the
// settings field through the main process is exercised without a key, a model or the network of the application's own.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-subq-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost SubQ check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;
const report = { out, checks: [], errors: [], lookups: [], probes: [] };
let win, ended = false, js = () => Promise.resolve('');
const pause = ms => new Promise(r => setTimeout(r, ms));
function finish(error) {
	if (ended) return; ended = true;
	if (error) report.error = String(error.stack || error);
	fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
	console.log(JSON.stringify({ checks: report.checks.length, error: report.error || null, probes: report.probes.length, rendererErrors: report.errors.slice(0, 5) }, null, 1));
	server.closeAllConnections(); server.close();
	app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(Error('SubQ UI timeout')), 180000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

// The list SubQ answers with: two Savant chats, then the Snap family the chat door refuses, an embedding row and a
// row that has been switched off. Only the Savant rows may reach the picker.
const MODEL = (id, name, over = {}) => ({ id, name, object: 'model', created: 0, owned_by: 'subquadratic', ...over });
const SITE = [
	MODEL('subq-savant-1.4', 'SubQ Savant 1.4'),
	MODEL('subq-savant-latest', 'SubQ Savant Latest'),
	MODEL('subq-snap-1.1', 'SubQ Snap 1.1'),
	MODEL('subq-snap-1.2', 'SubQ Snap 1.2'),
	MODEL('subq-snap-latest', 'SubQ Snap Latest'),
	MODEL('subq-embed-1', 'SubQ Embed 1'),
	MODEL('subq-old', 'SubQ Old', { active: false }),
];

const server = http.createServer(async (request, response) => {
	response.on('error', () => {});
	const chunks = []; for await (const chunk of request) chunks.push(chunk);
	const body = Buffer.concat(chunks).toString('utf8');
	report.lookups.push(`${request.method} ${request.url}`);
	const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
	if (request.url === '/v1/models') {
		// Public, exactly as the service answers it: no key is looked at.
		return json(200, { object: 'list', data: SITE });
	}
	if (request.url === '/v1/chat/completions') {
		const asked = JSON.parse(body || '{}');
		if (request.headers.authorization !== 'Bearer ui-fixture-secret') {
			return json(401, { error: { message: 'Invalid or unknown API key', type: 'authentication_error', code: 'invalid_api_key' } });
		}
		if (asked.model === 'subq-savant-1.4' && asked.max_tokens === 1) {
			report.probes.push({ model: asked.model, max_tokens: asked.max_tokens, stream: asked.stream });
			return json(200, { object: 'chat.completion', choices: [] });
		}
		response.writeHead(200, { 'Content-Type': 'text/event-stream' });
		response.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
		return;
	}
	json(404, { error: { message: 'Wrong endpoint' } });
});
const listening = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

// The shipped engine, pointed at the loopback routes: llm.js calls these functions on the same module object.
const SubQ = require(path.join(root, 'desktop/subq'));
const nativeModels = SubQ.models;
SubQ.models = async (request, options) => {
	await listening;
	const base = `http://127.0.0.1:${server.address().port}`;
	return nativeModels(request, { ...options, apiUrl: `${base}/v1` });
};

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
	await wait(`typeof chat!=='undefined'&&!!library.home`);
	await js(`library.ready.then(()=>null)`);
	await wait(`!document.documentElement.classList.contains('is-splash')`);
	await js(`(()=>{const t=document.querySelector('.tour');document.querySelector('.tour-skip')?.click();[...t?.querySelectorAll('button')||[]].find(b=>/skip|salta|ignorer|пропустить/i.test(b.textContent))?.click()})()`);
	await wait(`!document.querySelector('dialog.tour')&&!document.querySelector('.tour')`);

	await js(`settings.open(); settings.page('providers', true); void 0`);
	await wait(`document.querySelector('dialog.settings').open`);
	await pause(600);
	await check('Settings has the SubQ provider and a password key field', `(()=>{const s=document.querySelector('.provider[data-provider="subq"]');
		return s?.querySelector('.provider-title')?.textContent==='SubQ'&&s.querySelector('input[data-provider="subq"]')?.type==='password'})()`);
	await check('Settings links to subq.ai', `(()=>{const a=document.querySelector('.provider[data-provider="subq"] a');
		return a?.href==='https://subq.ai/'&&a.textContent==='subq.ai'})()`);
	await check('Settings says 4M context and the free window', `(()=>{const s=document.querySelector('.provider[data-provider="subq"]');
		return /4M-token context reasoning model/i.test(s.textContent)&&/free until December 13, 2026/i.test(s.textContent)
		&&/\\$0\\.10 per 1M input and \\$0\\.50 per 1M output/i.test(s.textContent)})()`);
	await check('Settings shows the sk- key shape and offers a model ID written by hand',
		`(()=>{const i=document.querySelector('#settings-key-subq'),m=document.querySelector('#settings-subq-models');
		return i?.placeholder==='sk-…'&&m?.placeholder==='subq-savant-1.4'})()`);
	await check('SubQ sits in the providers grid as its own service', `(()=>{const c=[...document.querySelectorAll('.provider-cell')]
		.find(c=>c.dataset.open==='subq');return !!c&&/SubQ/.test(c.textContent)&&/4M context/.test(c.textContent)})()`);

	// The SubQ page opens in the settings' place, so the field can take what a person types.
	await js(`settings.service('subq'), void 0`);
	await wait(`document.querySelector('.provider[data-provider="subq"]').hidden===false`);

	// A key the generation door turns down is said as that, in the settings line - the public list does not weigh it.
	await js(`(()=>{const i=document.querySelector('#settings-key-subq');i.focus();i.value='';void 0})()`);
	win.webContents.insertText('sk-bogus-key');
	await wait(`document.querySelector('.provider[data-provider="subq"] .settings-status')?.dataset.tone==='error'`, 20000);
	await check('A refused key is shown as an error and leaves no catalogue', `(()=>{const s=document.querySelector('.provider[data-provider="subq"] .settings-status');
		return s.dataset.tone==='error'&&/SubQ/.test(s.textContent)&&!(settings.catalog.subq||[]).length})()`);

	// The real field, typed into as a person does: saved by the desktop key store, weighed, and the catalogue loaded.
	await js(`(()=>{const i=document.querySelector('#settings-key-subq');i.focus();i.select();void 0})()`);
	win.webContents.insertText('ui-fixture-secret');
	await wait(`settings.accepted.has('subq')&&(settings.catalog.subq||[]).length>0`, 25000);
	await pause(300);
	const listed = await js(`({ free: settings.catalog.subq.filter(m=>m.free===true).map(m=>m.api), all: settings.catalog.subq.length,
		notChat: settings.catalog.subq.filter(m=>/embed|old|snap/.test(m.api)).map(m=>m.api),
		savant: settings.catalog.subq.find(m=>m.api==='subq-savant-1.4') })`);
	assert.deepEqual(listed.free, ['subq-savant-1.4', 'subq-savant-latest'],
		'every chat marked free while the promotion runs');
	assert.equal(listed.all, 2, 'two chat-capable models');
	assert.deepEqual(listed.notChat, [], 'no embedding row, switched-off row or Snap row reaches the picker');
	assert.equal(listed.savant.context, 4000000, 'Savant carries the 4M window the site states');
	assert.equal(listed.savant.group, 'SubQ', 'the picker files the rows under SubQ');
	assert.equal(listed.savant.name, 'Savant 1.4', 'the repeated company head is cut');
	assert.ok(report.probes.length > 0 && report.probes.every(p => p.model === 'subq-savant-1.4' && p.max_tokens === 1 && p.stream === true),
		'the key was weighed by one token on the generation door');
	report.checks.push('The settings field loads the public catalogue, with no embedding or dead row among it');

	const saved = await js(`window.openghost.keys.read().subq || ''`);
	assert.equal(saved, 'ui-fixture-secret', 'the provider key uses the desktop key store');
	const keyFile = path.join(out, 'profile', 'store', 'auth', 'keys.bin');
	assert.ok(fs.existsSync(keyFile), 'the encrypted key file exists');
	assert.ok(!fs.readFileSync(keyFile).includes(Buffer.from('ui-fixture-secret')), 'the key is not stored as plaintext');
	report.checks.push('A SubQ key is kept by the encrypted desktop key store');

	await js(`settings.dialog.close(); void 0`);

	// A second provider so the picker has its pills; the anchor is a paid row of a loopback address nothing is asked of.
	await js(`(() => {
		const plain = { free: false, vision: false, tools: true, efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
		settings.keys.local = 'http://127.0.0.1:9';
		settings.catalog.local = [{ id: 'local:anchor', provider: 'local', api: 'anchor', name: 'Anchor', context: 131072, output: 4096, ...plain }];
		settings.collect(); settings.onModels?.(); syncAll();
		chat.newChat(); chat.setModel('local:anchor');
	})()`);
	await pause(400);
	await js(`document.querySelector('.composer-model').button.click(), void 0`);
	await wait(`modelStage.state==='open'`);
	await check('The picker offers a SubQ pill', `[...document.querySelectorAll('.model-tab')].some(t=>t.dataset.provider==='subq'&&t.textContent==='SubQ')`);
	await js(`[...document.querySelectorAll('.model-tab')].find(t=>t.dataset.provider==='subq').click(), void 0`);
	await wait(`!!document.querySelector('.model-row[data-provider="subq"]')`);
	await check('Every SubQ row stands under Free with a FREE badge', `(()=>{const rows=[...document.querySelectorAll('.model-row[data-provider="subq"]')];
		return rows.length===2&&rows.every(r=>r.querySelector('.model-free')?.textContent==='FREE')
		&&document.querySelectorAll('.model-cost[data-provider="subq"][data-cost="free"]').length===1
		&&document.querySelectorAll('.model-cost[data-provider="subq"][data-cost="other"]').length===0})()`);
	await check('No embedding row, dead row or unsupported Snap row is offered in the picker',
		`![...document.querySelectorAll('.model-row[data-model]')].some(r=>/embed|old|snap/.test(r.dataset.model))`);
	await check('A SubQ row is configured as a plain chat with the none-only effort and the stated window', `(()=>{const c=settings.configFor('subq:subq-savant-1.4');
		return c.ready===true&&c.provider==='subq'&&c.tools===true&&c.vision===false&&settings.find('subq:subq-savant-1.4').context===4000000
		&&JSON.stringify(c.efforts)==='["none"]'&&c.effort==='none'})()`);

	await js(`modelStage.setFree(true), void 0`);
	await wait(`document.querySelectorAll('.model-row[data-provider="subq"]').length===2&&document.querySelectorAll('.model-row[data-provider="local"]').length===0`);
	await check('The free-only look keeps every SubQ row and drops the paid one',
		`document.querySelectorAll('.model-row[data-provider="subq"]').length===2&&document.querySelectorAll('.model-row[data-provider="local"]').length===0`);
	await js(`modelStage.setFree(false), void 0`);

	await js(`[...document.querySelectorAll('.model-row[data-model]')].find(r=>r.dataset.model==='subq:subq-savant-1.4').click(), void 0`);
	await wait(`modelStage.state==='closed'`);
	await check('Choosing a SubQ model sets it on the chat and names it in the composer', `chat.modelOf(chat.active)==='subq:subq-savant-1.4'
		&&settings.model==='subq:subq-savant-1.4'&&/savant/i.test(document.querySelector('.composer-model')?.getAttribute('label')||'')`);

	finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
	const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
	if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
	finish(error);
});