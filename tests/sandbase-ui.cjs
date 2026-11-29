'use strict';
// The provider as the desktop uses it: its own key row in Settings, a key refused and then taken, the free DeepSeek row
// and the priced premium ones arriving from the engine over IPC, the picker's pill and FREE badge, and the free-only
// look. The catalogue and key door are answered by a loopback server, so the whole path from the settings field through
// the main process is exercised without a key, a model or the network of the application's own.
const { app, shell } = require('electron'), fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync('D:/experiment/.tmp/og-sandbase-');
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost SandBase check');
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
setTimeout(() => finish(Error('SandBase UI timeout')), 180000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

const FREE = 'deepseek/deepseek-v4.1-flash:free';
const PAID = [
 ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1048576, '0.3', '1.2'],
 ['anthropic/claude-opus-5.5', 'Claude Opus 5.5', 1000000, '4', '20'],
 ['openai/gpt-6-luna', 'GPT-6 Luna', 1050000, '0.1', '0.5'],
];
const card = (prompt, completion, extra = {}) => ({ base_price: null, completion_token_price: completion, prompt_token_price: prompt,
 price_formula: `usage.prompt_tokens * ${prompt} / 1000000 + usage.completion_tokens * ${completion} / 1000000`, free_quota_eligible: false, ...extra });
const llm = (name, display, vendor, context, prices) => ({ name, display_name: `${vendor}: ${display}`, vendor, type: 'llm', enabled: true,
 context_length: context, capability_tags: ['chat', 'vision', 'reasoning', 'structured_output', 'function_calling'], model_card: card(prices[0], prices[1]) });
const SITE = [
 llm(FREE, 'DeepSeek V4.1 Flash (free)', 'DeepSeek', 1048576, ['0', '0']),
 ...PAID.map(([name, display, context, prompt, completion]) => llm(name, display, name.split('/')[0] === 'deepseek' ? 'DeepSeek' : name.split('/')[0] === 'anthropic' ? 'Anthropic' : 'OpenAI', context, [prompt, completion])),
 llm('z-ai/glm-5.5', 'GLM 5.5', 'Z-Ai', 1048576, [null, null]),
 { name: 'twitter/tweets', display_name: 'Twitter: Tweets', vendor: 'Twitter', type: 'api', enabled: true, capability_tags: ['api'], model_card: card(null, null, { base_price: '0.03', free_quota_eligible: true }) },
 llm('google/gemini-3.1-flash-image', 'Nano Banana 2', 'Google', 65536, ['2', '6']),
];

const server = http.createServer(async (request, response) => {
 const chunks = []; for await (const chunk of request) chunks.push(chunk);
 const body = Buffer.concat(chunks).toString('utf8');
 report.lookups.push(`${request.method} ${request.url}`);
 const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
 if (request.url === '/api/models') return json(200, { code: 0, data: SITE });
 if (request.url === '/v1/models') {
  if (request.headers.authorization !== 'Bearer ui-fixture-secret') return json(401, { error: 'invalid API key' });
  return json(200, { object: 'list', data: [{ id: FREE }] });
 }
 if (request.url === '/v1/chat/completions') {
  if (request.headers.authorization !== 'Bearer ui-fixture-secret') return json(401, { error: 'invalid API key' });
  const asked = JSON.parse(body || '{}');
  if (asked.model === '__openghost_key_probe__') return json(404, { error: 'Unknown model' });
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  return;
 }
 json(404, { error: 'Wrong endpoint' });
});
const listening = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

