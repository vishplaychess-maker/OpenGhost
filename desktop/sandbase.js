'use strict';

// SandBase: an OpenAI-compatible gateway at api.sandbase.ai, one door over a large catalogue of chat models, data APIs
// and generators. The chat door is `/v1/chat/completions`, and `/v1/models` answers 401 to no key and to a wrong key, so
// reading that list is also a way to weigh a key without generating anything. The picker's catalogue is public at
// `/api/models`: 2,856 rows, of which 131 are enabled chat LLMs. It names each model by its full id (`vendor/model`,
// with a `:free` suffix on the one free model), states its window, vendor and capabilities, and gives the per-million
// token prices on both sides. A price of nothing on both sides is the only evidence of a free chat model here; there is
// no free flag on these rows. The separate `free_quota_eligible` flag belongs to the data APIs (100 calls a day), not
// to chat models, and is never read as a free chat model.
//
// Measured when this provider was added: the free row is `deepseek/deepseek-v4.1-flash:free`, priced 0/0. The plain
// `deepseek/deepseek-v4.1-flash` is priced 0.3/1.2, and the slugs `deepseek-v4-flash-free` and
// `deepseek-v4.1-flash-free` (the latter is the free row's slug, not its id) do not name separate models in the
// catalogue. Free DeepSeek access is promotional and may end; a model the catalogue stops pricing at zero is no longer
// marked free on the next read.

const API_URL = 'https://api.sandbase.ai/v1';
const CATALOGUE_URL = 'https://api.sandbase.ai/api/models';
// The site's own quick start shows the shape: `api_key="sb-..."`.
const KEY_HINT = 'A SandBase key begins with sb- - make one at sandbase.ai';
const NO_VISION = '[A picture was here, but the selected model can\'t see pictures]';
// Nothing here says what thinking levels a model takes, so the control offers the one level that says nothing.
const NONE = { efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
// The catalogue carries the kind on each row, so this is a second guard for an id that names a generator or an API.
const NOT_CHAT = /embed|rerank|moderation|whisper|tts|stt|speech|transcri|audio|video|diffusion|flux|sdxl|(?<![a-z])guard|ocr|realtime|translat|image|seedream|muse-image/i;
const WAIT = 10000;

// The free row and two priced neighbours as the catalogue states them today, for a catalogue that cannot be read.
const FALLBACK = [
	{ name: 'deepseek/deepseek-v4.1-flash:free', display_name: 'DeepSeek: DeepSeek V4.1 Flash (free)', vendor: 'DeepSeek', context_length: 1048576, capability_tags: ['chat', 'vision', 'reasoning', 'function_calling'], model_card: { prompt_token_price: '0', completion_token_price: '0' } },
	{ name: 'deepseek/deepseek-v4.1-flash', display_name: 'DeepSeek: DeepSeek V4.1 Flash', vendor: 'DeepSeek', context_length: 1048576, capability_tags: ['chat', 'vision', 'reasoning', 'function_calling'], model_card: { prompt_token_price: '0.3', completion_token_price: '1.2' } },
	{ name: 'openai/gpt-6-luna', display_name: 'OpenAI: GPT-6 Luna', vendor: 'OpenAI', context_length: 1050000, capability_tags: ['chat', 'vision', 'reasoning', 'function_calling'], model_card: { prompt_token_price: '0.1', completion_token_price: '0.5' } },
];

const error = (message, status = 0, code = '') => Object.assign(new Error(message), { status, code });
const headers = key => ({ Authorization: `Bearer ${key}` });

// This door answers in two shapes: its own `{"error":"invalid API key"}` and the OpenAI `{"error":{message,code}}`.
// Cloudflare answers for the service when it blocks a request, and then there is no JSON at all.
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
	return error(detail || `SandBase returned error ${response.status}`, response.status, code);
}

// A block from the protection in front is not the service turning a key down.
const blocked = (status, message) => status === 403 && /cloudflare|challenge|access denied|blocked|sorry/i.test(String(message));

