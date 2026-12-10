/* jarvis-notes.js 1.4 — drop-in виджет быстрых пометок и решений. Без CDN, без секретов в коде.
   Подключение: <script defer src="jarvis-notes.js" data-project="..." data-api-base="https://..." data-page-title="..." data-empty-card-text="..."></script>
   Активные карточки: [data-note-card="<id>"][data-note-title="<заголовок>"]; архив не размечается. */
(function () {
  'use strict';
  var script = document.currentScript || document.querySelector('script[data-project][src*="jarvis-notes"]');
  if (!script) return;
  var PROJECT = script.getAttribute('data-project') || '';
  var API = (script.getAttribute('data-api-base') || '').replace(/\/+$/, '');
  var PAGE_TITLE = script.getAttribute('data-page-title') || document.title;
  var EMPTY_CARD_TEXT = (script.getAttribute('data-empty-card-text') || '').trim() || 'По этой карточке пометок пока нет.';
  var EMPTY_PAGE_TEXT = (script.getAttribute('data-empty-page-text') || '').trim() || 'Общих пометок по странице пока нет.';
  var CARD_PLACEHOLDER = (script.getAttribute('data-card-placeholder') || '').trim() || 'Напишите пометку по этой карточке';
  var PAGE_PLACEHOLDER = (script.getAttribute('data-page-placeholder') || '').trim() || 'Общая мысль или правка по странице';
  if (!PROJECT || !API || window.__jarvisNotes) return;
  var KEY_LS = 'jarvis_notes_key:' + PROJECT;
  var DRAFT_LS = function (c) { return 'jarvis_notes_draft:' + PROJECT + ':' + c; };
  var CID_LS = function (c) { return 'jarvis_notes_cid:' + PROJECT + ':' + c; };
  var MAXLEN = 1000, TIMEOUT = 15000;
  var NOTES = [];            // единственный клиентский срез серверного состояния
  var loadingNotes = null;   // single-flight промис загрузки, против гонки init + openSheet
  var current = null;        // {cardId, title, anchor}
  var els = {};
  var lsGet = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  var lsSet = function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} };
  var lsDel = function (k) { try { localStorage.removeItem(k); } catch (e) {} };

  // --- ключ из hash: сохранить и немедленно стереть из URL
  function takeKey() {
    var h = location.hash || '';
    var m = h.match(/(?:^#|&)jnk=([^&]*)/);
    if (!m) return;
    try { lsSet(KEY_LS, decodeURIComponent(m[1])); } catch (e) {}
    var rest = h.replace(/^#/, '').split('&').filter(function (p) { return p && p.indexOf('jnk=') !== 0; }).join('&');
    try { history.replaceState(null, '', location.pathname + location.search + (rest ? '#' + rest : '')); } catch (e) {}
  }
  takeKey();
  window.addEventListener('hashchange', function () { takeKey(); if (window.__jarvisNotes) window.__jarvisNotes.reload(); });

  var CSS = '' +
    ':root{--jn-bg:var(--bg,#0d0d0f);--jn-surface:var(--surface,#141417);--jn-surface-2:var(--surface-2,#1a1a1f);--jn-border:var(--border,rgba(255,255,255,.08));--jn-border-strong:var(--border-strong,rgba(255,255,255,.16));--jn-ink:var(--ink,#f4f3ef);--jn-ink-2:var(--ink-2,#b8b6af);--jn-ink-3:var(--ink-3,#9c9a92);--jn-accent:var(--accent,#d4b895);--jn-accent-ink:#121214;--jn-accent-soft:var(--accent-soft,rgba(212,184,149,.12));--jn-accent-border:var(--accent-border,rgba(212,184,149,.35));--jn-danger:#e07a7a;--jn-danger-soft:rgba(224,122,122,.12);--jn-radius:var(--radius,12px);--jn-radius-sm:var(--radius-sm,8px)}' +
    '.jn-card-btn,.jn-page-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:44px;min-height:44px;box-sizing:border-box;padding:0 10px;background:var(--jn-surface-2);border:1px solid var(--jn-border);color:var(--jn-ink-2);border-radius:var(--jn-radius-sm);font:inherit;font-size:13px;cursor:pointer;-webkit-tap-highlight-color:transparent;font-variant-numeric:tabular-nums}' +
    '.jn-card-btn svg,.jn-page-btn svg,.jn-page-fab svg{width:16px;height:16px;flex:none}' +
    '.jn-card-btn.jn-has,.jn-page-btn.jn-has,.jn-page-fab.jn-has{background:var(--jn-accent-soft);border-color:var(--jn-accent-border);color:var(--jn-accent)}' +
    '.jn-card-btn:focus-visible,.jn-page-btn:focus-visible,.jn-page-fab:focus-visible,.jn-sheet button:focus-visible,.jn-sheet textarea:focus-visible,.jn-sheet input:focus-visible{outline:2px solid var(--jn-accent);outline-offset:2px}' +
    '.jn-page-fab{position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:40;display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 14px;box-sizing:border-box;background:var(--jn-surface-2);border:1px solid var(--jn-border-strong);color:var(--jn-ink);border-radius:22px;font:inherit;font-size:14px;cursor:pointer}' +
    '.jn-card-strip{display:block;width:100%;box-sizing:border-box;min-height:40px;margin:8px 0;padding:9px 12px;border:1px solid var(--jn-accent-border);background:var(--jn-accent-soft);color:var(--jn-ink);font:inherit;font-size:13px;line-height:1.35;text-align:left;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-radius:var(--jn-radius-sm)}' +
    '.jn-back{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.58)}' +
    '.jn-sheet{position:fixed;z-index:2147483001;box-sizing:border-box;background:var(--jn-surface);color:var(--jn-ink);border:1px solid var(--jn-border-strong);font-family:inherit;display:flex;flex-direction:column;overflow:hidden}' +
    '.jn-sheet [hidden]{display:none!important}' +
    '.jn-sheet.jn-mobile{left:0;right:0;bottom:var(--jn-kb,0px);width:100%;border-radius:16px 16px 0 0;padding:14px 16px calc(14px + env(safe-area-inset-bottom));max-height:min(82dvh,calc(var(--jn-vv-h,100dvh) - 24px))}' +
    '.jn-sheet.jn-desktop{width:400px;max-width:calc(100vw - 32px);border-radius:14px;padding:16px;box-shadow:0 18px 48px rgba(0,0,0,.52);max-height:calc(100vh - 32px)}' +
    '.jn-head{display:flex;align-items:flex-start;gap:8px}.jn-head-t{flex:1;min-width:0}' +
    '.jn-over{font-size:12px;line-height:1.35;color:var(--jn-ink-3)}.jn-title{font-size:15px;font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}' +
    '.jn-x{flex:none;width:44px;height:44px;margin:-8px -10px 0 0;background:none;border:0;color:var(--jn-ink-2);font-size:24px;cursor:pointer}' +
    '.jn-ta{display:block;width:100%;box-sizing:border-box;margin:10px 0 0;min-height:76px;max-height:140px;padding:10px 12px;background:var(--jn-bg);color:var(--jn-ink);border:1px solid var(--jn-border-strong);border-radius:var(--jn-radius-sm);font:inherit;font-size:16px;line-height:1.4;resize:none}' +
    '.jn-count{font-size:12px;color:var(--jn-ink-3);text-align:right;margin-top:4px}' +
    '.jn-status{min-height:0;margin-top:8px;font-size:13px;color:var(--jn-ink-2)}.jn-status:empty{display:none}.jn-status.jn-err{color:var(--jn-danger)}' +
    '.jn-status button,.jn-link{background:none;border:0;color:var(--jn-accent);font:inherit;text-decoration:underline;cursor:pointer;padding:8px 4px;min-height:44px}' +
    '.jn-key{margin-top:10px;padding:10px;border:1px solid var(--jn-border);border-radius:var(--jn-radius-sm);background:var(--jn-surface-2)}.jn-key p{margin:0 0 8px;font-size:13px;color:var(--jn-ink-2)}' +
    '.jn-key input{display:block;width:100%;box-sizing:border-box;margin-bottom:8px;padding:10px 12px;background:var(--jn-bg);color:var(--jn-ink);border:1px solid var(--jn-border-strong);border-radius:var(--jn-radius-sm);font:inherit;font-size:16px}' +
    '.jn-cta{display:block;width:100%;box-sizing:border-box;min-height:48px;margin-top:10px;background:var(--jn-accent);color:var(--jn-accent-ink);border:0;border-radius:var(--jn-radius-sm);font:inherit;font-size:15px;font-weight:600;cursor:pointer}' +
    '.jn-cta:disabled{background:var(--jn-surface-2);color:var(--jn-ink-3);cursor:default}' +
    '.jn-key .jn-cta{margin-top:0}' +
    '.jn-list{margin-top:12px;max-height:180px;overflow-y:auto;border-top:1px solid var(--jn-border)}' +
    '.jn-empty{margin:12px 0 0;font-size:13px;color:var(--jn-ink-3)}' +
    '.jn-item{padding:8px 0;border-bottom:1px solid var(--jn-border);font-size:14px}.jn-item[aria-busy=true]{opacity:.6}' +
    '.jn-item-t{white-space:pre-wrap;word-break:break-word}.jn-item-m{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--jn-ink-3)}' +
    '.jn-del{background:none;border:0;color:var(--jn-ink-2);font:inherit;font-size:13px;min-height:44px;padding:0 6px;cursor:pointer}' +
    '@media (min-width:768px){.jn-del,.jn-status button,.jn-link{min-height:36px}}' +
    '@media (prefers-reduced-motion:reduce){.jn-sheet,.jn-back{transition:none!important}}';

  var ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/></svg>';

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  function isMobile() { return window.matchMedia('(max-width: 767px)').matches; }
  function getKey() { return lsGet(KEY_LS) || ''; }

  // --- сеть: каждый ответ классифицируется ровно один раз, здесь.
  // kind: ok | auth | rate | rejected (4xx нашего API) | server (5xx нашего API)
  //       | foreign (ответил не сервер пометок: HTML-заглушка прокси/туннеля, не наш JSON)
  //       | network (запрос не дошёл / CORS / обрыв потока) | timeout
  function classify(status, j) {
    if (!j || typeof j !== 'object' || typeof j.ok !== 'boolean') return 'foreign';
    if (j.ok && status >= 200 && status < 300) return 'ok';
    if (status === 401 || status === 403) return 'auth';
    if (status === 429) return 'rate';
    return status >= 500 ? 'server' : 'rejected';
  }
  function parseResponse(status, text) {
    var j = null;
    try { j = JSON.parse(text); } catch (e) {}
    return { kind: classify(status, j), status: status, json: j, error: j && j.error || '' };
  }
  function fetchOnce(method, url, headers, bodyStr, timeoutMs) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timedOut = false;
    var timer = ctrl ? setTimeout(function () { timedOut = true; try { ctrl.abort(); } catch (e) {} }, timeoutMs) : null;
    var done = function () { if (timer) { clearTimeout(timer); timer = null; } };
    var opt = { method: method, headers: headers, mode: 'cors', credentials: 'omit' };
    if (ctrl) opt.signal = ctrl.signal;
    if (bodyStr != null) opt.body = bodyStr;
    return fetch(url, opt).then(function (r) {
      return r.text().then(function (t) {
        done();
        return parseResponse(r.status, t);
      });
    }).catch(function (e) {
      done();
      var isTimeout = timedOut || !!(e && (e.name === 'TimeoutError' || e.name === 'AbortError'));
      var detail = e ? ((e.name || 'Error') + (e.message ? ': ' + e.message : '')) : '';
      return { kind: isTimeout ? 'timeout' : 'network', status: 0, json: null, error: '', detail: detail };
    });
  }
  function xhrOnce(method, url, headers, bodyStr, timeoutMs) {
    return new Promise(function (resolve) {
      try {
        var x = new XMLHttpRequest();
        x.open(method, url, true);
        x.withCredentials = false;
        x.timeout = timeoutMs;
        Object.keys(headers).forEach(function (k) { x.setRequestHeader(k, headers[k]); });
        x.onload = function () { resolve(parseResponse(x.status, x.responseText || '')); };
        x.ontimeout = function () { resolve({ kind: 'timeout', status: 0, json: null, error: '', detail: 'xhr:timeout' }); };
        x.onerror = function () { resolve({ kind: 'network', status: 0, json: null, error: '', detail: 'xhr:error' }); };
        x.onabort = function () { resolve({ kind: 'network', status: 0, json: null, error: '', detail: 'xhr:abort' }); };
        x.send(bodyStr != null ? bodyStr : null);
      } catch (e) {
        resolve({ kind: 'network', status: 0, json: null, error: '', detail: 'xhr:throw' });
      }
    });
  }
  function api(method, path, body) {
    var h = { 'X-Notes-Key': getKey() };
    var bodyStr = null;
    if (body) { h['Content-Type'] = 'application/json'; bodyStr = JSON.stringify(body); }
    var url = API + '/api/subproject-notes' + path;
    return fetchOnce(method, url, h, bodyStr, TIMEOUT).then(function (r) {
      if (r.kind === 'network' && typeof XMLHttpRequest !== 'undefined') {
        return xhrOnce(method, url, h, bodyStr, TIMEOUT).then(function (xr) {
          if (xr.kind !== 'network') return xr;
          return r;
        });
      }
      return r;
    });
  }
  function postNoteIdempotent(payload) {
    return api('POST', '', payload).then(function (r) {
      if (r.kind === 'ok' && r.json && r.json.note) return r;
      if ((r.kind === 'network' || r.kind === 'timeout') && payload && payload.client_note_id) {
        return api('GET', '?project=' + encodeURIComponent(PROJECT)).then(function (g) {
          if (g.kind === 'ok' && g.json && Array.isArray(g.json.notes)) {
            NOTES = g.json.notes;
            for (var i = 0; i < NOTES.length; i++) {
              if (NOTES[i].client_note_id === payload.client_note_id) {
                refreshAll();
                return { kind: 'ok', status: 200, json: { ok: true, note: NOTES[i] }, error: '', recovered: true };
              }
            }
          }
          return r;
        });
      }
      return r;
    });
  }
  var REJECT_TEXT = {
    text_too_long: 'Текст длиннее 1000 знаков.',
    empty_text: 'Пустая пометка.',
    bad_decision: 'Некорректный код решения.',
  };
  // единственное место, где класс ошибки превращается в русский текст
  function failText(r, what) {
    var code = r.status ? ' (ошибка ' + r.status + ')' : '';
    var sec = Math.round(TIMEOUT / 1000);
    switch (r.kind) {
      case 'timeout': return 'Сервер пометок не ответил за ' + sec + ' секунд. ' + what;
      case 'network': return 'Нет связи с сервером пометок — проверьте интернет. ' + what;
      case 'foreign': return 'Вместо сервера пометок ответил чужой узел' + (r.status >= 300 ? code : '') + '. ' + what;
      case 'server': return 'Сбой на сервере пометок' + code + '. ' + what;
      case 'rate': return 'Слишком много пометок подряд, подождите минуту. ' + what;
      case 'rejected': return 'Сервер не принял пометку' + code + '. ' + (REJECT_TEXT[r.error] || '') + ' ' + what;
      default: return 'Не получилось' + code + '. ' + what;
    }
  }
  function loadNotes() {
    if (!getKey()) { NOTES = []; refreshAll(); return Promise.resolve({ kind: 'auth', status: 401, json: null, error: 'key_required' }); }
    if (loadingNotes) return loadingNotes;
    loadingNotes = api('GET', '?project=' + encodeURIComponent(PROJECT)).then(function (r) {
      loadingNotes = null;
      if (r.kind === 'ok' && r.json && Array.isArray(r.json.notes)) { NOTES = r.json.notes; refreshAll(); }
      return r;
    });
    return loadingNotes;
  }

  // --- карточки и кнопки
  function notesFor(cardId) { return NOTES.filter(function (n) { return n.card_id === cardId; }); }
  function activeCards() {
    return [].slice.call(document.querySelectorAll('[data-note-card]')).filter(function (c) {
      return c.getAttribute('data-availability') !== 'closed' && c.getAttribute('data-note-disabled') !== 'true' && !c.closest('#archiveList');
    });
  }
  function setBtn(btn, n) {
    var lab = btn.getAttribute('data-jn-label') || '';
    btn.classList.toggle('jn-has', n > 0);
    btn.innerHTML = ICON + (lab ? '<span>' + lab + '</span>' : '') + (n > 0 ? '<span class="jn-n">' + n + '</span>' : '');
  }
  function mountCard(card) {
    if (card.querySelector(':scope > .jn-card-btn, .jn-card-btn')) return;
    var id = card.getAttribute('data-note-card');
    var title = card.getAttribute('data-note-title') || id;
    var btn = el('button', 'jn-card-btn'); btn.type = 'button';
    btn.setAttribute('aria-label', 'Пометка: ' + title); btn.setAttribute('data-jn-card', id);
    btn.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); openSheet(id, title, btn); });
    var slot = card.querySelector('[data-note-slot]') || card.querySelector('.card-tools');
    if (slot) slot.appendChild(btn);
    else {
      btn.style.cssText = 'position:absolute;top:8px;right:8px;z-index:2';
      if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
      card.appendChild(btn);
    }
    setBtn(btn, 0);
  }
  function mountPage() {
    var slot = document.querySelector('[data-note-page-slot]');
    var btn;
    if (slot) { btn = el('button', 'jn-page-btn'); btn.setAttribute('data-jn-label', 'Пометка'); }
    else { btn = el('button', 'jn-page-fab'); btn.setAttribute('data-jn-label', 'Пометка'); }
    btn.type = 'button'; btn.setAttribute('data-jn-card', '__page__'); btn.setAttribute('aria-label', 'Пометка по странице');
    btn.addEventListener('click', function () { openSheet('__page__', PAGE_TITLE, btn); });
    (slot || document.body).appendChild(btn);
    setBtn(btn, 0);
  }
  function noteDisplayText(n) {
    if (!n) return '';
    return n.text || n.decision_label || n.decision || '';
  }
  function updateStrip(card, id) {
    var ns = notesFor(id);
    var s = card.querySelector('.jn-card-strip');
    if (!ns.length) { if (s) s.remove(); return; }
    if (!s) {
      s = el('button', 'jn-card-strip'); s.type = 'button';
      s.setAttribute('data-ux-user-content', 'true');
      var host = card.querySelector('[data-note-preview-slot]');
      var after = card.querySelector('.price-block'), before = card.querySelector('.facts');
      if (host) host.appendChild(s); else if (after && after.parentNode) after.parentNode.insertBefore(s, after.nextSibling);
      else if (before && before.parentNode) before.parentNode.insertBefore(s, before); else card.appendChild(s);
      s.addEventListener('click', function (ev) { ev.stopPropagation(); var b = card.querySelector('.jn-card-btn'); openSheet(id, card.getAttribute('data-note-title') || id, b); });
    }
    var last = ns[ns.length - 1];
    s.textContent = noteDisplayText(last) + (ns.length > 1 ? '  +' + (ns.length - 1) : '');
  }
  function emitChange() {
    try {
      window.dispatchEvent(new CustomEvent('jarvis-notes:change', {
        detail: { project: PROJECT, notes: NOTES.slice() }
      }));
    } catch (e) {}
  }
  function refreshAll() {
    document.querySelectorAll('[data-jn-card]').forEach(function (b) { setBtn(b, notesFor(b.getAttribute('data-jn-card')).length); });
    activeCards().forEach(function (c) { updateStrip(c, c.getAttribute('data-note-card')); });
    if (current) renderList();
    emitChange();
  }

  // --- шторка / поповер
  function setState(s) { if (els.sheet) els.sheet.setAttribute('data-ux-state', s); }
  function status(msg, err, actionLabel, action) {
    var st = els.status; st.textContent = ''; st.className = 'jn-status' + (err ? ' jn-err' : '');
    st.setAttribute('role', err ? 'alert' : 'status');
    if (msg) st.appendChild(document.createTextNode(msg));
    if (actionLabel) { var b = el('button', '', actionLabel); b.type = 'button'; b.addEventListener('click', action); st.appendChild(document.createTextNode(' ')); st.appendChild(b); }
  }
  function fmtTime(s) { var m = /^(\d\d)\.(\d\d) (\d\d:\d\d)/.exec(s || ''); return m ? m[1] + '.' + m[2] + ' · ' + m[3] : (s || ''); }
  function renderList() {
    var box = els.list; if (!box || !current) return;
    box.textContent = '';
    var ns = notesFor(current.cardId).slice().reverse();
    if (!ns.length) {
      box.className = '';
      box.appendChild(el('p', 'jn-empty', current.cardId === '__page__' ? EMPTY_PAGE_TEXT : current.emptyCardText));
      return;
    }
    box.className = 'jn-list';
    ns.forEach(function (n) {
      var it = el('div', 'jn-item');
      var t = el('div', 'jn-item-t', noteDisplayText(n)); t.setAttribute('data-ux-user-content', 'true');
      var m = el('div', 'jn-item-m'); m.appendChild(el('span', '', fmtTime(n.created_at_msk)));
      var d = el('button', 'jn-del', 'Удалить'); d.type = 'button'; d.setAttribute('aria-label', 'Удалить пометку');
      d.addEventListener('click', function () { delNote(n, it); });
      m.appendChild(d); it.appendChild(t); it.appendChild(m); box.appendChild(it);
    });
  }
  function delNote(n, row) {
    row.setAttribute('aria-busy', 'true');
    api('DELETE', '/' + n.id + '?project=' + encodeURIComponent(PROJECT)).then(function (r) {
      if (r.kind === 'ok' || (r.kind === 'rejected' && r.status === 404)) { NOTES = NOTES.filter(function (x) { return x.id !== n.id; }); refreshAll(); return; }
      row.removeAttribute('aria-busy'); status(failText(r, 'Пометка не удалена.'), true);
    });
  }
  function place() {
    var s = els.sheet; if (!s) return;
    var vv = window.visualViewport;
    if (s.classList.contains('jn-mobile')) {
      var kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      s.style.setProperty('--jn-kb', kb + 'px');
      s.style.setProperty('--jn-vv-h', (vv ? vv.height : window.innerHeight) + 'px');
      return;
    }
    var a = current && current.anchor && current.anchor.getBoundingClientRect();
    var w = s.offsetWidth, h = s.offsetHeight, W = window.innerWidth, H = window.innerHeight, x, y;
    if (!a || current.cardId === '__page__') { x = W - w - 16; y = H - h - 72; }
    else {
      x = Math.min(Math.max(16, a.right - w), W - w - 16);
      y = a.bottom + 8; if (y + h > H - 16) y = a.top - h - 8;
    }
    s.style.left = Math.max(16, x) + 'px'; s.style.top = Math.max(16, Math.min(y, H - h - 16)) + 'px';
  }
  function closeSheet() {
    if (!els.sheet) return;
    saveDraft();
    els.sheet.remove(); els.back.remove();
    window.removeEventListener('keydown', onKey, true);
    if (window.visualViewport) { window.visualViewport.removeEventListener('resize', place); window.visualViewport.removeEventListener('scroll', place); }
    var a = current && current.anchor; els = {}; current = null;
    if (a && a.focus) try { a.focus(); } catch (e) {}
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeSheet(); } }
  var draftTimer = null;
  function saveDraft() {
    if (!els.ta || !current) return;
    var v = els.ta.value;
    if (v.trim()) lsSet(DRAFT_LS(current.cardId), v); else lsDel(DRAFT_LS(current.cardId));
  }
  function updateComposer() {
    var len = els.ta.value.length, has = els.ta.value.trim().length > 0;
    els.cta.disabled = !has || len > MAXLEN || els.sending;
    if (!els.sending) setState(has ? 'composing' : 'empty');
    els.count.textContent = len >= 800 ? len + ' / ' + MAXLEN : '';
  }
  function focusEl(node) {
    if (!node) return;
    try { node.focus({ preventScroll: true }); } catch (e) { node.focus(); }
  }
  function keyBlock(show, msg) {
    els.keybox.textContent = '';
    els.keybox.hidden = !show;
    if (els.cta) els.cta.hidden = !!show;
    if (!show) { place(); return; }
    els.keybox.className = 'jn-key';
    els.keybox.appendChild(el('p', '', msg || 'Нужен ключ доступа (один раз на этом устройстве)'));
    var inp = el('input'); inp.type = 'password'; inp.placeholder = 'Вставьте ключ'; inp.autocomplete = 'off'; inp.setAttribute('aria-label', 'Ключ доступа');
    var b = el('button', 'jn-cta', 'Сохранить ключ'); b.type = 'button';
    b.setAttribute('data-ux-primary', 'true');
    function submitKey() {
      var v = inp.value.trim(); if (!v) return;
      lsSet(KEY_LS, v); keyBlock(false); status('');
      if (els.ta && !els.ta.value.trim()) focusEl(els.ta);
      loadNotes().then(function (r) {
        if (r && r.kind === 'auth') {
          lsDel(KEY_LS);
          if (els.sheet) {
            setState('error');
            keyBlock(true, 'Ключ не подошёл — проверьте и введите заново.');
            status('Ключ не подошёл — проверьте и введите заново.', true);
          }
          return;
        }
        if (els.ta && els.ta.value.trim()) send();
      });
    }
    b.addEventListener('click', submitKey);
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submitKey(); } });
    els.keybox.appendChild(inp); els.keybox.appendChild(b);
    place();
    focusEl(inp);
  }
  function openSheet(cardId, title, anchor) {
    if (els.sheet) closeSheet();
    var cardEl = cardId !== '__page__' && anchor && anchor.closest ? anchor.closest('[data-note-card]') : null;
    var emptyCardText = (cardEl && cardEl.getAttribute('data-empty-card-text') || '').trim() || EMPTY_CARD_TEXT;
    var cardPlaceholder = (cardEl && cardEl.getAttribute('data-card-placeholder') || '').trim() || CARD_PLACEHOLDER;
    current = { cardId: cardId, title: title, anchor: anchor, emptyCardText: emptyCardText, cardPlaceholder: cardPlaceholder };
    var mobile = isMobile();
    var back = el('div', 'jn-back'); back.addEventListener('click', closeSheet);
    var s = el('div', 'jn-sheet ' + (mobile ? 'jn-mobile' : 'jn-desktop'));
    s.setAttribute('role', 'dialog'); s.setAttribute('aria-modal', 'true'); s.setAttribute('aria-label', 'Пометка в Жарвис');
    s.setAttribute('data-ux-screen', 'inline-notes'); s.setAttribute('data-ux-state', 'empty');
    var head = el('div', 'jn-head'), ht = el('div', 'jn-head-t');
    ht.appendChild(el('div', 'jn-over', cardId === '__page__' ? 'Пометка по странице' : 'Пометка в Жарвис'));
    ht.appendChild(el('div', 'jn-title', title));
    var x = el('button', 'jn-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Закрыть'); x.addEventListener('click', closeSheet);
    head.appendChild(ht); head.appendChild(x);
    var ta = el('textarea', 'jn-ta'); ta.maxLength = MAXLEN + 200;
    ta.placeholder = cardId === '__page__' ? PAGE_PLACEHOLDER : current.cardPlaceholder;
    ta.setAttribute('aria-label', 'Текст пометки'); ta.value = lsGet(DRAFT_LS(cardId)) || '';
    var count = el('div', 'jn-count');
    var keybox = el('div'); keybox.hidden = true;
    var st = el('div', 'jn-status');
    var cta = el('button', 'jn-cta', 'Отправить в Жарвис'); cta.type = 'button';
    cta.setAttribute('data-ux-primary', 'true'); cta.setAttribute('data-ux-action', 'mutating');
    var list = el('div');
    s.appendChild(head); s.appendChild(ta); s.appendChild(count); s.appendChild(st); s.appendChild(keybox); s.appendChild(cta); s.appendChild(list);
    document.body.appendChild(back); document.body.appendChild(s);
    els = { sheet: s, back: back, ta: ta, cta: cta, count: count, status: st, keybox: keybox, list: list, sending: false };
    ta.addEventListener('input', function () { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 150); updateComposer(); });
    ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); if (!cta.disabled) send(); } });
    cta.addEventListener('click', send);
    window.addEventListener('keydown', onKey, true);
    if (window.visualViewport) { window.visualViewport.addEventListener('resize', place); window.visualViewport.addEventListener('scroll', place); }
    renderList(); updateComposer();
    if (!getKey()) keyBlock(true);
    else { place(); focusEl(ta); }
    if (getKey() && !NOTES.length) loadNotes().then(function (r) { if (r.kind !== 'ok' && r.kind !== 'auth' && els.status) status(failText(r, 'Прошлые пометки не загрузились.'), false, 'Обновить', function () { status(''); loadNotes(); }); });
  }

  function send() {
    if (!els.ta || els.sending) return;
    var text = els.ta.value.trim(); if (!text || text.length > MAXLEN) return;
    var cardId = current.cardId;
    if (!getKey()) { keyBlock(true); status(''); return; }
    var cid = lsGet(CID_LS(cardId)); if (!cid) { cid = uuid(); lsSet(CID_LS(cardId), cid); }
    els.sending = true; els.cta.disabled = true; els.cta.setAttribute('aria-busy', 'true'); els.cta.textContent = 'Отправляю…';
    setState('sending'); status('');
    saveDraft();
    var sheet = els.sheet;
    postNoteIdempotent({ project: PROJECT, card_id: cardId, card_title: current.title, text: text,
      page_url: location.origin + location.pathname, client_note_id: cid }).then(function (r) {
      var ok = r.kind === 'ok' && r.json && r.json.note;
      if (!els.sheet || els.sheet !== sheet) { if (ok) { lsDel(CID_LS(cardId)); lsDel(DRAFT_LS(cardId)); loadNotes(); } return; }
      els.sending = false; els.cta.removeAttribute('aria-busy'); els.cta.textContent = 'Отправить в Жарвис';
      if (ok) {
        lsDel(CID_LS(cardId)); lsDel(DRAFT_LS(cardId));
        if (!NOTES.some(function (n) { return n.id === r.json.note.id; })) NOTES.push(r.json.note);
        els.ta.value = ''; refreshAll(); updateComposer(); setState('sent'); status('Ушло в Жарвис', false);
        var sh = els.sheet; setTimeout(function () { if (els.sheet === sh && sh.getAttribute('data-ux-state') === 'sent') { status(''); } }, 2500);
        return;
      }
      setState('error'); els.cta.disabled = false;
      if (r.kind === 'auth') { lsDel(KEY_LS); keyBlock(true, 'Ключ не подошёл — проверьте и введите заново.'); status('Ключ не подошёл — проверьте и введите заново.', true); return; }
      status(failText(r, 'Текст сохранён.'), true, 'Повторить', send);
    });
  }

  function submitDecision(opts) {
    opts = opts || {};
    var cardId = String(opts.cardId || opts.card_id || '').trim();
    var decision = String(opts.decision || '').trim();
    var decisionLabel = String(opts.decisionLabel || opts.decision_label || '').trim();
    var text = String(opts.text || '').trim();
    if (!cardId || !decision) {
      return Promise.resolve({ kind: 'rejected', status: 400, json: null, error: 'bad_decision', message: REJECT_TEXT.bad_decision });
    }
    if (!getKey()) {
      return Promise.resolve({ kind: 'auth', status: 401, json: null, error: 'key_required', message: 'Нужен ключ доступа.' });
    }
    var cardTitle = String(opts.cardTitle || opts.card_title || '').trim();
    if (!cardTitle) {
      var cardEl = document.querySelector('[data-note-card="' + cardId.replace(/"/g, '\\"') + '"]');
      cardTitle = (cardEl && cardEl.getAttribute('data-note-title')) || cardId;
    }
    var cid = String(opts.clientNoteId || opts.client_note_id || '').trim() || uuid();
    var payload = {
      project: PROJECT,
      card_id: cardId,
      card_title: cardTitle,
      decision: decision,
      text: text,
      page_url: location.origin + location.pathname,
      client_note_id: cid
    };
    if (decisionLabel) payload.decision_label = decisionLabel;
    return postNoteIdempotent(payload).then(function (r) {
      if (r.kind === 'ok' && r.json && r.json.note) {
        if (!NOTES.some(function (n) { return n.id === r.json.note.id; })) NOTES.push(r.json.note);
        refreshAll();
        return { kind: 'ok', status: r.status, json: r.json, note: r.json.note, error: '', message: '' };
      }
      if (r.kind === 'auth') { lsDel(KEY_LS); NOTES = []; refreshAll(); }
      return { kind: r.kind, status: r.status, json: r.json, note: null, error: r.error, message: failText(r, 'Комментарий сохранён.') };
    });
  }

  function init() {
    var st = document.createElement('style'); st.id = 'jarvis-notes-style'; st.textContent = CSS; document.head.appendChild(st);
    activeCards().forEach(mountCard);
    mountPage();
    // карточки, добавленные позже (рендер каталога скриптом)
    var mo = new MutationObserver(function () { var n = 0; activeCards().forEach(function (c) { if (!c.querySelector('.jn-card-btn')) { mountCard(c); n++; } }); if (n) refreshAll(); });
    mo.observe(document.body, { childList: true, subtree: true });
    loadNotes();
  }
  var PUBLIC_API = {
    version: '1.4',
    reload: loadNotes,
    hasKey: function () { return !!getKey(); },
    getNotes: function (cardId) { return (cardId ? notesFor(cardId) : NOTES).slice(); },
    submitDecision: submitDecision,
    openForCard: function (cardId, title, anchor, draftText) {
      if (draftText && String(draftText).trim()) lsSet(DRAFT_LS(cardId), String(draftText).trim());
      openSheet(cardId, title || cardId, anchor || null);
    }
  };
  window.__jarvisNotes = PUBLIC_API;
  window.jarvisNotes = PUBLIC_API;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
