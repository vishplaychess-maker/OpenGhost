'use strict';
// SubQ against a loopback copy of its two live doors: `/v1/models`, which is public and answers 200 with no key at
// all, and `/v1/chat/completions`, which is where a key is weighed. The row shapes are the ones SubQ answers with
// today - `id`, `name`, `owned_by` - and the list carries no window, answer room or price, exactly as the live one
// does. No key, model or network of the application's own is used.
const http = require('node:http');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SubQ = require('../desktop/subq');

const row = (id, name, over = {}) => ({ id, name, object: 'model', created: 0, owned_by: 'subquadratic', ...over });
const SITE = [
	row('subq-savant-1.4', 'SubQ Savant 1.4'),
	row('subq-savant-latest', 'SubQ Savant Latest'),
	row('subq-snap-1.1', 'SubQ Snap 1.1'),
	row('subq-snap-1.2', 'SubQ Snap 1.2'),
	row('subq-snap-latest', 'SubQ Snap Latest'),
	// Not chats: an embedding row and a row SubQ has switched off.
	row('subq-embed-1', 'SubQ Embed 1', { owned_by: 'subquadratic' }),
	row('subq-old', 'SubQ Old', { active: false }),
];
const sse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';

let mode = 'ok', lookups = 0, probes = [];
const server = http.createServer(async (request, response) => {
	response.on('error', () => {});
	const chunks = []; for await (const chunk of request) chunks.push(chunk);
	const body = Buffer.concat(chunks).toString('utf8');
	const json = (status, value) => { if (response.writableEnded) return; response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
	const route = request.url.split('?')[0];
	if (route === '/v1/models') {
		lookups++;
		// The real list is a public read: no key is looked at, and no key is required.
		return json(200, { object: 'list', data: SITE });
	}
	if (route === '/v1/chat/completions') {
		const asked = JSON.parse(body || '{}');
		if (mode === 'down') return json(500, { error: { message: 'busy' } });
		if (request.headers.authorization !== 'Bearer sk-good') {
			return json(401, { error: { message: 'Invalid or unknown API key', type: 'authentication_error', code: 'invalid_api_key' } });
		}
		// The key check asks for one token of the cheapest Snap door; the rest of the door is a chat stream.
		if (asked.model === 'subq-savant-1.4' && asked.max_tokens === 1) {
			probes.push({ model: asked.model, max_tokens: asked.max_tokens, stream: asked.stream, auth: request.headers.authorization });
			return json(200, { object: 'chat.completion', choices: [] });
		}
		response.writeHead(200, { 'Content-Type': 'text/event-stream' });
		if (asked.model === 'tool-model') {
			response.end(sse([
				{ choices: [{ delta: { reasoning_content: 'Looking up.' }, finish_reason: null }] },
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
	const door = await base, api = `${door}/v1`;
	const day = Date.parse('2026-12-08T12:00:00Z'), after = Date.parse('2026-12-20T12:00:00Z');

	// The list: public, and it says nothing about a key.
	const publicRead = await fetch(`${api}/models`);
	check('The catalogue is a public read: no key, no Authorization header', publicRead.status === 200);

	// The list: chats only, each one free while the promotion runs, with the window only where it is stated.
	const rows = await SubQ.models({ key: 'sk-good' }, { apiUrl: api, now: day });
	check('Only chat models come back: no embedding row, no switched-off row, and no Snap row the chat door refuses',
		!rows.some(model => /embed|old|snap/.test(model.api)) && rows.length === 2);
	check('Every model is marked free while the promotion runs', rows.every(model => model.free === true));
	check('Savant carries the 4M window the site states', rows.find(model => model.api === 'subq-savant-1.4').context === 4000000);
	check('The picker files every row under SubQ, not under the owner the list repeats',
		rows.every(model => model.group === 'SubQ'));
	check('The name drops the repeated company head', rows.find(model => model.api === 'subq-savant-1.4').name === 'Savant 1.4');
	check('Every row is a plain chat with the none-only effort', rows.every(model => model.provider === 'subq' && model.id === `subq:${model.api}`
		&& JSON.stringify(model.efforts) === '["none"]' && model.defaultEffort === 'none' && model.thinking === 'none'));
	check('No row is promised vision or an answer room the list does not state',
		rows.every(model => model.vision === false && model.output === 0));

	// After the promotion the same rows are no longer free: the date is the evidence, not a flag that stays on.
	check('After December 13 the rows are no longer marked free',
		SubQ.freeOf({}, day) === true && SubQ.freeOf({}, after) === false
		&& SubQ.described({ id: 'subq-savant-1.4' }, after).free === false);

	// The key was weighed on the generation door, not on the public list.
	check('The key is weighed by the smallest answer on the model the chat door answers',
		probes.length === 1 && probes[0].model === 'subq-savant-1.4' && probes[0].max_tokens === 1 && probes[0].stream === true);

	// A model written by hand is added; one the list already holds is not twice.
	const withHand = await SubQ.models({ key: 'sk-good', names: ['subq-experimental', 'subq-savant-1.4', ''] }, { apiUrl: api, now: day });
	check('A model written by hand joins the list, and one already held is not repeated',
		withHand.some(model => model.api === 'subq-experimental') && withHand.filter(model => model.api === 'subq-savant-1.4').length === 1);
	check('A model that is not a chat is not taken from the hand-written line either',
		!withHand.some(model => model.api === 'subq-embed-1'));

	// The key door.
	const before = lookups, probed = probes.length;
	await fails('An empty field is turned back before the door is asked', () => SubQ.models({ key: '  ' }, { apiUrl: api }),
		error => error.status === 400 && error.code === 'key');
	check('An empty field asks the door nothing', lookups === before && probes.length === probed);
	await fails('A key the service does not take is said as that', () => SubQ.models({ key: 'sk-wrong' }, { apiUrl: api }),
		error => error.status === 401 && /Invalid or unknown API key/.test(error.message));
	await fails('...even with a model written by hand', () => SubQ.models({ key: 'sk-wrong', names: ['subq-savant-1.4'] }, { apiUrl: api }),
		error => error.status === 401);

	// A door that will not answer is not a verdict on the key: the public list still stands.
	mode = 'down';
	const stale = await SubQ.models({ key: 'sk-good' }, { apiUrl: api, now: day });
	check('A busy generation door leaves the public list in the picker',
		stale.length === 2 && stale.every(model => model.free === true) && stale.some(model => model.api === 'subq-savant-1.4'));
	mode = 'ok';

	// No answer at all: the key was never judged, so the catalogue still shows.
	const gone = 'http://127.0.0.1:9';
	const offline = await SubQ.models({ key: 'sk-good', names: ['subq-experimental'] }, { apiUrl: gone });
	check('With the door unreachable the list is still read, and a hand-written name stands beside it',
		offline.some(model => model.api === 'subq-savant-1.4') && offline.some(model => model.api === 'subq-experimental'));

	// The request body the door is asked for.
	const plain = SubQ.build({ model: 'subq-savant-1.4', messages: [{ role: 'user', content: 'Say OK' }], maxTokens: 512, output: 4096 });
	check('The answer\'s room reaches the body as max_tokens', plain.max_tokens === 512 && plain.stream === true);
	check('The tokens used are asked for with the answer', plain.stream_options.include_usage === true);
	check('No temperature is sent: this service states no thinking levels to turn off', plain.temperature === undefined);
	const withTools = SubQ.build({ model: 'subq-savant-1.4', messages: [{ role: 'user', content: 'Say OK' }], tools: [{ function: { name: 'weather', description: 'Look up', parameters: { type: 'object' } } }] });
	check('Tools reach the body as functions', withTools.tools?.[0]?.function.name === 'weather');
	const lead = SubQ.convert([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Say OK' }]);
	check('The system prompt\'s parts open the request as one message', lead.length === 2 && lead[0].role === 'system' && lead[0].content === 'Be brief.');

	// The answer itself.
	const said = [];
	const answer = await SubQ.stream({ key: 'sk-good', model: 'subq-savant-1.4', messages: [{ role: 'user', content: 'Weather?' }], maxTokens: 64 },
		{ apiUrl: api, onEvent: event => said.push(event) });
	check('The words of the answer arrive as they are written', answer.content === 'Warm and dry.' && said.some(event => event.type === 'content' && event.delta === 'Warm and dry.'));
	check('The tokens used come with the last event', answer.usage.total_tokens === 12 && answer.usage.cached_tokens === 4);
	check('A finished answer carries its stop reason', answer.finishReason === 'stop' && answer.toolCalls.length === 0);

	const call = await SubQ.stream({ key: 'sk-good', model: 'tool-model', messages: [{ role: 'user', content: 'Weather?' }],
		tools: [{ function: { name: 'weather', description: 'Look up', parameters: { type: 'object' } } }] }, { apiUrl: api });
	check('A tool call is gathered from the pieces that spell it', call.toolCalls.length === 1
		&& call.toolCalls[0].function.name === 'weather' && call.toolCalls[0].function.arguments === '{"city":"Paris"}' && call.finishReason === 'tool_calls');
	check('The thinking is kept apart from the answer', call.reasoning === 'Looking up.' && call.content === '');

	// The display name the error texts use.
	const context = { window: { openghost: { llm: null } }, console, I18n: { t: key => key }, Usage: { record: () => { }, parts: () => null },
		DeepSeek: {}, UserContext: { pictures: () => [] }, Skills: { blocks: () => '' }, AbortController, DOMException, CustomEvent: class { }, setTimeout, clearTimeout };
	vm.createContext(context);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'providers.js'), 'utf8'), context);
	check('Provider errors use the SubQ display name', context.window.Providers.NAMES.subq === 'SubQ');

	console.log(`${count} checks passed`);
}

main().then(() => server.close(), error => { console.error(error); server.close(); process.exitCode = 1; });