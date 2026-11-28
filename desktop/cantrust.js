'use strict';

// CanTrust: an OpenAI-compatible gateway at api.cantrustai.xyz, reached with an ordinary API key — the on-chain Canton
// payment its site also offers is optional and is not used here. The chat door is `/v1/chat/completions`. The catalogue
// is not on that door: `/v1/models` answers 404 with a key and without one, so the list is read from the two routes the
// site itself reads, `/api/models` (the picker's own catalogue: id, name, listed, kind, tier, window, answer room and a
// market price) and `/api/v1/models` (an OpenRouter-shaped copy that adds each model's modalities and the parameters it
// takes). Both are public, so neither weighs a key.
//
// Weighing the key is therefore a chat request for a model that does not exist. Authentication is answered before the
// model is looked up — measured: no header and an empty bearer both get 401 `Missing or invalid Authorization header`,
// a wrong key gets 401 `Invalid API key format`, and a key the door takes gets past both and is told only that the model
// is unknown. Nothing is generated, so the weighing spends no token.
//
// Six models are free forever and cost no credits: deepseek-v4.1-flash, glm-5.3-flash, claude-haiku-5.5, gpt-6-luna,
// mimo-v2.6-flash and hy3. Everything else is the same key against prepaid credits, discounted from the makers' prices.
// The market price on a free model is the makers' reference price, which the subsidy covers, so it is the catalogue's
// own free flag that says a model is free, never a positive price.

const API_URL = 'https://api.cantrustai.xyz/v1';
const CATALOGUE_URL = 'https://api.cantrustai.xyz/api/models';
const PRICING_URL = 'https://api.cantrustai.xyz/api/v1/models';
// The key's shape is not documented, so no shape is promised here and the field shows the generic one.
const KEY_HINT = 'A CanTrust key is made at cantrustai.xyz';
const NO_VISION = '[A picture was here, but the selected model can\'t see pictures]';
// Nothing here says what thinking levels a model takes, so the control offers the one level that says nothing.
const NONE = { efforts: ['none'], defaultEffort: 'none', thinking: 'none' };
// Rows that are not chats. This service sells image generation beside its chat models, and those rows are its own
// (`kind: "image"`), so the rule is a second guard for the names a catalogue sometimes gives them.
const NOT_CHAT = /embed|rerank|moderation|whisper|tts|stt|speech|transcri|audio|video|diffusion|flux|sdxl|(?<![a-z])guard|ocr|realtime|translat|seedream|muse-image|image/i;
const WAIT = 10000;

// The models the service documents as free forever, in the order its own pages name them.
const FREE_FOREVER = new Set([
	'deepseek/deepseek-v4.1-flash',
	'z-ai/glm-5.3-flash',
	'anthropic/claude-haiku-5.5',
	'openai/gpt-6-luna',
	'xiaomi/mimo-v2.6-flash',
	'tencent/hy3',
]);

