'use strict';

// The Analyze Chart button: a screenshot that came from Browser Use or Point-at-App and looks like a chart gets
// a small floating button by its preview in the thread. Pressing it sends the picture into the chat with the
// trading prompt. The heuristic is deliberately plain - green/red candle colours over a varied picture - and
// the button can be dismissed per screenshot. A screenshot the user explicitly marks (dataset.chartAnalyze)
// gets the button without passing the heuristic.

const PROMPT = 'Analyze this trading chart. Identify: trend direction, key support/resistance levels, recent price action, and any notable patterns. This is for learning, not financial advice.';

// Pixels as unscaled RGBA rows: a chart carries saturated green and red marks (candles) in more than one shade
// over its ground; a flat colour or a grey gradient does not.
function looksLikeChartPixels(data, width, height) {
 if (!data?.length || !width || !height) return false;
 const total = Math.min(width * height, Math.floor(data.length / 4));
 if (!total) return false;
 let coloured = 0;
 const shades = new Set();
 for (let i = 0; i < total; i++) {
  const at = i * 4;
  const r = data[at], g = data[at + 1], b = data[at + 2];
  shades.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
  if ((g > r + 18 && g > b + 8) || (r > g + 18 && r > b + 8)) coloured++;
 }
 return coloured / total >= 0.03 && shades.size >= 4;
}

function eligible({ source, chartlike, dismissed, forced } = {}) {
 if (dismissed) return false;
 if (source !== 'browser-use' && source !== 'point-at-app') return false;
 return !!(chartlike || forced);
}

const api = { looksLikeChartPixels, eligible, PROMPT };

if (typeof module !== 'undefined' && module.exports) module.exports = api;

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
 window.ChartAnalyze = api;
 let context = null;

 function pixelsOf(img) {
  context ||= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const w = Math.min(96, img.naturalWidth || 0);
  if (!w) return null;
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * w / (img.naturalWidth || 1)));
  const canvas = context.canvas;
  canvas.width = w; canvas.height = h;
  context.clearRect(0, 0, w, h);
  context.drawImage(img, 0, 0, w, h);
  try { return { data: context.getImageData(0, 0, w, h).data, width: w, height: h }; }
  catch { return null; }
 }

 async function dataUrlOf(img) {
  if (String(img.src || '').startsWith('data:')) return img.src;
  try {
   const blob = await (await fetch(img.src)).blob();
   return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
   });
  } catch { return ''; }
 }

 async function analyze(img) {
  if (typeof chat === 'undefined') return;
  const url = await dataUrlOf(img);
  if (!url) return;
  window.__chartAnalyzes = (window.__chartAnalyzes || 0) + 1;
  const width = img.naturalWidth || 0, height = img.naturalHeight || 0;
  const item = {
   name: 'chart-screenshot.jpg', size: 0, image: true, info: { glyph: 'image' },
   width, height, url, note: '',
   payload: { type: 'image', url, width, height },
   ready: Promise.resolve({ type: 'image', url, width, height }),
  };
  if (!chat.active?.record) chat.newChat();
  chat.send(PROMPT, [item]);
 }

 function sourceOf(img) {
  if (img.closest('[data-source="point-at-app"]')) return 'point-at-app';
  const message = img.closest('.message');
  // A user's own upload is their message; a tool's picture stands in the answer it came back in.
  if (message && !message.classList.contains('is-user')) return 'browser-use';
  return '';
 }

 function annotate(img) {
  if (img.dataset.analyzeDone || img.dataset.analyzeDismissed) return;
  img.dataset.analyzeDone = '1';
  const finish = chartlike => {
   const forced = img.dataset.chartAnalyze === '1';
   if (!eligible({ source: sourceOf(img), chartlike, forced, dismissed: false })) return;
   const host = img.parentElement;
   if (!host) return;
   if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
   const bar = document.createElement('div');
   bar.className = 'chart-analyze-bar';
   bar.style.cssText = 'position:absolute;right:8px;bottom:8px;display:flex;gap:6px;z-index:5';
   const go = document.createElement('button');
   go.type = 'button';
   go.className = 'settings-button is-primary chart-analyze-btn';
   go.textContent = 'Analyze Chart';
   go.addEventListener('click', event => { event.preventDefault(); analyze(img); });
   const dismiss = document.createElement('button');
   dismiss.type = 'button';
   dismiss.className = 'settings-button chart-analyze-dismiss';
   dismiss.textContent = '×';
   dismiss.title = 'Dismiss';
   dismiss.addEventListener('click', event => {
    event.preventDefault();
    img.dataset.analyzeDismissed = '1';
    bar.remove();
   });
   bar.append(go, dismiss);
   host.append(bar);
  };
  if (img.dataset.chartAnalyze === '1') { finish(false); return; }
  if (!img.complete || !img.naturalWidth) { img.addEventListener('load', () => finish(!!pixelsOf(img) && looksLikeChartPixels(pixelsOf(img).data, pixelsOf(img).width, pixelsOf(img).height)), { once: true }); return; }
  const pixels = pixelsOf(img);
  finish(!!pixels && looksLikeChartPixels(pixels.data, pixels.width, pixels.height));
 }

 function scan(rootNode) {
  for (const img of (rootNode || document).querySelectorAll?.('img') || []) annotate(img);
 }

 const observer = new MutationObserver(records => {
  for (const record of records) for (const node of record.addedNodes || []) {
   if (node.nodeType !== 1) continue;
   if (node.tagName === 'IMG') annotate(node);
   scan(node);
  }
 });
 observer.observe(document.documentElement, { childList: true, subtree: true });
 scan(document);
 api.annotate = annotate;
 api.scan = scan;
}