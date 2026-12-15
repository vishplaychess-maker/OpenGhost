(() => {
'use strict';

// Settings → MCP Servers: other programs' tools offered to the agent through the Model Context Protocol, and the
// built-in file, web and database ones (desktop/mcp-client.js). Everything the main process keeps is shown here: each
// server's state, its tools with a switch of their own, and a form to add a local program or a remote address.
// A server's own words are drawn as text, never as markup, and every call it is asked for still needs the user's yes.

const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const t = (key, params) => I18n.t(key, params);

const STATUS = { connected: 'settings.mcp.status.connected', connecting: 'settings.mcp.status.connecting', error: 'settings.mcp.status.error', stopped: 'settings.mcp.status.stopped' };

// The browser_tabs answer as rows: "- 3: [Title](https://…)" per tab, the current one marked [active].
function parseBrowserTabs(text) {
 const rows = [];
 for (const line of String(text || '').split('\n')) {
  const match = /^\s*-?\s*(\d+)[:.)]\s*(\(current\)|\[active\])?\s*\[(.*?)\]\((.*?)\)\s*(\[active\]|\(current\))?/.exec(line);
  if (match) rows.push({ index: Number(match[1]), title: match[3] || match[4], url: match[4], active: !!(match[2] || match[5]) });
 }
 return rows;
}
const TRANSPORT = { builtin: 'settings.mcp.transport.builtin', stdio: 'settings.mcp.transport.stdio', sse: 'settings.mcp.transport.sse', http: 'settings.mcp.transport.http' };

class McpSettings {
 constructor({ root } = {}) {
  this.root = root;
  this.bridge = window.openghost?.mcp || null;
  this.view = null;
  this.adding = false;
  this.busy = new Map();
  if (!this.root) return;
  if (!this.bridge) {
   this.root.innerHTML = `<p class="settings-hint">${escapeHtml(t('settings.mcp.unavailable'))}</p>`;
   return;
  }
  this.root.innerHTML = `
   <p class="settings-lead">${escapeHtml(t('settings.mcp.lead'))}</p>
   <p class="settings-hint mcp-root"></p>
   <section class="mcp-section">
    <div class="mcp-section-head"><h3>${escapeHtml(t('settings.mcp.builtin'))}</h3><p>${escapeHtml(t('settings.mcp.builtinHint'))}</p></div>
    <div class="mcp-list" data-builtin></div>
   </section>
   <section class="mcp-section">
    <div class="mcp-section-head"><h3>${escapeHtml(t('settings.mcp.servers'))}</h3><p>${escapeHtml(t('settings.mcp.serversHint'))}</p></div>
    <div class="mcp-list" data-servers></div>
   </section>
   <form class="mcp-add" data-add novalidate>
    <div class="mcp-section-head"><h3>${escapeHtml(t('settings.mcp.add'))}</h3><p>${escapeHtml(t('settings.mcp.addHint'))}</p></div>
    <div class="mcp-fields">
     <label class="mcp-field"><span>${escapeHtml(t('settings.mcp.name'))}</span><input name="name" type="text" maxlength="60" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(t('settings.mcp.namePlaceholder'))}"></label>
     <label class="mcp-field"><span>${escapeHtml(t('settings.mcp.transport'))}</span>
      <select name="transport">
       <option value="stdio">${escapeHtml(t('settings.mcp.transport.stdio'))}</option>
       <option value="http">${escapeHtml(t('settings.mcp.transport.http'))}</option>
       <option value="sse">${escapeHtml(t('settings.mcp.transport.sse'))}</option>
      </select>
     </label>
     <label class="mcp-field mcp-command" data-for="stdio"><span>${escapeHtml(t('settings.mcp.command'))}</span><input name="command" type="text" autocomplete="off" spellcheck="false" placeholder="npx -y @modelcontextprotocol/server-filesystem D:\\experiment"></label>
     <label class="mcp-field mcp-url" data-for="remote"><span>${escapeHtml(t('settings.mcp.url'))}</span><input name="url" type="url" autocomplete="off" spellcheck="false" placeholder="https://example.com/mcp"></label>
    </div>
    <div class="mcp-add-foot">
     <button class="settings-button is-primary" type="submit">${escapeHtml(t('settings.mcp.connect'))}</button>
     <p class="mcp-status" data-status role="status"></p>
    </div>
   </form>`;
  // The address field gives way to the command field as the kind of connection changes.
  this.form = this.root.querySelector('[data-add]');
  this.form.addEventListener('change', event => { if (event.target.name === 'transport') this.paintForm(); });
  this.form.addEventListener('submit', event => this.onSubmit(event));
  this.root.addEventListener('click', event => this.onClick(event));
  this.bridge.onChange?.(() => this.refresh());
  this.paintForm();
  this.refresh();
 }

 paintForm() {
  if (!this.form) return;
  const transport = this.form.elements.transport?.value || 'stdio';
  for (const field of this.form.querySelectorAll('[data-for]')) field.hidden = field.dataset.for !== (transport === 'stdio' ? 'stdio' : 'remote');
 }

 async refresh() {
  if (!this.bridge) return;
  let view = null;
  try { view = await this.bridge.list(); } catch {}
  if (!view || !Array.isArray(view.servers)) return;
  this.view = view;
  this.paint();
 }

 paint() {
  const view = this.view;
  if (!view) return;
  const builtin = view.servers.find(server => server.builtin);
  const servers = view.servers.filter(server => !server.builtin);
  const builtinHost = this.root.querySelector('[data-builtin]'), serverHost = this.root.querySelector('[data-servers]');
  if (builtinHost) builtinHost.innerHTML = builtin ? this.card(builtin) : '';
  if (serverHost) serverHost.innerHTML = servers.length ? servers.map(server => this.card(server)).join('') : `<p class="mcp-empty">${escapeHtml(t('settings.mcp.none'))}</p>`;
  const rootLine = this.root.querySelector('.mcp-root');
  if (rootLine && view.root) rootLine.textContent = t('settings.mcp.root', { root: view.root });
  this.refreshBrowserTabs();
 }

 card(server) {
  const id = escapeHtml(server.id);
  const busy = this.busy.get(server.id);
  const status = server.builtin ? 'builtin' : (STATUS[server.status] ? server.status : 'stopped');
  const label = server.plugin ? t('settings.mcp.plugin') : server.builtin ? t('settings.mcp.alwaysOn') : server.curated ? 'Curated (optional)' : t(STATUS[status] || STATUS.stopped);
  const tools = Array.isArray(server.tools) ? server.tools : [];
  const error = server.error ? `<p class="mcp-error">${escapeHtml(server.error)}</p>` : '';
  const detail = server.builtin ? t('settings.mcp.builtinDetail') : (server.curated ? (server.label || server.command) : (server.transport === 'stdio' ? server.command : server.url));
  const managed = !!server.plugin;
  const curated = !!server.curated;
  const toggle = (server.builtin || managed) ? '' : `<button type="button" class="memory-switch" role="switch" data-act="enabled" aria-checked="${server.enabled ? 'true' : 'false'}" aria-label="${escapeHtml(t('settings.mcp.enable'))}"><span class="memory-switch-knob"></span></button>`;
  const actions = (server.builtin || managed) ? '' : `
   <button type="button" class="settings-button" data-act="reconnect"${busy ? ' disabled' : ''}>${escapeHtml(busy || t('settings.mcp.reconnect'))}</button>
   ${curated ? '' : `<button type="button" class="settings-button mcp-remove" data-act="remove"${busy ? ' disabled' : ''}>${escapeHtml(t('settings.mcp.remove'))}</button>`}`;
  const uv = server.curatedStatus;
  const uvLine = curated && uv && uv.uvx !== undefined ? `<p class="mcp-meta">${uv.uvx ? '✅ uvx detected' : '⚠️ uv/uvx not found'} · ${escapeHtml(uv.hint || '')}</p>` : '';
  const pwLine = curated && uv && uv.npx !== undefined ? `<p class="mcp-meta">${uv.npx ? '✅ npx detected' : '⚠️ npx not found'} · ${uv.chrome || uv.edge ? '✅ Chrome/Edge present' : '⚠️ no Chrome/Edge found'} · ${escapeHtml(uv.hint || '')}</p>` : '';
  const browserWarn = curated && Array.isArray(server.blockedHosts) && server.blockedHosts.length
   ? `<p class="mcp-meta">Sandbox browser: its own in-memory profile (no your cookies). Extension Mode below connects your real, logged-in Chrome read-only, and Write Mode can allow clicks and typing on domains you add - never on brokers or TradingView. Broker/trading sites are blocked (${escapeHtml(server.blockedHosts.slice(0, 4).join(', '))} and others): Browser Use will not navigate, click or type there, so no trade can be placed through it. JS-eval tools (browser_evaluate, browser_run_code) start off; all tool calls still require approval.</p>`
   : '';
  const warn = curated && Array.isArray(server.dangerousExcluded) && server.dangerousExcluded.length
   ? `<p class="mcp-meta">Dangerous tools excluded by default: ${escapeHtml(server.dangerousExcluded.join(', '))}. Per-tool switches control exposed tools; all MCP tool calls still require approval.</p>`
   : '';
  return `
   <article class="mcp-item${server.enabled ? '' : ' is-off'}" data-id="${id}" data-builtin="${server.builtin ? 'true' : 'false'}" data-plugin="${managed ? 'true' : 'false'}" data-curated="${curated ? 'true' : 'false'}">
    <div class="mcp-item-head">
     <div class="mcp-item-text">
      <div class="mcp-item-title"><span class="mcp-dot is-${status}" aria-hidden="true"></span><h4>${escapeHtml(server.name)}</h4><span class="mcp-badge">${escapeHtml(label)}</span></div>
      <p class="mcp-meta">${escapeHtml(t(TRANSPORT[server.transport] || TRANSPORT.stdio))}${detail ? ` · ${escapeHtml(detail)}` : ''} · ${escapeHtml(t('settings.mcp.toolCount', { n: tools.length }))}${managed ? ` · ${escapeHtml(t('settings.mcp.pluginHint'))}` : ''}</p>
      ${uvLine}
      ${pwLine}
      ${warn}
      ${browserWarn}
     </div>
     <div class="mcp-item-actions">${toggle}${actions}</div>
    </div>
    ${error}
    <div class="mcp-tools">${tools.length ? tools.map(tool => this.tool(server, tool)).join('') : `<p class="mcp-empty">${escapeHtml(curated && !server.enabled ? 'Enable this server to connect and discover its tools.' : t('settings.mcp.noTools'))}</p>`}</div>
    ${server.curatedKind === 'playwright' ? `<div class="browser-extension" data-browser-extension><div class="mcp-section-head"><h4>Extension Mode</h4>${server.extension ? '<span class="mcp-badge" data-ext-badge>READ-ONLY</span>' : ''}</div><p class="mcp-meta" data-ext-status>${server.extension ? 'Extension mode on — READ-ONLY. Install the Playwright Extension in Chrome or Edge, enable Browser Use, then click the extension icon in that browser to connect it here. Only navigate, snapshot, screenshot, tabs and wait are allowed; clicks and typing are refused.' : 'Off — the sandbox browser above is used. Extension mode connects to your real, logged-in Chrome instead, read-only.'}</p><button type="button" class="settings-button" data-ext-toggle>${server.extension ? 'Turn off Extension Mode' : 'Enable Extension Mode'}</button></div>` : ''}
    ${server.curatedKind === 'playwright' ? this.writePanel() : ''}
    ${server.curatedKind === 'playwright' ? `<div class="browser-tabs" data-browser-tabs><div class="mcp-section-head"><h4>Browser Tabs</h4><button type="button" class="settings-button" data-btabs-refresh>Refresh</button></div><div data-btabs-list><p class="mcp-empty">Enable Browser Use to list its tabs.</p></div></div>` : ''}
   </article>`;
 }

 // Write Mode, on top of Extension Mode: off by default, a typed "I UNDERSTAND" to turn it on, domains added
 // one at a time. It is memory-only in the main process, so the card always says it resets on restart.
 writePanel() {
  const write = this.view?.write || { enabled: false, extension: false, domains: [] };
  const domains = Array.isArray(write.domains) ? write.domains : [];
  const badge = write.enabled ? '<span class="mcp-badge is-writable" data-write-badge>WRITABLE</span>' : '';
  const status = write.enabled
   ? `⚠️ WRITE MODE ACTIVE — ${domains.length ? escapeHtml(domains.join(', ')) : 'no domains yet'}. Every click and type still needs your approval, and write mode resets when OpenGhost restarts.`
   : write.extension
    ? 'Off — Extension Mode is on and READ-ONLY. Write mode lets OpenGhost click and type on the domains you add, one approved action at a time.'
    : 'Off — turn on Extension Mode first; write mode only works in your real, logged-in browser.';
  const rows = domains.map(domain => `<div class="write-domain" data-write-domain-row="${escapeHtml(domain)}"><span class="write-domain-name">${escapeHtml(domain)}</span><button type="button" class="settings-button mcp-remove" data-write-remove="${escapeHtml(domain)}">Remove</button></div>`).join('');
  const on = write.enabled ? `
   <div class="write-domains" data-write-domains>${rows || '<p class="mcp-empty" data-write-empty>No domains yet. Add a site you may write on, such as github.com.</p>'}</div>
   <div class="write-add"><input class="write-input" type="text" data-write-domain placeholder="github.com" aria-label="Domain to allow writes on" autocomplete="off"><button type="button" class="settings-button" data-write-add>Add Domain</button></div>
   <p class="mcp-error" data-write-error hidden></p>
   <p class="mcp-meta">Broker and trading domains, and TradingView, cannot be added. Writes there are refused however the list reads.</p>
   <button type="button" class="settings-button mcp-remove" data-write-off>Turn off Write Mode</button>` : '';
  const ask = write.extension && !write.enabled
   ? '<button type="button" class="settings-button" data-write-request>Enable Write Mode</button>'
   : (write.enabled ? '' : '<button type="button" class="settings-button" disabled>Enable Write Mode</button>');
  return `
   <div class="browser-write" data-browser-write>
    <div class="mcp-section-head"><h4>Write Mode</h4>${badge}</div>
    <p class="mcp-meta" data-write-status>${status}</p>
    ${ask}
    ${on}
    <div class="write-confirm" data-write-confirm hidden>
     <p><strong>Write mode allows OpenGhost to click, type, and interact with your logged-in browser.</strong></p>
     <p class="mcp-meta">SAFETY RULES:</p>
     <ul class="write-rules">
      <li>Broker/trading domains (XM, TradingView order pages, etc.) are NEVER allowed, even in write mode.</li>
      <li>Every click/type action requires your explicit approval.</li>
      <li>Write mode resets when you restart OpenGhost.</li>
     </ul>
     <label class="write-label" for="write-understand">Type I UNDERSTAND to continue</label>
     <input class="write-input" id="write-understand" type="text" data-write-input autocomplete="off">
     <p class="mcp-error" data-write-mistake hidden>Type I UNDERSTAND exactly to continue.</p>
     <div class="write-confirm-actions"><button type="button" class="settings-button is-primary" data-write-confirm-btn>Enable Write Mode</button><button type="button" class="settings-button" data-write-cancel>Cancel</button></div>
    </div>
   </div>`;
 }

 tool(server, tool) {
  const name = escapeHtml(tool.name);
  const toggle = server.plugin ? '' : `<button type="button" class="memory-switch" role="switch" data-tool="${name}" aria-checked="${tool.enabled ? 'true' : 'false'}" aria-label="${name}"><span class="memory-switch-knob"></span></button>`;
  return `
   <div class="mcp-tool${tool.enabled ? '' : ' is-off'}">
    <div class="mcp-tool-text"><span class="mcp-tool-name">${name}</span>${tool.description ? `<span class="mcp-tool-about">${escapeHtml(tool.description)}</span>` : ''}</div>
    ${toggle}
   </div>`;
 }

 // The Browser Tabs panel: the person's press here is the approval, spent through the same one-use ticket
 // as any other call (authorize, then call with that ticket).
 async browserCall(args) {
  const name = 'mcp__browser_use__browser_tabs';
  const grant = await this.bridge.authorize(name, args).catch(() => null);
  if (!grant?.ticket) return { error: grant?.error || 'That call was not approved' };
  return Promise.race([
   this.bridge.call('btabs-' + Date.now(), name, args, grant.ticket).catch(error => ({ error: error.message })),
   new Promise(resolve => setTimeout(() => resolve({ error: 'The browser did not answer in time' }), 45000)),
  ]);
 }

 async refreshBrowserTabs() {
  const list = this.root.querySelector('[data-btabs-list]');
  if (!list || this.btabsBusy) return;
  let server = this.view?.servers.find(each => each.curatedKind === 'playwright');
  if (!server || server.status !== 'connected') {
   const fresh = await this.bridge.list().catch(() => null);
   if (fresh) { this.view = fresh; server = fresh.servers.find(each => each.curatedKind === 'playwright'); }
  }
  if (!server) return;
  if (server.status !== 'connected') {
   list.innerHTML = '<p class="mcp-empty">Enable Browser Use to list its tabs.</p>';
   return;
  }
  this.btabsBusy = true;
  try {
   const answer = await this.browserCall({ action: 'list' });
   const rows = parseBrowserTabs(answer?.text || '');
   list.innerHTML = rows.length ? rows.map(tab => `
    <article class="mcp-item${tab.active ? '' : ' is-off'}" data-tab-index="${tab.index}">
     <div class="mcp-item-head">
      <div class="mcp-item-text">
       <div class="mcp-item-title"><h4>${escapeHtml(tab.title || tab.url)}</h4>${tab.active ? '<span class="mcp-badge">Active</span>' : ''}</div>
       <p class="mcp-meta">${escapeHtml(tab.url)}</p>
      </div>
      <div class="mcp-item-actions">
       ${tab.active ? '' : `<button type="button" class="settings-button" data-btab-switch="${tab.index}">Switch</button>`}
       <button type="button" class="settings-button mcp-remove" data-btab-close="${tab.index}">Close</button>
      </div>
     </div>
    </article>`).join('') : `<p class="mcp-empty">${escapeHtml(answer?.error || 'No tabs reported.')}</p>`;
  } finally { this.btabsBusy = false; }
 }

 async onClick(event) {
  const writeButton = event.target.closest('button');
  if (writeButton && writeButton.closest('[data-browser-write]')) {
   const panel = this.root.querySelector('[data-write-confirm]');
   if (writeButton.hasAttribute('data-write-request')) { if (panel) { panel.hidden = false; this.root.querySelector('[data-write-input]')?.focus(); } return; }
   if (writeButton.hasAttribute('data-write-cancel')) { if (panel) panel.hidden = true; return; }
   if (writeButton.hasAttribute('data-write-confirm-btn')) {
    const typed = String(this.root.querySelector('[data-write-input]')?.value || '').trim();
    const mistake = this.root.querySelector('[data-write-mistake]');
    if (!/^i\s+understand$/i.test(typed)) { if (mistake) mistake.hidden = false; return; }
    if (mistake) mistake.hidden = true;
    const answer = await this.bridge.write({ enabled: true }).catch(error => ({ error: error.message }));
    if (answer?.error) this.say(answer.error);
    this.refresh();
    return;
   }
   if (writeButton.hasAttribute('data-write-off')) { await this.bridge.write({ enabled: false }).catch(() => {}); this.refresh(); return; }
   if (writeButton.hasAttribute('data-write-add')) {
    const input = this.root.querySelector('[data-write-domain]');
    const answer = await this.bridge.write({ add: String(input?.value || '') }).catch(error => ({ error: error.message }));
    const error = this.root.querySelector('[data-write-error]');
    if (answer?.error) { if (error) { error.textContent = answer.error; error.hidden = false; } }
    else this.refresh();
    return;
   }
   if (writeButton.dataset.writeRemove !== undefined) {
    await this.bridge.write({ remove: writeButton.dataset.writeRemove }).catch(() => {});
    this.refresh();
    return;
   }
  }
  const extButton = event.target.closest('button');
  if (extButton?.hasAttribute('data-ext-toggle')) {
   const card = extButton.closest('.mcp-item');
   const server = this.view?.servers.find(each => each.id === card?.dataset.id);
   if (!server) return;
   if (server.extension) {
    await this.bridge.update(server.id, { extension: false }).catch(() => {});
   } else {
    const warned = window.confirm('This connects to your real browser with logged-in sessions. Extension mode is READ-ONLY by default. Broker domains (XM, etc.) will never allow clicks/typing even in write mode.');
    if (!warned) return;
    await this.bridge.update(server.id, { extension: true, enabled: true }).catch(() => {});
   }
   this.refresh();
   return;
  }
  const tabButton = event.target.closest('button');
  if (tabButton?.dataset.btabsRefresh !== undefined && tabButton.hasAttribute('data-btabs-refresh')) { this.refreshBrowserTabs(); return; }
  if (tabButton && (tabButton.dataset.btabSwitch !== undefined || tabButton.dataset.btabClose !== undefined)) {
   const switching = tabButton.dataset.btabSwitch !== undefined;
   const index = Number(switching ? tabButton.dataset.btabSwitch : tabButton.dataset.btabClose);
   const answer = await this.browserCall({ action: switching ? 'select' : 'close', index });
   if (answer?.error) this.say(answer.error);
   else this.refreshBrowserTabs();
   return;
  }
  const button = event.target.closest('button');
  if (!button || button.type !== 'button') return;
  const item = button.closest('.mcp-item');
  if (!item) return;
  const id = item.dataset.id, builtin = item.dataset.builtin === 'true';
  const tool = button.dataset.tool;
  if (tool) {
   const server = this.view?.servers.find(server => server.id === id);
   const found = server?.tools.find(entry => entry.name === tool);
   if (!found) return;
   if (!found.enabled) {
    const lower = String(tool).toLowerCase();
    const dangerous = ['registry', 'process', 'powershell', 'shell', 'app', 'filesystem', 'file_system', 'exec', 'command', 'evaluate', 'run_code'].some(word => lower.includes(word));
    if (dangerous && !window.confirm(`Enable "${tool}"? This tool can make sensitive system changes. Every call will still require approval, but only enable it if you understand the risk.`)) return;
   }
   button.disabled = true;
   const answer = builtin ? await this.bridge.builtin({ [tool]: !found.enabled }) : await this.bridge.update(id, { tools: { [tool]: !found.enabled } });
   button.disabled = false;
   if (answer?.error) this.say(answer.error);
   return;
  }
  const act = button.dataset.act;
  if (act === 'enabled') {
   const server = this.view?.servers.find(entry => entry.id === id);
   if (!server) return;
   button.disabled = true;
   const answer = await this.bridge.update(id, { enabled: !server.enabled });
   button.disabled = false;
   if (answer?.error) this.say(answer.error);
   return;
  }
  if (act === 'reconnect') {
   this.busy.set(id, t('settings.mcp.connecting'));
   this.paint();
   const answer = await this.bridge.reconnect(id).catch(error => ({ error: error.message }));
   this.busy.delete(id);
   if (answer?.error) this.say(answer.error);
   this.refresh();
   return;
  }
  if (act === 'remove') {
   const server = this.view?.servers.find(entry => entry.id === id);
   if (!window.confirm(t('settings.mcp.confirm', { name: server?.name || '' }))) return;
   const answer = await this.bridge.remove(id);
   if (answer?.error) this.say(answer.error);
  }
 }

 async onSubmit(event) {
  event.preventDefault();
  if (this.adding) return;
  const form = this.form;
  const transport = form.elements.transport.value;
  const input = { name: form.elements.name.value.trim(), transport };
  if (transport === 'stdio') input.command = form.elements.command.value.trim();
  else input.url = form.elements.url.value.trim();
  if (transport === 'stdio' ? !input.command : !input.url) { this.say(t('settings.mcp.needAddress')); return; }
  const button = form.querySelector('button[type="submit"]');
  this.adding = true;
  button.disabled = true;
  button.textContent = t('settings.mcp.connecting');
  this.say('');
  const answer = await this.bridge.add(input).catch(error => ({ error: error.message }));
  this.adding = false;
  button.disabled = false;
  button.textContent = t('settings.mcp.connect');
  if (answer?.error) { this.say(answer.error); return; }
  if (answer?.status === 'error') { this.say(answer.error || t('settings.mcp.status.error')); }
  form.elements.name.value = '';
  form.elements.command.value = '';
  form.elements.url.value = '';
  this.refresh();
 }

 say(text) {
  const line = this.root.querySelector('[data-status]');
  if (line) line.textContent = text || '';
 }
}

window.McpSettings = McpSettings;
window.parseBrowserTabs = parseBrowserTabs;
})();