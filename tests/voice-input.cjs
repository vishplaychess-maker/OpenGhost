'use strict';
// Voice input without a screen: the shortcut settings and their validation, the main-process store (userData/voice.json),
// the single own shortcut registered and released (never unregisterAll, so the quick chat's and the overlay's shortcuts
// survive), the IPC bridge and the toggle that brings the main window back, and the renderer's shortcut matcher.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const root = path.resolve(__dirname, '..');
let count = 0;
const check = (name, value) => { assert.ok(value, name); count++; console.log('ok  ' + name); };
const eq = (name, got, want) => { assert.deepEqual(got, want, name + ': got ' + JSON.stringify(got)); count++; console.log('ok  ' + name); };

async function main() {
 // The electron stand-in: tracks registered shortcuts, IPC handlers, broadcasts and quit hooks.
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-voice-unit-'));
 const registered = new Map();
 const handlers = new Map();
 const sent = [];
 const quit = [];
 let refuse = new Set();
 const windows = [{ isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push([channel, payload]) } }];
 const fakeElectron = {
  app: {
   getPath: () => dir,
   on: (event, fn) => { if (event === 'will-quit') quit.push(fn); },
   isReady: () => true,
  },
  BrowserWindow: { getAllWindows: () => windows },
  globalShortcut: {
   register: (key, callback) => { if (refuse.has(key) || registered.has(key)) return false; registered.set(key, callback); return true; },
   unregister: key => { registered.delete(key); },
   isRegistered: key => registered.has(key),
   unregisterAll: () => { throw new Error('globalShortcut.unregisterAll must never be called'); },
  },
  ipcMain: {
   handle: (channel, fn) => handlers.set(channel, fn),
   on: (channel, fn) => handlers.set(channel, fn),
  },
 };
 const realLoad = Module._load;
 Module._load = function (request) {
  if (request === 'electron') return fakeElectron;
  return realLoad.apply(this, arguments);
 };
 delete require.cache[require.resolve('../desktop/voice-input.js')];
 const Voice = require('../desktop/voice-input.js');
 Module._load = realLoad;

 // Shortcut grammar and stored settings.
 check('The default shortcut is Ctrl+Shift+V', Voice.DEFAULT_SHORTCUT === 'Ctrl+Shift+V' && Voice.SHORTCUT === 'Ctrl+Shift+V');
 check('The silence pause is two seconds and the test lasts ten', Voice.SILENCE_MS === 2000 && Voice.TEST_MS === 10000);
 check('A modifier and a key is a valid shortcut', Voice.valid('Ctrl+Shift+V') && Voice.valid('Control+Alt+Space') && Voice.valid('CommandOrControl+Shift+K'));
 check('A bare letter, empty or malformed shortcut is refused', !Voice.valid('V') && !Voice.valid('') && !Voice.valid(null) && !Voice.valid('Ctrl+Shift') && !Voice.valid('Ctrl+Bogus+X') && !Voice.valid('Ctrl+Ctrl+V'));
 check('A function key may stand alone', Voice.valid('F9') && Voice.valid('Ctrl+F12'));
 eq('Missing settings become the defaults', Voice.sanitize(null), { on: true, shortcut: 'Ctrl+Shift+V', language: 'en-US', continuous: true, threshold: 15 });
 eq('Saved settings are kept', Voice.sanitize({ on: false, shortcut: 'Alt+Shift+V', language: 'fr-FR', continuous: false, threshold: 42 }), { on: false, shortcut: 'Alt+Shift+V', language: 'fr-FR', continuous: false, threshold: 42 });
 eq('Bad saved values fall back safely', Voice.sanitize({ on: 'yes', shortcut: 'V', language: 'xx-XX', continuous: 0, threshold: 500 }), { on: true, shortcut: 'Ctrl+Shift+V', language: 'en-US', continuous: true, threshold: 100 });
 eq('Negative volume floors are clamped', Voice.sanitize({ threshold: -20 }).threshold, 0);
 check('The language list has auto and English', Voice.LANGUAGES.some(item => item.code === 'auto') && Voice.LANGUAGES.some(item => item.code === 'en-US'));

 // Setup: registers the global shortcut, exposes the bridge, listens for status and quit.
 let showMainCalls = 0;
 let thenWin = null;
 let listeningSeen = [];
 const host = {
  fromApp: event => !!event?.mine,
  showMain: then => { showMainCalls++; then(thenWin || windows[0]); },
  window: () => windows[0],
  listening: on => { listeningSeen.push(on); },
 };
 const initial = Voice.setup(host);
 eq('Setup starts on with the default shortcut', { on: initial.on, shortcut: initial.shortcut, language: initial.language, continuous: initial.continuous, threshold: initial.threshold }, { on: true, shortcut: 'Ctrl+Shift+V', language: 'en-US', continuous: true, threshold: 15 });
 check('The own shortcut is registered and no other', registered.size === 1 && registered.has('Ctrl+Shift+V'));
 check('The state carries language choices and durations for the page', initial.languages.length === Voice.LANGUAGES.length && initial.silenceMs === 2000 && initial.testMs === 10000);

 const own = { mine: true };
 eq('voice:get answers the page with the settings', handlers.get('voice:get')(own).shortcut, 'Ctrl+Shift+V');
 eq('voice:get refuses a sender the app did not make', handlers.get('voice:get')({ mine: false }), null);
 eq('voice:set refuses a sender the app did not make', handlers.get('voice:set')({ mine: false }, { on: false }), null);

 // Saving settings: persisted to voice.json, broadcast, shortcut rebound.
 sent.length = 0;
 const saved = await handlers.get('voice:set')(own, { language: 'hi-IN', continuous: false, threshold: 37 });
 eq('Saved settings come back normalized', { language: saved.language, continuous: saved.continuous, threshold: saved.threshold }, { language: 'hi-IN', continuous: false, threshold: 37 });
 eq('Settings are written to userData/voice.json', JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8')), { on: true, shortcut: 'Ctrl+Shift+V', language: 'hi-IN', continuous: false, threshold: 37 });
 check('A broadcast tells every window about the change', sent.some(([channel, payload]) => channel === 'voice:changed' && payload.language === 'hi-IN' && payload.threshold === 37));
 check('The saved settings are read back on the next start', (() => { const read = Voice.read(); return read.language === 'hi-IN' && read.continuous === false && read.threshold === 37; })());

 // Changing the shortcut moves the registration: the old one is released, the new one is bound.
 const moved = Voice.apply({ shortcut: 'Ctrl+Alt+Q' });
 check('A new shortcut is accepted', moved.shortcut === 'Ctrl+Alt+Q' && !registered.has('Ctrl+Shift+V') && registered.has('Ctrl+Alt+Q'));

 // A shortcut the system refuses is not kept: the previous one comes back and the state says which.
 refuse = new Set(['Ctrl+Alt+X']);
 const beforeSent = sent.length;
 const rejected = Voice.apply({ shortcut: 'Ctrl+Alt+X' });
 check('A refused shortcut falls back and is reported', rejected.shortcut === 'Ctrl+Alt+Q' && rejected.refused === 'Ctrl+Alt+X' && rejected.failed === false && registered.has('Ctrl+Alt+Q') && !registered.has('Ctrl+Alt+X'));
 check('Refusal triggers another broadcast with the restored state', sent.length > beforeSent && sent.at(-1)[1].shortcut === 'Ctrl+Alt+Q');
 refuse = new Set();

 // Turning it off releases the shortcut; turning it on registers it again.
 Voice.apply({ on: false });
 check('Off releases only the voice shortcut and leads no failure', registered.size === 0 && Voice.state().failed === false && Voice.state().on === false);
 Voice.apply({ on: true });
 check('On registers the shortcut again', registered.size === 1 && registered.has('Ctrl+Alt+Q'));

 // The global shortcut asks the main window to toggle; minimized or hidden it is brought back first.
 const toggled = registered.get('Ctrl+Alt+Q');
 sent.length = 0;
 toggled();
 check('The shortcut shows the main window then sends voice:toggle', showMainCalls === 1 && sent.some(([channel]) => channel === 'voice:toggle'));

 // Listening state comes from the page (for keep-awake) and only from the app's own windows.
 handlers.get('voice:status')(own, true);
 handlers.get('voice:status')(own, false);
 handlers.get('voice:status')({ mine: false }, true);
 eq('Listening status is passed to the host only from the app window', listeningSeen, [true, false]);

 // Quit releases only this module's own shortcut.
 for (const fn of quit) fn();
 check('Quit unregisters the voice shortcut and nothing else', registered.size === 0);

 // The renderer script loads without a DOM and exposes its pure helpers.
 const win = { openghost: { languages: ['fr-FR', 'en-US'], platform: 'win32' } };
 const context = vm.createContext({ window: win, navigator: { language: 'de-DE' }, console });
 vm.runInContext(fs.readFileSync(path.join(root, 'voice-input.js'), 'utf8'), context, { filename: 'voice-input.js' });
 const Render = win.VoiceInput;
 check('The renderer exposes VoiceInput', !!Render && !!Render.matchesShortcut && !!Render.resolveLanguage);
 check('The renderer defaults match the main process', Render.SILENCE_MS === 2000 && Render.TEST_MS === 10000 && Render.DEFAULTS.shortcut === 'Ctrl+Shift+V' && Render.DEFAULTS.language === 'en-US');
 const ev = (key, extra = {}) => ({ key, code: 'Key' + key.toUpperCase(), ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...extra });
 check('Ctrl+Shift+V matches', Render.matchesShortcut(ev('V', { ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+V'));
 check('The modifier set must match exactly', !Render.matchesShortcut(ev('V', { ctrlKey: true }), 'Ctrl+Shift+V') && !Render.matchesShortcut(ev('V', { ctrlKey: true, shiftKey: true, altKey: true }), 'Ctrl+Shift+V'));
 check('Alt+Space matches', Render.matchesShortcut({ key: ' ', code: 'Space', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }, 'Alt+Space'));
 check('Function keys match alone', Render.matchesShortcut({ key: 'F9', code: 'F9', altKey: false, ctrlKey: false, shiftKey: false, metaKey: false }, 'F9'));
 eq('A fixed language is used as given', Render.resolveLanguage('en-US'), 'en-US');
 eq('Auto follows the system language list', Render.resolveLanguage('auto'), 'fr-FR');
 eq('Auto without a system list uses the browser language', Render.resolveLanguage(undefined), 'fr-FR');

 // The wiring in the shipped files: renderer bridge, settings block, badge, error text and no unregisterAll.
 const read = name => fs.readFileSync(path.join(root, name), 'utf8');
 const voiceMain = read('desktop/voice-input.js');
 check('The main voice module never calls unregisterAll and unregisters its own shortcut', !voiceMain.includes('globalShortcut.unregisterAll()') && voiceMain.includes('globalShortcut.unregister(bound)') && voiceMain.includes("app.on('will-quit', teardown)"));
 const quick = read('desktop/quick.js');
 check('The quick chat releases only its own shortcut too', !quick.includes('globalShortcut.unregisterAll()') && quick.includes('globalShortcut.unregister(bound)') && quick.includes("app.on('will-quit', teardown)"));
 check('The overlay still registers only its own shortcut', !read('desktop/overlay.js').includes('globalShortcut.unregisterAll()'));
 check('The preload exposes the voice bridge', /voice:\s*\{[\s\S]*get:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('voice:get'\)[\s\S]*set:[\s\S]*status:[\s\S]*onToggle:[\s\S]*onChange:/.test(read('desktop/preload.js')));
 check('The main process wires voice setup and listening keep-awake', read('desktop/main.js').includes("require('./voice-input')") && read('desktop/main.js').includes('Voice.setup({') && read('desktop/main.js').includes('listening: on =>'));
 check('The page loads voice-input.js before script.js', read('index.html').indexOf('src="voice-input.js"') > 0 && read('index.html').indexOf('src="voice-input.js"') < read('index.html').indexOf('src="script.js"'));
 const general = read('settings-general.js');
 check('Settings General has the Voice Input section with its controls', ['settings.voice', 'voice-switch', 'voice-keys', 'voice-language', 'voice-continuous', 'voice-threshold', 'voice-test', "voice-test-text"].every(token => general.includes(token)) && general.includes('new VoiceSettings('));
 const i18n = read('i18n.js');
 check('English strings include the voice badge, error and settings labels', i18n.includes("'voice.via': 'via voice'") && i18n.includes("'voice.error.understand': 'Could not understand, please try again'") && i18n.includes("'settings.voice': 'Voice Input'"));
 const chat = read('chat.js');
 check('Chat entries carry the voice flag and render the badge on restored messages', chat.includes('...prompt.voice ? { voice: true } : {}') || chat.includes('...(prompt.voice ? { voice: true } : {})'));
 check('Chat renders a mic badge with the via-voice word', chat.includes('message-voice-badge') && chat.includes("I18n.t('voice.via')") && chat.includes('userMessage({ text, attachments, at, voice })'));
 check('Restored user messages keep their voice flag', chat.includes('...(entry.voice ? { voice: true } : {})'));
 const script = read('script.js');
 check('The composer send path takes voice input and passes the voice option', script.includes('function send(voice = false)') && script.includes('voice ? { voice: true } : undefined') && script.includes('VoiceInput.setup({') && script.includes('send: () => { send(true);'));
 check('The renderer fills the same composer field and auto-sends on silence', read('voice-input.js').includes('this.options.send?.(true)') && read('voice-input.js').includes("this.options.setText?.(session.baseText, heard)") && read('voice-input.js').includes('this.silenceMs') && read('voice-input.js').includes("webkitSpeechRecognition"));
 const css = read('voice-input.css');
 check('Styles cover the floating pulsing mic, lighter interim text and the voice badge', css.includes('.voice-dock') && css.includes('@keyframes voice-pulse') && css.includes('.voice-interim') && css.includes('.message-voice-badge'));
 check('The page links the voice stylesheet', read('index.html').includes('href="voice-input.css"'));
 // desktop/local.js is untouched by voice input.
 check('desktop/local.js does not mention voice input', !read('desktop/local.js').includes('voice'));

 console.log(count + ' checks passed');
}

main().then(() => {}, error => { console.error(error); process.exitCode = 1; });
