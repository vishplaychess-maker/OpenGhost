'use strict';

// Groq: the models Groq runs on its own LPUs, reached over the OpenAI Chat Completions door at
// api.groq.com/openai/v1. A key made at console.groq.com is free to use within the account's daily request and
// rate limits (1,000 requests a day, 30 a minute when this provider was added), and that tier covers every chat
// model the service lists: no model is priced apart, so each row the picker offers is marked free. `/models` is a
// plain read that answers 401 to a missing or wrong key, so reading the list is also a way to weigh a key without
// generating anything.
//
// Groq's list states each row's window (`context_window`) and the most it will answer (`max_completion_tokens`),
// which is more than most OpenAI-style gateways tell, so both are carried as they are given. The list also holds
// speech models (Whisper, PlayAI TTS) and safety classifiers (Llama Guard); those are not chats and never reach
// the picker. Vision is named in the id, as Groq says nothing else about it.

const API_URL = 'https://api.groq.com/openai/v1';
const KEY_HINT = 'A Groq key begins with gsk- - make one at console.groq.com';
const NO_VISION = '[A picture was here, but the selected model can\'t see pictures]';
// Nothing here says what thinking levels a model takes, so the control offers the one level that says nothing.
const NONE = { efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
// The list carries speech makers and safety classifiers beside the chats; they are told apart by name, as Groq
// states no kind on the row.
const NOT_CHAT = /whisper|playai|tts|stt|speech|transcri|audio|embed|rerank|moderation|guard|safety|prompt-?guard/i;
// The names Groq gives the models that see pictures: the Llama 4 pair, the Llama 3.2 vision previews and the
// Qwen vision rows.
const SEES = /vision|scout|maverick|llama-4|qwen3?-vl|(^|[/-])vl([-/]|$)/i;

// The free tier's own catalogue as Groq states it today, for a list that cannot be read. Every row here is a chat
// the free tier covers; the windows are the ones Groq gives.
const FALLBACK = [
	{ id: 'llama-3.1-8b-instant', owned_by: 'Meta', context_window: 131072, max_completion_tokens: 131072 },
	{ id: 'llama-3.3-70b-versatile', owned_by: 'Meta', context_window: 131072, max_completion_tokens: 32768 },
	{ id: 'meta-llama/llama-4-scout-17b-16e-instruct', owned_by: 'Meta', context_window: 131072, max_completion_tokens: 8192 },
	{ id: 'openai/gpt-oss-120b', owned_by: 'OpenAI', context_window: 131072, max_completion_tokens: 65536 },
	{ id: 'openai/gpt-oss-20b', owned_by: 'OpenAI', context_window: 131072, max_completion_tokens: 65536 },
];

const error = (message, status = 0, code = '') => Object.assign(new Error(message), { status, code });
const headers = key => ({ Authorization: `Bearer ${key}` });

// Groq answers as the OpenAI API does (`error.message`, `error.code`), and Cloudflare answers for the service when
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
	return error(detail || `Groq returned error ${response.status}`, response.status, code);
}

// A block from the protection in front is not the service turning a key down.
const blocked = (status, message) => status === 403 && /cloudflare|challenge|access denied|blocked|sorry/i.test(String(message));

// The company behind an id. Groq names it on the row (`owned_by`); where a row names none, the head of the id does.
const MAKERS = {
	meta: 'Meta', 'meta-llama': 'Meta', openai: 'OpenAI', qwen: 'Alibaba', moonshotai: 'Moonshot AI',
	deepseek: 'DeepSeek', google: 'Google', mistralai: 'Mistral AI', groq: 'Groq', 'allam-2': 'Saudi Data & AI Authority',
};
const titled = slug => slug.split(/[-_]/).filter(Boolean).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
function groupOf(model) {
	const owner = String(model?.owned_by || '').trim();
	if (owner && !/^groq$/i.test(owner)) return owner;
	const id = String(model?.id || '');
	const prefix = id.includes('/') ? id.split('/')[0].toLowerCase() : '';
	return MAKERS[prefix] || (owner ? 'Groq' : '');
}

// The picker already shows the company, so a name that repeats it is cut back to the model's own words.
const nameOf = (model, api) => String(model?.name || api || '').replace(/^[^:]{1,40}:\s*/, '') || api;

function described(model) {
	const api = String(model?.id || model?.name || '');
	return {
		id: `groq:${api}`,
		provider: 'groq',
		api,
		name: nameOf(model, api),
		group: groupOf(model),
		// Groq states both on the row; a hand-written id has neither, and none is invented.
		context: Number(model?.context_window ?? model?.context_length ?? model?.context) || 0,
		output: Number(model?.max_completion_tokens ?? model?.output) || 0,
		vision: SEES.test(api),
		tools: model?.tools !== false,
		// The free tier covers every chat model Groq lists; there is no per-model price to weigh.
		free: true,
		...NONE,
	};
}

