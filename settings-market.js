(() => {
'use strict';

// Settings → General: the market MCP server's switch, address and token (desktop/mcp-server.js), and the price
// alerts with their add form and per-alert pause, resume and delete (desktop/alerts.js). Both are shown by the
// main process and changed through it; the words here are drawn as text, never as markup.

const escapeHtml = text => String(text ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const t = (key, params) => I18n.t(key, params);
class MarketServerSettings {
 constructor(root) {
  this.root = root;
  this.bridge = window.openghost?.market || null;
  if (!this.root || !this.bridge) return;
  this.toggle = root.querySelector('.marketserver-switch');
  this.url = root.querySelector('.marketserver-url');
  this.token = root.querySelector('.marketserver-token');
  this.status = root.querySelector('.marketserver-status');
  this.state = null;
  this.toggle.addEventListener('click', () => this.set({ on: !this.state?.on }));
  root.querySelector('.marketserver-regenerate').addEventListener('click', () => this.set({ regenerate: true }));
  this.bridge.onChange?.(state => this.paint(state));
  this.refresh();
 }

 async refresh() {
  const state = await this.bridge.get().catch(() => null);
  if (state) this.paint(state);
 }

 async set(changes) {
  const state = await this.bridge.set(changes).catch(() => null);
  if (state) this.paint(state);
 }

 paint(state) {
  this.state = state;
  this.root.hidden = false;
  this.toggle.setAttribute('aria-checked', String(!!state.on));
  this.url.textContent = `http://127.0.0.1:${state.port}/mcp`;
  this.token.textContent = state.token || '';
  this.status.textContent = state.error ? String(state.error) : state.running ? t('settings.marketserver.running') : state.on ? t('settings.marketserver.starting') : t('settings.marketserver.off');
  this.status.dataset.tone = state.error ? 'error' : '';
 }
}

class AlertsSettings {
 constructor(root) {
  this.root = root;
  this.bridge = window.openghost?.alerts || null;
  if (!this.root || !this.bridge) { if (this.root) this.root.hidden = true; return; }
  this.list = root.querySelector('[data-alerts-list]');
  this.status = root.querySelector('.alerts-status');
  this.form = root.querySelector('[data-alerts-add]');
  this.alerts = [];
  this.form.addEventListener('submit', event => event.preventDefault());
  root.querySelector('.alerts-add-button').addEventListener('click', () => this.add());
  this.list.addEventListener('click', event => this.onClick(event));
  this.soundSwitch = root.querySelector('.alerts-sound-switch');
  this.volume = root.querySelector('.alerts-sound-volume');
  this.volumeValue = root.querySelector('.alerts-sound-volume-value');
  this.sound = { on: true, volume: 70 };
  this.soundSwitch?.addEventListener('click', () => this.setSound({ on: !this.sound.on }));
  this.volume?.addEventListener('input', () => { this.volumeValue.textContent = this.volume.value + '%'; });
  this.volume?.addEventListener('change', () => this.setSound({ volume: Number(this.volume.value) }));
  root.querySelector('.alerts-sound-test')?.addEventListener('click', () => { window.AlertSound?.play(Number(this.volume?.value ?? this.sound.volume)); });
  this.bridge.onChanged?.(data => this.paint(data));
  this.refresh();
 }

 async refresh() {
  const data = await this.bridge.list().catch(() => null);
  if (data) this.paint(data);
 }

 async setSound(next) {
  const answer = await this.bridge.setSound?.(next).catch(() => null);
  if (answer?.sound) this.paint(answer);
 }

 async add() {
  const symbol = this.form.elements.symbol.value.trim();
  const condition = this.form.elements.condition.value;
  const threshold = Number(String(this.form.elements.threshold.value).replace(/,/g, ''));
  const answer = await this.bridge.add({ symbol, condition, threshold }).catch(() => null);
  if (answer?.error) { this.say(answer.error, true); return; }
  this.form.elements.symbol.value = '';
  this.form.elements.threshold.value = '';
  this.say(t('settings.alerts.added'));
  if (answer?.alerts) this.paint(answer.alerts);
 }

 async onClick(event) {
  const button = event.target.closest('button');
  const row = button?.closest('[data-alert-id]');
  if (!button || !row) return;
  const id = row.dataset.alertId;
  if (button.dataset.act === 'remove') {
   const answer = await this.bridge.remove(id).catch(() => null);
   if (answer?.alerts) this.paint(answer.alerts);
   return;
  }
  const alert = this.alerts.find(each => each.id === id);
  if (!alert) return;
  const answer = await this.bridge.update(id, { enabled: !alert.enabled }).catch(() => null);
  if (answer?.alerts) this.paint(answer.alerts);
 }

 say(text, error = false) {
  if (!this.status) return;
  this.status.textContent = text || '';
  this.status.dataset.tone = error ? 'error' : '';
 }

 paint(data) {
  const alerts = Array.isArray(data) ? data : data?.alerts;
  if (data?.sound) {
   this.sound = { on: data.sound.on !== false, volume: Number(data.sound.volume) || 0 };
   this.soundSwitch?.setAttribute('aria-checked', String(this.sound.on));
   if (this.volume && document.activeElement !== this.volume) this.volume.value = String(this.sound.volume);
   if (this.volumeValue) this.volumeValue.textContent = this.sound.volume + '%';
  }
  if (!Array.isArray(alerts)) return;
  this.alerts = alerts;
  if (!alerts.length) {
   this.list.innerHTML = `<p class="mcp-empty">${escapeHtml(t('settings.alerts.empty'))}</p>`;
   return;
  }
  this.list.innerHTML = alerts.map(alert => {
   const state = alert.triggered ? t('settings.alerts.triggered') : alert.enabled ? t('settings.alerts.watching') : t('settings.alerts.paused');
   const last = Number.isFinite(Number(alert.lastPrice)) ? ` · ${t('settings.alerts.last', { price: Number(alert.lastPrice).toLocaleString('en-US', { maximumFractionDigits: 2 }) })}` : '';
   const toggle = alert.enabled
    ? `<button type="button" class="settings-button" data-act="pause">${escapeHtml(t('settings.alerts.pause'))}</button>`
    : `<button type="button" class="settings-button" data-act="resume">${escapeHtml(t('settings.alerts.resume'))}</button>`;
   return `<article class="mcp-item${alert.enabled ? '' : ' is-off'}" data-alert-id="${escapeHtml(alert.id)}">
     <div class="mcp-item-head">
      <div class="mcp-item-text">
       <div class="mcp-item-title"><h4>${escapeHtml(alert.symbol)} ${escapeHtml(alert.condition)} ${escapeHtml(Number(alert.threshold).toLocaleString('en-US', { maximumFractionDigits: 2 }))}</h4><span class="mcp-badge">${escapeHtml(state)}</span></div>
       <p class="mcp-meta">${escapeHtml(state)}${escapeHtml(last)}</p>
      </div>
      <div class="mcp-item-actions">${toggle}<button type="button" class="settings-button mcp-remove" data-act="remove">${escapeHtml(t('settings.alerts.delete'))}</button></div>
     </div>
    </article>`;
  }).join('');
 }
}

window.MarketServerSettings = MarketServerSettings;
window.AlertsSettings = AlertsSettings;
})();
