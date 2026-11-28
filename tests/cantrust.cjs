'use strict';
// CanTrust against a loopback copy of the two live routes: /api/models (the site's picker catalogue) and
// /api/v1/models (its OpenRouter-shaped copy), plus the /v1/chat/completions door. The shapes and the numbers are the
// ones the live service answered with when this provider was added. No key, model or network of the app's own is used.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const CanTrust = require('../desktop/cantrust');

const FREE = [
	{ id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', context: 1048576, output: 943718 },
	{ id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', context: 1048576, output: 943717 },
	{ id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5', context: 1000000, output: 128000 },
	{ id: 'openai/gpt-6-luna', name: 'GPT-6 Luna', context: 1050000, output: 128000 },
	{ id: 'xiaomi/mimo-v2.6-flash', name: 'MiMo V2.6 Flash', context: 1048576, output: 131072 },
	{ id: 'tencent/hy3', name: 'Hy3', context: 262144, output: 128000 },
];
const PAID = { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', context: 1000000, output: 128000 };
// The site's row: a market price per million tokens even on a free model, which the subsidy covers.
const site = (model, tier = 'free', kind = 'text', listed = true) => ({
	id: model.id, name: model.name, description: 'fixture', listed, kind, tier,
	discountPercent: tier === 'free' ? 99.9 : 50, maxSubsidyUsd: 0.01,
	estimate: { per: 'message', credits: tier === 'free' ? 0.00442 : 100, marketCredits: tier === 'free' ? 4.42 : 200 },
	contextLength: model.context, maxCompletionTokens: model.output,
	pricing: { inputPerMToken: tier === 'free' ? 0.051 : 4, outputPerMToken: tier === 'free' ? 0.567 : 20 },
});
// The richer copy: modalities and the parameters each model takes.
const rich = (model, { image = false, tools = true } = {}) => ({
	id: model.id, name: `Maker: ${model.name}`, context_length: model.context,
	architecture: { modality: image ? 'text+image->text' : 'text->text', input_modalities: image ? ['text', 'image'] : ['text'], output_modalities: ['text'] },
	pricing: { prompt: '0.000000000051', completion: '0.000000000567' },
	top_provider: { context_length: model.context, max_completion_tokens: model.output },
	supported_parameters: tools ? ['max_tokens', 'tools', 'temperature'] : ['max_tokens'],
});

const SITE_ROWS = [
	...FREE.map(model => site(model)),
	site(PAID, 'paid'),
	{ id: 'bytedance-seed/seedream-5-0-flash', name: 'Seedream 5.0 Flash', listed: true, kind: 'image', tier: 'free', contextLength: 0, maxCompletionTokens: 0, pricing: { inputPerMToken: 0, outputPerMToken: 0 } },
	{ id: 'meta/muse-image', name: 'Muse Image', listed: true, kind: 'image', tier: 'free', contextLength: 65536, maxCompletionTokens: 58982, pricing: { inputPerMToken: 0, outputPerMToken: 0 } },
	{ id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', listed: false, kind: 'text', tier: 'paid', contextLength: 1048576, maxCompletionTokens: 393216, pricing: { inputPerMToken: 0.02, outputPerMToken: 0.04 } },
	{ ...site(FREE[0]) },
];
const RICH_ROWS = [
	...FREE.map((model, index) => rich(model, { image: index !== 5 })),
	rich(PAID, { image: true }),
	{ id: 'bytedance-seed/seedream-5-0-flash', name: 'ByteDance: Seedream 5.0 Flash', architecture: { output_modalities: ['image'] }, supported_parameters: ['max_tokens'] },
	{ id: 'meta/muse-image', name: 'Meta: Muse Image', architecture: { output_modalities: ['image'] }, supported_parameters: ['max_tokens'] },
	rich({ id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', context: 1048576, output: 393216 }),
];

const sse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
const json = (response, status, body) => {
	response.writeHead(status, { 'Content-Type': 'application/json' });
	response.end(JSON.stringify(body));
};

let count = 0;
function check(name, value) {
	assert.ok(value, name);
	count++;
	console.log(`ok  ${name}`);
}
async function rejected(work) {
	try { await work(); return null; } catch (error) { return error; }
}

function providerFixture(reply) {
	let listener;
	const bridge = {
		onEvent: fn => { listener = fn; },
		models: async () => reply,
		start: id => queueMicrotask(() => listener({ id, type: 'error', aborted: false, ...reply.error })),
		abort() {},
	};
	const context = {
		window: { openghost: { llm: bridge } },
		I18n: { t: (key, values = {}) => `${key}|${values.provider || ''}` },
		Usage: { record() {} }, DOMException, AbortController, console, setTimeout, clearTimeout,
	};
	vm.createContext(context);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'providers.js'), 'utf8'), context);
	return context.window.Providers;
}

async function main() {
	const requests = [];
	let siteStatus = 200, richStatus = 200, siteRows = null;
	const server = http.createServer(async (request, response) => {
		const chunks = [];
		for await (const chunk of request) chunks.push(chunk);
		const raw = Buffer.concat(chunks).toString('utf8');
		const body = raw ? JSON.parse(raw) : null;
		requests.push({ method: request.method, url: request.url, headers: request.headers, body });
		if (request.method === 'GET' && request.url === '/api/models') {
			if (siteStatus !== 200) return json(response, siteStatus, { error: 'catalogue unavailable' });
			return json(response, 200, { models: siteRows ?? SITE_ROWS });
		}
		if (request.method === 'GET' && request.url === '/api/v1/models') {
			if (richStatus !== 200) return json(response, richStatus, { error: 'catalogue unavailable' });
			return json(response, 200, { data: RICH_ROWS });
		}
		if (request.method === 'POST' && request.url === '/v1/chat/completions') {
			// Authentication is answered before the model is looked up, exactly as the live door does.
			if (request.headers.authorization !== 'Bearer valid-key') return json(response, 401, { error: { message: 'Invalid API key format', type: 'invalid_api_key', code: 401 } });
			if (body.model === '__openghost_key_probe__') return json(response, 404, { error: { message: 'Unknown model', type: 'invalid_request_error', code: 'model_not_found' } });
			if (body.model === 'rate-limit') return json(response, 429, { error: { message: 'Too many requests', type: 'rate_limit_error', code: 'rate_limit_exceeded' } });
			if (body.model === 'no-tools' && body.tools) return json(response, 400, { error: { message: 'This model does not support tools', type: 'invalid_request_error' } });
			if (body.model === 'no-usage' && body.stream_options) return json(response, 400, { error: { message: 'stream_options is not supported', type: 'invalid_request_error' } });
			if (body.model === 'malformed') {
				response.writeHead(200, { 'Content-Type': 'text/event-stream' });
				response.end('data: {not json}\n\ndata: [DONE]\n\n');
				return;
			}
			if (body.model === 'hang') {
				response.writeHead(200, { 'Content-Type': 'text/event-stream' });
				response.write(sse([{ choices: [{ delta: { content: 'partial' } }] }]).split('data: [DONE]')[0]);
				return;
			}
			response.writeHead(200, { 'Content-Type': 'text/event-stream' });
			response.end(sse([
				{ choices: [{ delta: { reasoning_content: 'thinking' } }] },
				{ choices: [{ delta: { content: 'Hello' } }] },
				{ choices: [{ delta: { content: ' world', tool_calls: [{ index: 0, id: 'call-1', function: { name: 'run_powershell', arguments: '{"command":"echo ok"}' } }] }, finish_reason: 'tool_calls' }] },
				{ choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } },
			]));
			return;
		}
		json(response, 404, { error: { message: 'Wrong endpoint', code: 'not_found' } });
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	const context = { apiUrl: `${base}/v1`, catalogueUrl: `${base}/api/models`, pricingUrl: `${base}/api/v1/models` };

	try {
		const missing = await rejected(() => CanTrust.models({ key: '   ' }, context));
		check('A missing key is rejected before any network request', missing?.status === 400 && missing.code === 'key' && requests.length === 0);

		const invalid = await rejected(() => CanTrust.models({ key: 'wrong-key' }, context));
		check('An invalid bearer key keeps the provider 401', invalid?.status === 401 && invalid.code === 'invalid_api_key');

		const listed = await CanTrust.models({ key: '  valid-key  ' }, context);
		const probe = requests.filter(item => item.url === '/v1/chat/completions').at(-1);
		check('Weighing the key trims the bearer and asks for a model that cannot exist, one token at most',
			probe?.headers.authorization === 'Bearer valid-key' && probe.body.model === '__openghost_key_probe__' &&
			probe.body.max_tokens === 1 && probe.body.stream === false);
		check('The key is weighed without asking any real model anything', !listed.some(model => model.api === probe.body.model));

		const free = listed.filter(model => model.free === true);
		check('The catalogue offers the six documented free models, and the premium text model beside them',
			free.length === 6 && FREE.every((model, index) => free[index].api === model.id) && listed.some(model => model.api === PAID.id));
		check('The free models carry the catalogue name, window and answer room', FREE.every((model, index) =>
			free[index].name === model.name && free[index].context === model.context && free[index].output === model.output));
		check('Premium is never marked free, whatever its market price says', listed.find(model => model.api === PAID.id).free === false &&
			listed.filter(model => model.api === PAID.id).length === 1);
		check('Image, hidden and duplicate rows never enter the text picker',
			!listed.some(model => /seedream|muse-image|deepseek-v4-flash/.test(model.api)) && listed.filter(model => model.api === FREE[0].id).length === 1);
		check('Every model has the provider id, a maker group and the none-only effort contract', listed.every(model =>
			model.id === `cantrust:${model.api}` && model.provider === 'cantrust' && model.group &&
			model.efforts.length === 1 && model.efforts[0] === 'none' && model.defaultEffort === 'none' && model.thinking === 'none'));
		check('Vision and tools are read from the catalogue, not guessed: Hy3 sees no picture, every row takes tools',
			listed.find(model => model.api === 'tencent/hy3').vision === false &&
			listed.filter(model => model.api !== 'tencent/hy3').every(model => model.vision === true) &&
			listed.every(model => model.tools === true));

		check('Free classification takes the catalogue flag, the documented list and an all-zero price, and never a paid tier',
			CanTrust.freeOf(site(FREE[0])) === true && CanTrust.freeOf(site(PAID, 'paid')) === false &&
			CanTrust.freeOf({ id: FREE[0].id }) === true && CanTrust.freeOf({ id: 'other/zero', pricing: { inputPerMToken: 0, outputPerMToken: 0 } }) === true &&
			CanTrust.freeOf({ id: 'other/unknown' }) === false && CanTrust.freeOf({ id: 'other/paid', tier: 'paid', pricing: { inputPerMToken: 0, outputPerMToken: 0 } }) === false);
		check('Model families map to their six company groups',
			FREE.map(model => CanTrust.groupOf({ id: model.id })).join('|') === 'DeepSeek|Z.ai|Anthropic|OpenAI|Xiaomi|Tencent');

		// The site's catalogue down: the richer copy still names every chat model, and the documented six stay free.
		siteStatus = 503;
		const pricedOnly = await CanTrust.models({ key: 'valid-key' }, context);
		check('A catalogue outage falls back to the richer copy, which still names the six free models',
			pricedOnly.filter(model => model.free === true).length === 6 && pricedOnly.some(model => model.api === PAID.id));
		siteStatus = 200;
		// Both catalogues down: the six documented models, with the numbers the live service states.
		siteStatus = 503; richStatus = 503;
		const offlineList = await CanTrust.models({ key: 'valid-key', names: ['manual/model', 'meta/muse-image'] }, context);
		check('Both catalogues down falls back to the exact six free models, plus text IDs written by hand',
			offlineList.length === 7 && FREE.every((model, index) => offlineList[index].api === model.id &&
				offlineList[index].context === model.context && offlineList[index].output === model.output) &&
			offlineList[6].api === 'manual/model');
		siteStatus = 200; richStatus = 200;
		siteRows = [];
		const emptySite = await CanTrust.models({ key: 'valid-key' }, context);
		check('An empty site catalogue still reads the richer copy rather than the fallback', emptySite.length > 6 && emptySite.some(model => model.api === PAID.id));
		siteRows = null;

		const messages = [
			{ role: 'system', content: 'first' }, { role: 'system', content: 'second' },
			{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] },
			{ role: 'assistant', content: '', tool_calls: [{ id: 'old', function: { name: 'run_powershell', arguments: '{}' } }] },
			{ role: 'tool', tool_call_id: 'old', content: 'old result' },
		];
		const payload = CanTrust.build({ model: FREE[0].id, messages, tools: [{ function: { name: 'run_powershell', description: 'run', parameters: { type: 'object' } } }], vision: true, maxTokens: 64, output: 128 });
		check('Request conversion keeps the system lead, pictures, tool history and the bounded answer room',
			payload.messages[0].content === 'first\n\nsecond' && payload.messages[1].content[1].type === 'image_url' &&
			payload.messages[2].tool_calls[0].id === 'old' && payload.messages[3].role === 'tool' &&
			payload.tools[0].function.name === 'run_powershell' && payload.max_tokens === 64);
		check('The request never invents a reasoning parameter for the none-only level', !('reasoning_effort' in payload) && !('thinking' in payload));

		const events = [];
		const result = await CanTrust.stream({ key: 'valid-key', model: FREE[0].id, messages: [{ role: 'user', content: 'hi' }], maxTokens: 64 }, { ...context, onEvent: event => events.push(event) });
		const streamed = requests.filter(item => item.url === '/v1/chat/completions' && item.body?.model === FREE[0].id && item.body.stream).at(-1);
		check('Streaming sends the bearer key and a bounded text request', streamed.headers.authorization === 'Bearer valid-key' && streamed.body.stream === true && streamed.body.max_tokens === 64);
		check('Content, reasoning, tool calls and usage survive SSE normalization', result.content === 'Hello world' && result.reasoning === 'thinking' &&
			result.toolCalls[0].id === 'call-1' && result.finishReason === 'tool_calls' && result.usage.total_tokens === 8 &&
			events.some(event => event.type === 'content') && events.some(event => event.type === 'reasoning') && events.some(event => event.type === 'activity'));

		const noTools = await CanTrust.stream({ key: 'valid-key', model: 'no-tools', messages: [], tools: [{ function: { name: 'run_powershell' } }] }, context);
		check('A model that rejects tools is retried without them and marked stale',
			noTools.stale === true && requests.filter(item => item.body?.model === 'no-tools').at(-1).tools === undefined);
		const noUsage = await CanTrust.stream({ key: 'valid-key', model: 'no-usage', messages: [] }, context);
		check('A model that rejects usage streaming is retried without stream_options',
			noUsage.stale === true && requests.filter(item => item.body?.model === 'no-usage').at(-1).stream_options === undefined);

		const rate = await rejected(() => CanTrust.stream({ key: 'valid-key', model: 'rate-limit', messages: [] }, context));
		check('A 429 remains a visible rate-limit failure, for switch-fast to act on', rate?.status === 429 && rate.code === 'rate_limit_exceeded');
		const wrong = await rejected(() => CanTrust.stream({ key: 'valid-key', model: FREE[0].id, messages: [] }, { apiUrl: `${base}/wrong` }));
		check('A wrong endpoint remains a visible HTTP failure', wrong?.status === 404 && wrong.message.includes('Wrong endpoint'));
		const malformed = await rejected(() => CanTrust.stream({ key: 'valid-key', model: 'malformed', messages: [] }, context));
		check('Malformed SSE cannot become a successful empty answer', malformed?.status === 0 && malformed.code === 'network');

		const controller = new AbortController();
		let sawPartial;
		const partial = new Promise(resolve => { sawPartial = resolve; });
		const hanging = CanTrust.stream({ key: 'valid-key', model: 'hang', messages: [] }, { ...context, signal: controller.signal,
			onEvent: event => { if (event.type === 'content') sawPartial(); } });
		await Promise.race([partial, new Promise((_, reject) => setTimeout(() => reject(Error('stream did not begin')), 2000))]);
		controller.abort();
		const aborted = await rejected(() => hanging);
		check('Stop aborts an active stream without fabricating a completion', aborted?.name === 'AbortError');

		const offlinePort = server.address().port;
		await new Promise(resolve => server.close(resolve));
		const offline = await rejected(() => CanTrust.stream({ key: 'valid-key', model: FREE[0].id, messages: [] }, { apiUrl: `http://127.0.0.1:${offlinePort}/v1` }));
		check('An offline service is classified as a network failure', offline?.status === 0 && offline.code === 'network');
	} finally {
		server.closeAllConnections();
		if (server.listening) await new Promise(resolve => server.close(resolve));
	}

	const named = providerFixture({ models: [] });
	check('Provider errors use the CanTrust display name', named.NAMES.cantrust === 'CanTrust');
	for (const [label, status, code, message] of [
		['invalid key', 401, 'invalid_api_key', 'error.key|CanTrust'],
		['rate limit', 429, 'rate_limit_exceeded', 'error.rate|CanTrust'],
		['offline', 0, 'network', 'error.connect|CanTrust'],
	]) {
		const providers = providerFixture({ error: { status, code, message: 'fixture failure' } });
		const validation = await rejected(() => providers.models('cantrust', 'fixture'));
		check(`${label} is clear during key validation`, validation?.message === message);
		const chat = await rejected(() => providers.stream({ provider: 'cantrust', model: 'fixture', key: 'fixture' }, { retryBudget: { used: 6 } }));
		check(`${label} is clear in chat`, chat?.message === message && chat.status === status);
	}

	console.log(`\n${count} checks passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });

