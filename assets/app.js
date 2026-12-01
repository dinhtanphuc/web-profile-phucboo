(() => {
  'use strict';

  /* ================= Cấu hình ================= */
  const API_URL = 'https://api.anthropic.com/v1/messages';
  const MODEL_IDS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'];
  const DEFAULT_SETTINGS = { apiKey: '', model: MODEL_IDS[0], maxTokens: 4096, lang: '', dlApi: '', theme: 'dark' };
  const MCP_BETA = 'mcp-client-2025-11-20';
  const CONN_IDS = ['jira', 'higgsfield'];
  const GROUPS = window.AGENT_GROUPS || [];
  const MAX_IMG_BYTES = 5 * 1024 * 1024;
  const APP_CONFIG = window.APP_CONFIG || {};

  /* ================= Lưu trữ ================= */
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { console.warn(e); return false; } },
    del(k) { try { localStorage.removeItem(k); } catch { /* bỏ qua */ } }
  };
  const K = { settings: 'pb.settings', store: 'pb.agents', last: 'pb.last', chat: id => 'pb.chat.' + id };

  let settings = { ...DEFAULT_SETTINGS, ...LS.get(K.settings, {}) };
  settings.conn = {
    jira: { email: '', token: '', url: '', ...((settings.conn || {}).jira || {}) },
    higgsfield: { token: '', url: '', ...((settings.conn || {}).higgsfield || {}) }
  };
  if (!settings.lang) settings.lang = /^vi\b/i.test(navigator.language || 'vi') ? 'vi' : 'en';

  let store = { overrides: {}, custom: [], removed: [], pinned: null, collapsed: [], ...LS.get(K.store, {}) };
  if (!Array.isArray(store.collapsed)) store.collapsed = [];
  if (!Array.isArray(store.pinned)) store.pinned = [...(window.DEFAULT_PINNED || [])];
  const saveStore = () => LS.set(K.store, store);

  const DEFAULTS = window.DEFAULT_AGENTS || [];
  const defaultIds = new Set(DEFAULTS.map(a => a.id));

  /* ================= Ngôn ngữ ================= */
  const I18N = window.I18N || { vi: {}, en: {} };
  function t(key, vars) {
    const dict = I18N[settings.lang] || I18N.vi;
    let s = dict[key] != null ? dict[key] : (I18N.vi[key] != null ? I18N.vi[key] : key);
    if (vars && typeof s === 'string') s = s.replace(/\{(\w+)\}/g, (_, k) => vars[k] != null ? vars[k] : '');
    return s;
  }
  // Lấy trường theo ngôn ngữ: name_en khi đang ở EN, thiếu thì dùng bản gốc
  function loc(a, field) {
    if (settings.lang === 'en' && a[field + '_en'] != null && a[field + '_en'] !== '') return a[field + '_en'];
    return a[field];
  }
  function applyStaticText() {
    document.documentElement.lang = settings.lang;
    document.documentElement.dataset.theme = settings.theme === 'light' ? 'light' : 'dark';
    document.querySelectorAll('[data-i18n]').forEach(n => { n.textContent = t(n.dataset.i18n); });
    document.querySelectorAll('[data-i18n-html]').forEach(n => { n.innerHTML = t(n.dataset.i18nHtml); });
    document.querySelectorAll('[data-i18n-ph]').forEach(n => { n.placeholder = t(n.dataset.i18nPh); });
    document.querySelectorAll('[data-i18n-title]').forEach(n => { n.title = t(n.dataset.i18nTitle); });
    document.querySelectorAll('[data-i18n-aria]').forEach(n => { n.setAttribute('aria-label', t(n.dataset.i18nAria)); });
    document.querySelectorAll('[data-lang]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.lang === settings.lang)));
    const models = t('models');
    document.getElementById('modelList').innerHTML = MODEL_IDS.map(id => `<option value="${id}">${esc(models[id] || id)}</option>`).join('');
  }
  function setLang(lang) {
    if (lang === settings.lang) return;
    settings.lang = lang;
    LS.set(K.settings, settings);
    applyStaticText();
    if (current) selectAgent(current.id, true);
  }

  function allAgents() {
    const base = DEFAULTS
      .filter(a => !store.removed.includes(a.id))
      .map(a => {
        const ov = store.overrides[a.id];
        // Khi đã sửa agent mặc định, bản sửa thay cho cả hai ngôn ngữ
        const merged = ov ? { ...a, ...ov, name_en: '', description_en: '', group_en: '', starters_en: null } : { ...a };
        return { ...merged, builtIn: true, edited: !!ov };
      });
    return base.concat(store.custom.map(a => ({ ...a, builtIn: false })));
  }
  const findAgent = id => allAgents().find(a => a.id === id);
  const isTool = a => a && a.type === 'tool';

  /* ================= Trạng thái ================= */
  const chats = {};
  const running = {};
  let current = null;
  let attachments = [];
  let liveEl = null, liveMsg = null, rafPending = false;
  const connOff = {};          // agentId -> Set kết nối đã tắt trong phiên

  function getChat(id) {
    if (!chats[id]) chats[id] = LS.get(K.chat(id), []);
    return chats[id];
  }
  function saveChat(id) {
    const slim = getChat(id).map(m => ({ role: m.role, text: m.text, error: m.error || undefined, tools: m.tools && m.tools.length ? m.tools : undefined, imgCount: (m.images ? m.images.length : m.imgCount) || undefined }));
    if (!LS.set(K.chat(id), slim)) toast(t('storageFull'));
  }

  /* ================= DOM ================= */
  const $ = s => document.querySelector(s);
  const el = {
    rail: $('#rail'), scrim: $('#scrim'), list: $('#agentList'), search: $('#search'),
    desk: $('#desk'), icon: $('#agentIcon'), name: $('#agentName'), desc: $('#agentDesc'), modelChip: $('#modelChip'),
    thread: $('#thread'), form: $('#composer'), input: $('#input'), send: $('#sendBtn'),
    file: $('#fileInput'), attachRow: $('#attachRow'), toast: $('#toast'),
    sDlg: $('#settingsDlg'), aDlg: $('#agentDlg'), editBtn: $('#editAgent'), clearBtn: $('#clearChat'),
    connRow: $('#connRow')
  };

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let toastTimer;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, 2800);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    toast(t('copied'));
  }

  /* ================= Markdown tối giản (an toàn: escape trước) ================= */
  function inline(s) {
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    s = esc(s)
      .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\w)/g, '$1<em>$2</em>')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)"]+[^\s<)".,;:!?])/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
      .replace(/&lt;br\s*\/?&gt;/gi, '<br>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => '<code>' + esc(codes[+i]) + '</code>');
  }
  function splitRow(line) {
    let l = line.trim();
    if (l.startsWith('|')) l = l.slice(1);
    if (l.endsWith('|')) l = l.slice(0, -1);
    return l.split('|').map(c => c.trim());
  }
  function mdBlocks(text) {
    const lines = text.split('\n');
    let out = '', i = 0;
    const isTableSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { const lv = m[1].length; out += `<h${lv}>${inline(m[2])}</h${lv}>`; i++; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { out += '<hr>'; i++; continue; }
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = splitRow(line); i += 2;
        let rows = '';
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows += '<tr>' + splitRow(lines[i]).map(c => `<td>${inline(c)}</td>`).join('') + '</tr>'; i++;
        }
        out += `<div class="table-wrap"><table><thead><tr>${head.map(h => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
        continue;
      }
      if (/^\s*>/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out += `<blockquote>${mdBlocks(q.join('\n'))}</blockquote>`; continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const re = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/;
        const items = [];
        while (i < lines.length && lines[i].trim()) {
          if (re.test(lines[i])) items.push(lines[i].replace(re, ''));
          else if (/^\s{2,}\S/.test(lines[i]) && items.length) items[items.length - 1] += '\n' + lines[i].trim();
          else break;
          i++;
        }
        const tag = ordered ? 'ol' : 'ul';
        out += `<${tag}>${items.map(it => `<li>${inline(it).replace(/\n/g, '<br>')}</li>`).join('')}</${tag}>`; continue;
      }
      const p = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*>|\s*([-*+]|\d+[.)])\s+)/.test(lines[i]) &&
        !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) { p.push(lines[i]); i++; }
      if (!p.length) { p.push(lines[i]); i++; }
      out += `<p>${p.map(inline).join('<br>')}</p>`;
    }
    return out;
  }
  function md(src) {
    const parts = String(src || '').replace(/\r/g, '').split(/^```/m);
    let html = '';
    parts.forEach((part, idx) => {
      if (idx % 2 === 0) { html += mdBlocks(part); return; }
      const nl = part.indexOf('\n');
      const lang = (nl === -1 ? part : part.slice(0, nl)).trim();
      const code = nl === -1 ? '' : part.slice(nl + 1).replace(/\n$/, '');
      const dlBtn = /^(srt|vtt|csv|json|md|txt|ass|sql|ts|js|py|java|cs|feature|ya?ml|xml|sh|http)$/i.test(lang) ? `<button type="button" data-dl-code="${esc(lang.toLowerCase())}">${esc(t('downloadFile'))} .${esc(lang.toLowerCase())}</button>` : '';
      html += `<div class="code"><div class="code-bar"><span>${esc(lang || 'text')}</span><span class="code-actions">${dlBtn}<button type="button" data-copy-code>${esc(t('copy'))}</button></span></div><pre><code>${esc(code)}</code></pre></div>`;
    });
    return withMedia(html);
  }

  // Link ảnh / video (kết quả Higgsfield...) được hiện trực tiếp bên dưới đoạn văn
  const IMG_RE = /\.(png|jpe?g|webp|gif|avif)(\?|#|$)/i;
  const VID_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i;
  function withMedia(html) {
    if (!/<a href="https?:/.test(html)) return html;
    const box = document.createElement('div');
    box.innerHTML = html;
    const seen = new Set();
    box.querySelectorAll('a[href]').forEach(a => {
      const href = a.getAttribute('href');
      if (seen.has(href) || a.closest('pre, .media')) return;
      const isImg = IMG_RE.test(href), isVid = VID_RE.test(href);
      if (!isImg && !isVid) return;
      seen.add(href);
      const fig = document.createElement('figure');
      fig.className = 'media';
      fig.innerHTML = (isImg
        ? `<img src="${esc(href)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : `<video src="${esc(href)}" controls playsinline preload="metadata"></video>`) +
        `<figcaption><a href="${esc(href)}" target="_blank" rel="noopener">${esc(t('openMedia'))} ↗</a></figcaption>`;
      const block = a.closest('p, li, td, blockquote') || a;
      const anchor = block.closest('ul, ol, .table-wrap') || block;
      anchor.after(fig);
    });
    return box.innerHTML;
  }

  /* ================= Danh sách agent ================= */
  function groupOf(a) {
    const g = a.group || '';
    const def = GROUPS.find(x => x.id === g || x.name === g || x.name_en === g);
    if (def) return { key: def.id, name: loc(def, 'name'), icon: def.icon || '' };
    if (g) return { key: 'g:' + g, name: g, icon: '' };
    return a.builtIn ? { key: 'other', name: t('other'), icon: '' } : { key: 'mine', name: t('myAgents'), icon: '' };
  }

  function itemHtml(a) {
    const isPinned = store.pinned.includes(a.id);
    return `<div class="agent-item" role="button" tabindex="0" data-id="${esc(a.id)}" style="--c:${esc(a.color || '#8FA3FF')}" aria-current="${!!(current && current.id === a.id)}">
      <span class="tile" aria-hidden="true">${esc(a.icon || '🤖')}</span>
      <span class="label">${esc(loc(a, 'name'))}</span>
      ${running[a.id] ? `<span class="busy-dot" title="${esc(t('busy'))}"></span>` : ''}
      <button class="pin" type="button" data-pin="${esc(a.id)}" aria-pressed="${isPinned}" title="${esc(isPinned ? t('unpin') : t('pin'))}">${isPinned ? '★' : '☆'}</button>
    </div>`;
  }

  function renderList() {
    const q = el.search.value.trim().toLowerCase();
    const agents = allAgents().filter(a => !q ||
      [a.name, a.name_en, a.description, a.description_en, a.group].filter(Boolean).join(' ').toLowerCase().includes(q));
    if (!agents.length) {
      el.list.innerHTML = `<p class="empty-list">${esc(t('noMatch', { q }))}</p>`;
      return;
    }
    let html = '';
    const pinned = agents.filter(a => store.pinned.includes(a.id))
      .sort((a, b) => store.pinned.indexOf(a.id) - store.pinned.indexOf(b.id));
    if (pinned.length && !q) {
      html += `<section class="group pinned"><div class="group-title">★ ${esc(t('pinned'))}</div>${pinned.map(itemHtml).join('')}</section>`;
    }
    const groups = new Map();
    GROUPS.forEach(g => groups.set(g.id, null));
    for (const a of agents) {
      const g = groupOf(a);
      if (!groups.get(g.key)) groups.set(g.key, { ...g, items: [] });
      groups.get(g.key).items.push(a);
    }
    for (const [key, g] of groups) {
      if (!g) continue;
      const open = q || !store.collapsed.includes(key) || (current && g.items.some(a => a.id === current.id) && !store.collapsed.includes(key));
      html += `<section class="group${open ? ' open' : ''}">
        <button type="button" class="group-head" data-group="${esc(key)}" aria-expanded="${!!open}" title="${esc(t('groupToggle'))}">
          ${g.icon ? `<span class="group-icon" aria-hidden="true">${esc(g.icon)}</span>` : ''}
          <span class="group-name">${esc(g.name)}</span>
          <span class="group-count">${g.items.length}</span>
          <span class="chev" aria-hidden="true"></span>
        </button>
        <div class="group-body">${g.items.map(itemHtml).join('')}</div>
      </section>`;
    }
    el.list.innerHTML = html;
  }

  el.list.addEventListener('click', e => {
    const gh = e.target.closest('[data-group]');
    if (gh) {
      const k = gh.dataset.group;
      store.collapsed = store.collapsed.includes(k) ? store.collapsed.filter(x => x !== k) : [...store.collapsed, k];
      saveStore(); renderList(); return;
    }
    const pin = e.target.closest('[data-pin]');
    if (pin) {
      e.stopPropagation();
      const id = pin.dataset.pin;
      store.pinned = store.pinned.includes(id) ? store.pinned.filter(x => x !== id) : [...store.pinned, id];
      saveStore(); renderList(); return;
    }
    const item = e.target.closest('.agent-item');
    if (item) { selectAgent(item.dataset.id); closeRail(); }
  });
  el.list.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('agent-item')) {
      e.preventDefault(); selectAgent(e.target.dataset.id); closeRail();
    }
  });
  el.search.addEventListener('input', renderList);
  document.querySelectorAll('[data-lang]').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang)));

  /* ================= Chọn agent ================= */
  const modelFor = a => (a && a.model && a.model.trim()) || settings.model || DEFAULT_SETTINGS.model;

  function selectAgent(id, keepFocus) {
    const a = findAgent(id) || allAgents()[0];
    if (!a) return;
    current = a;
    LS.set(K.last, a.id);
    document.documentElement.style.setProperty('--agent', a.color || '#3550E8');
    el.icon.textContent = a.icon || '🤖';
    el.name.textContent = loc(a, 'name');
    el.desc.textContent = loc(a, 'description') || '';
    el.desc.title = loc(a, 'description') || '';
    const tool = isTool(a);
    if (a.tool !== 'market') stopPrices();
    if (a.tool !== 'studio') stopStudio();
    el.modelChip.hidden = tool;
    el.editBtn.hidden = tool;
    el.clearBtn.hidden = tool;
    el.form.hidden = tool;
    el.modelChip.textContent = a.provider === 'free' ? t('freeChip') : modelFor(a);
    el.form.classList.toggle('speak', !!a.speak);
    stopListening();
    document.title = loc(a, 'name') + ' · Phucboo Agents';
    renderList();
    renderConnChips();
    updateRulesBtn();
    if (tool) renderTool(); else { renderThread(); updateSendBtn(); }
    if (!keepFocus && !tool && matchMedia('(min-width: 861px)').matches) el.input.focus();
  }

  /* ================= Kết nối MCP ================= */
  const workerBase = () => (settings.dlApi || APP_CONFIG.downloaderApi || '').trim().replace(/\/+$/, '');
  function connServer(id) {
    const c = settings.conn[id] || {};
    const base = workerBase();
    if (id === 'jira') {
      if (!c.email || !c.token) return null;
      const url = (c.url || '').trim() || (base ? base + '/mcp/atlassian' : '');
      if (!url) return null;
      let b64;
      try { b64 = btoa(unescape(encodeURIComponent(c.email.trim() + ':' + c.token.trim()))); } catch { return null; }
      return { type: 'url', name: 'jira', url, authorization_token: 'basic:' + b64 };
    }
    if (id === 'higgsfield') {
      const url = (c.url || '').trim() || (base ? base + '/mcp/higgsfield' : '');
      if (!url) return null;
      const def = { type: 'url', name: 'higgsfield', url };
      if (c.token) def.authorization_token = c.token.trim();
      return def;
    }
    return null;
  }
  const agentConns = a => (a && Array.isArray(a.mcp) ? a.mcp.filter(id => CONN_IDS.includes(id)) : []);
  function activeServers(a) {
    const off = connOff[a.id] || new Set();
    return agentConns(a).filter(id => !off.has(id)).map(connServer).filter(Boolean);
  }
  function renderConnChips() {
    const conns = isTool(current) ? [] : agentConns(current).filter(id => connServer(id));
    el.connRow.hidden = !conns.length;
    const off = connOff[current.id] || new Set();
    el.connRow.innerHTML = conns.map(id => {
      const on = !off.has(id), name = t('conn_' + id);
      return `<button type="button" class="conn-chip" data-conn="${id}" aria-pressed="${on}" title="${esc(t(on ? 'chipOn' : 'chipOff', { name }))}"><span class="dot"></span>${esc(name)}</button>`;
    }).join('');
  }
  el.connRow.addEventListener('click', e => {
    const b = e.target.closest('[data-conn]');
    if (!b) return;
    const set = connOff[current.id] || (connOff[current.id] = new Set());
    set.has(b.dataset.conn) ? set.delete(b.dataset.conn) : set.add(b.dataset.conn);
    renderConnChips();
  });

  /* ================= Khung chat ================= */
  function renderThread() {
    liveEl = null;
    const msgs = getChat(current.id);
    if (!msgs.length) {
      const starters = (loc(current, 'starters') || []).filter(Boolean);
      el.thread.innerHTML = `<div class="welcome">
        <div class="big" aria-hidden="true">${esc(current.icon || '🤖')}</div>
        <h2>${esc(loc(current, 'name'))}</h2>
        <p>${esc(loc(current, 'description') || t('startHint'))}</p>
        ${starters.length ? `<div class="starters">${starters.map((s, i) => `<button type="button" class="starter" data-starter="${i}">${esc(s.trim())}</button>`).join('')}</div>` : ''}
        ${missingConnNote()}
        ${current.provider === 'free' ? freeNote() : ''}
        ${settings.apiKey || current.provider === 'free' ? '' : `<div class="key-warning"><strong>${esc(t('noKeyTitle'))}</strong> ${esc(t('noKeyBody'))}<br><button type="button" class="btn btn-sm" data-open-settings>${esc(t('enterKey'))}</button></div>`}
      </div>`;
      return;
    }
    el.thread.innerHTML = msgs.map((m, i) => msgHtml(m, i, msgs)).join('');
    if (running[current.id]) {
      liveMsg = msgs[msgs.length - 1];
      liveEl = el.thread.querySelector('.msg:last-child .body');
    }
    el.thread.scrollTop = el.thread.scrollHeight;
  }

  function missingConnNote() {
    const missing = agentConns(current).filter(id => !connServer(id)).map(id => t('conn_' + id));
    if (!missing.length) return '';
    const names = missing.join(', ');
    return `<div class="key-warning soft">${esc(t('needConn', { names }))}<br><button type="button" class="btn btn-sm" data-open-settings="conn">${esc(t('openConn'))}</button></div>`;
  }

  function toolsHtml(tools) {
    if (!tools || !tools.length) return '';
    return `<div class="tool-chips">${tools.map(tl => `<span class="tool-chip${tl.error ? ' err' : tl.done ? ' done' : ''}"><span class="dot"></span>${esc(t('conn_' + tl.server) || tl.server)} · ${esc(tl.name)}${tl.error ? ' · ' + esc(t('toolErr')) : ''}</span>`).join('')}</div>`;
  }

  function msgHtml(m, i, msgs) {
    if (m.role === 'user') {
      const imgs = m.images && m.images.length
        ? `<div class="thumbs">${m.images.map(im => `<img src="${im.url || `data:${im.media_type};base64,${im.data}`}" alt="${esc(t('imgAttached'))}">`).join('')}</div>`
        : (m.imgCount ? `<div class="img-note">${esc(t('imgNote', { n: m.imgCount }))}</div>` : '');
      return `<div class="msg user">${imgs}${m.text ? `<div class="bubble">${esc(m.text)}</div>` : ''}</div>`;
    }
    const isLast = i === msgs.length - 1;
    const streaming = isLast && running[current.id];
    const body = toolsHtml(m.tools) + (m.error ? `<p>${esc(m.text)}</p>` : (m.text ? md(m.text) : `<p class="thinking">${esc(t('thinking'))}</p>`));
    const actions = streaming ? '' : `<div class="msg-actions">
        ${m.error ? '' : `<button type="button" data-copy-msg="${i}">${esc(t('copy'))}</button>`}
        ${!m.error && current.speak && 'speechSynthesis' in window ? `<button type="button" data-speak="${i}">🔊 ${esc(t('listen'))}</button>` : ''}
        ${isLast ? `<button type="button" data-retry>${esc(t('retry'))}</button>` : ''}
      </div>`;
    const itms = current.itms && !streaming && !m.error && /^## TC-/m.test(m.text || '') ? itmsPanel(m.text, i) : '';
    return `<div class="msg assistant${m.error ? ' error' : ''}${streaming ? ' streaming' : ''}"><div class="body">${body}</div>${itms}${actions}</div>`;
  }

  el.thread.addEventListener('click', e => {
    const tg = e.target;
    if (tg.matches('[data-copy-code]')) { copyText(tg.closest('.code').querySelector('pre').textContent); return; }
    if (tg.matches('[data-dl-code]')) {
      const ext = tg.dataset.dlCode;
      const text = tg.closest('.code').querySelector('pre').textContent;
      const mime = { json: 'application/json', csv: 'text/csv' }[ext] || 'text/plain';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([ext === 'csv' ? '\ufeff' + text : text], { type: mime + ';charset=utf-8' }));
      a.download = `${current.id}_${new Date().toISOString().slice(0, 10)}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return;
    }
    if (tg.matches('[data-copy-msg]')) { copyText(getChat(current.id)[+tg.dataset.copyMsg].text); return; }
    if (tg.matches('[data-retry]')) { retry(); return; }
    if (tg.matches('[data-speak]')) { speakEnglish(getChat(current.id)[+tg.dataset.speak].text); return; }
    if (tg.matches('[data-open-settings]')) { openSettings(null, tg.dataset.openSettings === 'conn'); return; }
    const st = tg.closest('[data-starter]');
    if (st) {
      el.input.value = loc(current, 'starters')[+st.dataset.starter];
      autoGrow(); el.input.focus();
      el.input.setSelectionRange(el.input.value.length, el.input.value.length);
    }
  });

  function nearBottom() { return el.thread.scrollHeight - el.thread.scrollTop - el.thread.clientHeight < 140; }
  function scheduleLive() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (!liveEl || !liveMsg || !current) return;
      const stick = nearBottom();
      liveEl.innerHTML = toolsHtml(liveMsg.tools) + (liveMsg.text ? md(liveMsg.text) : `<p class="thinking">${esc(t('thinking'))}</p>`);
      if (stick) el.thread.scrollTop = el.thread.scrollHeight;
    });
  }

  /* ================= Gọi Claude ================= */
  function toApiMessages(msgs) {
    const out = [];
    for (const m of msgs) {
      if (m.error || (m.role === 'assistant' && !m.text.trim())) continue;
      let content;
      if (m.role === 'user' && m.images && m.images.length) {
        content = m.images.map(im => ({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } }));
        content.push({ type: 'text', text: m.text || t('seeImg') });
      } else {
        let txt = m.text || '';
        if (m.role === 'user' && m.imgCount && !(m.images && m.images.length)) txt = t('imgGone', { n: m.imgCount }) + '\n' + txt;
        content = txt;
      }
      const prev = out[out.length - 1];
      if (prev && prev.role === m.role) {
        const toBlocks = c => typeof c === 'string' ? [{ type: 'text', text: c }] : c;
        prev.content = toBlocks(prev.content).concat(toBlocks(content));
      } else out.push({ role: m.role, content });
    }
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
  }

  function friendlyError(status, message) {
    const m = message ? ` (${message})` : '';
    switch (status) {
      case 401: return t('e401');
      case 403: return t('e403') + m;
      case 404: return t('e404') + m;
      case 413: return t('e413');
      case 429: return t('e429') + m;
      case 500: case 502: case 503: return t('e5xx');
      case 529: return t('e529');
      case 400: return t('e400') + m;
      default: return (message || t('eOther')) + (status ? ` [${status}]` : '');
    }
  }

  async function runAssistant(agent) {
    const id = agent.id;
    const msgs = getChat(id);
    const apiMessages = toApiMessages(msgs);
    const reply = { role: 'assistant', text: '' };
    msgs.push(reply);
    const ctrl = new AbortController();
    running[id] = ctrl;
    if (current.id === id) renderThread();
    renderList(); updateSendBtn();

    const teamRules = agent.teamRules ? getRules(agent.id).trim() : '';
    const system = ((agent.system || '') + (teamRules ? '\n\n=== TEAM RULES (project-specific; they refine and override the defaults above) ===\n' + teamRules : '') + t('langSuffix')).trim();
    const servers = activeServers(agent);
    const headers = {
      'content-type': 'application/json',
      'x-api-key': settings.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    };
    const payload = {
      model: modelFor(agent),
      max_tokens: Number(settings.maxTokens) || DEFAULT_SETTINGS.maxTokens,
      system: system || undefined,
      messages: apiMessages,
      stream: true
    };
    if (servers.length) {
      headers['anthropic-beta'] = MCP_BETA;
      payload.mcp_servers = servers;
      payload.tools = servers.map(sv => ({ type: 'mcp_toolset', mcp_server_name: sv.name }));
    }
    if (agent.webSearch) {
      payload.tools = (payload.tools || []).concat({ type: 'web_search_20250305', name: 'web_search', max_uses: 6 });
      payload.system = (payload.system || '') + `\n\nThời điểm hiện tại: ${new Date().toISOString()} (giờ Việt Nam ${new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}).`;
    }
    try {
      if (agent.provider === 'free') { await streamFree(system, apiMessages, reply, ctrl.signal, id); return; }
      const res = await fetch(API_URL, {
        method: 'POST',
        signal: ctrl.signal,
        headers,
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw Object.assign(new Error(friendlyError(res.status, err && err.error && err.error.message)), { friendly: true });
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '', stop = null;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replace(/\r/g, '');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
          if (!data) continue;
          let ev; try { ev = JSON.parse(data); } catch { continue; }
          if (ev.type === 'content_block_start' && ev.content_block) {
            const cb = ev.content_block;
            if (cb.type === 'server_tool_use') {
              (reply.tools || (reply.tools = [])).push({ id: cb.id, name: cb.name, server: 'web', done: false });
            } else if (cb.type === 'web_search_tool_result') {
              const tl = (reply.tools || []).find(x => x.id === cb.tool_use_id);
              if (tl) { tl.done = true; tl.error = !!(cb.content && cb.content.type === 'web_search_tool_result_error'); }
            } else if (cb.type === 'mcp_tool_use') {
              (reply.tools || (reply.tools = [])).push({ id: cb.id, name: cb.name, server: cb.server_name, done: false });
            } else if (cb.type === 'mcp_tool_result') {
              const tl = (reply.tools || []).find(x => x.id === cb.tool_use_id);
              if (tl) { tl.done = true; tl.error = !!cb.is_error; }
            } else if (cb.type === 'text' && reply.text && !/\n\n$/.test(reply.text)) {
              reply.text += '\n\n';
            }
            if (current.id === id) scheduleLive();
          } else if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
            reply.text += ev.delta.text;
            if (current.id === id) scheduleLive();
          } else if (ev.type === 'message_delta' && ev.delta) {
            stop = ev.delta.stop_reason || stop;
            if (stop === 'pause_turn') reply.text += '\n\n' + t('pauseTurn');
          } else if (ev.type === 'error') {
            const et = ev.error && ev.error.type;
            throw Object.assign(new Error(friendlyError(et === 'overloaded_error' ? 529 : 0, ev.error && ev.error.message)), { friendly: true });
          }
        }
      }
      if (stop === 'max_tokens') reply.text += '\n\n' + t('truncated');
      if (stop === 'refusal' && !reply.text.trim()) reply.text = t('refused');
    } catch (e) {
      if (e.name === 'AbortError') {
        reply.text += (reply.text ? '\n\n' : '') + t('stopped');
      } else {
        const partial = reply.text;
        reply.error = true;
        reply.text = e.friendly ? e.message : t('netError');
        if (partial) msgs.splice(msgs.length - 1, 0, { role: 'assistant', text: partial });
      }
    } finally {
      delete running[id];
      saveChat(id);
      if (current.id === id && !isTool(current)) renderThread();
      renderList(); updateSendBtn();
    }
  }

  /* ================= Kiểm tra định dạng iTMS (mô phỏng luật của generate-test-cases) ================= */
  const ITMS_ENUM = {
    Priority: ['High', 'Medium', 'Low'],
    Type: ['Functional', 'Regression', 'Smoke', 'Integration', 'UI/UX', 'Negative'],
    Execution: ['Unit Test', 'Integration Test', 'Manual', 'Automation'],
    Technique: ['EP', 'BVA', 'DT', 'EG']
  };
  const ITMS_REQUIRED = ['Suite', 'AC', 'Title', 'Preconditions', 'Steps', 'Test Data', 'Expected', 'Priority', 'Technique'];

  function extractTestcasesMd(text) {
    const blocks = [...String(text || '').matchAll(/```(?:markdown|md)?\n([\s\S]*?)```/g)].map(m => m[1]).filter(b => /^## TC-/m.test(b));
    if (blocks.length) return blocks.sort((a, b) => b.length - a.length)[0].trim() + '\n';
    const s = String(text || '');
    const start = s.search(/^# Test Cases/m);
    return (start >= 0 ? s.slice(start) : s).trim() + '\n';
  }

  function countNumbered(v) {
    const nums = [...String(v).matchAll(/(?:^|\s)(\d{1,2})[.)]\s/g)].map(m => +m[1]);
    let n = 0;
    for (const x of nums) if (x === n + 1) n = x;
    return n;
  }

  function validateItms(md) {
    const errors = [], warnings = [];
    const tcs = [];
    const parts = md.split(/^(?=## )/m);
    const ids = new Set();
    for (const part of parts) {
      const head = part.match(/^## (TC-[A-Za-z0-9]+-\d+)\s*$/m);
      if (!head || part.indexOf('## TC-') !== 0) continue;
      const id = head[1];
      if (ids.has(id)) errors.push(t('itE_dup', { id }));
      ids.add(id);
      const body = part.slice(part.indexOf('\n') + 1).replace(/\s+$/, '');
      if (/\n\s*\n\s*- \*\*/.test(body)) errors.push(t('itE_blank', { id }));
      const f = {};
      body.split('\n').forEach(line => {
        const m = line.match(/^- \*\*([^*]+)\*\*:\s*(.*)$/);
        if (m) f[m[1].trim()] = m[2].trim();
      });
      tcs.push({ id, ...f });
      ITMS_REQUIRED.forEach(k => { if (!f[k]) errors.push(t('itE_missing', { id, field: k })); });
      if (!f.Type || !f.Execution) warnings.push(t('itW_typeExec', { id }));
      const title = f.Title || '';
      if (title) {
        if (/^(should|test|ensure|validate|confirm)\b/i.test(title)) errors.push(t('itE_lead', { id, title }));
        else if (!/^(Verify|Check)\s+\S.*?\s(when|if|by)\s+\S/.test(title)) errors.push(t('itE_title', { id, title }));
        else if (/\sby default\s*$/i.test(title)) warnings.push(t('itW_default', { id }));
      }
      if (f.AC && !/^AC-\d+$/.test(f.AC)) errors.push(t('itE_ac', { id, ac: f.AC }));
      Object.entries(ITMS_ENUM).forEach(([k, list]) => {
        if (f[k] && !list.includes(f[k])) errors.push(t('itE_enum', { id, field: k, value: f[k], allowed: list.join(' / ') }));
      });
      if (f.Steps && f.Expected) {
        const s = countNumbered(f.Steps), e = countNumbered(f.Expected);
        if ((s > 1 || e > 1) && s !== e) errors.push(t('itE_mismatch', { id, s: s || 1, e: e || 1 }));
      }
      if (f['ITMS ID']) warnings.push(t('itW_itmsId', { id }));
      if (/<TBD:[^>]+>/.test(f['Test Data'] || '') && !/## Open Questions[\s\S]*TBD/i.test(md)) warnings.push(t('itW_tbd', { id }));
    }
    // Ma trận truy vết
    const matrix = new Map();
    const mt = md.match(/## Traceability Matrix([\s\S]*?)(?=\n## )/);
    if (mt) mt[1].split('\n').forEach(l => { const m = l.match(/^\|\s*(AC-\d+)\s*\|/); if (m) matrix.set(m[1], true); });
    else if (tcs.length) warnings.push(t('itW_noMatrix'));
    const acUsed = new Set(tcs.map(x => x.AC).filter(Boolean));
    [...matrix.keys()].forEach(ac => { if (!acUsed.has(ac)) warnings.push(t('itW_acNoTc', { ac })); });
    if (mt) [...acUsed].forEach(ac => { if (!matrix.has(ac)) warnings.push(t('itW_acNotInMatrix', { ac })); });
    if (!/^## Open Questions/m.test(md)) warnings.push(t('itW_section', { name: 'Open Questions' }));
    if (!/^## Affected Other Features/m.test(md)) warnings.push(t('itW_section', { name: 'Affected Other Features (Confirmed)' }));
    const mix = {};
    tcs.forEach(x => { if (x.Execution) mix[x.Execution] = (mix[x.Execution] || 0) + 1; });
    return { tcs, errors, warnings, mix };
  }

  function itmsPanel(text, i) {
    const md = extractTestcasesMd(text);
    const r = validateItms(md);
    if (!r.tcs.length) return '';
    const ok = !r.errors.length;
    const mix = Object.entries(r.mix).map(([k, v]) => `${k} ${v}`).join(' · ');
    const list = (arr, cls) => arr.length ? `<ul class="${cls}">${arr.slice(0, 40).map(x => `<li>${esc(x)}</li>`).join('')}${arr.length > 40 ? `<li>… +${arr.length - 40}</li>` : ''}</ul>` : '';
    return `<div class="itms ${ok ? 'pass' : 'fail'}">
      <div class="itms-head"><strong>${ok ? '✅' : '⛔'} ${esc(t('itTitle'))}: ${esc(ok ? t('itPass', { n: r.tcs.length }) : t('itFail', { n: r.tcs.length, e: r.errors.length }))}</strong>${r.warnings.length ? ` <span>${esc(t('itWarnCount', { n: r.warnings.length }))}</span>` : ''}</div>
      ${mix ? `<div class="itms-mix">${esc(t('itMix'))}: ${esc(mix)}</div>` : ''}
      ${list(r.errors, 'itms-err')}${list(r.warnings, 'itms-warn')}
      <div class="itms-act">
        <button type="button" class="btn btn-sm" data-it-md="${i}">⬇ testcases.md</button>
        <button type="button" class="btn btn-sm" data-it-csv="${i}">⬇ CSV</button>
        <button type="button" class="btn btn-sm" data-it-cmd="${i}">📋 ${esc(t('itCmd'))}</button>
        ${ok ? '' : `<button type="button" class="btn btn-sm primary-soft" data-it-fix="${i}">🛠 ${esc(t('itFix'))}</button>`}
      </div>
      <p class="itms-note">${esc(t('itNote'))}</p>
    </div>`;
  }

  function downloadText(name, text, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function itmsCsv(md) {
    const { tcs } = validateItms(md);
    const cols = ['ID', 'Suite', 'AC', 'Title', 'Preconditions', 'Steps', 'Test Data', 'Expected', 'Priority', 'Type', 'Execution', 'Technique'];
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    return '\ufeff' + [cols.join(','), ...tcs.map(x => cols.map(c => q(c === 'ID' ? x.id : x[c])).join(','))].join('\r\n');
  }
  function itmsFileBase(md) {
    const m = md.match(/^# Test Cases\s*[—-]\s*(.+)$/m);
    return m ? m[1].trim().replace(/[^\w\-]+/g, '_').slice(0, 50) : 'testcases';
  }

  el.thread.addEventListener('click', e => {
    const b = e.target.closest('[data-it-md],[data-it-csv],[data-it-cmd],[data-it-fix]');
    if (!b || !current) return;
    const idx = +(b.dataset.itMd || b.dataset.itCsv || b.dataset.itCmd || b.dataset.itFix);
    const msg = getChat(current.id)[idx];
    if (!msg) return;
    const md = extractTestcasesMd(msg.text);
    if (b.dataset.itMd !== undefined) downloadText('testcases.md', md, 'text/markdown');
    else if (b.dataset.itCsv !== undefined) downloadText(itmsFileBase(md) + '.csv', itmsCsv(md), 'text/csv');
    else if (b.dataset.itCmd !== undefined) copyText(t('itCmdText'));
    else {
      const r = validateItms(md);
      el.input.value = t('itFixPrompt') + '\n' + r.errors.map(x => '- ' + x).join('\n');
      autoGrow(); el.input.focus();
    }
  });

  /* ================= Luật riêng của team (lưu theo agent, chỉ trong trình duyệt) ================= */
  const rulesKey = id => 'pb.rules.' + id;
  const getRules = id => LS.get(rulesKey(id), '');
  function updateRulesBtn() {
    const btn = document.getElementById('rulesBtn');
    if (!btn || !current) return;
    btn.hidden = !current.teamRules;
    btn.textContent = '📐 ' + t('rulesBtn') + (getRules(current.id).trim() ? ' ✓' : '');
  }
  document.getElementById('rulesBtn').addEventListener('click', () => {
    document.getElementById('rulesText').value = getRules(current.id);
    document.getElementById('rulesDlg').showModal();
  });
  document.getElementById('rulesCancel').addEventListener('click', () => document.getElementById('rulesDlg').close());
  document.getElementById('rulesForm').addEventListener('submit', () => {
    LS.set(rulesKey(current.id), document.getElementById('rulesText').value);
    updateRulesBtn();
    toast(t('rulesSaved'));
  });

  /* ---- Model miễn phí: Gemma qua Cloudflare Workers AI (Worker /ai/chat) ---- */
  function freeNote() {
    return workerBase() ? `<div class="key-warning soft free-note">🆓 ${esc(t('freeInfo'))}</div>`
      : `<div class="key-warning">${esc(t('freeNeedWorker'))}<br><button type="button" class="btn btn-sm" data-open-settings>${esc(t('settings'))}</button></div>`;
  }
  async function streamFree(system, apiMessages, reply, signal, id) {
    const base = workerBase();
    if (!base) throw Object.assign(new Error(t('freeNeedWorker')), { friendly: true });
    const toText = c => typeof c === 'string' ? c : (c || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
    const messages = apiMessages.map(m => ({ role: m.role, content: toText(m.content) }));
    let res;
    try {
      res = await fetch(base + '/ai/chat', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ system, messages, max_tokens: 1500 })
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw Object.assign(new Error(t('freeNet')), { friendly: true });
    }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      const key = { QUOTA: 'freeQuota', NO_AI: 'freeNoAi', FORBIDDEN: 'dlErr_FORBIDDEN' }[j.code] || '';
      throw Object.assign(new Error(key ? t(key) : (j.error || t('freeNet'))), { friendly: true });
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).replace(/\r/g, '');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        const piece = ev.response != null ? ev.response
          : (ev.choices && ev.choices[0] && ((ev.choices[0].delta && ev.choices[0].delta.content) || (ev.choices[0].text))) || '';
        if (piece) { reply.text += piece; if (current.id === id) scheduleLive(); }
      }
    }
    if (!reply.text.trim()) throw Object.assign(new Error(t('freeEmpty')), { friendly: true });
  }

  /* ---- Nghe phát âm (miễn phí, có sẵn trong trình duyệt) ---- */
  const VI_CHARS = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
  function englishParts(text) {
    const sel = String(window.getSelection ? window.getSelection() : '').trim();
    if (sel) return sel;
    const clean = String(text || '').replace(/```[\s\S]*?```/g, ' ')
      .split('\n').filter(l => !/❌|\bwrong\b|\bsai\b/i.test(l)).join('\n')     // không đọc câu sai
      .replace(/[*_`#>|]/g, ' ').replace(/\/[^/\n]{1,40}\//g, ' ');
    const pieces = clean.split(/(?<=[.!?])\s+|\n+|[“”"]/).map(x => x.replace(/^[-•\d.)\s❌✅💡📝→]+/, '').trim());
    return pieces.filter(x => /[a-z]{2,}/i.test(x) && !VI_CHARS.test(x) && x.split(/\s+/).length >= 2)
      .map(x => /[.!?]$/.test(x) ? x : x + '.').join(' ');
  }
  function speakEnglish(text) {
    const say = englishParts(text);
    if (!say) { toast(t('noEnglish')); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(say);
    u.lang = 'en-US'; u.rate = 0.92;
    const v = speechSynthesis.getVoices().find(x => /en[-_]US/i.test(x.lang) && /Google|Natural|Samantha|Aria|Jenny/i.test(x.name)) ||
      speechSynthesis.getVoices().find(x => /^en/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }

  /* ---- Luyện nói: nhận giọng nói tiếng Anh (Chrome / Edge, miễn phí) ---- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  function stopListening() { if (rec) { try { rec.stop(); } catch { /* bỏ qua */ } rec = null; } const b = document.getElementById('micBtn'); if (b) b.classList.remove('on'); }
  function toggleMic() {
    if (!SR) { toast(t('micUnsupported')); return; }
    if (rec) { stopListening(); return; }
    rec = new SR();
    rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true;
    const startText = el.input.value ? el.input.value.replace(/\s*$/, ' ') : '';
    rec.onresult = e => {
      let txt = '';
      for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
      el.input.value = startText + txt.trim();
      autoGrow();
    };
    rec.onerror = ev => { if (ev.error === 'not-allowed') toast(t('micDenied')); stopListening(); };
    rec.onend = () => { rec = null; const b = document.getElementById('micBtn'); if (b) b.classList.remove('on'); };
    rec.start();
    document.getElementById('micBtn').classList.add('on');
  }
  document.getElementById('micBtn').addEventListener('click', toggleMic);

  function send() {
    stopListening();
    if (running[current.id]) { running[current.id].abort(); return; }
    const text = el.input.value.trim();
    if (!text && !attachments.length) return;
    if (!settings.apiKey && current.provider !== 'free') { openSettings(t('needKey')); return; }
    const msgs = getChat(current.id);
    while (msgs.length && msgs[msgs.length - 1].error) msgs.pop();
    msgs.push({ role: 'user', text, images: attachments });
    attachments = [];
    renderAttachments();
    el.input.value = ''; autoGrow();
    runAssistant(current);
  }

  function retry() {
    if (running[current.id]) return;
    if (!settings.apiKey && current.provider !== 'free') { openSettings(t('needKey')); return; }
    const msgs = getChat(current.id);
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop();
    if (!msgs.length) return;
    runAssistant(current);
  }

  function updateSendBtn() {
    const busy = current && running[current.id];
    el.send.textContent = busy ? t('stop') : t('send');
    el.send.classList.toggle('stop', !!busy);
  }

  el.form.addEventListener('submit', e => { e.preventDefault(); send(); });
  el.input.addEventListener('keydown', e => {
    // isComposing: tránh gửi nhầm khi đang gõ tiếng Việt bằng bộ gõ
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      if (matchMedia('(pointer: coarse)').matches) return;
      e.preventDefault(); send();
    }
  });
  function autoGrow() {
    el.input.style.height = 'auto';
    el.input.style.height = Math.min(el.input.scrollHeight, 260) + 'px';
  }
  el.input.addEventListener('input', autoGrow);

  el.clearBtn.addEventListener('click', () => {
    if (running[current.id]) running[current.id].abort();
    chats[current.id] = [];
    LS.del(K.chat(current.id));
    renderThread();
    el.input.focus();
  });

  /* ================= Ảnh đính kèm ================= */
  function addFiles(files) {
    for (const f of files) {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) { toast(t('onlyImages')); continue; }
      if (f.size > MAX_IMG_BYTES) { toast(t('imgTooBig', { name: f.name })); continue; }
      const r = new FileReader();
      r.onload = () => {
        const url = r.result;
        attachments.push({ media_type: f.type, data: url.split(',')[1], url });
        renderAttachments();
      };
      r.readAsDataURL(f);
    }
  }
  function renderAttachments() {
    el.attachRow.hidden = !attachments.length;
    el.attachRow.innerHTML = attachments.map((a, i) =>
      `<div class="chip"><img src="${a.url}" alt="${esc(t('imgAttached'))} ${i + 1}"><button type="button" data-rm="${i}" aria-label="${esc(t('removeImg'))}">✕</button></div>`).join('');
  }
  el.attachRow.addEventListener('click', e => {
    const b = e.target.closest('[data-rm]');
    if (b) { attachments.splice(+b.dataset.rm, 1); renderAttachments(); }
  });
  el.file.addEventListener('change', () => { addFiles(el.file.files); el.file.value = ''; });
  el.input.addEventListener('paste', e => {
    const files = [...(e.clipboardData ? e.clipboardData.files : [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  el.desk.addEventListener('dragover', e => e.preventDefault());
  el.desk.addEventListener('drop', e => {
    e.preventDefault();
    if (isTool(current)) return;
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  /* ================= Agent công cụ: tải video ================= */
  const dl = { input: '', results: [], busy: false };
  const dlApi = () => workerBase();

  function detectPlatform(u) {
    let h;
    try { h = new URL(u).hostname.toLowerCase(); } catch { return null; }
    if (/(^|\.)(tiktok\.com|douyin\.com)$/.test(h)) return 'tiktok';
    if (/(^|\.)(facebook\.com|fb\.watch|fb\.com)$/.test(h)) return 'facebook';
    if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(h)) return 'youtube';
    return null;
  }
  const extractLinks = text => [...new Set((text.match(/https?:\/\/[^\s"'<>]+/g) || []).map(u => u.replace(/[),.;!?]+$/, '')))];

  function renderTool() {
    if (current.tool === 'vault') { renderVault(); return; }
    if (current.tool === 'studio') { renderStudio(); return; }
    if (current.tool === 'market') { renderMarket(); return; }
    if (current.tool !== 'video-downloader') { el.thread.innerHTML = ''; return; }
    const api = dlApi();
    el.thread.innerHTML = `<div class="dl">
      <form class="dl-form" id="dlForm">
        <textarea id="dlInput" rows="3" placeholder="${esc(t('dlPh'))}">${esc(dl.input)}</textarea>
        <div class="dl-buttons">
          <label class="mk-sel dl-q" title="${esc(t('dlQualityHint'))}">YouTube
            <select id="dlQ">${['720', '1080', '1440', '2160', 'max'].map(q => `<option value="${q}" ${LS.get('pb.dl.q', '1080') === q ? 'selected' : ''}>${q === 'max' ? 'Max' : q + 'p'}</option>`).join('')}</select>
          </label>
          <button type="button" class="btn" id="dlPaste">${esc(t('dlPaste'))}</button>
          <button type="submit" class="send-btn" id="dlGo" ${dl.busy ? 'disabled' : ''}>${esc(dl.busy ? t('dlWorking') : t('dlGet'))}</button>
        </div>
      </form>
      ${api ? '' : `<div class="key-warning"><strong>${esc(t('dlNoApiTitle'))}</strong> ${esc(t('dlNoApiBody'))}<br><button type="button" class="btn btn-sm" data-open-settings>${esc(t('settings'))}</button></div>`}
      <p class="dl-note">${esc(t('dlNote'))}</p>
      <div class="dl-results" id="dlResults">${dl.results.length ? dl.results.map(resultHtml).join('') : ''}</div>
      ${dl.results.length ? `<button type="button" class="btn btn-ghost btn-sm dl-clear" id="dlClear">${esc(t('dlClear'))}</button>` : ''}
    </div>`;
    const inp = $('#dlInput');
    inp.addEventListener('input', () => { dl.input = inp.value; });
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runDownload(); }
    });
    $('#dlForm').addEventListener('submit', e => { e.preventDefault(); runDownload(); });
    $('#dlPaste').addEventListener('click', async () => {
      try {
        const txt = await navigator.clipboard.readText();
        inp.value = (inp.value.trim() ? inp.value.trim() + '\n' : '') + txt.trim();
        dl.input = inp.value;
        runDownload();
      } catch { toast(t('dlClipDenied')); inp.focus(); }
    });
    $('#dlQ').addEventListener('change', e => LS.set('pb.dl.q', e.target.value));
    const clr = $('#dlClear');
    if (clr) clr.addEventListener('click', () => { dl.results = []; renderTool(); });
    if (matchMedia('(min-width: 861px)').matches && !dl.busy) inp.focus();
  }

  function fmtSize(b) {
    if (!b) return '';
    return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB';
  }
  function fileName(r, item) {
    const base = [r.platform, (r.author || '').replace(/\s+/g, '_'), r.id || Date.now()].filter(Boolean).join('_');
    const suffix = item.kind === 'video_wm' ? '_logo' : item.kind === 'image' ? '_' + item.index : item.kind === 'audio' ? '_audio' : '';
    return (base + suffix).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100) + '.' + (item.ext || 'mp4');
  }
  function itemHref(r, item) {
    if (item.direct) return item.url;   // link cobalt: tải thẳng, không qua proxy
    const api = dlApi();
    if (!api) return item.url;
    return `${api}/download?src=${encodeURIComponent(item.url)}&name=${encodeURIComponent(fileName(r, item))}`;
  }

  function resultHtml(r) {
    if (r.loading) {
      return `<article class="dl-card loading"><div class="dl-body"><p class="dl-link">${esc(r.link)}</p><p class="thinking">${esc(t('dlWorking'))}</p></div></article>`;
    }
    if (r.error) {
      return `<article class="dl-card error"><div class="dl-body"><p class="dl-link">${esc(r.link)}</p><p>${esc(t('dlErr_' + r.error))}</p>${r.detail ? `<p class="dl-sub"><code>${esc(r.detail)}</code></p>` : ''}</div></article>`;
    }
    const api = dlApi();
    const primary = ['video_hd', 'video'];
    const items = r.items || [];
    const firstPrimary = items.findIndex(it => primary.includes(it.kind));
    const buttons = items.map((it, i) => {
      const label = it.kind === 'image' ? t('k_image', { n: it.index })
        : r.platform === 'youtube' && it.kind === 'video_hd' ? t('k_yt_video', { q: it.label || '' })
        : t('k_' + it.kind);
      const size = fmtSize(it.size);
      const cls = i === firstPrimary ? 'dl-btn primary' : 'dl-btn';
      const attrs = api && !it.direct ? '' : 'target="_blank" rel="noopener noreferrer"';
      if (it.direct && r.uid) {   // YouTube qua cobalt: website tự tải để xin link mới, hiện tiến độ, phát hiện file rỗng
        return `<button type="button" class="${cls}" data-dl-direct="${esc(r.uid)}:${i}">⬇ ${esc(label)}</button>`;
      }
      return `<a class="${cls}" href="${esc(itemHref(r, it))}" ${attrs}>⬇ ${esc(label)}${size ? ` <small>${esc(size)}</small>` : ''}</a>`;
    }).join('');
    const meta = [{ tiktok: 'TikTok', facebook: 'Facebook', youtube: 'YouTube' }[r.platform] || r.platform, r.author ? t('by', { a: r.author }) : '', r.duration ? r.duration + 's' : ''].filter(Boolean).join(' · ');
    return `<article class="dl-card">
      ${r.cover ? `<img class="dl-cover" src="${esc(r.cover)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()">` : ''}
      <div class="dl-body">
        <p class="dl-meta">${esc(meta)}</p>
        <h3 class="dl-title">${esc(r.title || r.link)}</h3>
        <div class="dl-actions">${buttons}</div>
        ${r.platform === 'facebook' ? `<p class="dl-sub">${esc(t('fbNoLogo'))}</p>` : ''}
        ${r.dlError ? `<p class="dl-sub dl-err">⚠ ${esc(r.dlError)}</p>` : ''}
        ${api || items.every(it => it.direct) ? '' : `<p class="dl-sub">${esc(t('dlOpenHint'))}</p>`}
      </div>
    </article>`;
  }

  /* ---- YouTube: gọi thẳng cobalt chạy trên máy (http://localhost:9000) ---- */
  const cobaltBase = () => (settings.cobaltLocal || 'http://localhost:9000').trim().replace(/\/+$/, '');
  async function cobaltLocalCall(body) {
    let res;
    try {
      res = await fetch(cobaltBase() + '/', {
        method: 'POST',
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout ? AbortSignal.timeout(60000) : undefined
      });
    } catch { throw Object.assign(new Error(), { code: 'YT_LOCAL_OFF' }); }
    const j = await res.json().catch(() => null);
    if (!j) throw Object.assign(new Error(), { code: 'YT_LOCAL_OFF' });
    if (j.status === 'error') throw Object.assign(new Error(), { code: 'YT_FAIL', detail: (j.error && j.error.code) || 'error' });
    if (j.status === 'tunnel' || j.status === 'redirect') return j;
    if (j.status === 'picker' && j.picker && j.picker[0]) return { url: j.picker[0].url };
    throw Object.assign(new Error(), { code: 'YT_FAIL', detail: 'status: ' + j.status });
  }
  async function resolveYouTubeLocal(link) {
    const q = LS.get('pb.dl.q', '1080');
    const video = await cobaltLocalCall({ url: link, videoQuality: q, downloadMode: 'auto', youtubeVideoCodec: 'h264', filenameStyle: 'basic' });
    const audio = await cobaltLocalCall({ url: link, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '128', filenameStyle: 'basic' }).catch(() => null);
    const id = (link.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1] || '';
    let meta = {};
    try { meta = await (await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(link))).json(); } catch { /* không có tiêu đề cũng được */ }
    const items = [{ kind: 'video_hd', label: q === 'max' ? 'max' : q + 'p', url: video.url, ext: 'mp4', direct: true }];
    if (audio) items.push({ kind: 'audio', url: audio.url, ext: 'mp3', direct: true });
    return {
      platform: 'youtube', id,
      title: meta.title || (video.filename || '').replace(/\.[^.]+$/, ''),
      author: meta.author_name || '',
      cover: id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null,
      duration: null, items
    };
  }
  // Một chỗ quyết định lấy video bằng cách nào, dùng chung cho Tải video và Biên tập video
  async function resolveAny(link) {
    const platform = detectPlatform(link);
    if (!platform) throw Object.assign(new Error(), { code: 'UNSUPPORTED' });
    if (platform === 'youtube') {
      try { return await resolveYouTubeLocal(link); }
      catch (e) {
        if (e.code !== 'YT_LOCAL_OFF' || !dlApi()) throw e;
        try { return await resolveViaApi(link); }
        catch (e2) { throw e2.code === 'YT_NO_BACKEND' ? e : e2; }
      }
    }
    if (dlApi()) return resolveViaApi(link);
    if (platform === 'tiktok') return resolveTikTokDirect(link);
    throw Object.assign(new Error(), { code: 'NEED_API' });
  }

  async function downloadDirect(r, idx, btn) {
    const it = r.items[idx];
    const label = btn.textContent;
    btn.disabled = true;
    const setText = txt => { btn.textContent = txt; };
    try {
      let url = it.url;
      if (Date.now() - (r.resolvedAt || 0) > 45000) {          // link cũ: xin link mới cho chắc
        setText('⏳ ' + t('dlPreparing'));
        const fresh = await resolveAny(r.link);
        const same = fresh.items.find(x => x.kind === it.kind);
        if (same) { url = same.url; Object.assign(r, { items: fresh.items, resolvedAt: Date.now() }); }
      }
      setText('⏳ ' + t('dlPreparing'));
      let res;
      try { res = await fetch(url); } catch { throw Object.assign(new Error(), { code: 'YT_LOCAL_OFF' }); }
      if (!res.ok || !res.body) throw Object.assign(new Error(), { code: 'YT_EMPTY', detail: 'HTTP ' + res.status });
      const total = +(res.headers.get('Content-Length') || res.headers.get('Estimated-Content-Length') || 0);
      const reader = res.body.getReader();
      const parts = []; let got = 0, lastUi = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.length;
        if (Date.now() - lastUi > 250) {
          lastUi = Date.now();
          setText('⬇ ' + (total ? Math.min(99, Math.floor(got / total * 100)) + '% · ' : '') + fmtSize(got));
        }
      }
      if (got < 1024) throw Object.assign(new Error(), { code: 'YT_EMPTY', detail: got + ' B' });
      const type = it.ext === 'mp3' ? 'audio/mpeg' : 'video/mp4';
      const blob = new Blob(parts, { type });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (r.title || 'youtube').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) + (it.kind === 'audio' ? '' : ' (' + (it.label || '') + ')') + '.' + it.ext;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      setText('✅ ' + fmtSize(got));
      setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 4000);
    } catch (e) {
      btn.textContent = label; btn.disabled = false;
      r.dlError = t('dlErr_' + (e.code || 'FAILED')) + (e.detail ? ' (' + e.detail + ')' : '');
      if (isTool(current) && current.tool === 'video-downloader') renderTool();
    }
  }
  el.thread.addEventListener('click', e => {
    const b = e.target.closest('[data-dl-direct]');
    if (!b || !current || current.tool !== 'video-downloader') return;
    const [uid, idx] = b.dataset.dlDirect.split(':');
    const r = dl.results.find(x => x.uid === uid);
    if (r) downloadDirect(r, +idx, b);
  });

  async function resolveViaApi(link) {
    let res;
    try { res = await fetch(`${dlApi()}/resolve?url=${encodeURIComponent(link)}&q=${encodeURIComponent(LS.get('pb.dl.q', '1080'))}`); }
    catch { throw Object.assign(new Error(), { code: 'NET' }); }
    const j = await res.json().catch(() => null);
    if (!j) throw Object.assign(new Error(), { code: 'NET' });
    if (!j.ok) throw Object.assign(new Error(), { code: j.code || 'FAILED', detail: j.code === 'YT_FAIL' ? j.message : '' });
    return j;
  }

  // Không có máy chủ: thử gọi TikWM trực tiếp từ trình duyệt (chỉ TikTok)
  async function resolveTikTokDirect(link) {
    let j;
    try {
      const res = await fetch('https://www.tikwm.com/api/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: new URLSearchParams({ url: link, hd: '1' })
      });
      j = await res.json();
    } catch { throw Object.assign(new Error(), { code: 'DIRECT' }); }
    if (!j || j.code !== 0 || !j.data) throw Object.assign(new Error(), { code: /limit/i.test((j && j.msg) || '') ? 'RATE_LIMIT' : 'TIKTOK_FAIL' });
    const d = j.data;
    const abs = p => !p ? null : (/^https?:/.test(p) ? p : 'https://www.tikwm.com' + p);
    const items = [];
    if (Array.isArray(d.images) && d.images.length) d.images.forEach((im, i) => items.push({ kind: 'image', index: i + 1, url: abs(im), ext: 'jpg' }));
    else {
      if (d.hdplay) items.push({ kind: 'video_hd', url: abs(d.hdplay), size: d.hd_size, ext: 'mp4' });
      if (d.play && d.play !== d.hdplay) items.push({ kind: 'video', url: abs(d.play), size: d.size, ext: 'mp4' });
      if (d.wmplay) items.push({ kind: 'video_wm', url: abs(d.wmplay), size: d.wm_size, ext: 'mp4' });
    }
    if (d.music) items.push({ kind: 'audio', url: abs(d.music), ext: 'mp3' });
    return {
      platform: 'tiktok', id: String(d.id || ''), title: d.title || '',
      author: (d.author && (d.author.nickname || d.author.unique_id)) || '',
      cover: abs(d.origin_cover || d.cover), duration: d.duration || null, items
    };
  }

  async function runDownload() {
    if (dl.busy) return;
    const links = extractLinks(dl.input);
    if (!links.length) { toast(t('dlNoLink')); return; }
    dl.busy = true;
    const batch = links.map(link => ({ link, loading: true, uid: 'r' + Math.random().toString(36).slice(2, 9) }));
    dl.results = batch.concat(dl.results).slice(0, 30);
    dl.input = '';
    if (isTool(current)) renderTool();
    for (const r of batch) {
      const platform = detectPlatform(r.link);
      try {
        const data = await resolveAny(r.link);
        Object.assign(r, data, { loading: false, resolvedAt: Date.now() });
      } catch (e) {
        Object.assign(r, { loading: false, error: e.code || 'FAILED', detail: e.detail || '' });
      }
      if (isTool(current)) renderTool();
      if (batch.length > 1) await new Promise(res => setTimeout(res, 1100)); // tránh bị giới hạn tốc độ
    }
    dl.busy = false;
    if (isTool(current)) renderTool();
  }

  /* ================= Agent công cụ: Biên tập video nhanh (chạy hoàn toàn trong trình duyệt) ================= */
  const STUDIO_KEY = 'pb.studio';
  const STUDIO_PRESETS = {
    none: { b: 100, c: 100, s: 100, h: 0, sepia: 0, gray: 0 },
    cinema: { b: 96, c: 112, s: 108, h: 0, sepia: 12, gray: 0 },
    vivid: { b: 104, c: 108, s: 140, h: 0, sepia: 0, gray: 0 },
    warm: { b: 102, c: 104, s: 112, h: -8, sepia: 22, gray: 0 },
    cool: { b: 100, c: 106, s: 96, h: 12, sepia: 0, gray: 0 },
    mono: { b: 102, c: 118, s: 100, h: 0, sepia: 0, gray: 100 },
    retro: { b: 98, c: 92, s: 82, h: -6, sepia: 38, gray: 0 }
  };
  const studio = {
    video: null, src: '', name: '', raf: 0, exporting: false, progress: 0, out: null, outName: '', error: '', busy: '',
    logo: null,
    cfg: Object.assign({ aspect: '9:16', preset: 'cinema', b: 96, c: 112, s: 108, h: 0, sepia: 12, gray: 0, zoom: 6, speed: 1, vignette: true, text: '', textPos: 'top', logoPos: 'br', logoOpacity: 85, fit: 'cover', panX: 0, panY: 0, scale: 100, rotate: 0 }, LS.get(STUDIO_KEY, {})),
    trim: { start: 0, end: 0 },
    muted: true, prevT: 0, manualSeek: false
  };
  const saveStudio = () => LS.set(STUDIO_KEY, studio.cfg);

  function studioSize(vw, vh) {
    const a = studio.cfg.aspect;
    if (studio.cfg.rotate % 180) [vw, vh] = [vh, vw];
    if (a === '9:16') return vh >= 1000 || vw >= 1000 ? [1080, 1920] : [720, 1280];
    if (a === '1:1') return vw >= 1000 ? [1080, 1080] : [720, 720];
    if (a === '16:9') return vw >= 1000 ? [1920, 1080] : [1280, 720];
    const k = Math.min(1, 1920 / Math.max(vw, vh));
    return [Math.round(vw * k / 2) * 2, Math.round(vh * k / 2) * 2];
  }
  const trimEnd = v => (studio.trim.end > studio.trim.start ? studio.trim.end : (v && v.duration) || 0);
  const fmtT = sec => { sec = Math.max(0, sec || 0); const m = Math.floor(sec / 60); return m + ':' + (sec - m * 60).toFixed(1).padStart(4, '0'); };
  let blurCanvas = null;

  function wrapText(ctx, text, maxW) {
    const words = text.split(/\s+/), lines = []; let cur = '';
    for (const w of words) { const tst = cur ? cur + ' ' + w : w; if (ctx.measureText(tst).width > maxW && cur) { lines.push(cur); cur = w; } else cur = tst; }
    if (cur) lines.push(cur);
    return lines;
  }

  function studioDraw(ctx, W, H, v, progress) {
    const c = studio.cfg;
    const vw = v.videoWidth, vh = v.videoHeight;
    if (!vw) return;
    const rot = ((c.rotate % 360) + 360) % 360;
    const ew = rot % 180 ? vh : vw, eh = rot % 180 ? vw : vh;     // kích thước sau khi xoay
    const kb = 1 + (c.zoom / 100) * Math.min(1, Math.max(0, progress));
    const user = (c.scale || 100) / 100;
    const coverS = Math.max(W / ew, H / eh), fitS = Math.min(W / ew, H / eh);
    const sc = (c.fit === 'fit' ? fitS : coverS) * user * kb;
    const sw = ew * sc, sh = eh * sc;                                // kích thước trên khung hình
    const ox = (W - sw) / 2, oy = (H - sh) / 2;                      // > 0: còn chỗ trống; < 0: tràn
    const offX = (c.panX / 100) * Math.abs(ox), offY = (c.panY / 100) * Math.abs(oy);
    const filter = `brightness(${c.b}%) contrast(${c.c}%) saturate(${c.s}%) hue-rotate(${c.h}deg) sepia(${c.sepia}%) grayscale(${c.gray}%)`;
    const drawRot = (target, cx, cy, s2) => {
      target.save();
      target.translate(cx, cy);
      target.rotate(rot * Math.PI / 180);
      target.drawImage(v, -vw * s2 / 2, -vh * s2 / 2, vw * s2, vh * s2);
      target.restore();
    };
    ctx.save();
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    if (c.fit === 'fit') {
      // Nền mờ: vẽ nhỏ rồi phóng to (nhẹ hơn nhiều so với filter blur)
      const bw = Math.max(16, Math.round(W / 16)), bh = Math.max(16, Math.round(H / 16));
      if (!blurCanvas) blurCanvas = document.createElement('canvas');
      if (blurCanvas.width !== bw || blurCanvas.height !== bh) { blurCanvas.width = bw; blurCanvas.height = bh; }
      const bctx = blurCanvas.getContext('2d');
      drawRot(bctx, bw / 2, bh / 2, Math.max(bw / ew, bh / eh) * 1.1);
      ctx.filter = filter + ' brightness(55%)';
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(blurCanvas, 0, 0, W, H);
    }
    ctx.filter = filter;
    drawRot(ctx, W / 2 - (ox < 0 ? offX : -offX), H / 2 - (oy < 0 ? offY : -offY), sc);
    ctx.filter = 'none';
    if (c.vignette) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    if (c.text.trim()) {
      const fs = Math.round(Math.min(W, H) * 0.062);
      ctx.font = `800 ${fs}px "Be Vietnam Pro", system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const lines = wrapText(ctx, c.text.trim(), W * 0.86).slice(0, 3);
      const y0 = c.textPos === 'top' ? H * 0.12 : H * 0.84 - (lines.length - 1) * fs * 1.2;
      lines.forEach((ln, i) => {
        const y = y0 + i * fs * 1.2;
        ctx.lineWidth = Math.max(4, fs * 0.14); ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.lineJoin = 'round';
        ctx.strokeText(ln, W / 2, y);
        ctx.fillStyle = '#fff'; ctx.fillText(ln, W / 2, y);
      });
    }
    if (studio.logo) {
      const lw = Math.min(W, H) * 0.16, lh = lw * studio.logo.height / studio.logo.width, m = Math.min(W, H) * 0.04;
      const x = c.logoPos.endsWith('l') ? m : W - lw - m, y = c.logoPos.startsWith('t') ? m : H - lh - m;
      ctx.globalAlpha = c.logoOpacity / 100; ctx.drawImage(studio.logo, x, y, lw, lh); ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  function stopStudio() {
    cancelAnimationFrame(studio.raf); studio.raf = 0;
    if (studio.video && !studio.exporting) studio.video.pause();
  }
  function previewLoop() {
    const cv = document.getElementById('stCanvas');
    if (!cv || !studio.video || studio.exporting) return;
    const v = studio.video, [W, H] = studioSize(v.videoWidth, v.videoHeight);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const st = studio.trim.start, en = trimEnd(v);
    // Lặp trong đoạn đã cắt khi video TỰ chạy qua điểm cuối; không giành lại khi người dùng tự tua
    if (!v.paused && !studio.manualSeek) {
      const cur = v.currentTime;
      const crossedEnd = studio.prevT < en - 0.03 && cur >= en - 0.03;
      const wrapped = cur < studio.prevT - 0.5;
      if (crossedEnd || wrapped) v.currentTime = st;
    }
    studio.manualSeek = false; studio.prevT = v.currentTime;
    studioDraw(cv.getContext('2d'), W, H, v, en > st ? (v.currentTime - st) / (en - st) : 0);
    const ph = document.getElementById('stPlayhead'); if (ph && v.duration) ph.style.left = (v.currentTime / v.duration * 100) + '%';
    const tl = document.getElementById('stNow'); if (tl) tl.textContent = fmtT(v.currentTime);
    const sk = document.getElementById('stSeek'); if (sk && document.activeElement !== sk) sk.value = v.currentTime;
    studio.raf = requestAnimationFrame(previewLoop);
  }

  function loadStudioVideo(url, name) {
    stopStudio();
    if (studio.src && studio.src.startsWith('blob:')) URL.revokeObjectURL(studio.src);
    if (studio.out) URL.revokeObjectURL(studio.out.url);
    studio.out = null;
    const v = document.createElement('video');
    v.src = url; v.muted = studio.muted; v.loop = true; v.playsInline = true; v.crossOrigin = 'anonymous';
    v.addEventListener('play', syncPlayBtn); v.addEventListener('pause', syncPlayBtn);
    studio.video = v; studio.src = url; studio.name = name || 'video'; studio.error = '';
    studio.trim = { start: 0, end: 0 };
    v.addEventListener('loadedmetadata', () => { studio.trim = { start: 0, end: v.duration || 0 }; studio.prevT = 0; renderStudio(); v.playbackRate = studio.cfg.speed; v.play().catch(() => { v.muted = studio.muted = true; v.play().catch(() => {}); syncMuteBtn(); }); previewLoop(); }, { once: true });
    v.addEventListener('error', () => { studio.error = t('stLoadErr'); studio.video = null; renderStudio(); }, { once: true });
  }

  async function loadFromLink(link) {
    const platform = detectPlatform(link);
    if (!platform) { studio.error = t('dlErr_UNSUPPORTED'); renderStudio(); return; }
    if (!workerBase() && platform !== 'youtube') { studio.error = t('stNeedWorker'); renderStudio(); return; }
    studio.busy = t('stFetching'); studio.error = ''; renderStudio();
    try {
      const data = await resolveAny(link);
      const items = data.items || [];
      const it = items.find(x => x.kind === 'video') || items.find(x => x.kind === 'video_hd');
      if (!it) throw Object.assign(new Error(), { code: 'FAILED' });
      const href = it.direct ? it.url : `${workerBase()}/download?src=${encodeURIComponent(it.url)}&name=video.mp4`;
      const res = await fetch(href);
      if (!res.ok) throw Object.assign(new Error(), { code: 'NET' });
      const blob = await res.blob();
      studio.busy = '';
      loadStudioVideo(URL.createObjectURL(blob), (data.title || platform).slice(0, 40));
    } catch (e) {
      studio.busy = '';
      studio.error = !e.code || e.code === 'NET' ? t('stLinkFetchErr') : t('dlErr_' + e.code);
      renderStudio();
    }
  }

  function pickMime() {
    const list = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    return list.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  }

  /* ---- Xuất video bằng WebCodecs: mã hoá từng khung, máy chậm thì chờ chứ không bỏ khung ---- */
  let muxerLoading = null;
  function loadMuxer() {
    if (window.Mp4Muxer) return Promise.resolve();
    if (!muxerLoading) {
      muxerLoading = new Promise((res, rej) => {
        const sc = document.createElement('script');
        sc.src = 'assets/vendor/mp4-muxer.js';
        sc.onload = res;
        sc.onerror = () => { muxerLoading = null; rej(new Error('muxer')); };
        document.head.appendChild(sc);
      });
    }
    return muxerLoading;
  }
  async function pickVideoCodec(W, H) {
    if (!('VideoEncoder' in window)) return null;
    const bitrate = W * H >= 1920 * 1080 ? 8e6 : 5e6;
    const cands = [['avc1.640028', 'avc'], ['avc1.4d0028', 'avc'], ['avc1.42e028', 'avc'], ['vp09.00.40.08', 'vp9']];
    for (const [codec, mux] of cands) {
      for (const hw of ['prefer-hardware', 'no-preference']) {
        const cfg = { codec, width: W, height: H, bitrate, framerate: 30, hardwareAcceleration: hw };
        if (mux === 'avc') cfg.avc = { format: 'avc' };
        try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return { cfg: r.config || cfg, mux }; } catch { /* thử cấu hình khác */ }
      }
    }
    return null;
  }
  async function pickAudioCodec() {
    if (!('AudioEncoder' in window)) return null;
    for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
      const cfg = { codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
      try { const r = await AudioEncoder.isConfigSupported(cfg); if (r.supported) return { cfg: r.config || cfg, mux }; } catch { /* thử codec khác */ }
    }
    return null;
  }
  async function renderAudio(st, en, speed) {
    try {
      const ab = await (await fetch(studio.src)).arrayBuffer();
      const dctx = new (window.AudioContext || window.webkitAudioContext)();
      const buf = await dctx.decodeAudioData(ab);
      dctx.close();
      const outDur = (en - st) / speed;
      const oac = new OfflineAudioContext(2, Math.max(1, Math.ceil(outDur * 48000)), 48000);
      const node = oac.createBufferSource();
      node.buffer = buf; node.playbackRate.value = speed; node.connect(oac.destination);
      node.start(0, st, en - st);
      return await oac.startRendering();
    } catch { return null; }   // video không có tiếng
  }

  async function exportWebCodecs() {
    const v = studio.video;
    if (!v || typeof v.requestVideoFrameCallback !== 'function') return false;
    const [W, H] = studioSize(v.videoWidth, v.videoHeight);
    const vc = await pickVideoCodec(W, H);
    if (!vc) return false;
    try { await loadMuxer(); } catch { return false; }

    const st = studio.trim.start, en = trimEnd(v), speed = studio.cfg.speed || 1;
    stopStudio();
    studio.exporting = true; studio.progress = 0; studio.error = '';
    if (studio.out) { URL.revokeObjectURL(studio.out.url); studio.out = null; }
    renderStudio();
    const setBar = p => { studio.progress = p; const bar = document.getElementById('stBar'); if (bar) bar.style.width = (p * 100).toFixed(1) + '%'; };

    const ac = await pickAudioCodec();
    const audioBuf = ac ? await renderAudio(st, en, speed) : null;
    const muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(),
      video: { codec: vc.mux, width: W, height: H, frameRate: 30 },
      ...(audioBuf ? { audio: { codec: ac.mux, numberOfChannels: 2, sampleRate: 48000 } } : {}),
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset'
    });
    let failure = null;
    const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { failure = e; } });
    venc.configure(vc.cfg);

    if (audioBuf) {
      const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => { failure = e; } });
      aenc.configure(ac.cfg);
      const ch0 = audioBuf.getChannelData(0), ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
      const len = audioBuf.length, step = 4800;
      for (let i = 0; i < len && !failure; i += step) {
        const n = Math.min(step, len - i), data = new Float32Array(n * 2);
        data.set(ch0.subarray(i, i + n), 0); data.set(ch1.subarray(i, i + n), n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i / 48000 * 1e6), data });
        aenc.encode(ad); ad.close();
      }
      await aenc.flush(); aenc.close();
    }

    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    v.pause(); v.loop = false; v.muted = true; v.playbackRate = 1;
    v.currentTime = st;
    await new Promise(r => { if (!v.seeking) r(); else v.addEventListener('seeked', r, { once: true }); });
    // Đi từng khung: tua tới đúng thời điểm, đợi khung hiện ra, vẽ, mã hoá. Luôn đủ 30 khung/giây.
    const FPS = 30, total = Math.max(1, Math.round((en - st) / speed * FPS));
    const waitFrame = () => new Promise(r => {
      let done = false;
      const ok = () => { if (!done) { done = true; r(); } };
      v.requestVideoFrameCallback(() => ok());
      v.addEventListener('seeked', () => setTimeout(ok, 0), { once: true });
      setTimeout(ok, 800);
    });
    let count = 0;
    for (let i = 0; i < total; i++) {
      if (!studio.exporting || failure) break;
      const t = Math.min(en - 0.001, st + i * speed / FPS);
      if (Math.abs(v.currentTime - t) > 0.0005) { const w = waitFrame(); v.currentTime = t; await w; }
      studioDraw(ctx, W, H, v, en > st ? (t - st) / (en - st) : 0);
      const vf = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      venc.encode(vf, { keyFrame: i % 60 === 0 });
      vf.close(); count++;
      while (venc.encodeQueueSize > 4 && !failure) await new Promise(r => setTimeout(r, 5));
      if (i % 3 === 0) setBar((i + 1) / total);
    }
    setBar(1);

    const cancelled = !studio.exporting;
    try {
      if (!cancelled && !failure) { await venc.flush(); muxer.finalize(); }
    } catch (e) { failure = e; }
    try { venc.close(); } catch { /* bỏ qua */ }
    studio.exporting = false;
    if (failure) studio.error = t('stEncodeErr') + ' ' + (failure.message || failure);
    else if (!cancelled && count) {
      const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
      studio.out = { url: URL.createObjectURL(blob), size: blob.size, ext: 'mp4', frames: count, codec: vc.mux };
      studio.outName = `${studio.name.replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '') || 'video'}_edit.mp4`;
    }
    v.loop = true; v.muted = studio.muted; v.currentTime = st; studio.manualSeek = true;
    renderStudio();
    return true;
  }

  async function exportStudio() {
    if (!studio.video || studio.exporting) return;
    if (await exportWebCodecs()) return;
    return exportRecorder();
  }

  async function exportRecorder() {
    const v = studio.video;
    if (!v || studio.exporting) return;
    const mime = pickMime();
    if (!mime) { toast(t('stNoRecorder')); return; }
    stopStudio();
    studio.exporting = true; studio.progress = 0; renderStudio();
    const [W, H] = studioSize(v.videoWidth, v.videoHeight);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    // captureStream(0) + requestFrame(): mỗi lần vẽ xong mới đẩy đúng 1 khung hình, không phụ thuộc trình duyệt tự chụp
    let stream = cv.captureStream(0);
    let vtrack = stream.getVideoTracks()[0];
    if (!vtrack || typeof vtrack.requestFrame !== 'function') { stream = cv.captureStream(30); vtrack = null; }
    if (!studio.audio) {
      try {
        const actx = new (window.AudioContext || window.webkitAudioContext)();
        const srcNode = actx.createMediaElementSource(v);
        const dest = actx.createMediaStreamDestination();
        const monitor = actx.createGain();             // đường ra loa cho phần xem trước
        srcNode.connect(dest); srcNode.connect(monitor); monitor.connect(actx.destination);
        studio.audio = { actx, dest, monitor, video: v };
      } catch { /* không có tiếng: xuất video câm */ }
    }
    if (studio.audio && studio.audio.video === v) {
      try { await studio.audio.actx.resume(); } catch { /* bỏ qua */ }
      studio.audio.monitor.gain.value = 0;   // không phát ra loa trong lúc xuất
      studio.audio.dest.stream.getAudioTracks().forEach(tr => stream.addTrack(tr));
    }
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: W * H >= 1920 * 1080 ? 8e6 : 5e6, audioBitsPerSecond: 160000 });
    const chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    const done = new Promise(r => { rec.onstop = r; });
    const st = studio.trim.start, en = trimEnd(v);
    v.pause(); v.loop = false; v.muted = false; v.playbackRate = studio.cfg.speed;
    v.currentTime = st;
    await new Promise(r => { if (!v.seeking) r(); else v.addEventListener('seeked', r, { once: true }); });
    let ended = false;
    const onEnd = () => { ended = true; };
    v.addEventListener('ended', onEnd, { once: true });
    rec.start(500);
    try { await v.play(); } catch { ended = true; }
    await new Promise(resolve => {
      const useVfc = typeof v.requestVideoFrameCallback === 'function';
      let lastT = -1, done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const draw = () => {
        if (v.currentTime >= en - 0.02) ended = true;
        if (v.currentTime !== lastT) {
          lastT = v.currentTime;
          studioDraw(ctx, W, H, v, en > st ? (v.currentTime - st) / (en - st) : 0);
          if (vtrack) vtrack.requestFrame();
        }
        studio.progress = en > st ? Math.min(1, (v.currentTime - st) / (en - st)) : 0;
        const bar = document.getElementById('stBar'); if (bar) bar.style.width = (studio.progress * 100).toFixed(1) + '%';
        if (ended || !studio.exporting) { finish(); return false; }
        return true;
      };
      // Vẽ theo từng khung hình của video (chính xác hơn), kèm vòng dự phòng phòng khi callback bị bỏ lỡ
      if (useVfc) { const onVf = () => { if (draw()) v.requestVideoFrameCallback(onVf); }; v.requestVideoFrameCallback(onVf); }
      const backup = setInterval(() => { if (!draw()) clearInterval(backup); }, 1000 / 30);
      v.addEventListener('ended', () => { ended = true; draw(); }, { once: true });
    });
    v.removeEventListener('ended', onEnd);
    rec.stop(); await done;
    v.pause(); v.muted = studio.muted; v.loop = true;
    if (studio.audio && studio.audio.monitor) studio.audio.monitor.gain.value = 1;
    const cancelled = !studio.exporting;
    studio.exporting = false;
    if (!cancelled && chunks.length) {
      const type = mime.split(';')[0];
      const blob = new Blob(chunks, { type });
      const ext = type === 'video/mp4' ? 'mp4' : 'webm';
      studio.out = { url: URL.createObjectURL(blob), size: blob.size, ext };
      studio.outName = `${studio.name.replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '') || 'video'}_edit.${ext}`;
    }
    renderStudio();
    v.play().catch(() => {});
  }

  function syncPlayBtn() { const b = document.getElementById('stPlayBtn'); if (b && studio.video) b.textContent = studio.video.paused ? '▶' : '❚❚'; }
  function syncMuteBtn() { const b = document.getElementById('stMuteBtn'); if (b) { b.textContent = studio.muted ? '🔇' : '🔊'; b.classList.toggle('on', !studio.muted); } }
  function seekTo(time) {
    const v = studio.video; if (!v || !v.duration || studio.exporting) return;
    studio.manualSeek = true;
    v.currentTime = Math.max(0, Math.min(v.duration - 0.05, time));
  }
  function togglePlay() { const v = studio.video; if (!v || studio.exporting) return; if (v.paused) v.play().catch(() => {}); else v.pause(); }
  function toggleMute() {
    const v = studio.video; if (!v) return;
    studio.muted = !studio.muted; v.muted = studio.muted;
    if (studio.audio) { try { studio.audio.actx.resume(); } catch { /* bỏ qua */ } }
    syncMuteBtn();
  }

  function timelineHtml(v) {
    const d = v.duration || 0;
    if (!d || !isFinite(d)) return '';
    const st = studio.trim.start, en = trimEnd(v);
    return `<div class="st-timeline">
      <div class="st-tl-top">
        <div class="st-transport">
          <button type="button" class="icon-btn st-tbtn" data-st-skip="-5" title="${esc(t('stBack5'))}">⏪</button>
          <button type="button" class="icon-btn st-tbtn" data-st-skip="-1" title="${esc(t('stBack1'))}">−1s</button>
          <button type="button" class="icon-btn st-play" id="stPlayBtn" data-st-play title="${esc(t('stPlayPause'))}">${v.paused ? '▶' : '❚❚'}</button>
          <button type="button" class="icon-btn st-tbtn" data-st-skip="1" title="${esc(t('stFwd1'))}">+1s</button>
          <button type="button" class="icon-btn st-tbtn" data-st-skip="5" title="${esc(t('stFwd5'))}">⏩</button>
          <button type="button" class="icon-btn st-tbtn st-mute${studio.muted ? '' : ' on'}" id="stMuteBtn" data-st-mute title="${esc(t('stMute'))}">${studio.muted ? '🔇' : '🔊'}</button>
        </div>
        <span class="st-now"><b id="stNow">${fmtT(v.currentTime)}</b> / ${fmtT(d)}</span>
        <span class="st-sel">${esc(t('stSelected'))}: <b id="stSelLen">${fmtT(en - st)}</b></span>
      </div>
      <div class="st-track">
        <div class="st-range-sel" id="stSel" style="left:${st / d * 100}%;width:${(en - st) / d * 100}%"></div>
        <div class="st-playhead" id="stPlayhead" style="left:${v.currentTime / d * 100}%"></div>
        <input type="range" id="stSeek" class="st-seek" min="0" max="${d}" step="0.05" value="${v.currentTime}" aria-label="${esc(t('stSeek'))}">
      </div>
      <div class="st-trim">
        <label>${esc(t('stStart'))} <b id="stStartLbl">${fmtT(st)}</b><input type="range" data-st-trim="start" min="0" max="${d}" step="0.05" value="${st}"></label>
        <label>${esc(t('stEnd'))} <b id="stEndLbl">${fmtT(en)}</b><input type="range" data-st-trim="end" min="0" max="${d}" step="0.05" value="${en}"></label>
      </div>
      <div class="st-row">
        <button type="button" class="btn btn-sm" data-st-mark="start">⟦ ${esc(t('stMarkStart'))}</button>
        <button type="button" class="btn btn-sm" data-st-mark="end">${esc(t('stMarkEnd'))} ⟧</button>
        <button type="button" class="btn btn-sm btn-ghost" data-st-mark="reset">${esc(t('stTrimReset'))}</button>
      </div>
      <p class="dl-note st-keys">${esc(t('stKeys'))}</p>
    </div>`;
  }
  function updateTrimUi() {
    const v = studio.video; if (!v || !v.duration) return;
    const d = v.duration, st = studio.trim.start, en = trimEnd(v);
    const sel = document.getElementById('stSel'); if (sel) { sel.style.left = st / d * 100 + '%'; sel.style.width = (en - st) / d * 100 + '%'; }
    const a = document.getElementById('stStartLbl'); if (a) a.textContent = fmtT(st);
    const b = document.getElementById('stEndLbl'); if (b) b.textContent = fmtT(en);
    const l = document.getElementById('stSelLen'); if (l) l.textContent = fmtT(en - st);
    document.querySelectorAll('[data-st-trim]').forEach(inp => { if (document.activeElement !== inp) inp.value = inp.dataset.stTrim === 'start' ? st : en; });
    const n = document.getElementById('stExpNote'); if (n) n.textContent = t('stExportNote', { sec: Math.ceil((en - st) / studio.cfg.speed) });
  }
  function setTrim(which, val) {
    const v = studio.video; if (!v || !v.duration) return;
    const d = v.duration, minLen = 0.3;
    val = Math.max(0, Math.min(d, +val));
    if (which === 'start') studio.trim.start = Math.min(val, trimEnd(v) - minLen);
    else studio.trim.end = Math.max(val, studio.trim.start + minLen);
    studio.trim.start = Math.max(0, studio.trim.start);
    studio.trim.end = Math.min(d, studio.trim.end);
    updateTrimUi();
  }

  function renderStudio() {
    if (!current || current.tool !== 'studio') return;
    const c = studio.cfg, v = studio.video;
    const opt = (val, label, cur) => `<option value="${val}" ${String(cur) === String(val) ? 'selected' : ''}>${esc(label)}</option>`;
    const range = (key, label, min, max) => `<label class="st-range"><span>${esc(label)} <b id="stv-${key}">${c[key]}</b></span><input type="range" data-st="${key}" min="${min}" max="${max}" step="1" value="${c[key]}"></label>`;
    el.thread.innerHTML = `<div class="studio">
      <div class="st-src dl-form">
        <div class="st-row">
          <label class="btn st-file">📁 ${esc(t('stPick'))}<input type="file" id="stFile" accept="video/*" hidden></label>
          <input id="stLink" class="vault-in" placeholder="${esc(t('stLinkPh'))}" spellcheck="false">
          <button type="button" class="btn" id="stLoad">${esc(t('stLoadLink'))}</button>
        </div>
        <p class="dl-note">${esc(t('stOwnNote'))}</p>
      </div>
      ${studio.busy ? `<div class="mk-loading"><div class="scan"></div><p>${esc(studio.busy)}</p></div>` : ''}
      ${studio.error ? `<div class="key-warning">${esc(studio.error)}</div>` : ''}
      ${v ? `<div class="st-main">
        <div class="st-col">
        <div class="st-stage"><canvas id="stCanvas"></canvas>
          ${studio.exporting ? `<div class="st-progress"><div class="meter"><i id="stBar" style="width:${(studio.progress * 100).toFixed(1)}%"></i></div><p>${esc(t('stExporting'))}</p><button type="button" class="btn btn-sm" id="stCancel">${esc(t('cancel'))}</button></div>` : ''}
        </div>
        ${timelineHtml(v)}
        </div>
        <div class="st-panel">
          <div class="st-group"><h4>${esc(t('stFrame'))}</h4>
            <div class="vault-tags">${[['9:16', '9:16 TikTok/Shorts'], ['1:1', '1:1'], ['16:9', '16:9 YouTube'], ['keep', t('stKeep')]].map(([k, l]) => `<button type="button" class="tag${c.aspect === k ? ' on' : ''}" data-st-aspect="${k}">${esc(l)}</button>`).join('')}</div>
          </div>
          <div class="st-group"><h4>${esc(t('stAlign'))}</h4>
            <div class="vault-tags">
              <button type="button" class="tag${c.fit !== 'fit' ? ' on' : ''}" data-st-fit="cover" title="${esc(t('stFillHint'))}">${esc(t('stFill'))}</button>
              <button type="button" class="tag${c.fit === 'fit' ? ' on' : ''}" data-st-fit="fit" title="${esc(t('stFitHint'))}">${esc(t('stFit'))}</button>
            </div>
            ${range('panX', t('stPanX'), -100, 100)}${range('panY', t('stPanY'), -100, 100)}${range('scale', t('stScale'), 50, 250)}
            <div class="st-row">
              <button type="button" class="btn btn-sm" data-st-rot="-90" title="${esc(t('stRotL'))}">↺ 90°</button>
              <button type="button" class="btn btn-sm" data-st-rot="90" title="${esc(t('stRotR'))}">↻ 90°</button>
              <span class="dl-note">${esc(t('stRotNow', { d: ((c.rotate % 360) + 360) % 360 }))}</span>
              <button type="button" class="btn btn-sm btn-ghost" data-st-center>${esc(t('stCenter'))}</button>
            </div>
          </div>
          <div class="st-group"><h4>${esc(t('stColor'))}</h4>
            <div class="vault-tags">${Object.keys(STUDIO_PRESETS).map(k => `<button type="button" class="tag${c.preset === k ? ' on' : ''}" data-st-preset="${k}">${esc(t('stP_' + k))}</button>`).join('')}</div>
            ${range('b', t('stBright'), 60, 140)}${range('c', t('stContrast'), 60, 160)}${range('s', t('stSat'), 0, 200)}${range('h', t('stHue'), -30, 30)}
          </div>
          <div class="st-group"><h4>${esc(t('stMotion'))}</h4>
            ${range('zoom', t('stZoom'), 0, 20)}
            <label class="st-range"><span>${esc(t('stSpeed'))}</span><select data-st-sel="speed">${[0.75, 0.9, 1, 1.1, 1.25, 1.5].map(x => opt(x, x + 'x', c.speed)).join('')}</select></label>
            <label class="check"><input type="checkbox" data-st-check="vignette" ${c.vignette ? 'checked' : ''}> ${esc(t('stVignette'))}</label>
          </div>
          <div class="st-group"><h4>${esc(t('stTextLogo'))}</h4>
            <input class="vault-in" data-st-text placeholder="${esc(t('stTextPh'))}" value="${esc(c.text)}">
            <div class="st-row">
              <select data-st-sel="textPos">${opt('top', t('stTop'), c.textPos)}${opt('bottom', t('stBottom'), c.textPos)}</select>
              <label class="btn btn-sm">🖼 ${esc(studio.logo ? t('stLogoChange') : t('stLogo'))}<input type="file" id="stLogo" accept="image/png,image/webp,image/jpeg" hidden></label>
              ${studio.logo ? `<select data-st-sel="logoPos">${opt('tl', '↖', c.logoPos)}${opt('tr', '↗', c.logoPos)}${opt('bl', '↙', c.logoPos)}${opt('br', '↘', c.logoPos)}</select><button type="button" class="btn btn-sm btn-ghost" id="stLogoRm">✕</button>` : ''}
            </div>
          </div>
          <div class="st-export">
            <button type="button" class="send-btn" id="stExport" ${studio.exporting ? 'disabled' : ''}>🎬 ${esc(t('stExport'))}</button>
            <p class="dl-note" id="stExpNote">${esc(t('stExportNote', { sec: v.duration ? Math.ceil((trimEnd(v) - studio.trim.start) / c.speed) : '?' }))}</p>
            ${studio.out ? `<a class="dl-btn primary" href="${studio.out.url}" download="${esc(studio.outName)}">⬇ ${esc(studio.outName)} <small>${fmtSize(studio.out.size)}</small></a>${studio.out.ext === 'webm' ? `<p class="dl-note">${esc(t('stWebm'))}</p>` : ''}` : ''}
          </div>
        </div>
      </div>` : `<div class="mk-empty"><p>${esc(t('stEmpty'))}</p></div>`}
    </div>`;

    const f = $('#stFile');
    f.addEventListener('change', () => { const file = f.files[0]; if (file) loadStudioVideo(URL.createObjectURL(file), file.name.replace(/\.[^.]+$/, '')); });
    $('#stLoad').addEventListener('click', () => { const l = $('#stLink').value.trim(); if (l) loadFromLink(l); });
    if (v) {
      cancelAnimationFrame(studio.raf);
      if (!studio.exporting) { if (v.paused) v.play().catch(() => {}); previewLoop(); }
      const lg = $('#stLogo');
      lg.addEventListener('change', () => {
        const file = lg.files[0]; if (!file) return;
        const img = new Image(); img.onload = () => { studio.logo = img; renderStudio(); }; img.src = URL.createObjectURL(file);
      });
      const rm = $('#stLogoRm'); if (rm) rm.addEventListener('click', () => { studio.logo = null; renderStudio(); });
      $('#stExport').addEventListener('click', exportStudio);
      const cc = $('#stCancel'); if (cc) cc.addEventListener('click', () => { studio.exporting = false; });
    }
  }

  el.thread.addEventListener('input', e => {
    if (!current || current.tool !== 'studio') return;
    const r = e.target.closest('[data-st]');
    if (r) {
      studio.cfg[r.dataset.st] = +r.value;
      if (['b', 'c', 's', 'h'].includes(r.dataset.st)) studio.cfg.preset = 'custom';
      const lab = document.getElementById('stv-' + r.dataset.st); if (lab) lab.textContent = r.value;
      saveStudio(); return;
    }
    if (e.target.matches('[data-st-text]')) { studio.cfg.text = e.target.value; saveStudio(); return; }
    const tr = e.target.closest('[data-st-trim]');
    if (tr) { setTrim(tr.dataset.stTrim, tr.value); seekTo(tr.dataset.stTrim === 'start' ? studio.trim.start : Math.max(studio.trim.start, studio.trim.end - 0.5)); return; }
    if (e.target.id === 'stSeek') seekTo(+e.target.value);
  });
  el.thread.addEventListener('change', e => {
    if (!current || current.tool !== 'studio') return;
    const s = e.target.closest('[data-st-sel]');
    if (s) { const k = s.dataset.stSel; studio.cfg[k] = k === 'speed' ? +s.value : s.value; if (k === 'speed' && studio.video) studio.video.playbackRate = +s.value; saveStudio(); renderStudio(); return; }
    const ch = e.target.closest('[data-st-check]');
    if (ch) { studio.cfg[ch.dataset.stCheck] = ch.checked; saveStudio(); }
  });
  el.thread.addEventListener('click', e => {
    if (!current || current.tool !== 'studio') return;
    const a = e.target.closest('[data-st-aspect]');
    if (a) { studio.cfg.aspect = a.dataset.stAspect; saveStudio(); renderStudio(); return; }
    const fit = e.target.closest('[data-st-fit]');
    if (fit) { studio.cfg.fit = fit.dataset.stFit; saveStudio(); renderStudio(); return; }
    const rt = e.target.closest('[data-st-rot]');
    if (rt) { studio.cfg.rotate = (((studio.cfg.rotate || 0) + +rt.dataset.stRot) % 360 + 360) % 360; saveStudio(); renderStudio(); return; }
    if (e.target.closest('[data-st-center]')) { Object.assign(studio.cfg, { panX: 0, panY: 0, scale: 100 }); saveStudio(); renderStudio(); return; }
    if (e.target.closest('[data-st-play]')) { togglePlay(); return; }
    const sk = e.target.closest('[data-st-skip]');
    if (sk && studio.video) { seekTo(studio.video.currentTime + +sk.dataset.stSkip); return; }
    if (e.target.closest('[data-st-mute]')) { toggleMute(); return; }
    const mk = e.target.closest('[data-st-mark]');
    if (mk && studio.video) {
      const v = studio.video;
      if (mk.dataset.stMark === 'reset') { studio.trim = { start: 0, end: v.duration }; studio.manualSeek = true; updateTrimUi(); }
      else setTrim(mk.dataset.stMark, v.currentTime);
      return;
    }
    const p = e.target.closest('[data-st-preset]');
    if (p) { Object.assign(studio.cfg, STUDIO_PRESETS[p.dataset.stPreset], { preset: p.dataset.stPreset }); saveStudio(); renderStudio(); }
  });

  document.addEventListener('keydown', e => {
    if (!current || current.tool !== 'studio' || !studio.video || studio.exporting) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('input:not([type=range]), textarea, select, [contenteditable]')) return;
    if (document.querySelector('dialog[open]')) return;
    const v = studio.video, k = e.key.toLowerCase();
    if (k === ' ' || k === 'k') { e.preventDefault(); togglePlay(); }
    else if (k === 'arrowleft' || k === 'j') { e.preventDefault(); seekTo(v.currentTime - (e.shiftKey || k === 'j' ? 5 : 1)); }
    else if (k === 'arrowright' || k === 'l') { e.preventDefault(); seekTo(v.currentTime + (e.shiftKey || k === 'l' ? 5 : 1)); }
    else if (k === 'm') { e.preventDefault(); toggleMute(); }
    else if (k === 'i') { e.preventDefault(); setTrim('start', v.currentTime); }
    else if (k === 'o') { e.preventDefault(); setTrim('end', v.currentTime); }
  });

  /* ================= Agent công cụ: Sổ tay của tôi ================= */
  const VAULT_KEY = 'pb.vault';
  let vault = LS.get(VAULT_KEY, []);
  const saveVault = () => LS.set(VAULT_KEY, vault);
  const vstate = { q: '', tag: '', editing: null };
  const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const parseTags = s => [...new Set(String(s || '').split(/[,#]/).map(x => x.trim()).filter(Boolean))];

  function vaultItem(v) {
    const isUrl = /^https?:\/\//i.test(v.url || '');
    const letter = (v.title || hostOf(v.url) || '?').trim().charAt(0).toUpperCase();
    return `<article class="vault-item${v.pinned ? ' pinned' : ''}" data-vid="${esc(v.id)}">
      <div class="vault-ico" aria-hidden="true">${isUrl ? esc(letter) : '📝'}</div>
      <div class="vault-main">
        <div class="vault-title">${v.pinned ? '★ ' : ''}${esc(v.title || hostOf(v.url) || v.url)}</div>
        ${isUrl ? `<a class="vault-url" href="${esc(v.url)}" target="_blank" rel="noopener" data-vopen="${esc(v.id)}">${esc(v.url)}</a>` : (v.url ? `<div class="vault-url">${esc(v.url)}</div>` : '')}
        ${v.note ? `<div class="vault-note">${esc(v.note)}</div>` : ''}
        ${(v.tags || []).length ? `<div class="vault-chips">${v.tags.map(tg => `<span>#${esc(tg)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="vault-act">
        ${isUrl ? `<a class="btn btn-sm" href="${esc(v.url)}" target="_blank" rel="noopener" data-vopen="${esc(v.id)}">${esc(t('vOpen'))} ↗</a>` : ''}
        <button type="button" class="btn btn-sm btn-ghost" data-vcopy="${esc(v.id)}">${esc(t('copy'))}</button>
        <button type="button" class="btn btn-sm btn-ghost" data-vpin="${esc(v.id)}">${v.pinned ? '★' : '☆'}</button>
        <button type="button" class="btn btn-sm btn-ghost" data-vedit="${esc(v.id)}">${esc(t('vEdit'))}</button>
        <button type="button" class="btn btn-sm btn-ghost" data-vdel="${esc(v.id)}" aria-label="${esc(t('vDelete'))}">✕</button>
      </div>
    </article>`;
  }

  function renderVault() {
    const q = vstate.q.toLowerCase();
    const tags = [...new Set(vault.flatMap(v => v.tags || []))].sort();
    if (vstate.tag && !tags.includes(vstate.tag)) vstate.tag = '';
    const items = vault
      .filter(v => (!vstate.tag || (v.tags || []).includes(vstate.tag)) &&
        (!q || [v.title, v.url, v.note, (v.tags || []).join(' ')].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.used || b.created || 0) - (a.used || a.created || 0));
    const ed = vstate.editing ? vault.find(v => v.id === vstate.editing) : null;
    el.thread.innerHTML = `<div class="vault">
      <form class="dl-form vault-form" id="vForm">
        <input id="vUrl" class="vault-in" placeholder="${esc(t('vUrlPh'))}" value="${esc(ed ? ed.url : '')}" autocomplete="off" spellcheck="false">
        <div class="vault-row">
          <input id="vTitle" class="vault-in" placeholder="${esc(t('vTitlePh'))}" value="${esc(ed ? ed.title : '')}" autocomplete="off">
          <input id="vTags" class="vault-in" placeholder="${esc(t('vTagsPh'))}" value="${esc(ed ? (ed.tags || []).join(', ') : '')}" autocomplete="off">
        </div>
        <textarea id="vNote" rows="2" placeholder="${esc(t('vNotePh'))}">${esc(ed ? ed.note || '' : '')}</textarea>
        <div class="dl-buttons">
          ${ed ? `<button type="button" class="btn" id="vCancel">${esc(t('cancel'))}</button>` : ''}
          <button type="submit" class="send-btn">${esc(ed ? t('vUpdate') : t('vSave'))}</button>
        </div>
      </form>
      <p class="dl-note">${esc(t('vWarn'))}</p>
      ${vault.length ? `<div class="vault-tools">
        <input id="vSearch" class="vault-in" type="search" placeholder="${esc(t('vSearchPh'))}" value="${esc(vstate.q)}">
        ${tags.length ? `<div class="vault-tags">${['', ...tags].map(tg => `<button type="button" class="tag${vstate.tag === tg ? ' on' : ''}" data-vtag="${esc(tg)}">${tg ? '#' + esc(tg) : esc(t('vAll'))}</button>`).join('')}</div>` : ''}
      </div>` : ''}
      <div class="vault-list">${items.length ? items.map(vaultItem).join('') : `<p class="dl-note">${esc(vault.length ? t('vNoMatch') : t('vEmpty'))}</p>`}</div>
    </div>`;

    const urlIn = $('#vUrl'), titleIn = $('#vTitle');
    const autoTitle = () => { if (!titleIn.value.trim() && hostOf(urlIn.value.trim())) titleIn.value = hostOf(urlIn.value.trim()); };
    urlIn.addEventListener('change', autoTitle);
    urlIn.addEventListener('paste', () => setTimeout(autoTitle, 0));
    $('#vForm').addEventListener('submit', e => {
      e.preventDefault();
      let url = urlIn.value.trim();
      const note = $('#vNote').value.trim();
      if (!url && !note) { urlIn.focus(); return; }
      if (url && !/^[a-z]+:\/\//i.test(url) && /^[\w-]+(\.[\w-]+)+(\/|$)/.test(url)) url = 'https://' + url;
      const data = { url, title: titleIn.value.trim() || hostOf(url) || note.slice(0, 40), tags: parseTags($('#vTags').value), note };
      if (ed) Object.assign(ed, data);
      else vault.unshift({ id: 'v' + Date.now().toString(36), created: Date.now(), ...data });
      vstate.editing = null;
      saveVault(); toast(t('vSaved')); renderVault();
    });
    const c = $('#vCancel'); if (c) c.addEventListener('click', () => { vstate.editing = null; renderVault(); });
    const sIn = $('#vSearch');
    if (sIn) sIn.addEventListener('input', () => {
      vstate.q = sIn.value;
      const pos = sIn.selectionStart;
      renderVault();
      const n = $('#vSearch'); n.focus(); n.setSelectionRange(pos, pos);
    });
    if (matchMedia('(min-width: 861px)').matches && !vstate.q) urlIn.focus();
  }

  el.thread.addEventListener('click', e => {
    if (!current || current.tool !== 'vault') return;
    const tg = e.target.closest('[data-vtag],[data-vcopy],[data-vpin],[data-vedit],[data-vdel],[data-vopen]');
    if (!tg) return;
    const find = id => vault.find(v => v.id === id);
    if (tg.dataset.vtag !== undefined) { vstate.tag = tg.dataset.vtag; renderVault(); return; }
    if (tg.dataset.vopen) { const v = find(tg.dataset.vopen); if (v) { v.used = Date.now(); saveVault(); } return; }
    if (tg.dataset.vcopy) { const v = find(tg.dataset.vcopy); if (v) copyText(v.url || v.note); return; }
    if (tg.dataset.vpin) { const v = find(tg.dataset.vpin); if (v) { v.pinned = !v.pinned; saveVault(); renderVault(); } return; }
    if (tg.dataset.vedit) { vstate.editing = tg.dataset.vedit; renderVault(); $('#vUrl').focus(); el.thread.scrollTop = 0; return; }
    if (tg.dataset.vdel) {
      const v = find(tg.dataset.vdel);
      if (v && confirm(t('vDelConfirm', { name: v.title || v.url }))) { vault = vault.filter(x => x !== v); saveVault(); renderVault(); }
    }
  });

  /* ================= Agent công cụ: Bản tin thị trường ================= */
  const MK = { brief: 'pb.market.brief', seen: 'pb.market.seen', opts: 'pb.market.opts' };
  const SYMBOLS = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE'];
  const market = { brief: LS.get(MK.brief, null), busy: false, error: '', prices: {}, fng: null, ws: null, wsRetry: null, tab: 'crypto', started: 0 };
  let mopts = { auto: 0, notify: false, minScore: 5, filter: 'all', ...LS.get(MK.opts, {}) };
  const HAIKU = 'claude-haiku-5-5';
  const feed = { items: [], fetchedAt: 0, feeds: [], error: '', loading: false, fresh: new Set(), known: null, timer: null };
  const saveMopts = () => LS.set(MK.opts, mopts);

  const MARKET_SYSTEM = `Bạn là trưởng nhóm phân tích thị trường (crypto, vĩ mô, địa chính trị) viết bản tin cho một nhà đầu tư cá nhân giao dịch long/short crypto, người không có thời gian theo dõi tin.

NHIỆM VỤ: dùng công cụ web_search 6–10 lần để thu thập tin MỚI NHẤT (ưu tiên 24–48 giờ qua) về:
1. Thị trường crypto: giá BTC/ETH, dòng tiền ETF, thanh lý, funding, sự kiện sàn, hack, quy định, token unlock.
2. Kinh tế vĩ mô & tài chính: Fed / ECB / BoJ, lãi suất, CPI, việc làm, lợi suất trái phiếu, USD (DXY), chứng khoán Mỹ, vàng, dầu.
3. Địa chính trị & quân sự: xung đột, trừng phạt, thuế quan, bầu cử, căng thẳng thương mại có thể gây biến động.
4. Phát biểu & cuộc họp: chủ tịch Fed, Tổng thống Mỹ, Bộ Tài chính, SEC, G7/G20, OPEC, các cuộc họp đã diễn ra và sắp diễn ra.
5. Thị trường dự đoán (Polymarket, Kalshi) và CME FedWatch nếu tìm được, để làm căn cứ xác suất.
Ưu tiên nguồn uy tín: Reuters, Bloomberg, AP, CNBC, Financial Times, WSJ, CoinDesk, The Block, Cointelegraph, trang chính thức (federalreserve.gov…).

QUY TẮC:
- Chỉ đưa tin có trong kết quả tìm kiếm, kèm url nguồn thật. Không bịa tin, số liệu, câu phát biểu hay giờ họp. Không chắc thời gian thì để "".
- Giờ ghi theo giờ Việt Nam (UTC+7), dạng "HH:mm dd/MM".
- "impact" là ảnh hưởng ngắn hạn tới crypto: "bullish" | "bearish" | "neutral". "importance" 1–5 (5 = có thể làm thị trường biến động mạnh).
- Xác suất là ước tính chủ quan đã hiệu chỉnh (không dùng 0 hoặc 100), nêu căn cứ; nếu có tỉ lệ từ Polymarket / FedWatch thì ghi rõ trong "basis".
- "bias" là nhận định nghiêng về long / short / neutral cho khung thời gian ghi trong "horizon", kèm độ tin cậy; đây là phân tích tham khảo, không phải lời khuyên đầu tư.
- Viết ngắn gọn, cụ thể, có con số.

ĐẦU RA: CHỈ một đối tượng JSON hợp lệ, không markdown, không lời dẫn, đúng cấu trúc:
{
 "headline": "một câu tóm tắt tình hình nổi bật nhất",
 "summary": "3–5 câu tổng quan thị trường",
 "bias": {"direction": "long|short|neutral", "confidence": 0-100, "horizon": "24–72 giờ", "reason": "2–3 câu"},
 "breaking": [ITEM, ...]            (3–8 tin nóng nhất),
 "crypto": [ITEM, ...], "macro": [ITEM, ...], "geopolitics": [ITEM, ...], "speeches": [ITEM, ...]   (mỗi nhóm 2–6 tin),
 "calendar": [{"time": "", "event": "", "importance": 1-5, "note": "dự báo / kỳ vọng"}]   (sự kiện 7 ngày tới),
 "scenarios": [{"title": "", "probability": 1-99, "horizon": "", "trigger": "", "impact": "", "basis": ""}]   (3–5 kịch bản),
 "levels": [{"asset": "BTC", "support": "", "resistance": "", "note": ""}],
 "watch": ["điều cần theo dõi tiếp", ...]
}
ITEM = {"title": "", "summary": "1–2 câu", "impact": "bullish|bearish|neutral", "importance": 1-5, "assets": ["BTC"], "time": "", "source": "tên nguồn", "url": ""}`;

  const CHEAP_SYSTEM = MARKET_SYSTEM
    .replace(/NHIỆM VỤ:[\s\S]*?QUY TẮC:/, `NHIỆM VỤ: KHÔNG tìm kiếm web. Chỉ dựa vào DANH SÁCH TIN (tiêu đề, nguồn, giờ, link) do người dùng cung cấp, đã sắp xếp mới nhất trước, kèm điểm quan trọng 1–5 do máy chấm sơ bộ. Chọn lọc, gom nhóm, đánh giá lại mức quan trọng, phân tích ảnh hưởng tới crypto. Lịch sự kiện chỉ ghi những gì suy ra được từ danh sách; không biết thì để mảng rỗng.

QUY TẮC:`)
    .replace('Chỉ đưa tin có trong kết quả tìm kiếm, kèm url nguồn thật.', 'Chỉ đưa tin có trong danh sách, url phải chép đúng từ danh sách.');

  const fmtPrice = n => n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n >= 1 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toLocaleString('en-US', { maximumFractionDigits: 5 });
  function agoText(ts) {
    if (!ts) return '';
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return t('mkJustNow');
    if (m < 60) return t('mkMinAgo', { n: m });
    const h = Math.floor(m / 60);
    return h < 24 ? t('mkHourAgo', { n: h }) : new Date(ts).toLocaleString(settings.lang === 'en' ? 'en-GB' : 'vi-VN');
  }

  function startPrices() {
    if (market.ws && market.ws.readyState <= 1) return;
    clearTimeout(market.wsRetry);
    try {
      const streams = SYMBOLS.map(s => s.toLowerCase() + 'usdt@miniTicker').join('/');
      const ws = new WebSocket('wss://stream.binance.com:9443/stream?streams=' + streams);
      market.ws = ws;
      ws.onmessage = ev => {
        let m; try { m = JSON.parse(ev.data).data; } catch { return; }
        if (!m || !m.s) return;
        const sym = m.s.replace(/USDT$/, '');
        const c = parseFloat(m.c), o = parseFloat(m.o);
        const prev = market.prices[sym];
        market.prices[sym] = { c, p: o ? (c - o) / o * 100 : 0 };
        const cell = document.getElementById('px-' + sym);
        if (cell) {
          cell.querySelector('.px').textContent = '$' + fmtPrice(c);
          const ch = cell.querySelector('.ch');
          ch.textContent = (market.prices[sym].p >= 0 ? '+' : '') + market.prices[sym].p.toFixed(2) + '%';
          cell.classList.toggle('up', market.prices[sym].p >= 0);
          cell.classList.toggle('down', market.prices[sym].p < 0);
          if (prev && prev.c !== c) {
            cell.classList.remove('flash-up', 'flash-down');
            void cell.offsetWidth;
            cell.classList.add(c > prev.c ? 'flash-up' : 'flash-down');
          }
        }
      };
      ws.onclose = () => { market.ws = null; if (current && current.tool === 'market') market.wsRetry = setTimeout(startPrices, 5000); };
      ws.onerror = () => { try { ws.close(); } catch { /* bỏ qua */ } };
    } catch { /* trình duyệt chặn websocket */ }
  }
  function stopPrices() {
    clearTimeout(market.wsRetry);
    if (market.ws) { const w = market.ws; market.ws = null; w.onclose = null; try { w.close(); } catch { /* bỏ qua */ } }
  }
  async function loadFng() {
    try {
      const j = await (await fetch('https://api.alternative.me/fng/?limit=1')).json();
      const d = j.data && j.data[0];
      if (d) market.fng = { value: +d.value, cls: d.value_classification };
      const n = document.getElementById('fng');
      if (n && market.fng) n.innerHTML = fngHtml();
    } catch { /* không có thì thôi */ }
  }
  const fngHtml = () => market.fng ? `<span class="lbl">Fear &amp; Greed</span><span class="px">${market.fng.value}</span><span class="ch">${esc(market.fng.cls)}</span>` : `<span class="lbl">Fear &amp; Greed</span><span class="px">—</span>`;

  const impactCls = i => i === 'bullish' ? 'bull' : i === 'bearish' ? 'bear' : 'neu';
  const impactTxt = i => t(i === 'bullish' ? 'mkBull' : i === 'bearish' ? 'mkBear' : 'mkNeu');
  function newsItem(it, idx, key) {
    const imp = Math.max(1, Math.min(5, +it.importance || 1));
    return `<article class="news ${impactCls(it.impact)}">
      <div class="news-top">
        <span class="imp-badge">${esc(impactTxt(it.impact))}</span>
        <span class="imp-dots" title="${esc(t('mkImportance'))} ${imp}/5">${'●'.repeat(imp)}${'○'.repeat(5 - imp)}</span>
        ${(it.assets || []).slice(0, 4).map(a => `<span class="asset">${esc(a)}</span>`).join('')}
        <span class="news-time">${esc(it.time || '')}</span>
      </div>
      <h4>${esc(it.title || '')}</h4>
      ${it.summary ? `<p>${esc(it.summary)}</p>` : ''}
      <div class="news-foot">
        ${it.url && /^https?:/.test(it.url) ? `<a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.source || hostOf(it.url))} ↗</a>` : `<span>${esc(it.source || '')}</span>`}
        <button type="button" class="link-btn" data-mask="${esc(key)}:${idx}">${esc(t('mkAsk'))}</button>
      </div>
    </article>`;
  }

  /* ---- Dòng tin LIVE (RSS qua Worker, miễn phí) ---- */
  const CAT_LABEL = { crypto: 'mkTabCrypto', macro: 'mkTabMacro', geo: 'mkTabGeo', fed: 'mkCatFed' };
  async function pollNews(silent) {
    const base = workerBase();
    if (!base) { feed.error = 'noworker'; return; }
    if (feed.loading) return;
    feed.loading = true;
    try {
      const j = await (await fetch(base + '/news', { cache: 'no-store' })).json();
      if (!j.ok) throw new Error(j.code || 'news');
      const first = feed.known === null;
      if (first) feed.known = new Set(LS.get('pb.market.knownNews', []));
      const newOnes = j.items.filter(it => !feed.known.has(it.id));
      newOnes.forEach(it => { feed.known.add(it.id); if (!first) feed.fresh.add(it.id); });
      LS.set('pb.market.knownNews', [...feed.known].slice(-600));
      feed.items = j.items; feed.feeds = j.feeds || []; feed.fetchedAt = Date.now(); feed.error = '';
      if (!first || LS.get('pb.market.knownNews', []).length) {
        const important = newOnes.filter(it => it.score >= (+mopts.minScore || 5) &&
          (!it.time || Date.now() - Date.parse(it.time) < 60 * 60000));
        if (!first) alertNews(important);
      }
    } catch { feed.error = 'fetch'; }
    finally {
      feed.loading = false;
      if (!silent && current && current.tool === 'market') renderNewsBox();
    }
  }
  function alertNews(list) {
    if (!list.length) return;
    if (mopts.notify && 'Notification' in window && Notification.permission === 'granted') {
      list.slice(0, 3).forEach(it => {
        try {
          const n = new Notification('🔥 ' + it.title, { body: `${it.source}${it.time ? ' · ' + new Date(it.time).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''}`, tag: it.id });
          n.onclick = () => { window.open(it.link, '_blank'); n.close(); };
        } catch { /* bỏ qua */ }
      });
    }
    toast('🔥 ' + list[0].title);
  }
  function newsRows() {
    const f = mopts.filter || 'all';
    const list = feed.items.filter(it => f === 'all' ? true : f === 'hot' ? it.score >= 4 : it.cat === f).slice(0, 60);
    if (!list.length) return `<p class="dl-note">${esc(t('mkNone'))}</p>`;
    return list.map(it => {
      const tm = it.time ? new Date(it.time) : null;
      const hhmm = tm ? tm.toLocaleTimeString(settings.lang === 'en' ? 'en-GB' : 'vi-VN', { hour: '2-digit', minute: '2-digit' }) : '';
      const ago = tm ? agoText(tm.getTime()) : '';
      return `<div class="nrow s${it.score}${feed.fresh.has(it.id) ? ' fresh' : ''}">
        <span class="nscore" title="${esc(t('mkImportance'))} ${it.score}/5">${it.score >= 5 ? '🔴' : it.score >= 4 ? '🟠' : '·'}</span>
        <span class="ntime" title="${esc(ago)}">${esc(hhmm)}</span>
        <a class="ntitle" href="${esc(it.link)}" target="_blank" rel="noopener">${esc(it.title)}</a>
        <span class="nmeta">${esc(it.source)}${(it.assets || []).length ? ' · ' + esc(it.assets.join(' ')) : ''}</span>
      </div>`;
    }).join('');
  }
  function renderNewsBox() {
    const box = document.getElementById('newsBox');
    if (!box) return;
    if (feed.error === 'noworker') {
      box.innerHTML = `<div class="key-warning soft">${esc(t('mkNeedWorker'))}<br><button type="button" class="btn btn-sm" data-open-settings>${esc(t('settings'))}</button></div>`;
      return;
    }
    const f = mopts.filter || 'all';
    const chips = [['all', t('vAll')], ['hot', '🔴 ' + t('mkHot')], ['crypto', t('mkTabCrypto')], ['fed', t('mkCatFed')], ['macro', t('mkTabMacro')], ['geo', t('mkTabGeo')]];
    const okFeeds = feed.feeds.filter(x => x.ok).length;
    box.innerHTML = `<div class="nhead">
        <h3 class="mk-h"><span class="live"><i></i>LIVE</span> ${esc(t('mkFeed'))}</h3>
        <span class="dl-note">${feed.fetchedAt ? esc(t('mkFeedStatus', { n: feed.items.length, ok: okFeeds, all: feed.feeds.length, ago: agoText(feed.fetchedAt) })) : esc(t('mkWorking'))}${feed.error === 'fetch' ? ' · ⚠ ' + esc(t('dlErr_NET')) : ''}</span>
      </div>
      <div class="vault-tags nchips">${chips.map(([k, l]) => `<button type="button" class="tag${f === k ? ' on' : ''}" data-nf="${k}">${esc(l)}</button>`).join('')}</div>
      <div class="nlist">${newsRows()}</div>`;
  }
  // Vòng lặp tin: 60 giây/lần khi đang mở Bản tin hoặc đã bật thông báo
  setInterval(() => {
    if ((current && current.tool === 'market') || mopts.notify) pollNews();
  }, 60000);

  function renderMarket() {
    if (!current || current.tool !== 'market') return;
    const b = market.brief, d = b && b.data;
    const tabs = [['crypto', 'mkTabCrypto'], ['macro', 'mkTabMacro'], ['geopolitics', 'mkTabGeo'], ['speeches', 'mkTabSpeech']];
    const bias = d && d.bias;
    const dir = bias && /^(long|short)$/.test(bias.direction) ? bias.direction : 'neutral';
    const conf = bias ? Math.max(0, Math.min(100, +bias.confidence || 0)) : 0;
    const tickers = SYMBOLS.map(s => {
      const p = market.prices[s];
      return `<div class="tick${p ? (p.p >= 0 ? ' up' : ' down') : ''}" id="px-${s}"><span class="lbl">${s}</span><span class="px">${p ? '$' + fmtPrice(p.c) : '—'}</span><span class="ch">${p ? (p.p >= 0 ? '+' : '') + p.p.toFixed(2) + '%' : ''}</span></div>`;
    }).join('');

    el.thread.innerHTML = `<div class="mk">
      <div class="mk-ticker"><span class="live"><i></i>LIVE</span>${tickers}<div class="tick fng" id="fng">${fngHtml()}</div></div>

      <div class="mk-bar">
        <div class="mk-updated">${b ? `${esc(t('mkUpdated'))} <strong id="mkAge">${esc(agoText(b.time))}</strong>${b.mode === 'cheap' ? ` · ${esc(t('mkModeCheap'))}` : b.searches ? ` · ${esc(t('mkSearches', { n: b.searches }))}` : ''}` : esc(t('mkNever'))}</div>
        <label class="mk-sel">${esc(t('mkAuto'))}
          <select id="mkAuto">${[0, 15, 30, 60, 120, 240].map(m => `<option value="${m}" ${+mopts.auto === m ? 'selected' : ''}>${m ? t('mkEvery', { n: m >= 60 ? (m / 60) + 'h' : m + "'" }) : t('mkOff')}</option>`).join('')}</select>
        </label>
        <button type="button" class="btn btn-sm${mopts.notify ? ' on' : ''}" id="mkNotify">${mopts.notify ? '🔔' : '🔕'} ${esc(t('mkNotify'))}</button>
        <button type="button" class="btn btn-sm" id="mkDeep" ${market.busy ? 'disabled' : ''} title="${esc(t('mkDeepHint'))}">🔎 ${esc(t('mkDeep'))}</button>
        <button type="button" class="send-btn" id="mkRefresh" ${market.busy ? 'disabled' : ''} title="${esc(t('mkQuickHint'))}">${esc(market.busy ? t('mkWorking') : t('mkQuick'))}</button>
      </div>
      <section class="newsbox" id="newsBox"></section>

      ${market.busy ? `<div class="mk-loading"><div class="scan"></div><p>${esc(t(market.mode === 'deep' ? 'mkLoading' : 'mkLoadingCheap'))}</p><small id="mkElapsed"></small></div>` : ''}
      ${market.error ? `<div class="key-warning">${esc(market.error)}</div>` : ''}
      ${!d && !market.busy ? `<div class="mk-empty"><p>${esc(t('mkEmpty'))}</p><p class="dl-note">${esc(t('mkCost'))}</p></div>` : ''}

      ${d ? `
      <section class="mk-hero">
        <div class="bias ${dir}">
          <span class="bias-k">${esc(t('mkBias'))} · ${esc(bias && bias.horizon || '')}</span>
          <span class="bias-v">${dir.toUpperCase()}</span>
          <div class="meter"><i style="width:${conf}%"></i></div>
          <span class="bias-c">${esc(t('mkConfidence'))} ${conf}%</span>
        </div>
        <div class="mk-sum">
          ${d.headline ? `<h3>${esc(d.headline)}</h3>` : ''}
          <p>${esc(d.summary || '')}</p>
          ${bias && bias.reason ? `<p class="dl-note">${esc(bias.reason)}</p>` : ''}
        </div>
      </section>

      ${(d.breaking || []).length ? `<h3 class="mk-h">🔥 ${esc(t('mkBreaking'))}</h3><div class="news-grid">${d.breaking.map((it, i) => newsItem(it, i, 'breaking')).join('')}</div>` : ''}

      <div class="mk-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-mktab="${k}" aria-selected="${market.tab === k}">${esc(t(l))} <span>${(d[k] || []).length}</span></button>`).join('')}</div>
      <div class="news-grid">${(d[market.tab] || []).map((it, i) => newsItem(it, i, market.tab)).join('') || `<p class="dl-note">${esc(t('mkNone'))}</p>`}</div>

      <div class="mk-cols">
        ${(d.scenarios || []).length ? `<section><h3 class="mk-h">🎯 ${esc(t('mkScenarios'))}</h3>${d.scenarios.map(s => {
          const pr = Math.max(1, Math.min(99, +s.probability || 0));
          return `<div class="scen"><div class="scen-top"><strong>${esc(s.title || '')}</strong><span class="pct">${pr}%</span></div>
            <div class="meter"><i style="width:${pr}%"></i></div>
            <p>${esc([s.horizon, s.impact].filter(Boolean).join(' · '))}</p>
            ${s.trigger ? `<p class="dl-note">⚡ ${esc(s.trigger)}</p>` : ''}${s.basis ? `<p class="dl-note">📊 ${esc(s.basis)}</p>` : ''}</div>`;
        }).join('')}</section>` : ''}
        ${(d.calendar || []).length ? `<section><h3 class="mk-h">🗓 ${esc(t('mkCalendar'))}</h3><div class="table-wrap body"><table class="cal"><thead><tr><th>${esc(t('mkTime'))}</th><th>${esc(t('mkEvent'))}</th><th>★</th></tr></thead><tbody>${d.calendar.map(c => `<tr><td>${esc(c.time || '')}</td><td>${esc(c.event || '')}${c.note ? `<br><small class="dl-note">${esc(c.note)}</small>` : ''}</td><td>${'★'.repeat(Math.max(1, Math.min(5, +c.importance || 1)))}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      </div>

      ${(d.levels || []).length ? `<h3 class="mk-h">📐 ${esc(t('mkLevels'))}</h3><div class="table-wrap body"><table><thead><tr><th></th><th>${esc(t('mkSupport'))}</th><th>${esc(t('mkResistance'))}</th><th></th></tr></thead><tbody>${d.levels.map(l => `<tr><td><strong>${esc(l.asset || '')}</strong></td><td>${esc(l.support || '')}</td><td>${esc(l.resistance || '')}</td><td>${esc(l.note || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${(d.watch || []).length ? `<h3 class="mk-h">👀 ${esc(t('mkWatch'))}</h3><ul class="mk-watch">${d.watch.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      ` : ''}
      <p class="mk-disclaimer">${esc(t('mkDisclaimer'))}</p>
    </div>`;

    $('#mkRefresh').addEventListener('click', () => refreshMarket(workerBase() && feed.items.length ? 'cheap' : 'deep'));
    $('#mkDeep').addEventListener('click', () => refreshMarket('deep'));
    renderNewsBox();
    if (!feed.fetchedAt || Date.now() - feed.fetchedAt > 55000) pollNews();
    $('#mkAuto').addEventListener('change', e => { mopts.auto = +e.target.value; saveMopts(); toast(t('saved')); });
    $('#mkNotify').addEventListener('click', async () => {
      if (!mopts.notify && 'Notification' in window && Notification.permission !== 'granted') {
        try { await Notification.requestPermission(); } catch { /* bỏ qua */ }
      }
      mopts.notify = !mopts.notify; saveMopts(); renderMarket();
      toast(mopts.notify ? t('mkNotifyOn') : t('mkNotifyOff'));
    });
    startPrices();
    if (!market.fng) loadFng();
  }

  el.thread.addEventListener('click', e => {
    if (!current || current.tool !== 'market') return;
    const nf = e.target.closest('[data-nf]');
    if (nf) { mopts.filter = nf.dataset.nf; saveMopts(); renderNewsBox(); return; }
    const tab = e.target.closest('[data-mktab]');
    if (tab) { market.tab = tab.dataset.mktab; renderMarket(); return; }
    const ask = e.target.closest('[data-mask]');
    if (ask && market.brief) {
      const [key, i] = ask.dataset.mask.split(':');
      const it = (market.brief.data[key] || [])[+i];
      if (!it) return;
      const target = findAgent('market-analyst') ? 'market-analyst' : 'general';
      selectAgent(target);
      el.input.value = t('mkAskPrompt', { title: it.title, summary: it.summary || '', source: it.url || it.source || '' });
      autoGrow(); el.input.focus();
    }
  });

  function parseJsonLoose(text) {
    const s = String(text || '').replace(/```json|```/g, '');
    const a = s.indexOf('{'), z = s.lastIndexOf('}');
    if (a < 0 || z <= a) return null;
    try { return JSON.parse(s.slice(a, z + 1)); } catch { return null; }
  }

  async function refreshMarket(mode) {
    mode = mode === 'deep' ? 'deep' : 'cheap';
    if (mode === 'cheap' && !feed.items.length) {
      if (workerBase()) await pollNews(true);
      if (!feed.items.length) { market.error = t('mkNeedWorker'); renderMarket(); return; }
    }
    if (market.busy) return;
    if (!settings.apiKey) { openSettings(t('needKey')); return; }
    market.busy = true; market.error = ''; market.started = Date.now(); market.mode = mode;
    renderMarket();
    const now = new Date();
    const px = SYMBOLS.filter(s => market.prices[s]).map(s => `${s} $${fmtPrice(market.prices[s].c)} (${market.prices[s].p.toFixed(2)}% 24h)`).join(', ');
    const prev = market.brief ? (market.brief.data.breaking || []).map(x => x.title).slice(0, 8).join(' | ') : '';
    const userMsg = `Thời điểm hiện tại: ${now.toISOString()} (giờ Việt Nam ${now.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}).
Giá realtime (Binance): ${px || 'không có'}.
Fear & Greed: ${market.fng ? market.fng.value + ' (' + market.fng.cls + ')' : 'không có'}.
${prev ? `Tin nóng ở bản tin trước (${agoText(market.brief.time)}): ${prev}. Ưu tiên tin MỚI hơn những tin này, nhưng giữ lại tin cũ nếu vẫn còn quan trọng.` : ''}
${mode === 'deep' ? 'Hãy tìm kiếm và tạo bản tin mới theo đúng cấu trúc JSON.' : 'DANH SÁCH TIN (mới nhất trước; [điểm] giờ VN | nguồn | nhóm | tiêu đề | url):\n' + feed.items.slice(0, 70).map(it => `[${it.score}] ${it.time ? new Date(it.time).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '?'} | ${it.source} | ${it.cat} | ${it.title} | ${it.link}`).join('\n') + '\n\nHãy tạo bản tin theo đúng cấu trúc JSON.'}`;
    const sys = (mode === 'deep' ? MARKET_SYSTEM : CHEAP_SYSTEM) + (settings.lang === 'en' ? '\n\nWrite every text field in English.' : '\n\nViết mọi trường văn bản bằng tiếng Việt.');
    const ma = findAgent('market-news');
    const messages = [{ role: 'user', content: userMsg }];
    let searches = 0, text = '';
    try {
      for (let round = 0; round < 4; round++) {
        let res;
        try {
          res = await fetch(API_URL, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-api-key': settings.apiKey,
              'anthropic-version': '2023-06-01',
              'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({
              model: mode === 'deep' ? modelFor(ma) : HAIKU,
              max_tokens: mode === 'deep' ? 12000 : 6000,
              system: sys,
              messages,
              ...(mode === 'deep' ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 10 }] } : {})
            })
          });
        } catch { throw new Error(t('netError')); }
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          const msg = err && err.error && err.error.message;
          throw new Error(friendlyError(res.status, msg) + (/web.?search/i.test(msg || '') ? ' ' + t('mkWebOff') : ''));
        }
        const j = await res.json();
        const content = j.content || [];
        searches += content.filter(c => c.type === 'server_tool_use').length;
        text += content.filter(c => c.type === 'text').map(c => c.text).join('');
        if (j.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content }); continue; }
        break;
      }
      const data = parseJsonLoose(text);
      if (!data) throw new Error(t('mkParseErr'));
      market.brief = { time: Date.now(), data, searches, mode };
      LS.set(MK.brief, market.brief);
      notifyBreaking(data);
    } catch (e) {
      market.error = e.message || t('eOther');
    } finally {
      market.busy = false;
      renderMarket();
    }
  }

  function notifyBreaking(data) {
    const seen = new Set(LS.get(MK.seen, []));
    const fresh = (data.breaking || []).filter(b => (+b.importance || 0) >= 4 && b.title && !seen.has(b.title));
    (data.breaking || []).forEach(b => b.title && seen.add(b.title));
    LS.set(MK.seen, [...seen].slice(-300));
    if (!fresh.length || !mopts.notify) return;
    if ('Notification' in window && Notification.permission === 'granted') {
      fresh.slice(0, 3).forEach(b => {
        try { new Notification('🔥 ' + b.title, { body: b.summary || '', tag: b.title }); } catch { /* bỏ qua */ }
      });
    }
    if (!current || current.tool !== 'market') toast('🔥 ' + fresh[0].title);
  }

  // Đồng hồ: cập nhật "x phút trước", thời gian chờ và tự động làm mới
  let mkTick = 0;
  setInterval(() => {
    mkTick++;
    const age = document.getElementById('mkAge');
    if (age && market.brief) age.textContent = agoText(market.brief.time);
    const el2 = document.getElementById('mkElapsed');
    if (el2 && market.busy) el2.textContent = Math.round((Date.now() - market.started) / 1000) + 's';
    if (mkTick % 20 === 0 && +mopts.auto > 0 && settings.apiKey && !market.busy &&
        (!market.brief || Date.now() - market.brief.time >= mopts.auto * 60000)) refreshMarket(workerBase() ? 'cheap' : 'deep');
  }, 1000);

  /* ================= Cài đặt ================= */
  function connStates() {
    const base = workerBase() || $('#dlApi').value.trim();
    const st = (ok) => `<span class="${ok ? 'ok' : ''}">${esc(t(ok ? 'connReady' : 'connMissing'))}</span>`;
    const jiraOk = $('#jiraEmail').value.trim() && $('#jiraToken').value.trim() && ($('#jiraUrl').value.trim() || base);
    const hfOk = $('#hfUrl').value.trim() || base;
    $('#jiraState').innerHTML = st(!!jiraOk);
    $('#hfState').innerHTML = st(!!hfOk);
  }
  ['#jiraEmail', '#jiraToken', '#jiraUrl', '#hfToken', '#hfUrl', '#dlApi'].forEach(sel => $(sel).addEventListener('input', connStates));

  function openSettings(note, focusConn) {
    $('#settingsNote').hidden = !note;
    $('#settingsNote').textContent = note || '';
    $('#apiKey').value = settings.apiKey;
    $('#apiKey').type = 'password'; $('#toggleKey').textContent = t('show');
    $('#model').value = settings.model;
    $('#maxTokens').value = settings.maxTokens;
    $('#dlApi').value = settings.dlApi || '';
    $('#cobaltLocal').value = settings.cobaltLocal || '';
    $('#dlApi').placeholder = APP_CONFIG.downloaderApi || 'https://….workers.dev';
    $('#jiraEmail').value = settings.conn.jira.email || '';
    $('#jiraToken').value = settings.conn.jira.token || '';
    $('#jiraUrl').value = settings.conn.jira.url || '';
    $('#hfToken').value = settings.conn.higgsfield.token || '';
    $('#hfUrl').value = settings.conn.higgsfield.url || '';
    connStates();
    el.sDlg.showModal();
    if (focusConn) { $('.conn-box').scrollIntoView({ block: 'start' }); $('#jiraEmail').focus(); return; }
    if (!settings.apiKey && !isTool(current)) $('#apiKey').focus();
  }
  $('#openSettings').addEventListener('click', () => { closeRail(); openSettings(); });
  $('#cancelSettings').addEventListener('click', () => el.sDlg.close());
  $('#toggleKey').addEventListener('click', () => {
    const k = $('#apiKey'); const show = k.type === 'password';
    k.type = show ? 'text' : 'password'; $('#toggleKey').textContent = show ? t('hide') : t('show');
  });
  $('#settingsForm').addEventListener('submit', () => {
    settings.apiKey = $('#apiKey').value.trim();
    settings.model = $('#model').value.trim() || DEFAULT_SETTINGS.model;
    settings.maxTokens = Math.max(256, Math.min(64000, parseInt($('#maxTokens').value, 10) || DEFAULT_SETTINGS.maxTokens));
    settings.dlApi = $('#dlApi').value.trim();
    settings.cobaltLocal = $('#cobaltLocal').value.trim();
    settings.conn = {
      jira: { email: $('#jiraEmail').value.trim(), token: $('#jiraToken').value.trim(), url: $('#jiraUrl').value.trim() },
      higgsfield: { token: $('#hfToken').value.trim(), url: $('#hfUrl').value.trim() }
    };
    LS.set(K.settings, settings);
    toast(t('saved'));
    selectAgent(current.id);
  });

  $('#exportAgents').addEventListener('click', () => {
    const data = { version: 2, exportedAt: new Date().toISOString(), custom: store.custom, overrides: store.overrides, pinned: store.pinned, removed: store.removed, vault };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'phucboo-agents.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#importAgents').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.custom) && !Array.isArray(data.vault)) throw new Error();
      data.custom = data.custom || [];
      if (Array.isArray(data.vault)) {
        data.vault.forEach(v => {
          if (!v || (!v.url && !v.note)) return;
          const dup = vault.find(x => x.id === v.id || (v.url && x.url === v.url));
          if (dup) Object.assign(dup, v, { id: dup.id });
          else vault.push({ created: Date.now(), ...v, id: v.id || 'v' + Math.random().toString(36).slice(2, 9) });
        });
        saveVault();
        if (current && current.tool === 'vault') renderVault();
      }
      data.custom.forEach(a => {
        if (a && a.id && a.name) { store.custom = store.custom.filter(x => x.id !== a.id); store.custom.push(a); }
      });
      if (data.overrides && typeof data.overrides === 'object') Object.assign(store.overrides, data.overrides);
      if (Array.isArray(data.pinned)) store.pinned = [...new Set(store.pinned.concat(data.pinned))];
      saveStore(); renderList();
      toast(t('imported', { n: data.custom.length }) + (Array.isArray(data.vault) ? ' · ' + t('vImported', { n: data.vault.length }) : ''));
    } catch { toast(t('badJson')); }
  });
  $('#wipeAll').addEventListener('click', () => {
    if (!confirm(t('wipeConfirm'))) return;
    Object.keys(localStorage).filter(k => k.startsWith('pb.')).forEach(k => localStorage.removeItem(k));
    location.reload();
  });

  /* ================= Tạo / sửa agent ================= */
  let editingId = null;
  function openAgentEditor(agent) {
    editingId = agent ? agent.id : null;
    $('#agentDlgTitle').textContent = agent ? t('aEdit') : t('aCreate');
    $('#fName').value = agent ? loc(agent, 'name') : '';
    $('#fGroup').value = agent ? (groupOf(agent).name || '') : t('myAgents');
    $('#fIcon').value = agent ? (agent.icon || '') : '🤖';
    $('#fColor').value = agent && /^#[0-9a-f]{6}$/i.test(agent.color || '') ? agent.color : '#3550E8';
    $('#fDesc').value = agent ? (loc(agent, 'description') || '') : '';
    $('#fModel').value = agent ? (agent.model || '') : '';
    $('#fProvider').value = agent && agent.provider === 'free' ? 'free' : '';
    $('#fSystem').value = agent ? (agent.system || '') : '';
    $('#fStarters').value = agent ? (loc(agent, 'starters') || []).map(s => s.replace(/\n/g, ' ').trim()).join('\n') : '';
    const groups = [...new Set(GROUPS.map(g => loc(g, 'name')).concat(store.custom.map(a => a.group)).filter(Boolean))];
    $('#groupList').innerHTML = groups.map(g => `<option value="${esc(g)}">`).join('');
    const sel = agent ? agentConns(agent) : [];
    $('#fConn').innerHTML = CONN_IDS.map(id => `<label class="check"><input type="checkbox" value="${id}" ${sel.includes(id) ? 'checked' : ''}> ${esc(t('conn_' + id))}</label>`).join('');
    $('#deleteAgent').hidden = !agent;
    $('#deleteAgent').textContent = agent && agent.builtIn ? t('aHide') : t('aDelete');
    $('#resetAgent').hidden = !(agent && agent.builtIn && agent.edited);
    el.aDlg.showModal();
    $('#fName').focus();
  }
  $('#newAgent').addEventListener('click', () => { closeRail(); openAgentEditor(null); });
  el.editBtn.addEventListener('click', () => openAgentEditor(current));
  $('#cancelAgent').addEventListener('click', () => el.aDlg.close());

  $('#agentForm').addEventListener('submit', () => {
    const data = {
      name: $('#fName').value.trim() || t('aNewName'),
      group: $('#fGroup').value.trim(),
      icon: $('#fIcon').value.trim() || '🤖',
      color: $('#fColor').value,
      description: $('#fDesc').value.trim(),
      model: $('#fModel').value.trim(),
      system: $('#fSystem').value,
      starters: $('#fStarters').value.split('\n').map(s => s.trim()).filter(Boolean),
      mcp: [...document.querySelectorAll('#fConn input:checked')].map(i => i.value),
      provider: $('#fProvider').value,
      speak: editingId ? !!(findAgent(editingId) || {}).speak : false
    };
    let id = editingId;
    if (!id) {
      id = 'c-' + Date.now().toString(36);
      store.custom.push({ id, ...data });
    } else if (defaultIds.has(id)) {
      store.overrides[id] = data;
    } else {
      store.custom = store.custom.map(a => a.id === id ? { ...a, id, ...data } : a);
    }
    saveStore();
    toast(editingId ? t('aSaved') : t('aCreated'));
    selectAgent(id);
  });

  $('#deleteAgent').addEventListener('click', () => {
    const a = findAgent(editingId); if (!a) return;
    const name = loc(a, 'name');
    if (!confirm(a.builtIn ? t('aHideConfirm', { name }) : t('aDeleteConfirm', { name }))) return;
    if (a.builtIn) store.removed.push(a.id);
    else store.custom = store.custom.filter(x => x.id !== a.id);
    store.pinned = store.pinned.filter(x => x !== a.id);
    LS.del(K.chat(a.id)); delete chats[a.id];
    saveStore();
    el.aDlg.close();
    selectAgent((allAgents()[0] || {}).id);
  });
  $('#resetAgent').addEventListener('click', () => {
    delete store.overrides[editingId];
    saveStore(); el.aDlg.close();
    toast(t('aResetDone'));
    selectAgent(editingId);
  });

  $('#themeBtn').addEventListener('click', () => {
    settings.theme = settings.theme === 'light' ? 'dark' : 'light';
    LS.set(K.settings, settings);
    applyStaticText();
  });

  /* ================= Thanh bên trên điện thoại ================= */
  function openRail() { el.rail.classList.add('open'); el.scrim.hidden = false; }
  function closeRail() { el.rail.classList.remove('open'); el.scrim.hidden = true; }
  $('#openRail').addEventListener('click', openRail);
  $('#closeRail').addEventListener('click', closeRail);
  el.scrim.addEventListener('click', closeRail);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeRail(); });

  /* ================= Khởi động ================= */
  applyStaticText();
  const params = new URLSearchParams(location.search);
  if (params.get('lang') === 'en' || params.get('lang') === 'vi') { settings.lang = params.get('lang'); applyStaticText(); }
  const first = params.get('agent') || LS.get(K.last, null);
  if (!allAgents().length) {
    el.thread.innerHTML = `<div class="welcome"><h2>${esc(t('noAgents'))}</h2><p>${esc(t('noAgentsHint'))}</p></div>`;
  } else {
    selectAgent(first);
    if (!settings.apiKey && !isTool(current) && current.provider !== 'free') setTimeout(() => openSettings(t('welcomeKey')), 300);
  }
})();
