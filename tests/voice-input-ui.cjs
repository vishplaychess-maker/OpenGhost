'use strict';
// Voice input as the desktop uses it: Settings -> General -> Voice Input (toggle, shortcut recorder, language,
// continuous mode, volume threshold, Try voice), the main-process global shortcut bringing a minimized window back
// and toggling listening, the floating pulsing mic with lighter interim words, the two-second silence auto-send
// through the ordinary composer send path (with the voice:true option), the "via voice" badge, and the one error
// message. Speech recognition is stood in for at the page, so nothing needs a microphone or the network.
const { app, shell, globalShortcut } = require('electron'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'og-voice-ui-'));
for (const d of ['profile', 'session', 'workspace']) fs.mkdirSync(path.join(out, d), { recursive: true });
app.setName('OpenGhost voice check');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'session'));
process.env.OPENGHOST_DATA_HOME = path.join(out, 'profile');
shell.writeShortcutLink = () => true;
delete process.env.OPENGHOST_UPDATE_AS;
const report = { out, checks: [], errors: [], screenshots: [] };
let win, ended = false, js = () => Promise.resolve('');
const pause = ms => new Promise(r => setTimeout(r, ms));
function finish(error) {
 if (ended) return; ended = true;
 if (error) report.error = String(error.stack || error);
 try { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); } catch {}
 console.log(JSON.stringify({ checks: report.checks.length, error: report.error || null, rendererErrors: report.errors.slice(0, 5) }, null, 1));
 app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(Error('Voice UI timeout')), 180000);
app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); }));

let getWin = () => null;
const Update = require(path.join(root, 'desktop/update.js')), setupUpdate = Update.setup;
Update.setup = host => { getWin = host.window; return setupUpdate(host); };
require(path.join(root, 'desktop/main.js'));
const Voice = require(path.join(root, 'desktop/voice-input.js'));
const Quick = require(path.join(root, 'desktop/quick.js'));

