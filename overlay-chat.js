'use strict';

// A Point-at-App capture (desktop/overlay.js) arriving in the main window: a new chat opens with the picture the
// user dragged the rectangle around, and the words the OCR read from it under the question. The capture itself is
// the user's own drag, so no approval is asked for it; anything the agent then does on the desktop still asks.
(() => {
 const bridge = window.openghost?.overlay;
 if (!bridge?.onOpen) return;
 const NL = String.fromCharCode(10);
 bridge.onOpen(data => {
  if (typeof chat === 'undefined') return;
  const image = String(data?.image || '');
  if (!image) return;
  const read = String(data.text || '').trim();
  const prompt = "What's on this part of my screen? Describe it and note anything actionable."
   + (read ? NL + NL + 'Text read on this part of the screen:' + NL + read : '');
  const width = Math.round(Number(data.width) || 0), height = Math.round(Number(data.height) || 0);
  const item = {
   name: 'screen-region.jpg',
   size: 0,
   image: true,
   info: { glyph: 'image' },
   width, height,
   url: image,
   note: '',
   payload: { type: 'image', url: image, width, height },
   ready: Promise.resolve({ type: 'image', url: image, width, height }),
  };
  chat.newChat();
  chat.send(prompt, [item]);
  // Marked as this capture's own message, so the chart button (chart-analyze.js) knows its source.
  const bubbles = chat.active?.list?.querySelectorAll('.message.is-user');
  const bubble = bubbles?.[bubbles.length - 1];
  if (bubble) bubble.dataset.source = 'point-at-app';
 });
})();
