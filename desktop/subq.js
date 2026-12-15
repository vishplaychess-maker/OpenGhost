'use strict';

// SubQ: Savant, a 4M-token context reasoning model, reached over the OpenAI Chat Completions door at
// api.subq.ai/v1. The catalogue at `/v1/models` is public: it answers 200 with no key at all, so reading that list
// is not a way to weigh a key. Authentication is only enforced on the generation door - no key, or a key the service
// does not know, is 401 `invalid_api_key` on `/v1/chat/completions` - so a key is weighed by asking for the smallest
// answer there (one token, asked for as a stream and cancelled as soon as the door answers) and never by the list.
// The list states each row's name and owner, but no window, answer room, kind or price.
//
// The list also carries the Snap family, which its answer door turns down outright: "Model 'subq-snap-1.1' does not
// support completions requests", measured before the key is even read. A Snap row in the picker would fail every
// message, so Snap is kept out of it; a name written in by hand still comes through, because that is the user's own
// call. Savant is the one family the chat door answers today, and the one the key is weighed on.
//
// The free offer is the site's own, measured when this provider was added: "SubQ Savant is free to use until
// December 13" 2026. The same pricing page states the paid rates after it: $0.10 input, $0.50 output and $0.01
// cached input per 1M tokens. The promotion is carried as a date rather than a flag, so a row stops being marked
// free when the date passes instead of staying free forever.

const API_URL = 'https://api.subq.ai/v1';
const KEY_HINT = 'A SubQ key begins with sk- - make one at subq.ai';
const NO_VISION = '[A picture was here, but the selected model can\'t see pictures]';
// Nothing here says what thinking levels a model takes, so the control offers the one level that says nothing.
const NONE = { efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
// The stated window of Savant, and the cost of the key check. Snap's window is not stated, so none is invented.
const SAVANT_CONTEXT = 4000000;
const WAIT = 15000;
// "Free until December 13", the last day the promotion covers.
const FREE_UNTIL = Date.parse('2026-12-13T23:59:59Z');
// The model the key is weighed on: the one family the chat door answers. Its name is explicit, so a renamed or
// vanished row leaves the key unjudged rather than weighing it against something that never spoke.
const PROBE = 'subq-savant-1.4';
// An id that names anything but a chat never reaches the picker.
const NOT_CHAT = /embed|rerank|moderation|whisper|tts|stt|speech|transcri|audio|image|video|guard/i;
// Snap is listed by SubQ but has no chat door, as measured above: every message sent to it is a 400, so the picker
// leaves it out. If the family ever answers chats, this rule is what has to be re-measured first.
const NO_CHAT = /^subq-snap/i;

// The catalogue as SubQ states it today, for a list that cannot be read. Every row is a chat; Savant's window is
// the one the site states.
const FALLBACK = [
	{ id: 'subq-savant-1.4', name: 'SubQ Savant 1.4', owned_by: 'subquadratic' },
	{ id: 'subq-savant-latest', name: 'SubQ Savant Latest', owned_by: 'subquadratic' },
];

const error = (message, status = 0, code = '') => Object.assign(new Error(message), { status, code });
const headers = key => ({ Authorization: `Bearer ${key}` });

// SubQ answers as the OpenAI API does (`error.message`, `error.code`), and Cloudflare answers for the service when
// it blocks a request, with no JSON at all.
async function failure(response) {
	const text = await response.text().catch(() => '');
	let detail = '', code = '';
	try {
		const body = JSON.parse(text);
		const fault = body?.error;
		detail = typeof fault === 'string' ? fault : fault?.message || body?.message || body?.detail || '';
		const raw = fault?.code ?? body?.code;
		code = String(raw && !/^\d+$/.test(String(raw)) ? raw : fault?.type || raw || '');
	} catch {
		const title = /<title[^>]*>([^<]{3,120})</i.exec(text);
		detail = title ? title[1].trim() : '';
	}
	return error(detail || `SubQ returned error ${response.status}`, response.status, code);
}

// A block from the protection in front is not the service turning a key down.
const blocked = (status, message) => status === 403 && /cloudflare|challenge|access denied|blocked|sorry/i.test(String(message));

// Free only while the promotion the site states is running. No row carries a price of its own, so the date is the
// one piece of evidence there is; after it, the paid rates are not read as free.
function freeOf(_model, now = Date.now()) {
	return now < FREE_UNTIL;
}

// Every row of this service is its own maker, so the picker files them under SubQ rather than under the owner name
// the list repeats.
function groupOf(model) {
	const owner = String(model?.owned_by || '').trim();
	return !owner || /^(subquadratic|subq)$/i.test(owner) ? 'SubQ' : owner;
}

// The list names the model "SubQ Savant 1.4"; the picker already shows the company, so the repeated head is cut.
const nameOf = (model, api) => String(model?.name || api || '').replace(/^SubQ\s+/i, '') || api;

// The row states no window. The site states 4M for Savant; where the row does give one, that is used as it is.
function contextOf(model, api) {
	const stated = Number(model?.context_window ?? model?.context_length ?? model?.context) || 0;
	if (stated) return stated;
	return /^subq-savant/i.test(api) ? SAVANT_CONTEXT : 0;
}

function described(model, now = Date.now()) {
	const api = String(model?.id || model?.name || '');
	return {
		id: `subq:${api}`,
		provider: 'subq',
		api,
		name: nameOf(model, api),
		group: groupOf(model),
		context: contextOf(model, api),
		// The list states no answer room, so none is invented.
		output: Number(model?.max_completion_tokens ?? model?.max_tokens ?? model?.output) || 0,
		vision: model?.vision === true,
		tools: model?.tools !== false,
		free: freeOf(model, now),
		...NONE,
	};
}

// A model only its name is known of: one the list does not hold, which the user wrote in by hand.
const byHand = (api, now) => described({ id: api }, now);

// Rows that are not chats never reach the picker.
function rowsOf(list, now) {
	const rows = Array.isArray(list?.data) ? list.data : Array.isArray(list?.models) ? list.models : [];
	const seen = new Set(), out = [];
	for (const row of rows) {
		const api = String(row?.id || row?.name || '');
		if (!api || seen.has(api) || NOT_CHAT.test(api) || NO_CHAT.test(api) || row?.active === false) continue;
		seen.add(api);
		out.push(described(row, now));
	}
	return out;
}

// The catalogue is a plain public read: no key, no verdict on one.
async function catalogueOf(apiUrl) {
	try {
		const response = await fetch(`${apiUrl}/models`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(WAIT) });
		if (!response.ok) return null;
		return await response.json().catch(() => null);
	} catch {
		return null;
	}
}

