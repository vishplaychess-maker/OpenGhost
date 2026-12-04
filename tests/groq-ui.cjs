'use strict';
// Groq as the desktop uses it: its own key row in Settings with the gsk- shape and the console link, a key refused and
// then taken, the free tier's models arriving from the engine over IPC with the speech and safety rows left out, the
// picker's pill with a FREE badge on every row, and the free-only look. The list door and the chat door are answered
// by a loopback server, so the whole path from the settings field through the main process is exercised without a key,
// a model or the network of the application's own.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-groq-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost Groq check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;
const report = { out, checks: [], errors: [], lookups: [] };
let win, ended = false, js = () => Promise.resolve('');
const pause = ms => new Promise(r => setTimeout(r, ms));
function finish(error) {
	if (ended) return; ended = true;
	if (error) report.error = String(error.stack || error);
	fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
	console.log(JSON.stringify({ checks: report.checks.length, error: report.error || null, rendererErrors: report.errors.slice(0, 5) }, null, 1));
	server.closeAllConnections(); server.close();
	app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(Error('Groq UI timeout')), 180000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

// The list Groq answers with: the chats of the free tier, a speech model, a safety classifier and a row that has been
// switched off, which are not chats at all.
const MODEL = (id, owned_by, context = 131072, output = 8192) => ({ id, object: 'model', created: 1693721698, owned_by, active: true, context_window: context, max_completion_tokens: output });
const INSTANT = 'llama-3.1-8b-instant';
const SITE = [
	MODEL(INSTANT, 'Meta'),
	MODEL('llama-3.3-70b-versatile', 'Meta', 131072, 32768),
	MODEL('meta-llama/llama-4-scout-17b-16e-instruct', 'Meta', 131072, 8192),
	MODEL('openai/gpt-oss-120b', 'OpenAI', 131072, 65536),
	MODEL('openai/gpt-oss-20b', 'OpenAI', 131072, 65536),
	MODEL('llama-3.2-11b-vision-preview', 'Meta'),
	MODEL('whisper-large-v3-turbo', 'Groq'),
	MODEL('llama-guard-4-12b', 'Meta'),
	MODEL('old-model', 'Groq', 131072, 8192),
];
SITE.find(model => model.id === 'old-model').active = false;

const server = http.createServer(async (request, response) => {
	const chunks = []; for await (const chunk of request) chunks.push(chunk);
	const body = Buffer.concat(chunks).toString('utf8');
	report.lookups.push(`${request.method} ${request.url}`);
	const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
	if (request.url === '/openai/v1/models') {
		if (request.headers.authorization !== 'Bearer ui-fixture-secret') return json(401, { error: { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key' } });
		return json(200, { object: 'list', data: SITE });
	}
	if (request.url === '/openai/v1/chat/completions') {
		if (request.headers.authorization !== 'Bearer ui-fixture-secret') return json(401, { error: { message: 'Invalid API Key' } });
		const asked = JSON.parse(body || '{}');
		if (asked.model === '__openghost_key_probe__') return json(404, { error: { message: 'Model not found' } });
		response.writeHead(200, { 'Content-Type': 'text/event-stream' });
		response.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
		return;
	}
	json(404, { error: { message: 'Wrong endpoint' } });
});
const listening = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

// The shipped engine, pointed at the loopback routes: llm.js calls these functions on the same module object.
const Groq = require(path.join(root, 'desktop/groq'));
const nativeModels = Groq.models;
Groq.models = async (request, options) => {
	await listening;
	const base = `http://127.0.0.1:${server.address().port}`;
	return nativeModels(request, { ...options, apiUrl: `${base}/openai/v1` });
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
	await check('Settings has the Groq provider and a password key field', `(()=>{const s=document.querySelector('.provider[data-provider="groq"]');
		return s?.querySelector('.provider-title')?.textContent==='Groq'&&s.querySelector('input[data-provider="groq"]')?.type==='password'})()`);
	await check('Settings links to the key console', `(()=>{const a=document.querySelector('.provider[data-provider="groq"] a');
		return a?.href==='https://console.groq.com/keys'&&a.textContent==='console.groq.com'})()`);
	await check('Settings says the free tier covers every model, at 1,000 requests a day and 30 a minute',
		`(()=>{const s=document.querySelector('.provider[data-provider="groq"]');
		return /free tier covering every model/i.test(s.textContent)&&/1,000 requests a day and 30 a minute/i.test(s.textContent)
		&&/429 handled by switch-fast/i.test(s.textContent)})()`);
	await check('Settings shows the gsk- key shape and offers a model ID written by hand',
		`(()=>{const i=document.querySelector('#settings-key-groq'),m=document.querySelector('#settings-groq-models');
		return i?.placeholder==='gsk-…'&&m?.placeholder==='llama-3.3-70b-versatile'})()`);
	await check('Groq sits in the providers grid as its own service', `(()=>{const c=[...document.querySelectorAll('.provider-cell')]
		.find(c=>c.dataset.open==='groq');return !!c&&/Groq/.test(c.textContent)&&/Free tier/.test(c.textContent)})()`);

	// The Groq page opens in the settings' place, so the field can take what a person types.
	await js(`settings.service('groq'), void 0`);
	await wait(`document.querySelector('.provider[data-provider="groq"]').hidden===false`);

	// A key the door turns down is said as that, in the settings line.
	await js(`(()=>{const i=document.querySelector('#settings-key-groq');i.focus();i.value='';void 0})()`);
	win.webContents.insertText('gsk-bogus-key');
	await wait(`document.querySelector('.provider[data-provider="groq"] .settings-status')?.dataset.tone==='error'`, 15000);
	await check('A refused key is shown as an error and leaves no catalogue', `(()=>{const s=document.querySelector('.provider[data-provider="groq"] .settings-status');
		return s.dataset.tone==='error'&&/Groq/.test(s.textContent)&&!(settings.catalog.groq||[]).length})()`);

	// The real field, typed into as a person does: saved by the desktop key store, weighed, and the catalogue loaded.
	await js(`(()=>{const i=document.querySelector('#settings-key-groq');i.focus();i.select();void 0})()`);
	win.webContents.insertText('ui-fixture-secret');
	await wait(`settings.accepted.has('groq')&&(settings.catalog.groq||[]).length>0`, 20000);
	await pause(300);
	const listed = await js(`({ free: settings.catalog.groq.filter(m=>m.free===true).map(m=>m.api), all: settings.catalog.groq.length,
		notChat: settings.catalog.groq.filter(m=>/whisper|guard|old-model/.test(m.api)).map(m=>m.api),
		inactive: settings.catalog.groq.filter(m=>m.api==='old-model').length })`);
	assert.deepEqual(listed.free, [INSTANT, 'llama-3.3-70b-versatile', 'meta-llama/llama-4-scout-17b-16e-instruct', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.2-11b-vision-preview'],
		'the free tier\'s chats, each one marked free');
	assert.equal(listed.all, 6, 'six chat models');
	assert.deepEqual(listed.notChat, [], 'no speech model, safety classifier or switched-off row reaches the picker');
	assert.equal(listed.inactive, 0, 'a row Groq has switched off is not offered');
	report.checks.push('The settings field loads the free tier\'s models, with no speech, safety or dead row among them');

	const saved = await js(`window.openghost.keys.read().groq || ''`);
	assert.equal(saved, 'ui-fixture-secret', 'the provider key uses the desktop key store');
	const keyFile = path.join(out, 'profile', 'store', 'auth', 'keys.bin');
	assert.ok(fs.existsSync(keyFile), 'the encrypted key file exists');
	assert.ok(!fs.readFileSync(keyFile).includes(Buffer.from('ui-fixture-secret')), 'the key is not stored as plaintext');
	report.checks.push('A Groq key is kept by the encrypted desktop key store');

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
	await check('The picker offers a Groq pill', `[...document.querySelectorAll('.model-tab')].some(t=>t.dataset.provider==='groq'&&t.textContent==='Groq')`);
	await js(`[...document.querySelectorAll('.model-tab')].find(t=>t.dataset.provider==='groq').click(), void 0`);
	await wait(`!!document.querySelector('.model-row[data-provider="groq"]')`);
	await check('Every Groq row stands under Free with a FREE badge', `(()=>{const rows=[...document.querySelectorAll('.model-row[data-provider="groq"]')];
		return rows.length===6&&rows.every(r=>r.querySelector('.model-free')?.textContent==='FREE')
		&&document.querySelectorAll('.model-cost[data-provider="groq"][data-cost="free"]').length===1
		&&document.querySelectorAll('.model-cost[data-provider="groq"][data-cost="other"]').length===0})()`);
	await check('No speech model, safety classifier or dead row is offered in the picker',
		`![...document.querySelectorAll('.model-row[data-model]')].some(r=>/whisper|guard|old-model/.test(r.dataset.model))`);
	await check('A free Groq row is configured as a plain chat with the none-only effort', `(()=>{const c=settings.configFor(${JSON.stringify(`groq:${INSTANT}`)});
		return c.ready===true&&c.provider==='groq'&&c.tools===true&&c.vision===false&&JSON.stringify(c.efforts)==='["none"]'&&c.effort==='none'})()`);
	await check('The Llama 4 Scout is marked as seeing pictures', `settings.configFor('groq:meta-llama/llama-4-scout-17b-16e-instruct').vision===true`);

	await js(`modelStage.setFree(true), void 0`);
	await wait(`document.querySelectorAll('.model-row[data-provider="groq"]').length===6&&document.querySelectorAll('.model-row[data-provider="local"]').length===0`);
	await check('The free-only look keeps every Groq row and drops the paid one',
		`document.querySelectorAll('.model-row[data-provider="groq"]').length===6&&document.querySelectorAll('.model-row[data-provider="local"]').length===0`);
	await js(`modelStage.setFree(false), void 0`);

	await js(`[...document.querySelectorAll('.model-row[data-model]')].find(r=>r.dataset.model===${JSON.stringify(`groq:${INSTANT}`)}).click(), void 0`);
	await wait(`modelStage.state==='closed'`);
	await check('Choosing a free Groq model sets it on the chat and names it in the composer', `chat.modelOf(chat.active)===${JSON.stringify(`groq:${INSTANT}`)}
		&& settings.model===${JSON.stringify(`groq:${INSTANT}`)}&&/llama-3.1-8b-instant/.test(document.querySelector('.composer-model')?.getAttribute('label')||'')`);

	finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(async error => {
	const stacks = await js(`(window.__stacks||[]).slice(0,3)`).catch(() => []);
	if (stacks.length) console.log('STACKS:\n' + stacks.join('\n---\n'));
	finish(error);
});