// A model only its name is known of: one the list does not hold, which the user wrote in by hand.
const byHand = api => described({ id: api });

// Rows that are not chats never reach the picker: the list states no kind, so the name tells them apart.
function rowsOf(list) {
	const rows = Array.isArray(list?.data) ? list.data : Array.isArray(list?.models) ? list.models : [];
	const seen = new Set(), out = [];
	for (const row of rows) {
		const api = String(row?.id || row?.name || '');
		if (!api || seen.has(api) || NOT_CHAT.test(api) || row?.active === false) continue;
		seen.add(api);
		out.push(described(row));
	}
	return out;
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

// The models the key may chat with, as Groq lists them, then the ones the user named that it does not hold.
async function models({ key, names = [] }, { apiUrl = API_URL } = {}) {
	const secret = String(key || '').trim();
	// An empty field is never checked. A space pasted into the field is turned back here rather than sent as a key.
	if (!secret) throw error('Groq wants its key before any model can be read.', 400, 'key');
	const hand = [...new Set(names)].filter(id => typeof id === 'string' && id && !NOT_CHAT.test(id)).map(byHand);
	let listed = [];
	try {
		const response = await fetch(`${apiUrl}/models`, { headers: headers(secret), signal: AbortSignal.timeout(10000) });
		if (response.ok) listed = rowsOf(await response.json().catch(() => null));
		else {
			const problem = await failure(response);
			if (blocked(problem.status, problem.message)) throw error('Groq’s web protection refused this request. Try again in a little while.', 403);
			// A key Groq does not take must be seen as that, even with models named by hand.
			if (problem.status === 401 || problem.status === 403) throw problem;
			// Anything else — a busy door, a protection in front — is not a verdict on the key: the catalogue Groq
			// gave the last time stands in, as it does when no list could be read at all.
		}
	} catch (cause) {
		if (cause.name === 'AbortError') throw cause;
		if (cause.status !== undefined) throw cause;
		// No answer at all: the key was never judged, so hand-written names still stand, and the remembered
		// catalogue gives the picker something to show. With nothing to show either, say the door is unreachable.
		if (!hand.length) throw error('network', 0, 'network');
	}
	const rows = listed.length ? listed : FALLBACK.map(described);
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
	// A temperature is only sent when the model is not thinking: a reasoning model rejects it, and a profile's
	// temperature is a wish about a plain answer, not about a thought.
	if (typeof request.temperature === 'number' && (!request.effort || request.effort === 'none')) body.temperature = request.temperature;
	// The tokens used come with the answer's last event by themselves, where the model takes the word for it.
	if (asked.usage) body.stream_options = { include_usage: true };
	// Groq names the answer's room `max_completion_tokens`; `max_tokens` is the older word it still takes.
	const room = request.maxTokens ? (request.output ? Math.min(request.maxTokens, request.output) : request.maxTokens) : 0;
	if (room) body.max_completion_tokens = room;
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
			try { event = JSON.parse(data); } catch { throw error('Groq sent an invalid streaming response.', 0, 'network'); }
			yield event;
		}
	}
	const line = buffer.trimEnd();
	if (line.startsWith('data:')) {
		const data = line.slice(5).trim();
		if (data === '[DONE]') yield STREAM_DONE;
		else if (data) {
			let event;
			try { event = JSON.parse(data); } catch { throw error('Groq sent an invalid streaming response.', 0, 'network'); }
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
		if (blocked(problem.status, problem.message)) throw error('Groq’s web protection refused this request. Try again in a little while.', 403);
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
	const { response, stale } = await asking(request, asked => post(request, build(request, asked), { signal, apiUrl }));
	const calls = [], result = { content: '', reasoning: '', toolCalls: [], finishReason: null, usage: null };
	let ended = false;
	try {
		for await (const event of events(response.body)) {
			if (event === STREAM_DONE) { ended = true; break; }
			// A model can fail mid-answer: the stream then carries the error instead of an HTTP status.
			if (event.error) throw error(event.error?.message || 'Groq stopped the answer', Number(event.error?.status) || 0, String(event.error?.code || ''));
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
		if (!ended && !result.finishReason) throw error('Groq disconnected before completing the answer', 0, 'network');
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

module.exports = { supports_temperature: true, models, stream, convert, build, described, rowsOf, groupOf, API_URL, KEY_HINT };
