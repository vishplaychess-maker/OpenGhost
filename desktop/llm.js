'use strict';

// Requests to OpenAI, Anthropic, OpenRouter and a local server run here in the main process: the Codex backend, the ChatGPT sign-in and the
// user's own computer are out of reach of the page.
// The page starts a run by id and gets its deltas, then the result or the error, back as events.
const { app, ipcMain } = require('electron');
const OpenAI = require('./openai');
const Claude = require('./anthropic');
const ChatGPT = require('./chatgpt');
const Grok = require('./grok');
const OpenRouter = require('./openrouter');
const Nvidia = require('./nvidia');
const Gemini = require('./gemini');
const Venice = require('./venice');
const IteraCompute = require('./iteracompute');
const Zro = require('./zro');
const Infron = require('./infron');
const TokenHarbor = require('./tokenharbor');
const Yeta = require('./yeta');
const WusRouter = require('./wusrouter');
const Coarena = require('./coarena');
const NaraRouter = require('./nararouter');
const CrowLLM = require('./crowllm');
const Refuseless = require('./refuseless');
const MillionSeek = require('./100milionseek');
const ModelUXAI = require('./modeluxai');
const CanTrust = require('./cantrust');
const SandBase = require('./sandbase');
const Groq = require('./groq');
const SubQ = require('./subq');
const OpenCode = require('./opencode');
const Copilot = require('./copilot');
const Local = require('./local');
const Prices = require('./prices');

const runs = new Map();
const ENGINES = { openai: OpenAI, chatgpt: OpenAI, grok: OpenAI, anthropic: Claude, openrouter: OpenRouter, 'opencode-go': OpenCode, opencode: OpenCode, copilot: Copilot, nvidia: Nvidia, gemini: Gemini, venice: Venice, iteracompute: IteraCompute, zro: Zro, infron: Infron, tokenharbor: TokenHarbor, yeta: Yeta, wusrouter: WusRouter, coarena: Coarena, nararouter: NaraRouter, crowllm: CrowLLM, refuseless: Refuseless, '100milionseek': MillionSeek, modeluxai: ModelUXAI, cantrust: CanTrust, sandbase: SandBase, groq: Groq, subq: SubQ, local: Local, custom: Local };
// The providers whose plan pays for the models, reached by a sign-in rather than a key.
const AUTH = { chatgpt: ChatGPT, grok: Grok };
const PROVIDERS = new Set(Object.keys(ENGINES));

const engine = provider => ENGINES[provider];

async function start(sender, id, request) {
 const controller = new AbortController();
 controller.sender = sender;
 runs.set(id, controller);
 const send = data => { if (!sender.isDestroyed()) sender.send('llm:event', { id, ...data }); };
 try {
  if (!PROVIDERS.has(request?.provider)) throw new Error('Unknown provider');
  const result = await engine(request.provider).stream(request, {
   signal: controller.signal,
   onEvent: send,
   chatgpt: ChatGPT.credentials,
   grok: Grok,
   version: app.getVersion(),
  });
  send({ type: 'done', result });
 } catch (error) {
  const aborted = controller.signal.aborted || error.name === 'AbortError';
  send({ type: 'error', aborted, status: error.status || 0, code: error.code || '', message: aborted ? '' : error.message });
 } finally {
  runs.delete(id);
 }
}

function register(fromApp) {
 ipcMain.on('llm:start', (event, id, request) => { if (fromApp(event)) start(event.sender, id, request); });
 ipcMain.on('llm:abort', (event, id) => { if (fromApp(event)) runs.get(id)?.abort(); });
 // `extra`: what a provider needs besides its key: the address of a service, the names of models written in by hand.
 ipcMain.handle('llm:models', async (event, provider, key, extra) => {
  if (!fromApp(event) || !PROVIDERS.has(provider)) return { models: [] };
  const address = typeof extra?.address === 'string' ? extra.address : '', names = Array.isArray(extra?.names) ? extra.names.filter(name => typeof name === 'string' && name).slice(0, 50) : [];
  try {
   return { models: await engine(provider).models({ provider, key, address, names }, { chatgpt: ChatGPT.credentials, grok: Grok, version: app.getVersion() }) };
  } catch (error) {
   return { error: { status: error.status || 0, code: error.code || '', message: error.message } };
  }
 });
 // A selected model's service tiers, without generating tokens or enumerating the whole catalogue's endpoints.
 ipcMain.handle('llm:speed', async (event, provider, key, model) => {
  if (!fromApp(event) || !PROVIDERS.has(provider) || typeof model !== 'string' || !model || model.length > 512 || typeof engine(provider)?.speed !== 'function') return { fast: false };
  try { return await engine(provider).speed({ key: typeof key === 'string' ? key : '', model }); }
  catch (error) { return { error: { status: error.status || 0, message: error.message } }; }
 });
 // What a provider tells of the account behind a key, where it tells anything.
 ipcMain.handle('llm:account', async (event, provider, key) => {
  if (!fromApp(event) || typeof engine(provider)?.account !== 'function') return null;
  try {
   return { account: await engine(provider).account({ provider, key }) };
  } catch (error) {
   return { error: error.message, status: error.status || 0 };
  }
 });
 // The sign-in of a plan: each provider has its own, and each is asked for by name.
 const auth = action => async (event, provider = 'chatgpt') => {
  const api = AUTH[provider];
  if (!fromApp(event) || !api) return { connected: false };
  try {
   return await action(api, event, provider);
  } catch (error) {
   return { ...(await api.status()), error: error.message };
  }
 };
 // Where models start to cost more for a long request (prices.js): asked for only while a chat saves that way.
 ipcMain.handle('llm:steps', async event => fromApp(event) ? Prices.steps() : { at: 0, models: {} });
 // The device flow's code is shown by the window that asked for the sign-in, while the browser holds the page.
 ipcMain.handle('auth:login', auth((api, event, provider) => api.login(info => {
  if (!event.sender.isDestroyed()) event.sender.send('auth:device', { provider, ...info });
 })));
 ipcMain.handle('auth:logout', auth(api => api.logout()));
 ipcMain.handle('auth:status', auth(api => api.status()));
 ipcMain.handle('auth:cancel', auth(async api => { api.cancel(); return api.status(); }));
 ipcMain.handle('auth:limits', async (event, provider = 'chatgpt') => {
  if (!fromApp(event) || provider !== 'chatgpt') return null;
  try {
   return { limits: await ChatGPT.limits() };
  } catch (error) {
   return { error: error.message, status: error.status || 0 };
  }
 });
 ipcMain.handle('copilot:status', async (event, extra) => {
  if (!fromApp(event)) return { connected: false };
  const key = typeof extra?.key === 'string' ? extra.key : '';
  const address = typeof extra?.address === 'string' ? extra.address : '';
  return Copilot.status({ key, address }, { version: app.getVersion() });
 });
 ipcMain.handle('copilot:disconnect', async event => {
  if (!fromApp(event)) return { connected: false };
  await Copilot.stop().catch(() => {});
  return { connected: false };
 });
}

function cancelAll() {
 for (const controller of runs.values()) controller.abort();
 ChatGPT.cancel();
 Grok.cancel();
 Copilot.stop().catch(() => {});
}

// Stops what one window asked for, when that window is gone and another goes on working.
function cancelFrom(sender) {
 for (const controller of runs.values()) if (controller.sender === sender) controller.abort();
}

module.exports = { register, cancelAll, cancelFrom };