// Free only on evidence: an explicit flag on the row, or prices stated as nothing on both sides. A price that is absent
// is not a price of nothing, and the data APIs' free daily quota is not a chat model being free.
function freeOf(model) {
	if (model?.free === true || model?.is_free === true || model?.free_tier === true) return true;
	if (model?.tier === 'paid' || model?.paid === true) return false;
	const price = model?.model_card && typeof model.model_card === 'object' ? model.model_card : model?.pricing;
	if (!price || typeof price !== 'object') return false;
	const sides = ['prompt_token_price', 'completion_token_price', 'prompt', 'completion', 'input_per_m', 'output_per_m', 'input', 'output']
		.filter(side => price[side] !== null && price[side] !== undefined && price[side] !== '')
		.map(side => Number(price[side])).filter(Number.isFinite);
	return sides.length > 0 && sides.every(side => side === 0);
}

// Which models a key could not use as a chat: one that turned down tools is asked without them from then on, and one
// that turned down a picture is known not to see.
const noTools = new Set(), noPictures = new Set();

// The maker behind an id. The catalogue names the vendor on each row; where a row or a hand-written id names none, the
// head of the id does — `deepseek/...`, `anthropic/...`, `openai/...`, `google/...` and so on.
const MAKERS = {
	deepseek: 'DeepSeek', anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', gemini: 'Google',
	glm: 'Z.ai', 'z-ai': 'Z.ai', kimi: 'Moonshot AI', moonshotai: 'Moonshot AI', minimax: 'MiniMax',
	mimo: 'Xiaomi', xiaomi: 'Xiaomi', hy: 'Tencent', hy3: 'Tencent', tencent: 'Tencent', qwen: 'Qwen',
	alibaba: 'Qwen', grok: 'xAI', 'x-ai': 'xAI', llama: 'Meta', meta: 'Meta', mistral: 'Mistral AI',
	step: 'StepFun', stepfun: 'StepFun', muse: 'Meta', seedream: 'ByteDance', bytedance: 'ByteDance',
	flux: 'Black Forest Labs', 'black-forest-labs': 'Black Forest Labs', typesafe: 'TypeSafe',
};
const VENDORS = {
	'Z-Ai': 'Z.ai', Moonshotai: 'Moonshot AI', Minimax: 'MiniMax', Stepfun: 'StepFun',
	Bytedance: 'ByteDance', Alibaba: 'Qwen', xAI: 'xAI', Meta: 'Meta', Google: 'Google',
};
function groupOf(model) {
	const vendor = String(model?.vendor || model?.owned_by || '').trim();
	if (vendor && !/^sandbase/i.test(vendor)) return VENDORS[vendor] || vendor;
	const id = String(model?.id || model?.name || '');
	const path = id.split('/');
	const prefix = (path.length > 1 ? path[0] : '').toLowerCase();
	if (MAKERS[prefix]) return MAKERS[prefix];
	const head = (path.at(-1) || '').split(/[-_.]/)[0].toLowerCase();
	return MAKERS[head] || '';
}

// The catalogue's display name repeats the vendor ("Anthropic: Claude Opus 5.5"); the picker already shows the company.
const nameOf = (model, api) => String(model?.display_name || model?.name || api || '').replace(/^[^:]{1,40}:\s*/, '') || api;

function described(model) {
	const api = String(model?.name || model?.id || '');
	const tags = Array.isArray(model?.capability_tags) ? model.capability_tags : null;
	return {
		id: `sandbase:${api}`,
		provider: 'sandbase',
		api,
		name: nameOf(model, api),
		group: groupOf(model),
		context: Number(model?.context_length ?? model?.context) || 0,
		// The catalogue states a window but no answer room, so none is invented.
		output: Number(model?.max_completion_tokens ?? model?.output) || 0,
		vision: tags ? tags.includes('vision') || tags.includes('image') : model?.vision === true,
		tools: tags ? tags.includes('function_calling') : model?.tools !== false,
		free: freeOf(model),
		...NONE,
	};
}

// A model only its name is known of: one the catalogue does not hold, which the user wrote in by hand.
const byHand = api => described({ id: api, name: api });

