'use strict';

// The floating Point-at-App button: a press that does not move starts selection mode; a press that moves drags
// the button itself, and the window follows (desktop/overlay.js). The right-click menu is the main process's.
(() => {
 const button = document.querySelector('#point');
 let held = null;
 button.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  held = { x: event.screenX, y: event.screenY, moved: false };
  window.overlayPoint?.drag('start');
  try { button.setPointerCapture?.(event.pointerId); } catch {}
 });
 button.addEventListener('pointermove', event => {
  if (!held) return;
  const dx = event.screenX - held.x, dy = event.screenY - held.y;
  if (!held.moved && Math.hypot(dx, dy) < 6) return;
  held.moved = true;
  window.overlayPoint?.drag('move', dx, dy);
 });
 button.addEventListener('pointerup', event => {
  if (!held) return;
  const pressed = held;
  held = null;
  window.overlayPoint?.drag('end');
  if (!pressed.moved) window.overlayPoint?.select();
 });
 button.addEventListener('pointercancel', () => {
  held = null;
  window.overlayPoint?.drag('end');
 });
 button.addEventListener('contextmenu', event => event.preventDefault());
 button.addEventListener('dragstart', event => event.preventDefault());
})();
