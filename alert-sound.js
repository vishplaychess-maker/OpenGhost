'use strict';

// The price-alert sound: a short 800Hz sine beep (200ms) made with the Web Audio API, no audio file to bundle.
// The context is woken on the first pointer press in the app, since browsers only start audio after the person
// has touched the page at least once; a beep asked for before that still starts its oscillator and says so in
// what it records. Volume is the Settings slider's 0-100, mapped to a gain of at most half.
(() => {
 let context = null;
 const beeps = [];
 const clampVolume = value => {
  const volume = Math.round(Number(value));
  return Number.isFinite(volume) ? Math.min(100, Math.max(0, volume)) : 70;
 };

 function ensure() {
  if (!context) {
   const AudioCtor = window.AudioContext || window.webkitAudioContext;
   if (!AudioCtor) return null;
   context = new AudioCtor();
  }
  if (context.state === 'suspended') context.resume().catch(() => {});
  return context;
 }

 window.addEventListener('pointerdown', () => ensure(), { once: true });

 async function play(volume = 70) {
  const ac = ensure();
  const level = clampVolume(volume);
  const gainValue = level / 100 * 0.5;
  const record = { freq: 800, duration: 200, volume: level, gain: gainValue, state: ac ? ac.state : 'none', at: Date.now() };
  beeps.push(record);
  window.__alertBeeps = beeps;
  if (!ac) return record;
  if (ac.state === 'suspended') { try { await ac.resume(); } catch {} record.state = ac.state; }
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  const start = ac.currentTime;
  osc.type = 'sine';
  osc.frequency.value = 800;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(Math.max(gainValue, 0.0001), start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
  osc.connect(gain).connect(ac.destination);
  osc.start(start);
  osc.stop(start + 0.2);
  return record;
 }

 window.AlertSound = { play, beeps };
})();
