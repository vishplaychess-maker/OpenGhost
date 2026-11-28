'use strict';
// The provider as the desktop uses it: its own key row in Settings, a key refused and then taken, the six free models
// and the discounted premium ones arriving from the engine over IPC, the picker's pill and FREE badges, and the free-only
// look. The engine's two catalogue routes and its key door are answered by a loopback server, so the whole path from the
// settings field through the main process is exercised without a key, a model or the network of the application's own.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-cantrust-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost CanTrust check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;
const report = { out, checks: [], errors: [], lookups: [] };
let win, ended = false;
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
setTimeout(() => finish(Error('CanTrust UI timeout')), 180000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

const FREE = [
 ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1048576, 943718],
 ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', 1048576, 943717],
 ['anthropic/claude-haiku-5.5', 'Claude Haiku 5.5', 1000000, 128000],
 ['openai/gpt-6-luna', 'GPT-6 Luna', 1050000, 128000],
 ['xiaomi/mimo-v2.6-flash', 'MiMo V2.6 Flash', 1048576, 131072],
 ['tencent/hy3', 'Hy3', 262144, 128000],
];
const row = ([id, name, context, output], tier = 'free', kind = 'text') => ({ id, name, description: 'fixture', listed: true, kind, tier,
 discountPercent: tier === 'free' ? 99.9 : 50, maxSubsidyUsd: 0.01, contextLength: context, maxCompletionTokens: output,
 estimate: { per: 'message', credits: tier === 'free' ? 0.00442 : 100, marketCredits: tier === 'free' ? 4.42 : 200 },
 pricing: { inputPerMToken: tier === 'free' ? 0.051 : 4, outputPerMToken: tier === 'free' ? 0.567 : 20 } });
const PAID = ['anthropic/claude-opus-5.5', 'Claude Opus 5.5', 1000000, 128000];
const SITE = [
 ...FREE.map(model => row(model)), row(PAID, 'paid'),
 row(['bytedance-seed/seedream-5-0-flash', 'Seedream 5.0 Flash', 0, 0], 'free', 'image'),
 row(['meta/muse-image', 'Muse Image', 65536, 58982], 'free', 'image'),
];
const RICH = [...FREE, PAID].map(([id, name, context, output], index) => ({ id, name: `Maker: ${name}`, context_length: context,
 architecture: { input_modalities: index === 6 || index === 5 ? ['text'] : ['text', 'image'], output_modalities: ['text'] },
 top_provider: { context_length: context, max_completion_tokens: output },
 pricing: { prompt: '0.000000000051', completion: '0.000000000567' }, supported_parameters: ['max_tokens', 'tools'] }));

const server = http.createServer(async (request, response) => {
 const chunks = []; for await (const chunk of request) chunks.push(chunk);
 const body = Buffer.concat(chunks).toString('utf8');
 report.lookups.push(`${request.method} ${request.url}`);
 const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
 if (request.url === '/api/models') return json(200, { models: SITE });
 if (request.url === '/api/v1/models') return json(200, { data: RICH });
 if (request.url === '/v1/chat/completions') {
  if (request.headers.authorization !== 'Bearer ui-fixture-secret') return json(401, { error: { message: 'Invalid API key format', type: 'invalid_api_key', code: 401 } });
  const asked = JSON.parse(body || '{}');
  if (asked.model === '__openghost_key_probe__') return json(404, { error: { message: 'Unknown model', type: 'invalid_request_error', code: 'model_not_found' } });
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  return;
 }
 json(404, { error: { message: 'Wrong endpoint' } });
});
const listening = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

// The shipped engine, pointed at the loopback routes: llm.js calls these functions on the same module object.
const CanTrust = require(path.join(root, 'desktop/cantrust'));
const nativeModels = CanTrust.models;
CanTrust.models = async (request, options) => {
 await listening;
 const base = `http://127.0.0.1:${server.address().port}`;
 return nativeModels(request, { ...options, apiUrl: `${base}/v1`, catalogueUrl: `${base}/api/models`, pricingUrl: `${base}/api/v1/models` });
};

let getWin = () => null;
const Update = require(path.join(root, 'desktop/update.js')), setup = Update.setup;
Update.setup = host => { getWin = host.window; return setup(host); };
require(path.join(root, 'desktop/main.js'));

