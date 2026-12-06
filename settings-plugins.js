(() => {
'use strict';

// Settings → Plugins: folders dropped into ~/.agents/plugins/, each with a plugin.json manifest.
// Two kinds only: skill (a SKILL.md the skill loader reads) and mcp (a standard MCP server). No code is run from a
// plugin; turning one off hides its skill or disconnects its MCP server.

const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const t = (key, params) => I18n.t(key, params);

const TYPE = { skill: 'settings.plugins.type.skill', mcp: 'settings.plugins.type.mcp' };

class PluginsSettings {
 constructor({ root } = {}) {
  this.root = root;
  this.bridge = window.openghost?.plugins || null;
  this.items = null;
  if (!this.root) return;
  if (!this.bridge) {
   this.root.innerHTML = `<p class="settings-hint">${escapeHtml(t('settings.plugins.unavailable'))}</p>`;
   return;
  }
  this.root.innerHTML = `
   <p class="settings-lead">${escapeHtml(t('settings.plugins.lead'))}</p>
   <p class="settings-hint plugin-root">${escapeHtml(t('settings.plugins.rootHint'))}</p>
   <div class="plugin-list" data-list></div>`;
  this.list = this.root.querySelector('[data-list]');
  this.root.addEventListener('click', event => this.onClick(event));
  this.bridge.onChange?.(() => this.refresh());
  this.refresh();
 }

 async refresh() {
  if (!this.bridge) return;
  let items = null;
  try { items = await this.bridge.list(); } catch {}
  if (!Array.isArray(items)) return;
  this.items = items;
  this.paint();
 }

 paint() {
  if (!this.list) return;
  const items = this.items || [];
  if (!items.length) {
   this.list.innerHTML = `
    <div class="plugin-empty">
     <p class="plugin-empty-title">${escapeHtml(t('settings.plugins.none'))}</p>
     <p class="plugin-empty-hint">${escapeHtml(t('settings.plugins.noneHint'))}</p>
    </div>`;
   return;
  }
  this.list.innerHTML = items.map(item => this.card(item)).join('');
 }

 card(item) {
  const id = escapeHtml(item.id);
  const on = !!item.enabled && !item.error;
  const type = TYPE[item.type] ? t(TYPE[item.type]) : (item.type || t('settings.plugins.type.unknown'));
  const meta = [type, item.version ? `v${item.version}` : '', item.author].filter(Boolean).map(escapeHtml).join(' · ');
  const error = item.error ? `<p class="mcp-error">${escapeHtml(item.error)}</p>` : '';
  const toggle = item.error ? '' : `<button type="button" class="memory-switch" role="switch" data-act="toggle" aria-checked="${on ? 'true' : 'false'}" aria-label="${escapeHtml(t('settings.plugins.enable'))}"><span class="memory-switch-knob"></span></button>`;
  return `
   <article class="mcp-item plugin-item${on ? '' : ' is-off'}${item.error ? ' is-error' : ''}" data-id="${id}">
    <div class="mcp-item-head">
     <div class="mcp-item-text">
      <div class="mcp-item-title">
       <span class="mcp-dot ${on ? 'is-connected' : (item.error ? 'is-error' : 'is-stopped')}" aria-hidden="true"></span>
       <h4>${escapeHtml(item.name)}</h4>
       <span class="mcp-badge">${escapeHtml(type)}</span>
      </div>
      <p class="mcp-meta">${meta || escapeHtml(t('settings.plugins.noMeta'))}</p>
      ${item.description ? `<p class="plugin-about">${escapeHtml(item.description)}</p>` : ''}
      <p class="plugin-dir">${escapeHtml(item.dir || '')}</p>
     </div>
     <div class="mcp-item-actions">${toggle}</div>
    </div>
    ${error}
   </article>`;
 }

 async onClick(event) {
  const button = event.target.closest('button[data-act="toggle"]');
  if (!button) return;
  const item = button.closest('.plugin-item');
  if (!item) return;
  const id = item.dataset.id;
  const found = (this.items || []).find(entry => entry.id === id);
  if (!found || found.error) return;
  button.disabled = true;
  const answer = await this.bridge.set(id, !found.enabled).catch(error => ({ error: error.message }));
  button.disabled = false;
  if (answer?.error) {
   const box = item.querySelector('.mcp-error') || Object.assign(document.createElement('p'), { className: 'mcp-error' });
   box.textContent = answer.error;
   if (!box.isConnected) item.append(box);
   return;
  }
  await this.refresh();
 }
}

window.PluginsSettings = PluginsSettings;
})();