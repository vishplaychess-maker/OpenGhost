'use strict';
// Groq against a loopback copy of its two live doors: `/openai/v1/models`, which answers 401 to a wrong key, and
// `/openai/v1/chat/completions`. The row shapes are the ones Groq answers with today — `owned_by`, `active`,
// `context_window`, `max_completion_tokens` — and the list carries speech and safety models beside the chats, as
// Groq's own list does. No key, model or network of the application's own is used.
const http = require('node:http');
const assert = require('node:assert/strict');
const Groq = require('../desktop/groq');

const row = (id, owned_by, over = {}) => ({ id, object: 'model', created: 1693721698, owned_by, active: true, context_window: 131072, max_completion_tokens: 8192, ...over });
const SITE = [
	row('llama-3.1-8b-instant', 'Meta'),
	row('llama-3.3-70b-versatile', 'Meta', { max_completion_tokens: 32768 }),
	row('meta-llama/llama-4-scout-17b-16e-instruct', 'Meta', { max_completion_tokens: 8192 }),
	row('openai/gpt-oss-120b', 'OpenAI', { max_completion_tokens: 65536 }),
	row('openai/gpt-oss-20b', 'OpenAI', { max_completion_tokens: 65536 }),
	row('qwen/qwen3-32b', 'Alibaba'),
	row('llama-3.2-11b-vision-preview', 'Meta'),
	// Not chats: speech, safety, and a row Groq has switched off.
	row('whisper-large-v3-turbo', 'Groq'),
	row('llama-guard-4-12b', 'Meta'),
	row('old-model', 'Groq', { active: false }),
];
const sse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';

let mode = 'ok', lookups = 0;
const server = http.createServer(async (request, response) => {
	const chunks = []; for await (const chunk of request) chunks.push(chunk);
	const body = Buffer.concat(chunks).toString('utf8');
	const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
	const path = request.url.split('?')[0];
	if (path === '/openai/v1/models') {
		lookups++;
		if (mode === 'down') return json(500, { error: { message: 'busy' } });
		if (request.headers.authorization !== 'Bearer gsk-good') return json(401, { error: { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key', param: null } });
		return json(200, { object: 'list', data: SITE });
	}
	if (path === '/openai/v1/chat/completions') {
		if (request.headers.authorization !== 'Bearer gsk-good') return json(401, { error: { message: 'Invalid API Key' } });
		const asked = JSON.parse(body || '{}');
		response.writeHead(200, { 'Content-Type': 'text/event-stream' });
		if (asked.model === 'tool-model') {
			response.end(sse([
				{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'weather', arguments: '{"city":"Paris"}' } }] }, finish_reason: 'tool_calls' }] },
				{ usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } },
			]));
			return;
		}
		response.end(sse([
			{ choices: [{ delta: { content: 'Warm and dry.' }, finish_reason: null }] },
			{ choices: [{ delta: {}, finish_reason: 'stop' }] },
			{ usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12, prompt_tokens_details: { cached_tokens: 4 } } },
		]));
		return;
	}
	json(404, { error: { message: 'Wrong endpoint' } });
});
const base = new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

let count = 0;
const check = (name, value) => { assert.ok(value, name); count++; console.log('ok  ' + name); };
const fails = async (name, work, test) => {
	try { await work(); } catch (error) { check(name, test(error)); return; }
	assert.fail(name + ': expected a failure');
};