app.whenReady().then(async () => {
 for (let n = 0; n < 300; n++) { win = getWin(); if (win && !win.webContents.isLoading()) break; await pause(40); }
 assert.ok(win, 'the application window');
 win.setContentSize(1280, 900); win.webContents.setBackgroundThrottling(false); win.show(); win.focus();
 const js = code => win.webContents.executeJavaScript(code);
 const wait = async (code, ms = 30000) => { const until = Date.now() + ms; while (Date.now() < until) { if (await js(code)) return; await pause(50); } throw Error('Not ready: ' + code.slice(0, 160)); };
 const check = async (name, code) => { assert.ok(await js(code), name); report.checks.push(name); };
 await wait(`typeof chat!=='undefined'&&!!library.home`);
 await js(`library.ready.then(()=>null)`);
 await wait(`!document.documentElement.classList.contains('is-splash')`);
 await js(`(()=>{const t=document.querySelector('.tour');document.querySelector('.tour-skip')?.click();[...t?.querySelectorAll('button')||[]].find(b=>/skip|salta|ignorer|пропустить/i.test(b.textContent))?.click()})()`);
 await wait(`!document.querySelector('.tour')`);

 await js(`settings.open(); settings.page('providers', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await pause(600);
 await check('Settings has the CanTrust provider and a password key field', `(()=>{const s=document.querySelector('.provider[data-provider="cantrust"]');
   return s?.querySelector('.provider-name')?.textContent==='CanTrust'&&s.querySelector('input[data-provider="cantrust"]')?.type==='password'})()`);
 await check('Settings links to the free-key page', `(()=>{const a=document.querySelector('.provider[data-provider="cantrust"] a');
   return a?.href==='https://cantrustai.xyz/'&&a.textContent==='cantrustai.xyz'})()`);
 await check('Settings says the gateway is OpenAI-compatible with free-forever models, and states the credits and the optional on-chain payment',
   `(()=>{const s=document.querySelector('.provider[data-provider="cantrust"]');
   return /free-forever models/i.test(s.textContent)&&/1,000 free credits/i.test(s.textContent)&&/On-chain payment optional/i.test(s.textContent)})()`);
 await check('Settings offers a model ID written by hand, with the live free id as its example', `(()=>{const i=document.querySelector('#settings-cantrust-models');
   return i?.placeholder==='deepseek-v4.1-flash'&&!!document.querySelector('.provider[data-provider="cantrust"] label[for="settings-cantrust-models"]')})()`);

 // A key the door turns down is said as that, in the settings line.
 await js(`(()=>{const i=document.querySelector('#settings-key-cantrust');i.focus();i.value='';void 0})()`);
 win.webContents.insertText('wrong-key');
 await wait(`document.querySelector('.provider[data-provider="cantrust"] .settings-status')?.dataset.tone==='error'`, 15000);
 await check('A refused key is shown as an error and leaves no catalogue', `(()=>{const s=document.querySelector('.provider[data-provider="cantrust"] .settings-status');
   return s.dataset.tone==='error'&&/CanTrust/.test(s.textContent)&&!(settings.catalog.cantrust||[]).length})()`);

 // The real field, typed into as a person does: saved by the desktop key store, weighed, and the catalogue loaded.
 await js(`(()=>{const i=document.querySelector('#settings-key-cantrust');i.focus();i.select();void 0})()`);
 win.webContents.insertText('ui-fixture-secret');
 await wait(`settings.accepted.has('cantrust')&&(settings.catalog.cantrust||[]).length>0`, 20000);
 await pause(300);
 const listed = await js(`({ free: settings.catalog.cantrust.filter(m=>m.free===true).map(m=>m.api), all: settings.catalog.cantrust.length,
   premium: settings.catalog.cantrust.filter(m=>m.free!==true).map(m=>m.api), images: settings.catalog.cantrust.filter(m=>/image|seedream/.test(m.api)).length })`);
 assert.deepEqual(listed.free, FREE.map(model => model[0]), 'the six free models, and only them');
 assert.equal(listed.all, 7, 'six free and one premium');
 assert.deepEqual(listed.premium, [PAID[0]], 'the premium text model is offered and not marked free');
 assert.equal(listed.images, 0, 'no image model reaches the chat picker');
 report.checks.push('The settings field loads the six free models and the premium one, with no image model among them');

 const saved = await js(`window.openghost.keys.read().cantrust || ''`);
 assert.equal(saved, 'ui-fixture-secret', 'the provider key uses the desktop key store');
 const keyFile = path.join(out, 'profile', 'store', 'auth', 'keys.bin');
 assert.ok(fs.existsSync(keyFile), 'the encrypted key file exists');
 assert.ok(!fs.readFileSync(keyFile).includes(Buffer.from('ui-fixture-secret')), 'the key is not stored as plaintext');
 report.checks.push('A CanTrust key is kept by the encrypted desktop key store');

 await js(`settings.dialog.close(); void 0`);

 // A second provider so the picker has its pills; the anchor is a loopback address nothing is asked of.
 await js(`(() => {
   const plain = { free: true, vision: false, tools: true, efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
   settings.keys.local = 'http://127.0.0.1:9';
   settings.catalog.local = [{ id: 'local:anchor', provider: 'local', api: 'anchor', name: 'Anchor', context: 32768, output: 4096, ...plain }];
   settings.collect(); settings.onModels?.(); syncAll();
   chat.newChat(); chat.setModel('cantrust:tencent/hy3');
 })()`);
 await pause(400);
 await js(`document.querySelector('.composer-model').button.click(), void 0`);
 await wait(`modelStage.state==='open'`);
 await check('The picker offers a CanTrust pill', `[...document.querySelectorAll('.model-tab')].some(t=>t.dataset.provider==='cantrust'&&t.textContent==='CanTrust')`);
 await js(`[...document.querySelectorAll('.model-tab')].find(t=>t.dataset.provider==='cantrust').click(), void 0`);
 await wait(`!!document.querySelector('.model-row[data-provider="cantrust"]')`);
 await check('Under the pill, the six free models stand under Free and every one carries the FREE badge',
   `(()=>{const rows=[...document.querySelectorAll('.model-row[data-provider="cantrust"]')].filter(r=>r.querySelector('.model-free'));
   return document.querySelectorAll('.model-cost[data-provider="cantrust"][data-cost="free"]').length===1&&rows.length===6&&
   rows.every(r=>r.querySelector('.model-free')?.textContent==='FREE')})()`);
 await check('The premium model stands under Other with no FREE badge',
   `(()=>{const other=document.querySelector('.model-cost[data-provider="cantrust"][data-cost="other"]');
   const row=document.querySelector('.model-row[data-model="cantrust:anthropic/claude-opus-5.5"]');
   return !!other&&!!row&&!row.querySelector('.model-free')&&document.querySelectorAll('.model-free').length===6})()`);
 await check('No image model is offered in the picker', `![...document.querySelectorAll('.model-row[data-model]')].some(r=>/seedream|muse-image/.test(r.dataset.model))`);
 await check('A free model is configured as a plain chat with the none-only effort', `(()=>{const c=settings.configFor('cantrust:tencent/hy3');
   return c.ready===true&&c.provider==='cantrust'&&c.tools===true&&c.vision===false&&JSON.stringify(c.efforts)==='["none"]'&&c.effort==='none'})()`);

 await js(`modelStage.setFree(true), void 0`);
 await wait(`document.querySelectorAll('.model-row[data-model^="cantrust:"]').length===6`);
 await check('The free-only look keeps exactly the six free models', `document.querySelectorAll('.model-row[data-model^="cantrust:"]').length===6&&
   !document.querySelector('.model-cost[data-provider="cantrust"][data-cost="other"]')`);
 await js(`modelStage.setFree(false), void 0`);

 await js(`[...document.querySelectorAll('.model-row[data-model]')].find(r=>r.dataset.model==='cantrust:tencent/hy3').click(), void 0`);
 await wait(`modelStage.state==='closed'`);
 await check('Choosing a CanTrust model sets it on the chat and names it in the composer', `chat.modelOf(chat.active)==='cantrust:tencent/hy3'
   && settings.model==='cantrust:tencent/hy3'&&/Hy3/.test(document.querySelector('.composer-model')?.getAttribute('label')||'')`);

 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(finish);
