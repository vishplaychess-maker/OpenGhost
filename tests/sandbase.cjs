'use strict';
// SandBase against a loopback copy of the two live doors: /api/models (the public catalogue) and /v1/models (the key
// door), plus /v1/chat/completions. The shapes and prices are the ones the live service answered when this provider was
// added. No key, model or network of the application's own is used.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const SandBase = require('../desktop/sandbase');

const CARD = (prompt, completion, extra = {}) => ({
	base_price: null, cache_read_multiplier: null, cache_write_1h_multiplier: null, cache_write_multiplier: null,
	completion_token_price: completion, prompt_token_price: prompt, reasoning_price: null,
	price_formula: `usage.prompt_tokens * ${prompt} / 1000000 + usage.completion_tokens * ${completion} / 1000000`,
	free_quota_eligible: false, markup_ratio: null, ...extra,
});
const llm = (name, display, vendor, context, card, tags = ['chat', 'vision', 'reasoning', 'structured_output', 'function_calling'], type = 'llm', enabled = true) => ({
	name, display_name: display, vendor, type, enabled, context_length: context, capability_tags: tags, model_card: card,
});

const FREE_NAME = 'deepseek/deepseek-v4.1-flash:free';
const PAID = 'anthropic/claude-opus-5.5';
const ROWS = [
	llm(FREE_NAME, 'DeepSeek: DeepSeek V4.1 Flash (free)', 'DeepSeek', 1048576, CARD('0', '0')),
	llm('deepseek/deepseek-v4.1-flash', 'DeepSeek: DeepSeek V4.1 Flash', 'DeepSeek', 1048576, CARD('0.3', '1.2')),
	llm(PAID, 'Anthropic: Claude Opus 5.5', 'Anthropic', 1000000, CARD('4', '20')),
	llm('openai/gpt-6-luna', 'OpenAI: GPT-6 Luna', 'OpenAI', 1050000, CARD('0.1', '0.5')),
	// Null is an unknown price, never a free one.
	llm('z-ai/glm-5.5', 'Z.ai: GLM 5.5', 'Z-Ai', 1048576, CARD(null, null)),
	// The daily free quota belongs to data APIs, not to chat, and those rows are not chats at all.
	{ name: 'twitter/tweets', display_name: 'Twitter: Tweets', type: 'api', vendor: 'Twitter', enabled: true, capability_tags: ['api'], model_card: CARD(null, null, { free_quota_eligible: true, base_price: '0.03' }) },
	// The catalogue types two Nano Banana image generators as llm; the id rule keeps them out of the chat picker.
	llm('google/gemini-3.1-flash-image', 'Google: Nano Banana 2', 'Google', 65536, CARD('2', '6')),
	{ name: 'sandai/magi-2/text-to-video', display_name: 'Sand AI: MAGI-2', type: 'video', vendor: 'Sand AI', enabled: true, capability_tags: ['text-to-video'], model_card: CARD(null, null) },
	llm('openai/gpt-6.2-sol', 'OpenAI: GPT-6.2 Sol', 'OpenAI', 1000000, CARD('2', '10'), ['chat', 'function_calling'], 'llm', false),
	llm(FREE_NAME, 'DeepSeek: DeepSeek V4.1 Flash (free)', 'DeepSeek', 1048576, CARD('0', '0')),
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
	let catalogueStatus = 200, modelStatus = 200, catalogueRows = null;
	const server = http.createServer(async (request, response) => {
		const chunks = [];
		for await (const chunk of request) chunks.push(chunk);
		const raw = Buffer.concat(chunks).toString('utf8');
		const body = raw ? JSON.parse(raw) : null;
		requests.push({ method: request.method, url: request.url, headers: request.headers, body });
		if (request.method === 'GET' && request.url === '/api/models') {
			if (catalogueStatus !== 200) return json(response, catalogueStatus, { error: 'catalogue unavailable' });
			return json(response, 200, { code: 0, data: catalogueRows ?? ROWS });
		}
		// The live key door answers 401 to no key and to a wrong one, in its own string-error shape.
		if (request.method === 'GET' && request.url === '/v1/models') {
			if (modelStatus !== 200) return json(response, modelStatus, { error: 'unavailable' });
			if (request.headers.authorization !== 'Bearer valid-key') return json(response, 401, { error: 'invalid API key' });
			return json(response, 200, { object: 'list', data: [{ id: FREE_NAME }] });
		}
		if (request.method === 'POST' && request.url === '/v1/chat/completions') {
			if (request.headers.authorization !== 'Bearer valid-key') return json(response, 401, { error: 'invalid API key' });
			if (body.model === 'rate-limit') return json(response, 429, { error: { message: 'Too many requests', code: 'rate_limit_exceeded' } });
			if (body.model === 'no-tools' && body.tools) return json(response, 400, { error: { message: 'This model does not support tools' } });
			if (body.model === 'no-usage' && body.stream_options) return json(response, 400, { error: { message: 'stream_options is not supported' } });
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
		json(response, 404, { error: 'Wrong endpoint' });
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	const context = { apiUrl: `${base}/v1`, catalogueUrl: `${base}/api/models` };

	try {
		const missing = await rejected(() => SandBase.models({ key: '   ' }, context));
		check('A missing key is rejected before any network request', missing?.status === 400 && missing.code === 'key' && requests.length === 0);

		const invalid = await rejected(() => SandBase.models({ key: 'sb-bogus' }, context));
		check('A bogus bearer keeps the provider 401, in the gateway’s own string-error shape', invalid?.status === 401 && invalid.message === 'invalid API key');

		const listed = await SandBase.models({ key: '  valid-key  ' }, context);
		const weighed = requests.filter(item => item.method === 'GET' && item.url === '/v1/models').at(-1);
		check('Weighing the key trims the bearer and reads /v1/models, spending no token',
			weighed?.headers.authorization === 'Bearer valid-key' && requests.every(item => item.method !== 'POST' || item.body.model !== '__openghost_key_probe__'));
		check('The key door is asked before any real model is chatted with', requests.filter(item => item.method === 'POST').length === 0);

		check('The catalogue offers the free DeepSeek row and the priced ones, and hides generators, APIs, disabled and duplicate rows',
			listed.length === 5 && listed.filter(model => model.free === true).length === 1 &&
			listed.some(model => model.api === FREE_NAME) && listed.some(model => model.api === PAID) &&
			!listed.some(model => /image|video|text-to-video|gpt-6\.2-sol/.test(model.api)) &&
			listed.filter(model => model.api === FREE_NAME).length === 1);
		check('Only the zero-priced DeepSeek row is free; unknown and market prices are not', listed.find(model => model.api === FREE_NAME).free === true &&
			['deepseek/deepseek-v4.1-flash', PAID, 'openai/gpt-6-luna', 'z-ai/glm-5.5'].every(api => listed.find(model => model.api === api)?.free === false));
		check('Free row keeps its catalogue name, window, vision and tools', listed.find(model => model.api === FREE_NAME).name === 'DeepSeek V4.1 Flash (free)' &&
			listed.find(model => model.api === FREE_NAME).context === 1048576 && listed.find(model => model.api === FREE_NAME).vision === true && listed.find(model => model.api === FREE_NAME).tools === true);
		check('Every row has the provider id, a company group and the none-only effort contract', listed.every(model =>
			model.id === `sandbase:${model.api}` && model.provider === 'sandbase' && model.group &&
			model.efforts.length === 1 && model.efforts[0] === 'none' && model.defaultEffort === 'none' && model.thinking === 'none'));
		check('Maker groups are read from the vendor, and from the id head when no vendor is stated',
			SandBase.groupOf({ id: FREE_NAME }) === 'DeepSeek' && SandBase.groupOf({ id: 'anthropic/claude' }) === 'Anthropic' &&
			SandBase.groupOf({ id: 'openai/gpt' }) === 'OpenAI' && SandBase.groupOf({ id: 'google/gemini' }) === 'Google' &&
			SandBase.groupOf({ id: 'z-ai/glm' }) === 'Z.ai' && SandBase.groupOf({ id: 'x-ai/grok' }) === 'xAI');

		check('Free classification takes an explicit flag or zero prices, never a null price, a paid tier or a data-API quota',
			SandBase.freeOf({ free: true }) === true && SandBase.freeOf({ model_card: CARD('0', '0') }) === true &&
			SandBase.freeOf({ model_card: CARD('0.3', '1.2') }) === false && SandBase.freeOf({ model_card: CARD(null, null) }) === false &&
			SandBase.freeOf({ model_card: CARD(null, null, { free_quota_eligible: true }) }) === false &&
			SandBase.freeOf({ tier: 'paid', model_card: CARD('0', '0') }) === false);

		// Catalogue down: the documented free row and its priced neighbours still offer a usable list.
		catalogueStatus = 503;
		const fallback = await SandBase.models({ key: 'valid-key' }, context);
		check('A catalogue outage falls back to the free row and priced neighbours, with the free row still free',
			fallback.length === 3 && fallback.filter(model => model.free === true).length === 1 && fallback[0].api === FREE_NAME && fallback[2].free === false);
		catalogueStatus = 200;
		catalogueRows = [];
		const empty = await SandBase.models({ key: 'valid-key' }, context);
		check('An empty public catalogue falls back rather than offering no models', empty.length === 3);
		catalogueRows = null;

		const hand = await SandBase.models({ key: 'valid-key', names: ['manual/model', 'google/gemini-3.1-flash-image'] }, { ...context, catalogueUrl: `${base}/wrong` });
		check('IDs written by hand survive a catalogue outage, with generators turned away', hand.length === 4 && hand.at(-1).api === 'manual/model' &&
			!hand.some(model => /image/.test(model.api)));

		const messages = [
			{ role: 'system', content: 'first' }, { role: 'system', content: 'second' },
			{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] },
			{ role: 'assistant', content: '', tool_calls: [{ id: 'old', function: { name: 'run_powershell', arguments: '{}' } }] },
			{ role: 'tool', tool_call_id: 'old', content: 'old result' },
		];
		const payload = SandBase.build({ model: FREE_NAME, messages, tools: [{ function: { name: 'run_powershell', description: 'run', parameters: { type: 'object' } } }], vision: true, maxTokens: 64 });
		check('Request conversion keeps the system lead, pictures, tool history and a bounded answer room',
			payload.messages[0].content === 'first\n\nsecond' && payload.messages[1].content[1].type === 'image_url' &&
			payload.messages[2].tool_calls[0].id === 'old' && payload.messages[3].role === 'tool' &&
			payload.tools[0].function.name === 'run_powershell' && payload.max_tokens === 64);
		check('The request never invents a reasoning parameter for the none-only level', !('reasoning_effort' in payload) && !('thinking' in payload));

		const events = [];
		const result = await SandBase.stream({ key: 'valid-key', model: FREE_NAME, messages: [{ role: 'user', content: 'hi' }], maxTokens: 64 }, { ...context, onEvent: event => events.push(event) });
		const streamed = requests.filter(item => item.url === '/v1/chat/completions' && item.body?.model === FREE_NAME).at(-1);
		check('Streaming sends the bearer key, the full model id and a bounded text request', streamed.headers.authorization === 'Bearer valid-key' &&
			streamed.body.model === FREE_NAME && streamed.body.stream === true && streamed.body.max_tokens === 64);
		check('Content, reasoning, tool calls and usage survive SSE normalization', result.content === 'Hello world' && result.reasoning === 'thinking' &&
			result.toolCalls[0].id === 'call-1' && result.finishReason === 'tool_calls' && result.usage.total_tokens === 8 &&
			events.some(event => event.type === 'content') && events.some(event => event.type === 'reasoning') && events.some(event => event.type === 'activity'));

		const noTools = await SandBase.stream({ key: 'valid-key', model: 'no-tools', messages: [], tools: [{ function: { name: 'run_powershell' } }] }, context);
		check('A model that rejects tools is retried without them and marked stale', noTools.stale === true &&
			requests.filter(item => item.body?.model === 'no-tools').at(-1).tools === undefined);
		const noUsage = await SandBase.stream({ key: 'valid-key', model: 'no-usage', messages: [] }, context);
		check('A model that rejects usage streaming is retried without stream_options', noUsage.stale === true &&
			requests.filter(item => item.body?.model === 'no-usage').at(-1).stream_options === undefined);

		const rate = await rejected(() => SandBase.stream({ key: 'valid-key', model: 'rate-limit', messages: [] }, context));
		check('A 429 remains a visible rate-limit failure, for switch-fast to act on', rate?.status === 429 && rate.code === 'rate_limit_exceeded');
		const wrong = await rejected(() => SandBase.stream({ key: 'valid-key', model: FREE_NAME, messages: [] }, { apiUrl: `${base}/wrong` }));
		check('A wrong endpoint remains a visible HTTP failure', wrong?.status === 404 && wrong.message.includes('Wrong endpoint'));
		const malformed = await rejected(() => SandBase.stream({ key: 'valid-key', model: 'malformed', messages: [] }, context));
		check('Malformed SSE cannot become a successful empty answer', malformed?.status === 0 && malformed.code === 'network');

		const controller = new AbortController();
		let sawPartial;
		const partial = new Promise(resolve => { sawPartial = resolve; });
		const hanging = SandBase.stream({ key: 'valid-key', model: 'hang', messages: [] }, { ...context, signal: controller.signal,
			onEvent: event => { if (event.type === 'content') sawPartial(); } });
		await Promise.race([partial, new Promise((_, reject) => setTimeout(() => reject(Error('stream did not begin')), 2000))]);
		controller.abort();
		const aborted = await rejected(() => hanging);
		check('Stop aborts an active stream without fabricating a completion', aborted?.name === 'AbortError');

		const offlinePort = server.address().port;
		await new Promise(resolve => server.close(resolve));
		const offline = await rejected(() => SandBase.stream({ key: 'valid-key', model: FREE_NAME, messages: [] }, { apiUrl: `http://127.0.0.1:${offlinePort}/v1` }));
		check('An offline service is classified as a network failure', offline?.status === 0 && offline.code === 'network');
	} finally {
		server.closeAllConnections();
		if (server.listening) await new Promise(resolve => server.close(resolve));
	}

	const named = providerFixture({ models: [] });
	check('Provider errors use the SandBase display name', named.NAMES.sandbase === 'SandBase');
	for (const [label, status, code, message] of [
		['invalid key', 401, 'invalid_api_key', 'error.key|SandBase'],
		['rate limit', 429, 'rate_limit_exceeded', 'error.rate|SandBase'],
		['offline', 0, 'network', 'error.connect|SandBase'],
	]) {
		const providers = providerFixture({ error: { status, code, message: 'fixture failure' } });
		const validation = await rejected(() => providers.models('sandbase', 'fixture'));
		check(`${label} is clear during key validation`, validation?.message === message);
		const chat = await rejected(() => providers.stream({ provider: 'sandbase', model: 'fixture', key: 'fixture' }, { retryBudget: { used: 6 } }));
		check(`${label} is clear in chat`, chat?.message === message && chat.status === status);
	}

	console.log(`\n${count} checks passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
