(() => {
'use strict';

// Voice input for Skydive-style computer control: the browser's own speech recognition (webkitSpeechRecognition) listens,
// interim words show in a small floating mic at the bottom right and in the chat field as they come, and a pause of two
// seconds sends what was heard through the same composer send path as typing (so tools, approvals and the active chat
// all stay exactly as they are). The main process (desktop/voice-input.js) keeps the settings and the global shortcut
// and tells this page when to start or stop.
const DEFAULT_SETTINGS = { on: true, shortcut: 'Ctrl+Shift+V', language: 'en-US', continuous: true, threshold: 15 };
const SILENCE_MS = 2000;
const TEST_MS = 10000;
const ERROR_MS = 5000;
const TICK_MS = 100;
const TOGGLE_GUARD = 220;

const t = (key, params) => (window.I18n ? window.I18n.t(key, params) : ({
 'voice.via': 'via voice',
 'voice.error.understand': 'Could not understand, please try again',
 'voice.error.unsupported': 'Speech recognition is not available in this window.',
 'voice.error.denied': 'Microphone access was denied.',
 'voice.error.network': 'Speech recognition is unavailable.',
 'voice.listening': 'Listening…',
 'voice.toggle': 'Voice input',
}[key] || key));

function resolveLanguage(code) {
 if (!code || code === 'auto') {
  const own = window.openghost?.languages || [];
  return own[0] || navigator.language || 'en-US';
 }
 return code;
}

// Whether a keyboard event is the combination written as Electron names it (Ctrl+Shift+V and the like).
function matchesShortcut(event, shortcut) {
 if (typeof shortcut !== 'string' || !shortcut) return false;
 const parts = shortcut.split('+'), key = parts.pop();
 const need = { ctrl: false, alt: false, shift: false, meta: false };
 for (const part of parts) {
  if (part === 'Ctrl' || part === 'Control' || part === 'CommandOrControl' || part === 'CmdOrCtrl') need.ctrl = true;
  else if (part === 'Alt' || part === 'Option') need.alt = true;
  else if (part === 'Shift') need.shift = true;
  else if (part === 'Command' || part === 'Super' || part === 'Meta') need.meta = true;
  else return false;
 }
 const wanted = key.length === 1 ? key.toUpperCase() : key;
 const names = { Space: ' ', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' };
 let hit = false;
 if (key.length === 1) {
  hit = (event.key || '').toUpperCase() === wanted || event.code === 'Key' + wanted || event.code === 'Digit' + wanted;
 } else if (/^F\d+$/.test(key)) hit = event.key === key;
 else hit = event.key === (names[key] || key);
 return hit && !!event.ctrlKey === need.ctrl && !!event.altKey === need.alt && !!event.shiftKey === need.shift && !!event.metaKey === need.meta;
}

class VoiceController {
 constructor(options = {}) {
  this.options = options || {};
  this.bridge = this.options.bridge || null;
  this.settings = { ...DEFAULT_SETTINGS, ...(this.options.settings || {}) };
  this.silenceMs = Number(this.options.silenceMs) > 0 ? Number(this.options.silenceMs) : SILENCE_MS;
  this.testMs = Number(this.options.testMs) > 0 ? Number(this.options.testMs) : TEST_MS;
  this.session = null;
  this.rec = null;
  this.ticker = 0;
  this.errorTimer = 0;
  this.stream = null;
  this.audioCtx = null;
  this.analyser = null;
  this.samples = null;
  this.finalText = '';
  this.interimText = '';
  this.lastVoiceAt = 0;
  this.lastToggle = 0;
  this.ensureUI();
  this.bindEvents();
  this.load();
 }

 ensureUI() {
  const dock = document.createElement('div');
  dock.className = 'voice-dock';
  dock.hidden = true;
  dock.dataset.state = 'idle';
  dock.innerHTML = `
   <div class="voice-panel">
    <div class="voice-text" role="status" aria-live="polite"><span class="voice-status"></span><span class="voice-final"></span><span class="voice-interim"></span></div>
    <div class="voice-error" role="alert"></div>
   </div>
   <button type="button" class="voice-mic" aria-label="${t('voice.toggle')}">
    <span class="voice-pulse" aria-hidden="true"></span>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 10.5a6.5 6.5 0 0 0 13 0"/><path d="M12 17v4M8.5 21h7"/></svg>
   </button>`;
  document.body.append(dock);
  this.dock = dock;
  this.statusEl = dock.querySelector('.voice-status');
  this.finalEl = dock.querySelector('.voice-final');
  this.interimEl = dock.querySelector('.voice-interim');
  this.errorEl = dock.querySelector('.voice-error');
  this.mic = dock.querySelector('.voice-mic');
  this.statusEl.textContent = t('voice.listening');
  this.mic.addEventListener('click', event => {
   event.preventDefault();
   if (this.session) this.stop();
  });
 }

 bindEvents() {
  this.onKeyDown = event => {
   if (event.defaultPrevented || event.repeat || event.isComposing) return;
   if (!matchesShortcut(event, this.settings.shortcut)) return;
   event.preventDefault();
   this.toggle();
  };
  window.addEventListener('keydown', this.onKeyDown, true);
  if (!this.bridge) return;
  this.bridge.onToggle?.(() => this.toggle());
  this.bridge.onChange?.(state => {
   if (!state) return;
   const was = this.settings.on;
   this.paintSettings(state);
   if (was && state.on === false && this.session) this.stop({ cancel: true });
  });
 }

 load() {
  if (!this.bridge?.get) return;
  this.bridge.get().then(state => { if (state) this.paintSettings(state); }).catch(() => {});
 }

 paintSettings(state) {
  if (!state || typeof state !== 'object') return;
  this.settings = { ...this.settings, ...state };
  if (!this.settings.shortcut) this.settings.shortcut = DEFAULT_SETTINGS.shortcut;
  if (Array.isArray(state.languages)) this.languages = state.languages;
  if (Number(state.silenceMs) > 0) this.silenceMs = Number(state.silenceMs);
  if (Number(state.testMs) > 0) this.testMs = Number(state.testMs);
  if (this.mic) this.mic.title = this.settings.shortcut || '';
  this.options.onSettings?.(this.settings);
 }

 get listening() {
  return !!this.session;
 }

 recognitionClass() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
 }

 toggle() {
  const now = Date.now();
  if (now - this.lastToggle < TOGGLE_GUARD) return;
  this.lastToggle = now;
  if (this.session) this.stop();
  else this.start();
 }

 start(options = {}) {
  const test = !!options.test;
  if (this.session) return false;
  if (!test && !this.settings.on) return false;
  const Recognition = this.recognitionClass();
  if (!Recognition) {
   const error = t('voice.error.unsupported');
   if (test) this.emitTest({ phase: 'done', error });
   else this.showError(error);
   return false;
  }
  const baseText = test ? '' : String(this.options.baseText?.() ?? '');
  const session = { test, startedAt: Date.now(), baseText, stopping: false, finishing: false, lastSeconds: -1 };
  this.session = session;
  this.finalText = '';
  this.interimText = '';
  this.lastVoiceAt = Date.now();
  clearTimeout(this.errorTimer);
  this.showDock(test ? 'listening' : 'listening');
  this.bridge?.status?.(true);
  if (!test) this.startMeter();
  let rec;
  try {
   rec = new Recognition();
   rec.lang = resolveLanguage(this.settings.language);
   rec.continuous = !!this.settings.continuous;
   rec.interimResults = true;
   rec.maxAlternatives = 1;
   rec.onstart = () => { if (this.session === session) this.lastVoiceAt = Date.now(); };
   rec.onresult = event => { if (this.session === session) this.onResult(event); };
   rec.onerror = event => { if (this.session === session) this.onError(event); };
   rec.onend = () => { if (this.session === session) this.onEnd(); };
   this.rec = rec;
   rec.start();
  } catch (error) {
   this.rec = null;
   this.failSession(t('voice.error.unsupported'));
   return false;
  }
  this.ticker = setInterval(() => this.tick(), TICK_MS);
  if (test) this.emitTest({ phase: 'listening', secondsLeft: Math.ceil(this.testMs / 1000) });
  return true;
 }

 // Keeps the microphone meter on while listening so a quiet pause (below the chosen threshold) can end the utterance
 // even while the speech recognizer keeps an interim result open.
 startMeter() {
  this.stopMeter();
  if (!navigator.mediaDevices?.getUserMedia) return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  const session = this.session;
  navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
   if (this.session !== session) { stream.getTracks().forEach(track => { try { track.stop(); } catch {} }); return; }
   this.stream = stream;
   this.audioCtx = new Ctx();
   const source = this.audioCtx.createMediaStreamSource(stream);
   this.analyser = this.audioCtx.createAnalyser();
   this.analyser.fftSize = 512;
   source.connect(this.analyser);
   this.samples = new Uint8Array(this.analyser.fftSize);
  }).catch(() => {});
 }

 stopMeter() {
  try { this.stream?.getTracks().forEach(track => track.stop()); } catch {}
  try { this.audioCtx?.close?.(); } catch {}
  this.stream = null;
  this.audioCtx = null;
  this.analyser = null;
  this.samples = null;
 }

 level() {
  if (!this.analyser || !this.samples) return 0;
  try {
   this.analyser.getByteTimeDomainData(this.samples);
   let sum = 0;
   for (const value of this.samples) {
    const sample = (value - 128) / 128;
    sum += sample * sample;
   }
   return Math.min(1, Math.sqrt(sum / this.samples.length) * 4);
  } catch { return 0; }
 }

 transcript() {
  return [this.finalText.trim(), this.interimText.trim()].filter(Boolean).join(' ').trim();
 }

 onResult(event) {
  const results = event?.results || [];
  let finalText = '', interim = '';
  for (let i = 0; i < results.length; i++) {
   const item = results[i];
   if (!item) continue;
   const alternative = item[0] || item;
   const words = String(alternative?.transcript ?? '');
   if (item.isFinal) finalText += words;
   else interim += words;
  }
  this.finalText = finalText.trim();
  this.interimText = interim.trim();
  if (this.transcript()) {
   this.lastVoiceAt = Date.now();
   this.hideError();
  }
  this.paintTranscript();
  if (this.session && !this.session.test) this.applyComposer();
 }

 applyComposer() {
  if (!this.session || this.session.test) return;
  this.options.setText?.(this.session.baseText, this.transcript());
 }

 paintTranscript() {
  if (!this.dock) return;
  this.finalEl.textContent = this.finalText;
  const gap = this.finalText && this.interimText ? ' ' : '';
  this.interimEl.textContent = gap + this.interimText;
  this.dock.classList.toggle('has-text', !!(this.finalText || this.interimText));
  this.dock.classList.toggle('is-listening', !!this.session);
 }

 tick() {
  const session = this.session;
  if (!session) return;
  const now = Date.now();
  if (this.analyser && this.settings.threshold > 0 && this.level() >= this.settings.threshold / 100) this.lastVoiceAt = now;
  if (session.test) {
   const left = Math.max(0, this.testMs - (now - session.startedAt));
   const seconds = Math.ceil(left / 1000);
   if (seconds !== session.lastSeconds) {
    session.lastSeconds = seconds;
    this.emitTest({ phase: 'listening', secondsLeft: seconds });
   }
   if (left <= 0) {
    const heard = this.transcript();
    this.finishTest(heard, heard ? '' : t('voice.error.understand'));
   }
   return;
  }
  if (session.finishing) return;
  if (this.transcript() && now - this.lastVoiceAt >= this.silenceMs) this.finishSend();
 }

 finishSend() {
  const session = this.session;
  if (!session || session.test || session.finishing) return;
  session.finishing = true;
  const heard = this.transcript();
  this.closeRecognition(session);
  this.stopMeter();
  if (heard) {
   this.options.setText?.(session.baseText, heard);
   this.options.send?.(true);
  }
  this.session = null;
  this.rec = null;
  this.clearTranscript();
  this.hideDock();
 }

 finishTest(heard, error) {
  const session = this.session;
  if (!session) return;
  session.finishing = true;
  this.closeRecognition(session);
  this.stopMeter();
  this.session = null;
  this.rec = null;
  this.clearTranscript();
  if (error) {
   this.showError(error);
   this.emitTest({ phase: 'done', error });
  } else {
   this.hideDock();
   this.emitTest({ phase: 'done', text: heard || '' });
  }
 }

 stop({ cancel = false } = {}) {
  const session = this.session;
  if (!session) return;
  if (session.test) {
   const heard = this.transcript();
   if (cancel) {
    this.closeRecognition(session);
    this.stopMeter();
    this.session = null;
    this.rec = null;
    this.clearTranscript();
    this.hideDock();
   } else this.finishTest(heard, heard ? '' : t('voice.error.understand'));
   return;
  }
  if (session.finishing) return;
  session.finishing = true;
  const heard = this.transcript();
  this.closeRecognition(session);
  this.stopMeter();
  // Stopped by hand the words stay in the field to be changed or sent as typed; nothing is sent behind the user's back.
  if (heard) this.options.setText?.(session.baseText, heard);
  this.session = null;
  this.rec = null;
  this.clearTranscript();
  if (cancel) this.hideDock(); else this.hideDock();
 }

 closeRecognition(session) {
  if (session) session.stopping = true;
  clearInterval(this.ticker);
  this.ticker = 0;
  this.bridge?.status?.(false);
  const rec = this.rec;
  this.rec = null;
  if (!rec) return;
  try { rec.stop(); } catch {}
 }

 onError(event) {
  const code = String(event?.error || '');
  if (code === 'aborted') return;
  if (code === 'no-speech') return this.failSession(t('voice.error.understand'));
  if (code === 'not-allowed' || code === 'service-not-allowed') return this.failSession(t('voice.error.denied'));
  if (code === 'network') return this.failSession(t('voice.error.network'));
  return this.failSession(t('voice.error.understand'));
 }

 onEnd() {
  const session = this.session;
  if (!session || session.stopping || session.finishing) return;
  this.rec = null;
  const heard = this.transcript();
  if (session.test) {
   if (heard) this.finishTest(heard, '');
   else this.finishTest('', t('voice.error.understand'));
   return;
  }
  if (!heard) {
   this.failSession(t('voice.error.understand'));
   return;
  }
  // The recognizer let go after the words came: the silence timer still waits the full pause before sending.
 }

 failSession(message) {
  const session = this.session;
  if (!session) { this.showError(message); return; }
  if (session.test) { this.finishTest(this.transcript(), message); return; }
  this.closeRecognition(session);
  this.stopMeter();
  this.session = null;
  this.rec = null;
  this.clearTranscript();
  this.showError(message);
 }

 showDock(state) {
  if (!this.dock) return;
  clearTimeout(this.errorTimer);
  this.dock.hidden = false;
  this.dock.dataset.state = state;
  this.dock.classList.remove('is-error');
  this.dock.classList.toggle('is-listening', !!this.session);
  this.errorEl.textContent = '';
 }

 hideDock() {
  if (!this.dock) return;
  clearTimeout(this.errorTimer);
  this.dock.hidden = true;
  this.dock.dataset.state = 'idle';
  this.dock.classList.remove('is-listening', 'is-error', 'has-text');
  this.errorEl.textContent = '';
  this.finalEl.textContent = '';
  this.interimEl.textContent = '';
 }

 clearTranscript() {
  this.finalText = '';
  this.interimText = '';
  if (!this.dock) return;
  this.finalEl.textContent = '';
  this.interimEl.textContent = '';
  this.dock.classList.remove('has-text');
  this.dock.classList.remove('is-listening');
 }

 hideError() {
  if (!this.dock) return;
  this.dock.classList.remove('is-error');
  this.errorEl.textContent = '';
  if (this.session) { this.dock.hidden = false; this.dock.dataset.state = 'listening'; this.dock.classList.add('is-listening'); }
 }

 showError(message) {
  if (!this.dock) return;
  clearTimeout(this.errorTimer);
  clearInterval(this.ticker);
  this.ticker = 0;
  this.bridge?.status?.(false);
  this.dock.hidden = false;
  this.dock.dataset.state = 'error';
  this.dock.classList.remove('is-listening', 'has-text');
  this.dock.classList.add('is-error');
  this.finalEl.textContent = '';
  this.interimEl.textContent = '';
  this.errorEl.textContent = message;
  const session = this.session;
  this.errorTimer = setTimeout(() => {
   if (!this.session || this.session === session) this.hideDock();
  }, ERROR_MS);
 }

 emitTest(detail) {
  this.options.onTest?.(detail);
  try { window.dispatchEvent(new CustomEvent('voice:test', { detail })); } catch {}
 }

 startTest() {
  if (this.session) return false;
  if (!this.settings.on) return false;
  return this.start({ test: true });
 }

 destroy() {
  this.stop({ cancel: true });
  window.removeEventListener('keydown', this.onKeyDown, true);
  clearTimeout(this.errorTimer);
  this.dock?.remove();
 }
}

let controller = null;

const VoiceInput = {
 setup(options) {
  if (!controller) controller = new VoiceController(options);
  return controller;
 },
 get controller() { return controller; },
 get listening() { return !!controller?.session; },
 toggle() { controller?.toggle(); },
 start(options) { return controller?.start(options); },
 stop(options) { controller?.stop(options); },
 startTest() { return controller?.startTest?.(); },
 matchesShortcut,
 resolveLanguage,
 DEFAULTS: DEFAULT_SETTINGS,
 SILENCE_MS,
 TEST_MS,
};

window.VoiceInput = VoiceInput;
})();