// The shipped engine, pointed at the loopback routes: llm.js calls these functions on the same module object.
const SandBase = require(path.join(root, 'desktop/sandbase'));
const nativeModels = SandBase.models;
SandBase.models = async (request, options) => {
 await listening;
 const base = `http://127.0.0.1:${server.address().port}`;
 return nativeModels(request, { ...options, apiUrl: `${base}/v1`, catalogueUrl: `${base}/api/models` });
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
 await check('Settings has the SandBase provider and a password key field', `(()=>{const s=document.querySelector('.provider[data-provider="sandbase"]');
   return s?.querySelector('.provider-name')?.textContent==='SandBase'&&s.querySelector('input[data-provider="sandbase"]')?.type==='password'})()`);
 await check('Settings links to the key console', `(()=>{const a=document.querySelector('.provider[data-provider="sandbase"] a');
   return a?.href==='https://www.sandbase.ai/console/keys'&&a.textContent==='sandbase.ai'})()`);
 await check('Settings says the gateway has 240+ models, a limited-time free DeepSeek and discounted pay-per-call premium',
   `(()=>{const s=document.querySelector('.provider[data-provider="sandbase"]');
   return /240\\+ models/i.test(s.textContent)&&/limited-time/i.test(s.textContent)&&/10-75% discounts/i.test(s.textContent)})()`);
 await check('Settings says the free models are promotional and that the daily quota is for data APIs only',
   `(()=>{const s=document.querySelector('.provider[data-provider="sandbase"]');
   return /promotional and may expire/i.test(s.textContent)&&/100 free calls\\/day for data APIs only/i.test(s.textContent)})()`);
 await check('Settings shows the sb- key shape and offers a model ID written by hand',
   `(()=>{const i=document.querySelector('#settings-key-sandbase'),m=document.querySelector('#settings-sandbase-models');
   return i?.placeholder==='sb-…'&&m?.placeholder==='deepseek/deepseek-v4.1-flash:free'})()`);

 // A key the door turns down is said as that, in the settings line.
 await js(`(()=>{const i=document.querySelector('#settings-key-sandbase');i.focus();i.value='';void 0})()`);
 win.webContents.insertText('sb-bogus-key');
 await wait(`document.querySelector('.provider[data-provider="sandbase"] .settings-status')?.dataset.tone==='error'`, 15000);
 await check('A refused key is shown as an error and leaves no catalogue', `(()=>{const s=document.querySelector('.provider[data-provider="sandbase"] .settings-status');
   return s.dataset.tone==='error'&&/SandBase/.test(s.textContent)&&!(settings.catalog.sandbase||[]).length})()`);

 // The real field, typed into as a person does: saved by the desktop key store, weighed, and the catalogue loaded.
 await js(`(()=>{const i=document.querySelector('#settings-key-sandbase');i.focus();i.select();void 0})()`);
 win.webContents.insertText('ui-fixture-secret');
 await wait(`settings.accepted.has('sandbase')&&(settings.catalog.sandbase||[]).length>0`, 20000);
 await pause(300);
 const listed = await js(`({ free: settings.catalog.sandbase.filter(m=>m.free===true).map(m=>m.api), all: settings.catalog.sandbase.length,
   premium: settings.catalog.sandbase.filter(m=>m.free!==true).map(m=>m.api), images: settings.catalog.sandbase.filter(m=>/image|seedream|twitter/.test(m.api)).length })`);
 assert.deepEqual(listed.free, [FREE], 'the zero-priced DeepSeek row, and only that one');
 assert.equal(listed.all, 5, 'one free and four priced/unknown rows');
 assert.deepEqual(listed.premium, [PAID[0][0], PAID[1][0], PAID[2][0], 'z-ai/glm-5.5'], 'premium and unknown-price rows are not marked free');
 assert.equal(listed.images, 0, 'no generator or data API reaches the chat picker');
 report.checks.push('The settings field loads the free DeepSeek row and the priced ones, with no generator among them');

 const saved = await js(`window.openghost.keys.read().sandbase || ''`);
 assert.equal(saved, 'ui-fixture-secret', 'the provider key uses the desktop key store');
 const keyFile = path.join(out, 'profile', 'store', 'auth', 'keys.bin');
 assert.ok(fs.existsSync(keyFile), 'the encrypted key file exists');
 assert.ok(!fs.readFileSync(keyFile).includes(Buffer.from('ui-fixture-secret')), 'the key is not stored as plaintext');
 report.checks.push('A SandBase key is kept by the encrypted desktop key store');

 await js(`settings.dialog.close(); void 0`);

 // A second provider so the picker has its pills; the anchor is a loopback address nothing is asked of.
 await js(`(() => {
   const plain = { free: true, vision: false, tools: true, efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
   settings.keys.local = 'http://127.0.0.1:9';
   settings.catalog.local = [{ id: 'local:anchor', provider: 'local', api: 'anchor', name: 'Anchor', context: 32768, output: 4096, ...plain }];
   settings.collect(); settings.onModels?.(); syncAll();
   chat.newChat(); chat.setModel('local:anchor');
 })()`);
 await pause(400);
 await js(`document.querySelector('.composer-model').button.click(), void 0`);
 await wait(`modelStage.state==='open'`);
 await check('The picker offers a SandBase pill', `[...document.querySelectorAll('.model-tab')].some(t=>t.dataset.provider==='sandbase'&&t.textContent==='SandBase')`);
 await js(`[...document.querySelectorAll('.model-tab')].find(t=>t.dataset.provider==='sandbase').click(), void 0`);
 await wait(`!!document.querySelector('.model-row[data-provider="sandbase"]')`);
 await check('Under the pill, the free DeepSeek row stands under Free with the FREE badge',
   `(()=>{const rows=[...document.querySelectorAll('.model-row[data-provider="sandbase"]')].filter(r=>r.querySelector('.model-free'));
   return document.querySelectorAll('.model-cost[data-provider="sandbase"][data-cost="free"]').length===1&&rows.length===1&&
   rows[0].dataset.model===${JSON.stringify(`sandbase:${FREE}`)}&&rows[0].querySelector('.model-free').textContent==='FREE'})()`);
 await check('The priced rows stand under Other with no FREE badge',
   `(()=>{const other=document.querySelector('.model-cost[data-provider="sandbase"][data-cost="other"]');
   const row=document.querySelector('.model-row[data-model="sandbase:anthropic/claude-opus-5.5"]');
   return !!other&&!!row&&!row.querySelector('.model-free')&&document.querySelectorAll('.model-free').length===1})()`);
 await check('No image generator or data API is offered in the picker', `![...document.querySelectorAll('.model-row[data-model]')].some(r=>/image|twitter/.test(r.dataset.model))`);
 await check('A free row is configured as a plain chat with the none-only effort', `(()=>{const c=settings.configFor(${JSON.stringify(`sandbase:${FREE}`)});
   return c.ready===true&&c.provider==='sandbase'&&c.tools===true&&c.vision===true&&JSON.stringify(c.efforts)==='["none"]'&&c.effort==='none'})()`);

 await js(`modelStage.setFree(true), void 0`);
 await wait(`document.querySelectorAll('.model-row[data-model^="sandbase:"]').length===1`);
 await check('The free-only look keeps exactly the free DeepSeek row', `document.querySelectorAll('.model-row[data-model^="sandbase:"]').length===1&&
   !document.querySelector('.model-cost[data-provider="sandbase"][data-cost="other"]')`);
 await js(`modelStage.setFree(false), void 0`);

 await js(`[...document.querySelectorAll('.model-row[data-model]')].find(r=>r.dataset.model===${JSON.stringify(`sandbase:${FREE}`)}).click(), void 0`);
 await wait(`modelStage.state==='closed'`);
 await check('Choosing the free SandBase model sets it on the chat and names it in the composer', `chat.modelOf(chat.active)===${JSON.stringify(`sandbase:${FREE}`)}
   && settings.model===${JSON.stringify(`sandbase:${FREE}`)}&&/DeepSeek V4.1 Flash/.test(document.querySelector('.composer-model')?.getAttribute('label')||'')`);

 finish(report.errors.length ? Error('renderer errors: ' + report.errors.join(' | ')) : null);
}).catch(finish);