// The six free models as the catalogue states them today, for a catalogue that cannot be read: no key is needed for the
// list, so this is the shape a new install still offers when the site itself is unreachable.
const FALLBACK = [
	{ id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', context: 1048576, output: 943718, vision: true },
	{ id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', context: 1048576, output: 943717, vision: true },
	{ id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5', context: 1000000, output: 128000, vision: true },
	{ id: 'openai/gpt-6-luna', name: 'GPT-6 Luna', context: 1050000, output: 128000, vision: true },
	{ id: 'xiaomi/mimo-v2.6-flash', name: 'MiMo V2.6 Flash', context: 1048576, output: 131072, vision: true },
	{ id: 'tencent/hy3', name: 'Hy3', context: 262144, output: 128000, vision: false },
];

const error = (message, status = 0, code = '') => Object.assign(new Error(message), { status, code });
const headers = key => ({ Authorization: `Bearer ${key}` });

// What a refusal says. The gateway answers in the OpenAI shape — `{error: {message, type, code}}` — and names a wrong
// key `invalid_api_key`; Caddy answers for the service when it is not there, and then there is no JSON at all.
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
	return error(detail || `CanTrust returned error ${response.status}`, response.status, code);
}

// A block from the protection in front is not the service turning a key down.
const blocked = (status, message) => status === 403 && /cloudflare|challenge|access denied|blocked|sorry/i.test(String(message));

// Free only on evidence: the catalogue's own free flag, a price that is nothing on both sides, or one of the six models
// the service documents as free forever. A paid tier is never free, whatever its market price says.
function freeOf(model, site = null) {
	const tier = String(site?.tier ?? model?.tier ?? '').trim().toLowerCase();
	if (tier === 'paid') return false;
	if (tier === 'free') return true;
	if (model?.free === true || model?.is_free === true || model?.free_tier === true) return true;
	if (FREE_FOREVER.has(String(model?.id || ''))) return true;
	const price = model?.pricing;
	if (!price || typeof price !== 'object') return false;
	const sides = ['prompt', 'completion', 'input', 'output', 'input_per_m', 'output_per_m', 'cached_input', 'cached_input_per_m', 'inputPerMToken', 'outputPerMToken']
		.map(side => Number(price[side])).filter(Number.isFinite);
	return sides.length > 0 && sides.every(side => side === 0);
}

// Which models a key could not use as a chat: one that turned down tools is asked without them from then on, and one
// that turned down a picture is known not to see.
const noTools = new Set(), noPictures = new Set();

// The maker behind an id. The id leads with the maker's path (`z-ai/glm-5.3-flash`), and the model's own head names it
// too (`glm`, `claude`, `gpt`, `mimo`, `hy3`), so both are read — the same names each family goes by.
const MAKERS = {
	deepseek: 'DeepSeek', glm: 'Z.ai', 'z-ai': 'Z.ai', claude: 'Anthropic', anthropic: 'Anthropic', gpt: 'OpenAI', openai: 'OpenAI',
	mimo: 'Xiaomi', xiaomi: 'Xiaomi', hy3: 'Tencent', hy4: 'Tencent', tencent: 'Tencent', step: 'StepFun', stepfun: 'StepFun',
	mistral: 'Mistral AI', mistralai: 'Mistral AI', qwen: 'Qwen', grok: 'xAI', 'x-ai': 'xAI', kimi: 'Moonshot AI',
	moonshotai: 'Moonshot AI', muse: 'Meta', meta: 'Meta', gemini: 'Google', google: 'Google', minimax: 'MiniMax',
	seedream: 'ByteDance', bytedance: 'ByteDance', flux: 'Black Forest Labs', 'black-forest-labs': 'Black Forest Labs',
};
function groupOf(model) {
	const owner = String(model?.owned_by || '').trim();
	if (owner && !/^cantrust/i.test(owner)) return owner;
	const id = String(model?.id || '');
	const vendor = id.split('/')[0].toLowerCase();
	const head = id.split('/').pop().split(/[-_.]/)[0].toLowerCase();
	if (MAKERS[vendor] && head === vendor) return MAKERS[vendor];
	const named = Object.keys(MAKERS).find(maker => head === maker || head.startsWith(maker));
	return MAKERS[named] || MAKERS[vendor] || '';
}

// The name the catalogue gives, without the maker prefix the richer copy carries ("Anthropic: Claude Haiku 5.5").
const nameOf = (model, site) => String(site?.name || model?.name || model?.id || '').replace(/^[^:]{1,40}:\s*/, '');

function described(model, site = null) {
	const modalities = model?.architecture?.input_modalities;
	const parameters = model?.supported_parameters;
	return {
		id: `cantrust:${model.id}`,
		provider: 'cantrust',
		api: model.id,
		name: nameOf(model, site),
		group: groupOf(model),
		context: Number(site?.contextLength ?? model?.context_length ?? model?.context) || 0,
		output: Number(site?.maxCompletionTokens ?? model?.top_provider?.max_completion_tokens ?? model?.output) || 0,
		// What the catalogue states; a list that states nothing is not taken to see pictures.
		vision: Array.isArray(modalities) ? modalities.includes('image') : model?.vision === true,
		// The agent's tools are offered where the list does not say otherwise: one that turns them down is asked again
		// without them, and the app is told so.
		tools: Array.isArray(parameters) ? parameters.includes('tools') : model?.tools !== false,
		free: freeOf(model, site),
		...NONE,
	};
}

// A model only its name is known of: one the list does not hold, which the user wrote in by hand.
const byHand = api => described({ id: api });

// The site's catalogue and the richer copy, joined by id. Rows the site hides, image rows and repeats never reach the
// chat picker; everything else does, free models marked free and premium ones not.
function rowsOf(site, rich) {
	const listed = Array.isArray(site?.models) ? site.models : [];
	const priced = Array.isArray(rich?.data) ? rich.data : [];
	const detailed = new Map(priced.filter(row => row && typeof row.id === 'string' && row.id).map(row => [row.id, row]));
	const source = listed.length ? listed : priced;
	const seen = new Set(), out = [];
	for (const row of source) {
		const id = String(row?.id || '');
		if (!id || seen.has(id)) continue;
		if (row.listed === false) continue;
		if (row.kind && String(row.kind).toLowerCase() !== 'text') continue;
		const extra = detailed.get(id) || null;
		const outputs = extra?.architecture?.output_modalities;
		if (Array.isArray(outputs) && outputs.includes('image') && !outputs.includes('text')) continue;
		if (NOT_CHAT.test(id)) continue;
		seen.add(id);
		out.push(described(extra || row, listed.length ? row : null));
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

// A model that does not exist lets authentication answer before generation: 401 and 403 are the key turned down, and
// anything else — an unknown model, a busy door — is a key that was let through.
const PROBE = '__openghost_key_probe__';
async function takes(key, { apiUrl = API_URL } = {}) {
	const response = await post({ key }, { model: PROBE, messages: [{ role: 'user', content: 'key check' }], max_tokens: 1, stream: false }, { signal: AbortSignal.timeout(WAIT), apiUrl });
	if (response.ok) return;
	const problem = await failure(response);
	if (blocked(problem.status, problem.message)) throw error('CanTrust’s web protection refused this request. Try again in a little while.', 403);
	if (problem.status === 401 || problem.status === 403) throw problem;
}

// The models the key may chat with, as the service lists them, then the ones the user named that it does not hold.
async function models({ key, names = [] }, { apiUrl = API_URL, catalogueUrl = CATALOGUE_URL, pricingUrl = PRICING_URL } = {}) {
	const secret = String(key || '').trim();
	// An empty field is never checked. A space pasted into the field is turned back here rather than sent as a key.
	if (!secret) throw error('CanTrust wants its free key before any model can be read.', 400, 'key');
	const hand = [...new Set(names)].filter(id => typeof id === 'string' && id && !NOT_CHAT.test(id)).map(byHand);
	// The list is public, so it is read while the key is weighed; only the weighing can turn the key down.
	const [site, rich, weighed] = await Promise.allSettled([catalogueOf(catalogueUrl), catalogueOf(pricingUrl), takes(secret, { apiUrl })]);
	if (weighed.status === 'rejected') throw weighed.reason;
	const listed = rowsOf(site.status === 'fulfilled' ? site.value : null, rich.status === 'fulfilled' ? rich.value : null);
	const rows = listed.length ? listed : FALLBACK.map(model => described(model));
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
			try { event = JSON.parse(data); } catch { throw error('CanTrust sent an invalid streaming response.', 0, 'network'); }
			yield event;
		}
	}
	const line = buffer.trimEnd();
	if (line.startsWith('data:')) {
		const data = line.slice(5).trim();
		if (data === '[DONE]') yield STREAM_DONE;
		else if (data) {
			let event;
			try { event = JSON.parse(data); } catch { throw error('CanTrust sent an invalid streaming response.', 0, 'network'); }
			yield event;
		}
	}
}

// A model that sees no picture, calls no tools or takes no usage word says so only when it is sent one: it is then
// asked again without it, and the list is read anew so the app knows too.
async function asking(request, send) {
	const model = request.model;
	const pictured = request.vision === true && request.messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'));
	const asked = { pictures: pictured && !noPictures.has(model), tools: !noTools.has(model) && !!request.tools?.length, usage: true };
	let stale = false;
	for (;;) {
		const response = await send(asked);
		if (response.ok) return { response, stale };
		const problem = await failure(response);
		if (blocked(problem.status, problem.message)) throw error('CanTrust’s web protection refused this request. Try again in a little while.', 403);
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
			if (event.error) throw error(event.error.message || 'CanTrust stopped the answer', Number(event.error.status) || 0, String(event.error.code || ''));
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
		if (!ended && !result.finishReason) throw error('CanTrust disconnected before completing the answer', 0, 'network');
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

module.exports = { models, stream, convert, build, described, rowsOf, freeOf, groupOf, API_URL, CATALOGUE_URL, PRICING_URL, KEY_HINT };