// The cheapest way to learn whether the service takes a key: the smallest answer on the generation door, asked for
// as a stream and cancelled the moment the door answers. Nothing of the answer is read.
async function takes(key, { apiUrl = API_URL } = {}) {
	let response;
	try {
		response = await fetch(`${apiUrl}/chat/completions`, {
			method: 'POST',
			headers: { ...headers(key), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
			body: JSON.stringify({ model: PROBE, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: true }),
			signal: AbortSignal.timeout(WAIT),
		});
	} catch (cause) {
		if (cause.name === 'AbortError') throw cause;
		throw error('network', 0, 'network');
	}
	if (response.ok) { await response.body?.cancel().catch(() => {}); return; }
	const problem = await failure(response);
	if (blocked(problem.status, problem.message)) throw error('SubQ’s web protection refused this request. Try again in a little while.', 403);
	// Only a refused key is a verdict. A busy door, a probe model that moved and anything else leave the key unjudged.
	if (problem.status === 401 || problem.status === 403) throw problem;
}

// The models the key may chat with, as the public list holds them, then the ones the user named that it does not.
async function models({ key, names = [] }, { apiUrl = API_URL, now } = {}) {
	const secret = String(key || '').trim();
	// An empty field is never checked. A space pasted into the field is turned back here rather than sent as a key.
	if (!secret) throw error('SubQ wants its key before any model can be read.', 400, 'key');
	const hand = [...new Set(names)].filter(id => typeof id === 'string' && id && !NOT_CHAT.test(id)).map(api => byHand(api, now));
	// The list is public, so it is read while the key is weighed; only the weighing can turn the key down.
	const [catalogue, weighed] = await Promise.allSettled([catalogueOf(apiUrl), takes(secret, { apiUrl })]);
	if (weighed.status === 'rejected') {
		const problem = weighed.reason;
		// A key the service does not take is said as that, even with models named by hand.
		if (problem?.status === 401 || problem?.status === 403) throw problem;
		// A door that did not answer is not a verdict on the key: the list, or its remembered copy, stands.
	}
	const listed = rowsOf(catalogue.status === 'fulfilled' ? catalogue.value : null, now);
	const rows = listed.length ? listed : FALLBACK.map(row => described(row, now));
	const have = new Set(rows.map(model => model.api));
	return [...rows, ...hand.filter(model => !have.has(model.api))];
}

const text = content => typeof content === 'string' ? content : (content || []).filter(part => part.type === 'text').map(part => part.text).join('\n');

function parts(content, vision) {
	if (!Array.isArray(content)) return content || '';
	return content.map(part => part.type !== 'image_url' ? { type: 'text', text: part.text || '' }
		: vision ? { type: 'image_url', image_url: { url: part.image_url.url } } : { type: 'text', text: NO_VISION });
}

function turn(message, vision) {
	if (message.role === 'tool') return { role: 'tool', tool_call_id: message.tool_call_id, content: message.content || '' };
	if (message.role !== 'assistant') return { role: message.role === 'system' ? 'system' : 'user', content: parts(message.content, vision) };
	const calls = (message.tool_calls || []).map(call => ({ id: call.id, type: 'function', function: { name: call.function.name, arguments: call.function.arguments || '{}' } }));
	const out = { role: 'assistant', content: message.content || '' };
	if (calls.length) out.tool_calls = calls;
	return out;
}

// The system prompt's parts open the request as one message.
function convert(messages, { vision = false } = {}) {
	const lead = messages.findIndex(message => message.role !== 'system'), count = lead < 0 ? messages.length : lead;
	const system = messages.slice(0, count).map(message => text(message.content)).filter(Boolean), out = [];
	if (system.length) out.push({ role: 'system', content: system.join('\n\n') });
	for (const message of messages.slice(count)) out.push(turn(message, vision));
	return out;
}

const functions = tools => tools.map(tool => ({ type: 'function', function: { name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters } }));

function build(request, asked = { pictures: request.vision === true, tools: !!request.tools?.length, usage: true }) {
	const body = { model: request.model, messages: convert(request.messages, { vision: asked.pictures }), stream: true };
	// The tokens used come with the answer's last event, where the model takes the word for it.
	if (asked.usage) body.stream_options = { include_usage: true };
	const room = request.maxTokens ? (request.output ? Math.min(request.maxTokens, request.output) : request.maxTokens) : 0;
	if (room) body.max_tokens = room;
	if (asked.tools && request.tools?.length) body.tools = functions(request.tools);
	return body;
}

const STREAM_DONE = Symbol('stream done');
async function* events(body) {
	const decoder = new TextDecoder();
	let buffer = '';
	for await (const chunk of body) {
		buffer += decoder.decode(chunk, { stream: true });
		const lines = buffer.split('\n');
		buffer = lines.pop();
		for (const raw of lines) {
			// Lines that begin with a colon only keep the connection open.
			const line = raw.trimEnd();
			if (!line.startsWith('data:')) continue;
			const data = line.slice(5).trim();
			if (data === '[DONE]') { yield STREAM_DONE; return; }
			if (!data) continue;
			let event;
			try { event = JSON.parse(data); } catch { throw error('SubQ sent an invalid streaming response.', 0, 'network'); }
			yield event;
		}
	}
	const line = buffer.trimEnd();
	if (line.startsWith('data:')) {
		const data = line.slice(5).trim();
		if (data === '[DONE]') yield STREAM_DONE;
		else if (data) {
			let event;
			try { event = JSON.parse(data); } catch { throw error('SubQ sent an invalid streaming response.', 0, 'network'); }
			yield event;
		}
	}
}

// Which models a key could not use as a chat: one that turned down tools is asked without them from then on, and one
// that turned down a picture is known not to see.
const noTools = new Set(), noPictures = new Set();

// A model that sees no picture, calls no tools or takes no usage word says so only when it is sent one: it is then
// asked again without it, and the answer says the list was stale so it can be read anew.
async function asking(request, send) {
	const model = request.model;
	const pictured = request.vision === true && request.messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'));
	const asked = { pictures: pictured && !noPictures.has(model), tools: !noTools.has(model) && !!request.tools?.length, usage: true };
	let stale = false;
	for (;;) {
		const response = await send(asked);
		if (response.ok) return { response, stale };
		const problem = await failure(response);
		if (blocked(problem.status, problem.message)) throw error('SubQ’s web protection refused this request. Try again in a little while.', 403);
		const dropped = problem.status !== 400 ? '' : asked.tools && /tool|function/i.test(problem.message) ? 'tools'
			: asked.pictures && /image|vision|multimodal|multi-modal/i.test(problem.message) ? 'pictures'
			: asked.usage && /stream_options|include_usage/i.test(problem.message) ? 'usage' : '';
		if (!dropped) throw problem;
		asked[dropped] = false;
		if (dropped === 'tools') noTools.add(model);
		if (dropped === 'pictures') noPictures.add(model);
		stale = true;
	}
}

const FINISH = new Set(['stop', 'tool_calls', 'length', 'content_filter']);

function usageOf(usage) {
	return {
		prompt_tokens: usage.prompt_tokens || 0,
		completion_tokens: usage.completion_tokens || 0,
		total_tokens: usage.total_tokens || (usage.prompt_tokens || 0) + (usage.completion_tokens || 0),
		cached_tokens: usage.prompt_tokens_details?.cached_tokens || 0,
		written_tokens: 0,
	};
}

async function stream(request, { signal, onEvent = () => {}, apiUrl = API_URL } = {}) {
	const send = asked => post(request, build(request, asked), { signal, apiUrl });
	const { response, stale } = await asking(request, send);
	const calls = [], result = { content: '', reasoning: '', toolCalls: [], finishReason: null, usage: null };
	let ended = false;
	try {
		for await (const event of events(response.body)) {
			if (event === STREAM_DONE) { ended = true; break; }
			// A model can fail mid-answer: the stream then carries the error instead of an HTTP status.
			if (event.error) throw error(event.error?.message || 'SubQ stopped the answer', Number(event.error?.status) || 0, String(event.error?.code || ''));
			if (event.usage) result.usage = usageOf(event.usage);
			const choice = event.choices?.[0];
			if (!choice) continue;
			const delta = choice.delta || {};
			// A reasoning model speaks its thinking apart from its answer.
			const thought = typeof delta.reasoning_content === 'string' && delta.reasoning_content ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : '';
			if (thought) {
				result.reasoning += thought;
				onEvent({ type: 'reasoning', delta: thought });
			}
			if (typeof delta.content === 'string' && delta.content) {
				result.content += delta.content;
				onEvent({ type: 'content', delta: delta.content });
			}
			for (const part of delta.tool_calls || []) {
				onEvent({ type: 'activity' });
				// A piece says which call it belongs to by its index; one that doesn't belongs to the last call,
				// unless it brings a new id.
				const last = calls.length - 1, fresh = part.id && last >= 0 && calls[last].id && calls[last].id !== part.id;
				const call = calls[part.index ?? (fresh ? last + 1 : Math.max(0, last))] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
				if (part.id) call.id = part.id;
				if (part.function?.name) call.function.name += part.function.name;
				if (part.function?.arguments) call.function.arguments += part.function.arguments;
			}
			if (choice.finish_reason) result.finishReason = choice.finish_reason;
		}
		if (!ended && !result.finishReason) throw error('SubQ disconnected before completing the answer', 0, 'network');
	} catch (cause) {
		if (cause.name === 'AbortError' || cause.status !== undefined) throw cause;
		if (!result.finishReason) throw error('network', 0, 'network');
	}
	result.toolCalls = calls.filter(call => call?.function.name);
	// A tool call cut off at the length limit is never run.
	if (result.finishReason === 'length') result.toolCalls = [];
	if (!FINISH.has(result.finishReason)) result.finishReason = result.toolCalls.length ? 'tool_calls' : 'stop';
	if (stale) result.stale = true;
	return result;
}

async function post(request, body, { signal, apiUrl = API_URL } = {}) {
	try {
		return await fetch(`${apiUrl}/chat/completions`, {
			method: 'POST', signal,
			headers: { ...headers(request.key), 'Content-Type': 'application/json', Accept: body.stream ? 'text/event-stream' : 'application/json' },
			body: JSON.stringify(body),
		});
	} catch (cause) {
		if (cause.name === 'AbortError') throw cause;
		throw error('network', 0, 'network');
	}
}

module.exports = { models, stream, convert, build, described, rowsOf, freeOf, groupOf, API_URL, KEY_HINT, FREE_UNTIL, SAVANT_CONTEXT };