app.whenReady().then(async () => {
 for (let n = 0; n < 300; n++) { win = getWin(); if (win && !win.webContents.isLoading()) break; await pause(40); }
 assert.ok(win, 'the application window');
 win.setContentSize(1280, 900); win.webContents.setBackgroundThrottling(false); win.show(); win.focus();
 js = code => win.webContents.executeJavaScript(code);
 await js(`window.addEventListener('error', e => { (window.__stacks ||= []).push(String(e.error && e.error.stack || e.message)); })`);
 const wait = async (code, ms = 30000) => { const until = Date.now() + ms; while (Date.now() < until) { if (await js(code)) return; await pause(40); } throw Error('Not ready: ' + code.slice(0, 180)); };
 const check = async (name, code) => { assert.ok(await js(code), name); report.checks.push(name); };
 const until = async (fn, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await pause(40); } return false; };
 const shot = async name => {
  const file = path.join(out, name + '.png');
  fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
  report.screenshots.push(file);
 };

 await wait(`typeof chat!=='undefined'&&!!library.home&&typeof VoiceInput!=='undefined'&&!!VoiceInput.controller`);
 await js(`library.ready.then(()=>null)`);
 await wait(`!document.documentElement.classList.contains('is-splash')`);
 await js(`(()=>{const t=document.querySelector('.tour');document.querySelector('.tour-skip')?.click();[...t?.querySelectorAll('button')||[]].find(b=>/skip/i.test(b.textContent))?.click()})()`);
 await wait(`!document.querySelector('dialog.tour')&&!document.querySelector('.tour')`);

 // The main process registered the default shortcut and the quick chat's shortcut is untouched beside it.
 const initial = Voice.state();
 assert.equal(initial.on, true, 'voice input is on by default');
 assert.equal(initial.shortcut, 'Ctrl+Shift+V', 'default shortcut');
 assert.equal(initial.language, 'en-US', 'default English language');
 assert.equal(initial.continuous, true, 'continuous mode is on by default');
 assert.equal(initial.threshold, 15, 'default volume threshold');
 assert.equal(initial.silenceMs, 2000, 'two second silence auto-send');
 assert.equal(initial.testMs, 10000, 'ten second try voice');
 assert.equal(initial.failed, false, 'the default shortcut is registered');
 report.checks.push('Main process voice defaults and shortcut registration');
 assert.ok(globalShortcut.isRegistered('Ctrl+Shift+V'), 'the global voice shortcut is registered');
 report.checks.push('Global shortcut Ctrl+Shift+V is registered');
 // The quick chat's shortcut and the voice shortcut live beside each other: moving the quick chat's shortcut to a
 // free combination leaves voice registered, and changing voice later leaves the quick chat's shortcut registered.
 const quickMoved = await js(`openghost.quickChat.set({ on: true, shortcut: 'Alt+Shift+Q', startup: false })`);
 assert.equal(quickMoved.shortcut, 'Alt+Shift+Q', 'quick chat moved to a free shortcut');
 assert.ok(globalShortcut.isRegistered('Alt+Shift+Q'), 'quick chat shortcut registered');
 assert.ok(globalShortcut.isRegistered('Ctrl+Shift+V'), 'voice shortcut stays registered after quick chat rebinds');
 report.checks.push('Quick chat shortcut and voice shortcut coexist without unregisterAll');

 await js(`settings.open(); settings.page('general', true); void 0`);
 await wait(`document.querySelector('dialog.settings').open`);
 await wait(`document.querySelector('.general-voice')?.hidden===false`);
 await check('Settings General shows Voice Input with its toggle, shortcut, language, continuous, threshold, Try voice and test line', `(()=>{const s=document.querySelector('.general-voice');
  return /Voice Input/.test(s.querySelector('.settings-label')?.textContent||'')
   && !!s.querySelector('.voice-switch') && s.querySelector('.voice-switch').getAttribute('aria-checked')==='true'
   && [...s.querySelectorAll('.voice-keys kbd')].map(k=>k.textContent).join('+')==='Ctrl+Shift+V'
   && !!s.querySelector('select.voice-language') && s.querySelector('select.voice-language').value==='en-US'
   && [...s.querySelectorAll('select.voice-language option')].some(o=>o.value==='auto') && [...s.querySelectorAll('select.voice-language option')].some(o=>o.value==='en-US')
   && !!s.querySelector('.voice-continuous') && s.querySelector('.voice-continuous').getAttribute('aria-checked')==='true'
   && s.querySelector('.voice-threshold')?.value==='15' && s.querySelector('.voice-threshold-value')?.textContent==='15%'
   && !!s.querySelector('.voice-test') && /Try voice/.test(s.querySelector('.voice-test')?.textContent||'')
   && !!s.querySelector('.voice-test-text')})()`);
 await shot('voice-settings');

 // The enable toggle: off persists, takes the shortcut down and dims the rows; on restores.
 await js(`document.querySelector('.voice-switch').click(); void 0`);
 assert.ok(await until(() => Voice.state().on === false), 'voice switch turns it off');
 await check('Turning voice off persists, unregisters the shortcut and dims the section', `(()=>{const s=document.querySelector('.general-voice');
  return s.classList.contains('is-off')&&s.querySelector('.voice-switch').getAttribute('aria-checked')==='false'&&s.querySelector('.voice-keys').disabled&&s.querySelector('.voice-language').disabled&&s.querySelector('.voice-threshold').disabled&&s.querySelector('.voice-test').disabled})()`);
 assert.equal(globalShortcut.isRegistered('Ctrl+Shift+V'), false, 'shortcut released while off');
 await js(`document.querySelector('.voice-switch').click(); void 0`);
 assert.ok(await until(() => Voice.state().on === true), 'voice switch turns it back on');
 assert.equal(globalShortcut.isRegistered('Ctrl+Shift+V'), true, 'shortcut registered again when on');
 report.checks.push('Voice enable switch persists and releases/registers its own shortcut');

 // Language selector.
 await js(`(()=>{const s=document.querySelector('.voice-language'); s.value='fr-FR'; s.dispatchEvent(new Event('change',{bubbles:true})); return true})()`);
 assert.ok(await until(() => Voice.state().language === 'fr-FR' && js(`VoiceInput.controller.settings.language==='fr-FR'`)), 'language saved to main and broadcast to the page');
 report.checks.push('Language selector saves the language through the bridge');
 await js(`(()=>{const s=document.querySelector('.voice-language'); s.value='en-US'; s.dispatchEvent(new Event('change',{bubbles:true})); return true})()`);
 assert.ok(await until(() => Voice.state().language === 'en-US'), 'language back to English');

 // Continuous mode toggle.
 await js(`document.querySelector('.voice-continuous').click(); void 0`);
 assert.ok(await until(() => Voice.state().continuous === false && js(`VoiceInput.controller.settings.continuous===false`)), 'continuous mode saved');
 await check('Continuous switch reflects off state', `document.querySelector('.voice-continuous').getAttribute('aria-checked')==='false'`);
 report.checks.push('Continuous-mode toggle saves through the bridge');
 await js(`document.querySelector('.voice-continuous').click(); void 0`);
 assert.ok(await until(() => Voice.state().continuous === true), 'continuous mode back on');

 // Volume threshold slider.
 await js(`(()=>{const t=document.querySelector('.voice-threshold'); t.value='40'; t.dispatchEvent(new Event('input',{bubbles:true})); t.dispatchEvent(new Event('change',{bubbles:true})); return true})()`);
 assert.ok(await until(() => Voice.state().threshold === 40 && js(`VoiceInput.controller.settings.threshold===40`)), 'threshold saved');
 await check('Volume threshold label follows the slider', `document.querySelector('.voice-threshold-value').textContent==='40%'`);
 report.checks.push('Volume threshold slider saves through the bridge');

 // Shortcut recorder: press Ctrl+Shift+U in the button. A combination the system refuses reports refusal, then comes back.
 await js(`document.querySelector('.voice-keys').click(); void 0`);
 await wait(`document.querySelector('.voice-keys').classList.contains('is-recording')`);
 await js(`(()=>{const b=document.querySelector('.voice-keys'); b.dispatchEvent(new KeyboardEvent('keydown',{key:'U',code:'KeyU',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true})); return true})()`);
 assert.ok(await until(() => Voice.state().shortcut === 'Control+Shift+U' && js(`VoiceInput.controller.settings.shortcut==='Control+Shift+U'`)), 'new shortcut recorded and broadcast');
 await check('Shortcut button shows the recorded keys', `[...document.querySelectorAll('.voice-keys kbd')].map(k=>k.textContent).join('+')==='Ctrl+Shift+U'`);
 assert.ok(globalShortcut.isRegistered('Control+Shift+U') && !globalShortcut.isRegistered('Ctrl+Shift+V'), 'only the new shortcut is held');
 assert.ok(globalShortcut.isRegistered('Alt+Shift+Q'), 'quick chat shortcut survives a voice shortcut change');
 report.checks.push('Shortcut recorder changes the global shortcut');
 await js(`document.querySelector('.voice-keys').click(); void 0`);
 await wait(`document.querySelector('.voice-keys').classList.contains('is-recording')`);
 await js(`(()=>{const b=document.querySelector('.voice-keys'); b.dispatchEvent(new KeyboardEvent('keydown',{key:'V',code:'KeyV',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true})); return true})()`);
 assert.ok(await until(() => Voice.state().shortcut === 'Control+Shift+V'), 'restored to Ctrl+Shift+V');
 // The saved file holds the normalized value.
 const savedFile = JSON.parse(fs.readFileSync(path.join(out, 'profile', 'voice.json'), 'utf8'));
 assert.equal(savedFile.shortcut, 'Control+Shift+V', 'voice.json keeps the shortcut');
 assert.equal(savedFile.threshold, 40, 'voice.json keeps the threshold');
 assert.equal(savedFile.on, true, 'voice.json keeps the enable flag');
 report.checks.push('Settings persist to userData/voice.json');

 // Stand-in speech recognizer in the page. Every instance is recorded so the test drives its events.
 await js(`(()=>{
  window.__recs = [];
  window.webkitSpeechRecognition = class FakeRecognition {
   constructor(){ this.started=false; this.stopped=false; this.ended=false; window.__recs.push(this); }
   start(){ this.started=true; if (this.onstart) this.onstart(); }
   stop(){ this.stopped=true; const done=()=>this.onend&&this.onend({}); setTimeout(done,0); }
   abort(){ this.stopped=true; const done=()=>this.onend&&this.onend({}); setTimeout(done,0); }
  };
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: window.webkitSpeechRecognition });
  window.__emit = (rec, items) => {
   const results = items.map(item => Object.assign(Object.create(null), { 0: { transcript: item.transcript }, isFinal: !!item.final, length: 1 }));
   rec.onresult && rec.onresult({ resultIndex: 0, results });
  };
  return true;
 })()`);

 // Try voice: starts a ten-second listening test, the floating pulsing mic appears, interim words are lighter,
 // stopping shows what was heard in Settings.
 await js(`document.querySelector('.voice-test').click(); void 0`);
 await wait(`window.__recs.length===1 && window.__recs[0].started`);
 await check('Try voice starts recognition in the chosen language with interim results', `(()=>{const r=window.__recs[0]; return r.lang==='en-US'&&r.continuous===true&&r.interimResults===true&&VoiceInput.listening})()`);
 await wait(`!document.querySelector('.voice-dock').hidden`);
 await check('Floating mic appears bottom-right, listening and pulsing', `(()=>{const d=document.querySelector('.voice-dock'), m=d.querySelector('.voice-mic'), p=d.querySelector('.voice-pulse'), r=d.getBoundingClientRect();
  return !d.hidden&&d.classList.contains('is-listening')&&!!m&&d.dataset.state==='listening'
   && r.right>innerWidth-80&&r.bottom>innerHeight-80
   && getComputedStyle(p).animationName.includes('voice-pulse')
   && m.getBoundingClientRect().width>=48})()`);
 await check('Settings shows the ten-second countdown while testing', `/Listening/.test(document.querySelector('.voice-test-text').textContent)&&/10s left/.test(document.querySelector('.voice-test-text').textContent)&&document.querySelector('.voice-test').classList.contains('is-testing')`);
 await js(`window.__emit(window.__recs[0], [{transcript:'open the browser', final:true},{transcript:'now', final:false}]); void 0`);
 await wait(`document.querySelector('.voice-final').textContent==='open the browser'&&document.querySelector('.voice-interim').textContent===' now'`);
 await check('Interim transcript is shown lighter than the final words', `(()=>{const f=document.querySelector('.voice-final'), i=document.querySelector('.voice-interim'), fs=getComputedStyle(i);
  return f.textContent==='open the browser'&&i.textContent===' now'&&Number(fs.opacity)<0.9&&Number(getComputedStyle(f).opacity)===1&&fs.fontStyle==='italic'})()`);
 await shot('voice-listening');
 await check('Test does not write into the composer', `document.querySelector('.composer-input').value===''`);
 await js(`document.querySelector('.voice-mic').click(); void 0`);
 await wait(`!VoiceInput.listening&&document.querySelector('.voice-dock').hidden`);
 await check('Stopping the test reports the heard words in Settings', `document.querySelector('.voice-test-text').textContent==='Heard: open the browser now'&&!document.querySelector('.voice-test').classList.contains('is-testing')`);
 assert.ok((await js(`window.__recs[0].stopped`)), 'recognition was stopped');
 report.checks.push('Try voice listens, shows interim transcript, stops and reports what was heard');

 // Poor recognition: the exact message and the error state.
 await js(`document.querySelector('.voice-test').click(); void 0`);
 await wait(`window.__recs.length===2 && window.__recs[1].started`);
 await js(`window.__recs[1].onerror && window.__recs[1].onerror({ error: 'no-speech' }); void 0`);
 await wait(`document.querySelector('.voice-dock').classList.contains('is-error')`);
 await check('Poor recognition shows "Could not understand, please try again"', `document.querySelector('.voice-error').textContent==='Could not understand, please try again'&&document.querySelector('.voice-test-text').textContent==='Could not understand, please try again'&&document.querySelector('.voice-test-text').dataset.tone==='error'`);
 report.checks.push('Poor-recognition error message matches the requested wording');
 await js(`document.querySelector('.voice-dock').hidden=true; document.querySelector('.voice-dock').className='voice-dock'; void 0`);

 // Live flow: the global shortcut restores a minimized window and starts listening; words fill the composer; a
 // pause auto-sends through the ordinary send path with the voice option; the composer empties and the dock hides.
 await js(`(()=>{
  settings.dialog.close();
  composerInput.value=''; composerText.refresh(); syncComposer();
  window.__voiceSends = [];
  chat.send = function (text, attachments, options) {
   window.__voiceSends.push({ text, count: attachments ? attachments.length : 0, options: options || null });
   return true;
  };
  const c = VoiceInput.controller;
  window.__realMeter = { start: c.startMeter.bind(c), stop: c.stopMeter.bind(c) };
  c.startMeter = () => {};
  c.stopMeter = () => {};
  c.silenceMs = 400;
  return true;
 })()`);
 assert.equal(await js(`VoiceInput.controller.settings.threshold`), 40, 'controller received threshold');
 win.minimize();
 await pause(250);
 assert.ok(win.isMinimized(), 'window is minimized before the shortcut');
 Voice.toggle();
 assert.ok(await until(() => !win.isMinimized() && win.isVisible()), 'shortcut restores the minimized window');
 await wait(`window.__recs.length===3 && window.__recs[2].started && VoiceInput.listening`, 8000);
 await check('Global shortcut starts live listening with the current language and continuous mode', `(()=>{const r=window.__recs[2]; return r.lang==='en-US'&&r.continuous===true&&r.interimResults===true&&!document.querySelector('.voice-dock').hidden&&document.querySelector('.voice-dock').classList.contains('is-listening')})()`);
 await shot('voice-live');
 await js(`window.__emit(window.__recs[2], [{transcript:'open the', final:false}]); void 0`);
 await wait(`document.querySelector('.composer-input').value==='open the'`);
 await check('Interim words fill the chat input field', `document.querySelector('.composer-input').value==='open the'&&document.querySelector('.voice-interim').textContent==='open the'`);
 await js(`window.__emit(window.__recs[2], [{transcript:'open the browser', final:true}]); void 0`);
 await wait(`document.querySelector('.composer-input').value==='open the browser'`);
 await check('Final words replace interim in the field and dock', `document.querySelector('.composer-input').value==='open the browser'&&document.querySelector('.voice-final').textContent==='open the browser'&&document.querySelector('.voice-interim').textContent===''`);
 await wait(`window.__voiceSends.length===1 && !VoiceInput.listening`, 6000);
 const send = await js(`window.__voiceSends[0]`);
 assert.deepEqual(send, { text: 'open the browser', count: 0, options: { voice: true } }, 'silence auto-sent the transcript with the voice flag');
 await check('After the two-second silence send: composer cleared, dock hidden, recognition stopped', `document.querySelector('.composer-input').value===''&&document.querySelector('.voice-dock').hidden&&window.__recs[2].stopped`);
 report.checks.push('Two-second silence auto-sends the transcript through the existing composer send path with voice:true');

 // The voice badge on messages, both freshly sent and restored from the conversation.
 await check('A user message with voice:true carries the small mic icon and "via voice"', `(()=>{
  const el = chat.userMessage({ text: 'open the browser', attachments: [], at: Date.now(), voice: true });
  document.body.append(el);
  const badge = el.querySelector('.message-voice-badge');
  const ok = !!badge && badge.querySelector('svg') !== null && badge.textContent === 'via voice' && ['inline-flex', 'flex'].includes(getComputedStyle(badge).display)
   && badge.querySelector('svg').getBoundingClientRect().width > 0 && badge.querySelector('svg').getBoundingClientRect().width <= 14;
  el.remove();
  return ok;
 })()`);
 await check('A typed user message has no voice badge', `(()=>{const el=chat.userMessage({ text:'typed', attachments:[], at:Date.now() }); document.body.append(el); const none=!el.querySelector('.message-voice-badge'); el.remove(); return none})()`);
 await check('Restored voice entries keep their badge through promptOf/entryView', `(()=>{
  const entry = { role: 'user', text: 'from voice', content: 'from voice', attachments: [], at: Date.now(), voice: true };
  const view = chat.entryView(entry, true);
  const ok = !!view.querySelector('.message-voice-badge') && chat.promptOf(entry).voice === true && chat.promptOf({ role:'user', text:'x' }).voice === undefined;
  return ok;
 })()`);
 report.checks.push('Voice badge renders on sent and restored messages');

 // Pressing the global shortcut again stops listening without sending; the words stay in the field to edit.
 await js(`VoiceInput.controller.silenceMs = 2000; composerInput.value=''; composerText.refresh(); syncComposer(); void 0`);
 await pause(300);
 Voice.toggle();
 await wait(`window.__recs.length===4 && window.__recs[3].started && VoiceInput.listening`, 8000);
 await pause(260);
 await js(`window.__emit(window.__recs[3], [{transcript:'draft by voice', final:false}]); void 0`);
 await wait(`document.querySelector('.composer-input').value==='draft by voice'`);
 await pause(260);
 Voice.toggle();
 assert.ok(await until(() => js(`!VoiceInput.listening`), 5000), 'toggle stops listening');
 await check('Stopping by shortcut hides the dock and leaves the words in the field to edit or send', `document.querySelector('.voice-dock').hidden&&document.querySelector('.composer-input').value==='draft by voice'&&window.__voiceSends.length===1`);
 await check('Fetching voice settings from the page still answers after the session', `openghost.voice.get().then(s=>s.on===true&&s.language==='en-US'&&s.silenceMs===2000&&s.testMs===10000)`);
 await shot('voice-badge');
 await js(`composerInput.value=''; composerText.refresh(); syncComposer(); delete chat.send; void 0`);
 report.checks.push('Shortcut toggles listening off without sending; draft stays in the field');
 assert.equal(report.errors.length, 0, 'no renderer console errors: ' + report.errors.slice(0, 3).join(' | '));
 report.checks.push('No renderer console errors');
 finish();
}).catch(finish);