async function main() {
	const door = await base, api = `${door}/openai/v1`;

	// The list: chats only, each one free, with the window Groq states.
	const chats = await Groq.models({ key: 'gsk-good' }, { apiUrl: api });
	check('Only chat models come back: no speech, no safety classifier, no switched-off row',
		!chats.some(model => /whisper|guard|old-model/.test(model.api)));
	check('Every model is one the free tier covers', chats.every(model => model.free === true));
	check('The window and the answer room are the ones Groq states',
		chats.find(model => model.api === 'llama-3.3-70b-versatile').context === 131072
		&& chats.find(model => model.api === 'llama-3.3-70b-versatile').output === 32768
		&& chats.find(model => model.api === 'openai/gpt-oss-120b').output === 65536);
	check('The company behind each id, from the row or the id itself',
		chats.find(model => model.api === 'llama-3.1-8b-instant').group === 'Meta'
		&& chats.find(model => model.api === 'openai/gpt-oss-120b').group === 'OpenAI'
		&& chats.find(model => model.api === 'qwen/qwen3-32b').group === 'Alibaba');
	check('The Llama 4 and the vision preview are marked as seeing pictures, the plain ones are not',
		chats.find(model => model.api === 'meta-llama/llama-4-scout-17b-16e-instruct').vision === true
		&& chats.find(model => model.api === 'llama-3.2-11b-vision-preview').vision === true
		&& chats.find(model => model.api === 'llama-3.1-8b-instant').vision === false);
	check('Every row is a plain chat with the none-only effort',
		chats.every(model => model.provider === 'groq' && model.id === `groq:${model.api}`
			&& JSON.stringify(model.efforts) === '["none"]' && model.defaultEffort === 'none' && model.thinking === 'none'));

	// A model written by hand is added; one the list already holds is not twice.
	const withHand = await Groq.models({ key: 'gsk-good', names: ['groq/compound', 'llama-3.1-8b-instant', ''] }, { apiUrl: api });
	check('A model written by hand joins the list, and one already held is not repeated',
		withHand.some(model => model.api === 'groq/compound') && withHand.filter(model => model.api === 'llama-3.1-8b-instant').length === 1);
	check('A model that is not a chat is not taken from the hand-written line either',
		!withHand.some(model => model.api === 'whisper-large-v3-turbo'));

	// The key door.
	const before = lookups;
	await fails('An empty field is turned back before the door is asked', () => Groq.models({ key: '  ' }, { apiUrl: api }),
		error => error.status === 400 && error.code === 'key');
	check('An empty field asks the door nothing', lookups === before);
	await fails('A key Groq does not take is said as that', () => Groq.models({ key: 'gsk-wrong' }, { apiUrl: api }),
		error => error.status === 401 && /Invalid API Key/.test(error.message));
	await fails('...even with a model written by hand', () => Groq.models({ key: 'gsk-wrong', names: ['llama-3.3-70b-versatile'] }, { apiUrl: api }),
		error => error.status === 401);

	// A door that will not answer is not a verdict on the key: the catalogue Groq gave last time stands in.
	mode = 'down';
	const stale = await Groq.models({ key: 'gsk-good' }, { apiUrl: api });
	check('A busy door leaves the picker the free tier\'s own models', stale.length === 5
		&& stale.every(model => model.free === true) && stale.some(model => model.api === 'llama-3.3-70b-versatile'));
	mode = 'ok';

	// No answer at all: the key was never judged, so hand-written names still stand.
	const gone = `http://127.0.0.1:9`;
	const offline = await Groq.models({ key: 'gsk-good', names: ['llama-3.1-8b-instant'] }, { apiUrl: gone });
	check('With the door unreachable, a model written by hand is still offered', offline.length > 0 && offline.some(model => model.api === 'llama-3.1-8b-instant'));
	await fails('...and with nothing written by hand, the door is said to be unreachable',
		() => Groq.models({ key: 'gsk-good' }, { apiUrl: gone }), error => error.code === 'network');

	// The request body the door is asked for.
	const plain = Groq.build({ model: 'llama-3.3-70b-versatile', messages: [{ role: 'user', content: 'Say OK' }], temperature: 0.4, effort: 'none', maxTokens: 512, output: 4096 });
	check('A temperature reaches the body when nothing is being thought', plain.temperature === 0.4);
	check('The answer\'s room is the word Groq takes', plain.max_completion_tokens === 512);
	check('The tokens used are asked for with the answer', plain.stream_options.include_usage === true);
	const thinking = Groq.build({ model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: 'Say OK' }], temperature: 0.4, effort: 'high' });
	check('A thinking request carries no temperature', thinking.temperature === undefined);
	const withTools = Groq.build({ model: 'llama-3.3-70b-versatile', messages: [{ role: 'user', content: 'Say OK' }], tools: [{ function: { name: 'weather', description: 'Look up', parameters: { type: 'object' } } }] });
	check('Tools reach the body as functions', withTools.tools?.[0]?.function.name === 'weather');
	const lead = Groq.convert([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Say OK' }]);
	check('The system prompt\'s parts open the request as one message', lead.length === 2 && lead[0].role === 'system' && lead[0].content === 'Be brief.');

	// The answer itself.
	const said = [];
	const answer = await Groq.stream({ key: 'gsk-good', model: 'llama-3.3-70b-versatile', messages: [{ role: 'user', content: 'Weather?' }], effort: 'none', temperature: 0.4 },
		{ apiUrl: api, onEvent: event => said.push(event) });
	check('The words of the answer arrive as they are written', answer.content === 'Warm and dry.' && said.some(event => event.type === 'content' && event.delta === 'Warm and dry.'));
	check('The tokens used come with the last event', answer.usage.total_tokens === 12 && answer.usage.cached_tokens === 4);
	check('A finished answer carries its stop reason', answer.finishReason === 'stop' && answer.toolCalls.length === 0);

	const call = await Groq.stream({ key: 'gsk-good', model: 'tool-model', messages: [{ role: 'user', content: 'Weather?' }], effort: 'none',
		tools: [{ function: { name: 'weather', description: 'Look up', parameters: { type: 'object' } } }] }, { apiUrl: api });
	check('A tool call is gathered from the pieces that spell it', call.toolCalls.length === 1
		&& call.toolCalls[0].function.name === 'weather' && call.toolCalls[0].function.arguments === '{"city":"Paris"}' && call.finishReason === 'tool_calls');

	console.log(`${count} checks passed`);
}

main().then(() => server.close(), error => { console.error(error); server.close(); process.exitCode = 1; });