// Rows that are not chats never reach the picker: the catalogue's own kind and capability tags say so first. The free
// row keeps its `:free` suffix, which is the id the chat door takes.
function rowsOf(catalogue) {
	const rows = Array.isArray(catalogue?.data) ? catalogue.data : Array.isArray(catalogue?.models) ? catalogue.models : [];
	const seen = new Set(), out = [];
	for (const row of rows) {
		const api = String(row?.name || row?.id || '');
		if (!api || seen.has(api)) continue;
		if (row.type && String(row.type).toLowerCase() !== 'llm') continue;
		if (row.enabled === false) continue;
		const tags = Array.isArray(row.capability_tags) ? row.capability_tags : null;
		if (tags && !tags.includes('chat')) continue;
		if (NOT_CHAT.test(api)) continue;
		seen.add(api);
		out.push(described(row));
	}
	return out;
}

async function catalogueOf(url) {
	try {
		const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(WAIT) });
		if (!response.ok) return null;
		return await response.json().catch(() => null);
	} catch {
		return null;
	}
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

// `/v1/models` is a plain read, and this service answers it 401 to a missing or wrong key. 401 and 403 say the key was
// turned down; anything else — a busy door, a protection in front — is not a verdict on the key.
async function takes(key, { apiUrl = API_URL } = {}) {
	let response;
	try {
		response = await fetch(`${apiUrl}/models`, { headers: headers(key), signal: AbortSignal.timeout(WAIT) });
	} catch (cause) {
		if (cause.name === 'AbortError') throw cause;
		throw error('network', 0, 'network');
	}
	if (response.ok) return;
	const problem = await failure(response);
	if (blocked(problem.status, problem.message)) throw error('SandBase’s web protection refused this request. Try again in a little while.', 403);
	if (problem.status === 401 || problem.status === 403) throw problem;
}

// The models the key may chat with, as the catalogue lists them, then the ones the user named that it does not hold.
async function models({ key, names = [] }, { apiUrl = API_URL, catalogueUrl = CATALOGUE_URL } = {}) {
	const secret = String(key || '').trim();
	// An empty field is never checked. A space pasted into the field is turned back here rather than sent as a key.
	if (!secret) throw error('SandBase wants its key before any model can be read.', 400, 'key');
	const hand = [...new Set(names)].filter(id => typeof id === 'string' && id && !NOT_CHAT.test(id)).map(byHand);
	// The catalogue is public, so it is read while the key is weighed; only the weighing can turn the key down.
	const [catalogue, weighed] = await Promise.allSettled([catalogueOf(catalogueUrl), takes(secret, { apiUrl })]);
	if (weighed.status === 'rejected') throw weighed.reason;
	const listed = rowsOf(catalogue.status === 'fulfilled' ? catalogue.value : null);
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
	// The tokens used come with the answer's last event by themselves, where the model takes the word for it.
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
			try { event = JSON.parse(data); } catch { throw error('SandBase sent an invalid streaming response.', 0, 'network'); }
			yield event;
		}
	}
	const line = buffer.trimEnd();
	if (line.startsWith('data:')) {
		const data = line.slice(5).trim();
		if (data === '[DONE]') yield STREAM_DONE;
		else if (data) {
			let event;
			try { event = JSON.parse(data); } catch { throw error('SandBase sent an invalid streaming response.', 0, 'network'); }
			yield event;
		}
	}
}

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
		if (blocked(problem.status, problem.message)) throw error('SandBase’s web protection refused this request. Try again in a little while.', 403);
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
			if (event.error) throw error(event.error?.message || event.error || 'SandBase stopped the answer', Number(event.error?.status) || 0, String(event.error?.code || ''));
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
				// A piece says which call it belongs to by its index; one that doesn't belongs to the last call, unless it
				// brings a new id.
				const last = calls.length - 1, fresh = part.id && last >= 0 && calls[last].id && calls[last].id !== part.id;
				const call = calls[part.index ?? (fresh ? last + 1 : Math.max(0, last))] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
				if (part.id) call.id = part.id;
				if (part.function?.name) call.function.name += part.function.name;
				if (part.function?.arguments) call.function.arguments += part.function.arguments;
			}
			if (choice.finish_reason) result.finishReason = choice.finish_reason;
		}
		if (!ended && !result.finishReason) throw error('SandBase disconnected before completing the answer', 0, 'network');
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

module.exports = { models, stream, convert, build, described, rowsOf, freeOf, groupOf, API_URL, CATALOGUE_URL, KEY_HINT };
