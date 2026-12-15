'use strict';

// A fired price alert (desktop/alerts.js) arrives here: its own chat opens with the alert's words as the message
// in the thread. It follows the send path's own steps for the record and its first entry, but starts no turn -
// an alert is news for the person, not a question for the model.
(() => {
 const bridge = window.openghost?.alerts;
 if (!bridge?.onFired) return;
 bridge.onFired(data => {
  // The sound rides with the crossing itself, whether or not the chat below can be opened.
  if (data?.sound?.on !== false) window.AlertSound?.play(data?.sound?.volume ?? 70);
  if (typeof chat === 'undefined' || typeof library === 'undefined') return;
  const text = String(data?.text || '').trim();
  if (!text) return;
  chat.newChat();
  const conv = chat.active;
  if (!conv || conv.record) return;
  conv.record = library.create({ folder: conv.folder, text, attachments: [] });
  chat.conversations.set(conv.id, conv);
  chat.draft = null;
  const entry = { role: 'user', text, attachments: [], content: text, at: Date.now() };
  conv.messages.push(entry);
  const bubble = chat.userMessage(entry);
  conv.list.append(bubble);
  window.MessageFold?.settle?.(bubble);
  chat.main.classList.remove('is-empty');
  library.saveMessages(conv.id, conv.messages, 0);
  chat.onChange();
 });
})();
