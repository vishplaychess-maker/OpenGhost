'use strict';

// The selection window: one per display, transparent over everything. A drag draws the part inside the rectangle
// clear and dims the rest; letting go of a real rectangle (at least the smallest size the main process states)
// sends it back in this window's CSS pixels, and anything smaller - a plain click - cancels, as Esc does.
(() => {
 const canvas = document.querySelector('#shade');
 const hint = document.querySelector('#hint');
 const ctx = canvas.getContext('2d');
 const MIN = 8;
 let start = null, now = null, done = false;

 function fit() {
  canvas.width = Math.round(window.innerWidth * window.devicePixelRatio);
  canvas.height = Math.round(window.innerHeight * window.devicePixelRatio);
  draw();
 }

 function rect() {
  if (!start || !now) return null;
  const x = Math.min(start.x, now.x), y = Math.min(start.y, now.y);
  return { x, y, width: Math.abs(now.x - start.x), height: Math.abs(now.y - start.y) };
 }

 function draw() {
  const rectNow = rect();
  ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  ctx.beginPath();
  ctx.rect(0, 0, window.innerWidth, window.innerHeight);
  if (rectNow) ctx.rect(rectNow.x, rectNow.y, rectNow.width, rectNow.height);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fill('evenodd');
  if (!rectNow) return;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(rectNow.x, rectNow.y, rectNow.width, rectNow.height);
  ctx.fillStyle = 'rgba(10, 10, 12, 0.78)';
  ctx.font = '12px system-ui, sans-serif';
  const label = Math.round(rectNow.width) + ' x ' + Math.round(rectNow.height);
  const labelWidth = Math.ceil(ctx.measureText(label).width) + 16;
  ctx.fillRect(rectNow.x, Math.max(0, rectNow.y - 26), labelWidth, 22);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, rectNow.x + 8, Math.max(15, rectNow.y - 11));
 }

 function send(rectNow) {
  if (done) return;
  done = true;
  if (rectNow && rectNow.width >= MIN && rectNow.height >= MIN) window.overlayPoint?.picked(rectNow);
  else window.overlayPoint?.cancel();
 }

 window.addEventListener('resize', fit);
 window.addEventListener('keydown', event => {
  if (event.key === 'Escape') send(null);
 });
 canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0 || done) return;
  start = { x: event.clientX, y: event.clientY };
  now = start;
  hint.hidden = true;
  try { canvas.setPointerCapture?.(event.pointerId); } catch {}
  draw();
 });
 canvas.addEventListener('pointermove', event => {
  if (!start || done) return;
  now = { x: event.clientX, y: event.clientY };
  draw();
 });
 canvas.addEventListener('pointerup', event => {
  if (!start || done) return;
  now = { x: event.clientX, y: event.clientY };
  const rectNow = rect();
  start = null;
  now = null;
  send(rectNow);
 });
 canvas.addEventListener('pointercancel', () => send(null));
 canvas.addEventListener('contextmenu', event => event.preventDefault());
 fit();
})();
