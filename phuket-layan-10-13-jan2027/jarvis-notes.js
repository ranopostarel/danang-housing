/* jarvis-notes.js 1.9 — drop-in виджет быстрых пометок, решений, сопряжения устройств и офлайн-очереди (IndexedDB + Web Locks).
   Без CDN, без секретов в коде.
   Подключение: первым в <head> — inline bootstrap (`cli.py snippet <id>`), в <body> —
   <script defer src="jarvis-notes.js" data-project="..." data-api-base="https://..." data-page-title="..." data-empty-card-text="..."></script>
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
  var BOOT_SS = 'jarvis_notes_boot:' + PROJECT;
  var PAIR_SS = 'jarvis_notes_pair:' + PROJECT;
  var OUTBOX_FB_LS = 'jarvis_notes_outbox_fb:' + PROJECT;
  var SYNC_PING_LS = 'jarvis_notes_sync_ping:' + PROJECT;
  var DRAFT_LS = function (c) { return 'jarvis_notes_draft:' + PROJECT + ':' + c; };

  var IDB_NAME = 'jarvis_notes_v2';
  var IDB_VERSION = 1;
  var BACKOFF_MS = [5000, 15000, 60000, 300000];
  var MAX_RETRY_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  var MAXLEN = 1000, TIMEOUT = 15000, RECOVERY_TIMEOUT = 5000;

  var NOTES = [];            // единственный клиентский срез серверного состояния
  var OUTBOX = [];           // кэш локальной очереди IndexedDB (для PROJECT)
  var loadingNotes = null;   // single-flight промис загрузки
  var current = null;        // {cardId, title, anchor, emptyCardText, cardPlaceholder}
  var els = {};
  var pairEls = null;        // активная карточка сопряжения (Этап 3)
  var pairingBusy = false;
  var retryTimer = null;
  var flushBackoffUntil = 0;
  var localFlushPromise = null;
  var holdingFlushLock = false;
  var pendingWakeupOpts = null;
  var remoteWakeupPending = null;
  var resumingPausedAuth = null;
  var syncChannel = null;
  var syncSeq = 0;
  var lastSyncSeqBySender = {};
  var initialized = false;

  var LS_OK = (function () {
    try {
      var k = '__jn_ls_probe__';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      return true;
    } catch (e) { return false; }
  })();
  var lsGet = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  var lsSet = function (k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } };
  var lsDel = function (k) { try { localStorage.removeItem(k); } catch (e) {} };
  var ssGet = function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } };
  var ssSet = function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} };
  var ssDel = function (k) { try { sessionStorage.removeItem(k); } catch (e) {} };

  var authToken = '';
  var authStatus = 'active';
  var authMirroredToLs = false;
  var lastAuthFailure = null; // { error, status, at } — не теряем причину revoked/bad_key при гонке двух flush/loadNotes

  function genId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'ex' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  var TAB_ID = genId();
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  function getPendingPair() {
    var raw = ssGet(PAIR_SS);
    if (!raw) return null;
    try {
      var o = JSON.parse(raw);
      if (o && typeof o.code === 'string' && o.code && typeof o.exchange_id === 'string' && o.exchange_id) return o;
    } catch (e) {}
    return null;
  }
  function setPendingPair(code, exchangeId) {
    if (!code) return;
    ssSet(PAIR_SS, JSON.stringify({ code: code, exchange_id: exchangeId || genId() }));
  }
  function clearPendingPair() { ssDel(PAIR_SS); }

  // --- хранилище IndexedDB `jarvis_notes_v2` (stores: `auth`, `outbox`) + fallback в localStorage при деградации IDB
  var Store = (function () {
    var dbPromise = null;
    var idbFailed = false;

    function fbReadAll() {
      var raw = lsGet(OUTBOX_FB_LS);
      if (!raw) return [];
      try {
        var arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr : [];
      } catch (e) { return []; }
    }
    function fbWriteAll(arr) {
      if (!arr || !arr.length) { lsDel(OUTBOX_FB_LS); return; }
      lsSet(OUTBOX_FB_LS, JSON.stringify(arr));
    }

    function migrateFallbackToIdb(db) {
      var fbItems = fbReadAll();
      if (!fbItems.length) return Promise.resolve(db);
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction('outbox', 'readwrite');
          var store = tx.objectStore('outbox');
          for (var i = 0; i < fbItems.length; i++) {
            var it = fbItems[i];
            if (it && it.client_note_id) store.put(it);
          }
          tx.oncomplete = function () {
            var migrated = {};
            for (var j = 0; j < fbItems.length; j++) {
              if (fbItems[j] && fbItems[j].client_note_id) migrated[fbItems[j].client_note_id] = true;
            }
            var remaining = fbReadAll().filter(function (x) { return x && !migrated[x.client_note_id]; });
            fbWriteAll(remaining);
            resolve(db);
          };
          tx.onerror = function () { resolve(db); };
          tx.onabort = function () { resolve(db); };
        } catch (e) {
          resolve(db);
        }
      });
    }

    function openDb() {
      if (idbFailed) return Promise.resolve(null);
      if (dbPromise) return dbPromise;
      var idb = null;
      try {
        idb = (typeof window !== 'undefined' && window.indexedDB) || (typeof indexedDB !== 'undefined' ? indexedDB : null);
      } catch (e) {
        idbFailed = true;
        return Promise.resolve(null);
      }
      if (!idb || typeof idb.open !== 'function') {
        idbFailed = true;
        return Promise.resolve(null);
      }
      dbPromise = new Promise(function (resolve) {
        try {
          var req = idb.open(IDB_NAME, IDB_VERSION);
          req.onupgradeneeded = function () {
            try {
              var db = req.result;
              if (!db.objectStoreNames.contains('auth')) {
                db.createObjectStore('auth', { keyPath: 'project_id' });
              }
              if (!db.objectStoreNames.contains('outbox')) {
                var os = db.createObjectStore('outbox', { keyPath: 'client_note_id' });
                os.createIndex('by_project', 'project_id', { unique: false });
                os.createIndex('by_state_retry', ['project_id', 'state', 'next_retry_at'], { unique: false });
              }
            } catch (e) {}
          };
          req.onsuccess = function () {
            var db = req.result;
            db.onversionchange = function () { try { db.close(); } catch (e) {} dbPromise = null; };
            db.onclose = function () { dbPromise = null; };
            migrateFallbackToIdb(db).then(function () { resolve(db); });
          };
          req.onerror = function () { idbFailed = true; dbPromise = null; resolve(null); };
          req.onblocked = function () { idbFailed = true; dbPromise = null; resolve(null); };
        } catch (e) {
          idbFailed = true;
          dbPromise = null;
          resolve(null);
        }
      });
      return dbPromise;
    }

    function txRun(storeName, mode, fn, fallbackFn) {
      function runAttempt(attempt) {
        return openDb().then(function (db) {
          if (!db) return fallbackFn();
          return new Promise(function (resolve) {
            var result;
            var done = false;
            function finish(val) { if (!done) { done = true; resolve(val); } }
            function handleFailure() {
              if (done) return;
              done = true;
              dbPromise = null;
              if (attempt === 0) {
                resolve(runAttempt(1));
              } else {
                resolve(fallbackFn());
              }
            }
            try {
              var tx = db.transaction(storeName, mode);
              var store = tx.objectStore(storeName);
              fn(store, function (v) { result = v; }, tx);
              tx.oncomplete = function () { finish(result); };
              tx.onerror = function () { handleFailure(); };
              tx.onabort = function () { handleFailure(); };
            } catch (e) {
              handleFailure();
            }
          });
        });
      }
      return runAttempt(0);
    }

    function sortByCreated(arr) {
      return (arr || []).slice().sort(function (a, b) {
        return (a.created_at || 0) - (b.created_at || 0);
      });
    }

    return {
      isIdbAvailable: function () { return openDb().then(function (db) { return !!db; }); },
      migrateFallback: function () {
        if (!fbReadAll().length) return Promise.resolve(false);
        return openDb().then(function (db) {
          if (!db) return false;
          return migrateFallbackToIdb(db).then(function () { return true; });
        });
      },
      getAuth: function (projectId) {
        return txRun('auth', 'readonly', function (store, setRes) {
          var req = store.get(projectId);
          req.onsuccess = function () { setRes(req.result || null); };
        }, function () {
          var k = lsGet(KEY_LS);
          return k ? { project_id: projectId, device_token: k, status: authStatus || 'active', updated_at: Date.now(), mirror_ls: true } : null;
        });
      },
      putAuth: function (rec) {
        return txRun('auth', 'readwrite', function (store) {
          store.put(rec);
        }, function () { return undefined; });
      },
      delAuth: function (projectId) {
        return txRun('auth', 'readwrite', function (store) {
          store.delete(projectId);
        }, function () { return undefined; });
      },
      listOutbox: function (projectId) {
        return txRun('outbox', 'readonly', function (store, setRes) {
          var idx = store.index('by_project');
          var req = idx.getAll(projectId);
          req.onsuccess = function () { setRes(sortByCreated(req.result || [])); };
        }, function () {
          return sortByCreated(fbReadAll().filter(function (x) { return x && x.project_id === projectId; }));
        });
      },
      getOutboxItem: function (cid) {
        return txRun('outbox', 'readonly', function (store, setRes) {
          var req = store.get(cid);
          req.onsuccess = function () { setRes(req.result || null); };
        }, function () {
          var all = fbReadAll();
          for (var i = 0; i < all.length; i++) if (all[i] && all[i].client_note_id === cid) return all[i];
          return null;
        });
      },
      putOutboxItem: function (item) {
        return txRun('outbox', 'readwrite', function (store) {
          store.put(item);
        }, function () {
          var all = fbReadAll().filter(function (x) { return x && x.client_note_id !== item.client_note_id; });
          all.push(item);
          fbWriteAll(all);
        });
      },
      delOutboxItem: function (cid) {
        return txRun('outbox', 'readwrite', function (store) {
          store.delete(cid);
        }, function () {
          var all = fbReadAll().filter(function (x) { return x && x.client_note_id !== cid; });
          fbWriteAll(all);
        });
      },
      updateOutboxItems: function (projectId, mutator) {
        return txRun('outbox', 'readwrite', function (store, setRes) {
          var idx = store.index('by_project');
          var req = idx.getAll(projectId);
          req.onsuccess = function () {
            var items = sortByCreated(req.result || []);
            var changed = [];
            for (var i = 0; i < items.length; i++) {
              var next = mutator(items[i]);
              if (next) {
                store.put(next);
                changed.push(next);
              }
            }
            setRes(changed);
          };
        }, function () {
          var all = fbReadAll();
          var changed = [];
          for (var i = 0; i < all.length; i++) {
            if (all[i] && all[i].project_id === projectId) {
              var next = mutator(all[i]);
              if (next) { all[i] = next; changed.push(next); }
            }
          }
          fbWriteAll(all);
          return changed;
        });
      }
    };
  })();

  function isDeviceToken(tok) {
    return typeof tok === 'string' && tok.indexOf('wnd_') === 0;
  }
  function isStandaloneMode() {
    try {
      if (typeof navigator !== 'undefined' && navigator.standalone === true) return true;
      if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    } catch (e) {}
    return false;
  }
  var authOpChain = Promise.resolve();
  var authTokenSeq = 0;

  function runAuthOp(fn) {
    var next = authOpChain.then(function () {
      return fn();
    }, function () {
      return fn();
    });
    authOpChain = next.then(function () {}, function () {});
    return next;
  }

  function _persistAuthToken(tok, status, shouldBroadcast, expectedSeq) {
    var st = status || 'active';
    var devTok = isDeviceToken(tok);
    return Store.isIdbAvailable().then(function (idbOk) {
      if (expectedSeq != null && expectedSeq !== authTokenSeq) return;
      var mirrored;
      if (devTok && idbOk) {
        // v1.8 P0: device_token (wnd_) хранится строго в IndexedDB.auth, не зеркалируется в localStorage
        mirrored = false;
        lsDel(KEY_LS);
      } else {
        mirrored = lsSet(KEY_LS, tok);
      }
      authToken = tok;
      authStatus = st;
      authMirroredToLs = mirrored;
      return Store.putAuth({
        project_id: PROJECT,
        device_token: tok,
        status: st,
        updated_at: Date.now(),
        mirror_ls: mirrored
      }).then(function () {
        if (shouldBroadcast && (expectedSeq == null || expectedSeq === authTokenSeq)) {
          broadcastSync({ auth: true });
        }
      });
    });
  }

  function saveAuthToken(token, status) {
    var tok = String(token || '').trim();
    if (!tok) return clearAuthToken();
    var st = status || 'active';
    var seq = ++authTokenSeq;
    authToken = tok;
    authStatus = st;
    lastAuthFailure = null;
    authMirroredToLs = !isDeviceToken(tok);
    return runAuthOp(function () {
      if (seq !== authTokenSeq) return;
      return _persistAuthToken(tok, st, true, seq);
    });
  }
  function setAuthStatus(status) {
    if (!authToken) return runAuthOp(function () {});
    var tok = authToken;
    var st = status || 'active';
    var seq = authTokenSeq;
    authStatus = st;
    return runAuthOp(function () {
      if (seq !== authTokenSeq || authToken !== tok) return;
      authStatus = st;
      return Store.putAuth({
        project_id: PROJECT,
        device_token: tok,
        status: st,
        updated_at: Date.now(),
        mirror_ls: authMirroredToLs
      });
    });
  }
  function clearAuthToken() {
    var seq = ++authTokenSeq;
    authToken = '';
    authStatus = '';
    authMirroredToLs = false;
    lsDel(KEY_LS);
    return runAuthOp(function () {
      if (seq !== authTokenSeq) return;
      lsDel(KEY_LS);
      return Store.delAuth(PROJECT).then(function () {
        if (seq === authTokenSeq) broadcastSync({ auth: true });
      });
    });
  }
  function getKey() {
    if (LS_OK) {
      var lk = lsGet(KEY_LS);
      if (lk) {
        if (lk !== authToken) {
          if (isDeviceToken(lk)) {
            saveAuthToken(lk, 'active');
          } else {
            var putSeq = ++authTokenSeq;
            authToken = lk;
            authStatus = 'active';
            lastAuthFailure = null;
            authMirroredToLs = true;
            runAuthOp(function () {
              if (putSeq !== authTokenSeq) return;
              return Store.putAuth({
                project_id: PROJECT,
                device_token: lk,
                status: 'active',
                updated_at: Date.now(),
                mirror_ls: true
              });
            });
          }
        }
        return lk;
      }
      if (authToken && authMirroredToLs) {
        var delSeq = ++authTokenSeq;
        authToken = '';
        authStatus = '';
        authMirroredToLs = false;
        runAuthOp(function () {
          if (delSeq !== authTokenSeq) return;
          return Store.delAuth(PROJECT);
        });
        return '';
      }
    }
    return authToken || '';
  }

  // --- ключ (#jnk=) и код сопряжения (#jnp=) из inline head bootstrap или hash: сохранить и немедленно стереть из URL
  function takeKey() {
    var staged = ssGet(BOOT_SS);
    if (staged) {
      saveAuthToken(staged, 'active');
      ssDel(BOOT_SS);
    }
    var h = location.hash || '';
    if (!h) {
      if (!staged && LS_OK) {
        var existing = lsGet(KEY_LS);
        if (existing) { authToken = existing; authMirroredToLs = !isDeviceToken(existing); }
      }
      return;
    }
    var parts = h.replace(/^#/, '').split('&'), keep = [], k = '', pc = '', seen = false;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) continue;
      if (p.indexOf('jnk=') === 0) {
        seen = true;
        try { k = decodeURIComponent(p.slice(4)); } catch (e) { k = p.slice(4); }
      } else if (p.indexOf('jnp=') === 0) {
        seen = true;
        try { pc = decodeURIComponent(p.slice(4)); } catch (e) { pc = p.slice(4); }
      } else {
        keep.push(p);
      }
    }
    if (!seen) {
      if (!staged && LS_OK) {
        var ex = lsGet(KEY_LS);
        if (ex) { authToken = ex; authMirroredToLs = !isDeviceToken(ex); }
      }
      return;
    }
    if (k) saveAuthToken(k, 'active');
    if (pc) setPendingPair(pc, genId());
    var rest = keep.join('&');
    try { history.replaceState(null, '', location.pathname + location.search + (rest ? '#' + rest : '')); } catch (e) {}
  }
  takeKey();
  window.addEventListener('hashchange', function () {
    var prevKey = getKey();
    takeKey();
    if (getPendingPair()) showPairCard();
    var newKey = getKey();
    if (newKey && newKey !== prevKey) {
      resumePausedAuth().then(function () {
        if (window.__jarvisNotes) window.__jarvisNotes.reload();
      });
    } else if (window.__jarvisNotes) {
      window.__jarvisNotes.reload();
    }
  });

  var CSS = '' +
    ':root{--jn-bg:var(--bg,#0d0d0f);--jn-surface:var(--surface,#141417);--jn-surface-2:var(--surface-2,#1a1a1f);--jn-border:var(--border,rgba(255,255,255,.08));--jn-border-strong:var(--border-strong,rgba(255,255,255,.16));--jn-ink:var(--ink,#f4f3ef);--jn-ink-2:var(--ink-2,#b8b6af);--jn-ink-3:var(--ink-3,#9c9a92);--jn-accent:var(--accent,#d4b895);--jn-accent-ink:#121214;--jn-accent-soft:var(--accent-soft,rgba(212,184,149,.12));--jn-accent-border:var(--accent-border,rgba(212,184,149,.35));--jn-danger:#e07a7a;--jn-danger-soft:rgba(224,122,122,.12);--jn-danger-border:rgba(224,122,122,.35);--jn-radius:var(--radius,12px);--jn-radius-sm:var(--radius-sm,8px)}' +
    '.jn-card-btn,.jn-page-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:44px;min-height:44px;box-sizing:border-box;padding:0 10px;background:var(--jn-surface-2);border:1px solid var(--jn-border);color:var(--jn-ink-2);border-radius:var(--jn-radius-sm);font:inherit;font-size:13px;cursor:pointer;-webkit-tap-highlight-color:transparent;font-variant-numeric:tabular-nums}' +
    '.jn-card-btn svg,.jn-page-btn svg,.jn-page-fab svg{width:16px;height:16px;flex:none}' +
    '.jn-card-btn.jn-has,.jn-page-btn.jn-has,.jn-page-fab.jn-has{background:var(--jn-accent-soft);border-color:var(--jn-accent-border);color:var(--jn-accent)}' +
    '.jn-card-btn:focus-visible,.jn-page-btn:focus-visible,.jn-page-fab:focus-visible,.jn-sheet button:focus-visible,.jn-sheet textarea:focus-visible,.jn-sheet input:focus-visible{outline:2px solid var(--jn-accent);outline-offset:2px}' +
    '.jn-page-fab{position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:40;display:inline-flex;align-items:center;gap:8px;min-height:44px;max-width:calc(100vw - 32px);padding:0 14px;box-sizing:border-box;background:var(--jn-surface-2);border:1px solid var(--jn-border-strong);color:var(--jn-ink);border-radius:22px;font:inherit;font-size:14px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.jn-pending-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:var(--jn-accent-soft);border:1px solid var(--jn-accent-border);color:var(--jn-accent);font-size:12px;line-height:1.3;font-variant-numeric:tabular-nums}' +
    '.jn-pending-badge.jn-badge-err{background:var(--jn-danger-soft);border-color:var(--jn-danger-border);color:var(--jn-danger)}' +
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
    '.jn-outbox-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding:8px 10px;border-radius:var(--jn-radius-sm);background:var(--jn-surface-2);border:1px solid var(--jn-border-strong);font-size:12px;line-height:1.35;color:var(--jn-ink-2)}' +
    '.jn-outbox-bar.jn-err{background:var(--jn-danger-soft);border-color:var(--jn-danger-border);color:var(--jn-danger)}' +
    '.jn-outbox-bar button{flex:none;background:none;border:0;color:var(--jn-accent);font:inherit;font-size:13px;text-decoration:underline;cursor:pointer;padding:6px 4px;min-height:36px}' +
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
    '.jn-item-pending{border-left:2px solid var(--jn-accent);padding-left:8px}' +
    '.jn-item-pending.jn-item-err{border-left-color:var(--jn-danger)}' +
    '.jn-item-t{white-space:pre-wrap;word-break:break-word}.jn-item-m{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--jn-ink-3)}' +
    '.jn-item-acts{display:inline-flex;align-items:center;gap:4px}' +
    '.jn-del{background:none;border:0;color:var(--jn-ink-2);font:inherit;font-size:13px;min-height:44px;padding:0 6px;cursor:pointer}' +
    '.jn-pair{position:fixed;left:16px;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:2147483002;max-width:420px;margin:0 auto;box-sizing:border-box;background:var(--jn-surface);color:var(--jn-ink);border:1px solid var(--jn-border-strong);border-radius:14px;padding:14px 16px;box-shadow:0 18px 48px rgba(0,0,0,.55);font-family:inherit}' +
    '.jn-pair-p{margin:8px 0 0;font-size:13px;line-height:1.4;color:var(--jn-ink-2)}' +
    '.jn-pair-actions{display:flex;flex-direction:column;gap:8px;margin-top:12px}' +
    '.jn-pair-actions .jn-cta{margin-top:0}' +
    '.jn-pair-sec{display:block;width:100%;box-sizing:border-box;min-height:44px;background:var(--jn-surface-2);color:var(--jn-ink);border:1px solid var(--jn-border-strong);border-radius:var(--jn-radius-sm);font:inherit;font-size:14px;cursor:pointer}' +
    '.jn-pair-url{display:block;width:100%;box-sizing:border-box;margin-top:8px;padding:8px 10px;background:var(--jn-bg);color:var(--jn-ink-2);border:1px solid var(--jn-border);border-radius:var(--jn-radius-sm);font:inherit;font-size:13px}' +
    '@media (min-width:768px){.jn-del,.jn-status button,.jn-link{min-height:36px}.jn-pair{left:auto;right:16px;margin:0;width:400px}}' +
    '@media (prefers-reduced-motion:reduce){.jn-sheet,.jn-back{transition:none!important}}';

  function createIconSvg() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z');
    svg.appendChild(path);
    return svg;
  }

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function isMobile() { return window.matchMedia('(max-width: 767px)').matches; }

  // --- сеть: каждый ответ классифицируется ровно один раз, здесь.
  var KEY_INVALID_ERRORS = { bad_key: true, revoked: true };
  var AUTH_ERRORS = { bad_key: true, revoked: true, key_required: true };
  function classify(status, j) {
    if (!j || typeof j !== 'object' || typeof j.ok !== 'boolean') return 'foreign';
    if (j.ok && status >= 200 && status < 300) return 'ok';
    if (status === 401 || status === 403) return AUTH_ERRORS[j.error] ? 'auth' : 'forbidden';
    if (status === 429) return 'rate';
    return status >= 500 ? 'server' : 'rejected';
  }
  function shouldClearKey(r) {
    return !!(r && r.kind === 'auth' && KEY_INVALID_ERRORS[r.error]);
  }
  function clearKeyIfInvalid(r, opts) {
    if (!shouldClearKey(r)) return false;
    opts = opts || {};
    lastAuthFailure = { error: r.error, status: r.status || 401, at: Date.now() };
    clearAuthToken();
    if (!opts.skipOutboxPause && OUTBOX.some(function (x) { return x.state === 'queued' || x.state === 'sending'; })) {
      Store.updateOutboxItems(PROJECT, function (it) {
        if (it.state === 'queued' || it.state === 'sending') {
          return Object.assign({}, it, {
            state: 'paused_auth',
            last_error: r.error || 'bad_key',
            last_error_text: failText(r, 'Запись сохранена в очереди.')
          });
        }
        return null;
      }).then(function () { return syncOutboxCache(); }).then(function () { refreshAll(); });
    }
    return true;
  }
  function recentAuthFailureResp() {
    if (lastAuthFailure && (Date.now() - lastAuthFailure.at) < 10000) {
      return { kind: 'auth', status: lastAuthFailure.status, json: null, error: lastAuthFailure.error };
    }
    return { kind: 'auth', status: 401, json: null, error: 'key_required' };
  }
  function isConfirmedNote(r, cid) {
    return !!(r && r.kind === 'ok' && r.json && r.json.note && (!cid || r.json.note.client_note_id === cid));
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
  function isExplicitOffline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }
  function api(method, path, body) {
    var h = { 'X-Notes-Key': getKey() };
    var bodyStr = null;
    if (body) { h['Content-Type'] = 'application/json'; bodyStr = JSON.stringify(body); }
    var url = API + '/api/subproject-notes' + path;
    return fetchOnce(method, url, h, bodyStr, TIMEOUT).then(function (r) {
      // В явном авиарежиме (navigator.onLine === false) не тратим второй XHR-цикл после падения fetch
      if (r.kind === 'network' && typeof XMLHttpRequest !== 'undefined' && !isExplicitOffline()) {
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
      // В явном авиарежиме не делаем лишний GET-recovery; при обрыве/таймауте — 1 ограниченный GET (5с, без XHR-дубля)
      if ((r.kind === 'network' || r.kind === 'timeout') && payload && payload.client_note_id && !isExplicitOffline()) {
        var getUrl = API + '/api/subproject-notes?project=' + encodeURIComponent(PROJECT);
        return fetchOnce('GET', getUrl, { 'X-Notes-Key': getKey() }, null, RECOVERY_TIMEOUT).then(function (g) {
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
  function postPair(pair) {
    var h = { 'Content-Type': 'application/json' };
    var bodyStr = JSON.stringify({
      project: PROJECT,
      code: pair.code,
      exchange_id: pair.exchange_id,
      device_label: defaultDeviceLabel()
    });
    var url = API + '/api/subproject-notes/pair';
    return fetchOnce('POST', url, h, bodyStr, TIMEOUT).then(function (r) {
      if (r.kind === 'network' && typeof XMLHttpRequest !== 'undefined') {
        return xhrOnce('POST', url, h, bodyStr, TIMEOUT).then(function (xr) {
          if (xr.kind !== 'network') return xr;
          return r;
        });
      }
      return r;
    });
  }
  function defaultDeviceLabel() {
    var ua = (navigator && navigator.userAgent) || '';
    var os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : 'Device';
    var br = /CriOS/.test(ua) ? 'Chrome' : /FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) && !/Chrome/.test(ua) ? 'Safari' : /Chrome/.test(ua) ? 'Chrome' : 'Browser';
    return (os + ' ' + br).slice(0, 80);
  }
  var AUTH_TEXT = {
    bad_key: 'Ключ не подошёл — проверьте и введите заново.',
    revoked: 'Ключ отозван — откройте свежую ссылку сопряжения или введите новый ключ.',
    key_required: 'Устройство отвязалось или не привязано — откройте свежую ссылку сопряжения или введите ключ.',
  };
  var FORBIDDEN_TEXT = {
    origin_not_allowed: 'Этот адрес страницы не разрешён на сервере пометок.',
    origin_forbidden: 'Этот адрес страницы не разрешён на сервере пометок.',
    wrong_project: 'Ключ относится к другому проекту — проверьте настройки страницы.',
    device_pending: 'Устройство ждёт подтверждения в Telegram.',
    legacy_origin_forbidden_for_pairing: 'Сопряжение запрещено на общем адресе — откройте выделенный домен проекта.',
  };
  var PAIR_ERR_TEXT = {
    bad_code: 'Код сопряжения не подошёл — запросите новую ссылку.',
    code_expired: 'Срок действия кода истёк (10 минут) — запросите новую ссылку.',
    code_used: 'Этот код уже использован — запросите новую ссылку.',
    bad_exchange_id: 'Некорректный идентификатор сопряжения.',
    legacy_origin_forbidden_for_pairing: 'Сопряжение запрещено на общем адресе — откройте выделенный домен проекта.',
  };
  var REJECT_TEXT = {
    text_too_long: 'Текст длиннее 1000 знаков.',
    empty_text: 'Пустая пометка.',
    bad_decision: 'Некорректный код решения.',
    bad_card_id: 'Некорректная карточка.',
    bad_client_note_id: 'Некорректный идентификатор пометки.',
  };
  function failText(r, what) {
    var code = r.status ? ' (ошибка ' + r.status + ')' : '';
    var sec = Math.round(TIMEOUT / 1000);
    var tail = what ? ' ' + what : '';
    switch (r.kind) {
      case 'auth': return AUTH_TEXT[r.error] || AUTH_TEXT.key_required;
      case 'forbidden': return (FORBIDDEN_TEXT[r.error] || ('Сервер запретил доступ' + code + '.')) + tail;
      case 'timeout': return 'Сервер пометок не ответил за ' + sec + ' секунд.' + tail;
      case 'network': return 'Нет связи с сервером пометок — проверьте интернет.' + tail;
      case 'foreign': return 'Вместо сервера пометок ответил чужой узел' + (r.status >= 300 ? code : '') + '.' + tail;
      case 'server': return 'Сбой на сервере пометок' + code + '.' + tail;
      case 'rate': return 'Слишком много пометок подряд, подождите минуту.' + tail;
      case 'rejected': return 'Сервер не принял пометку' + code + '.' + (REJECT_TEXT[r.error] ? ' ' + REJECT_TEXT[r.error] : '') + tail;
      default: return 'Не получилось' + code + '.' + tail;
    }
  }

  // --- синхронизация между вкладками (BroadcastChannel + storage fallback)
  function mergePendingWakeup(opts) {
    opts = opts || {};
    if (!pendingWakeupOpts) {
      pendingWakeupOpts = {
        ignoreBackoff: !!opts.ignoreBackoff,
        forceCid: opts.forceCid || '',
        reason: opts.reason || 'wakeup'
      };
    } else {
      if (opts.ignoreBackoff) pendingWakeupOpts.ignoreBackoff = true;
      if (opts.forceCid && !pendingWakeupOpts.forceCid) pendingWakeupOpts.forceCid = opts.forceCid;
    }
  }
  function broadcastSync(payload) {
    syncSeq += 1;
    var msg = Object.assign({ project: PROJECT, sender: TAB_ID, seq: syncSeq, ts: Date.now() }, payload || {});
    try {
      if (syncChannel) syncChannel.postMessage(msg);
    } catch (e) {}
    try {
      if (LS_OK) lsSet(SYNC_PING_LS, JSON.stringify(msg));
    } catch (e) {}
  }
  function onRemoteSync(msg) {
    if (!msg || msg.project !== PROJECT || (msg.sender && msg.sender === TAB_ID)) return;
    if (msg.sender && msg.seq) {
      if ((lastSyncSeqBySender[msg.sender] || 0) >= msg.seq) return;
      lastSyncSeqBySender[msg.sender] = msg.seq;
    }
    if (msg.wakeup) {
      var wOpts = {
        ignoreBackoff: !!msg.ignoreBackoff,
        forceCid: msg.forceCid || '',
        reason: 'remote_wakeup'
      };
      if (holdingFlushLock) {
        mergePendingWakeup(wOpts);
      } else if (wOpts.ignoreBackoff || wOpts.forceCid) {
        flushOutbox(wOpts);
      }
      return;
    }
    if (msg.auth) {
      hydrateFromStore().then(function () { refreshAll(); });
    }
    syncOutboxCache().then(function () {
      if (msg.sentCount > 0 && getKey()) loadNotes();
      else refreshAll();
      scheduleRetryTimer();
      if (msg.flushDone && remoteWakeupPending) {
        var rw = remoteWakeupPending;
        remoteWakeupPending = null;
        if (OUTBOX.some(function (x) { return x.state === 'queued' || x.state === 'sending'; })) {
          flushOutbox({
            ignoreBackoff: !!rw.ignoreBackoff,
            forceCid: rw.forceCid || '',
            reason: 'remote_wakeup'
          });
        }
      }
    });
  }
  function setupCrossTabSync() {
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        syncChannel = new BroadcastChannel('jn-sync:' + PROJECT);
        syncChannel.onmessage = function (ev) { onRemoteSync(ev && ev.data); };
      }
    } catch (e) {}
    window.addEventListener('storage', function (ev) {
      if (!ev) return;
      if (ev.key === SYNC_PING_LS && ev.newValue) {
        try { onRemoteSync(JSON.parse(ev.newValue)); } catch (e) {}
      } else if (ev.key === KEY_LS) {
        getKey();
        refreshAll();
      }
    });
  }

  // --- офлайн-очередь (IndexedDB `outbox` + Web Locks `jn-flush:<project>` + backoff)
  function backoffDelay(attempts) {
    var idx = Math.min(Math.max(0, (attempts || 1) - 1), BACKOFF_MS.length - 1);
    return BACKOFF_MS[idx];
  }
  function syncOutboxCache() {
    return Store.migrateFallback().then(function () {
      return Store.listOutbox(PROJECT);
    }).then(function (items) {
      OUTBOX = items || [];
      return OUTBOX;
    });
  }
  function outboxFor(cardId) {
    return OUTBOX.filter(function (x) { return x.card_id === cardId; });
  }
  function clearRetryTimer() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  }
  function scheduleRetryTimer() {
    clearRetryTimer();
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    var now = Date.now();
    var soonest = Infinity;
    for (var i = 0; i < OUTBOX.length; i++) {
      var it = OUTBOX[i];
      if (it.state === 'queued') {
        var t = Math.max(it.next_retry_at || now, flushBackoffUntil || 0);
        if (t < soonest) soonest = t;
      }
    }
    if (!isFinite(soonest)) return;
    var wait = Math.max(250, Math.min(soonest - now, 300000));
    retryTimer = setTimeout(function () {
      retryTimer = null;
      flushOutbox({ reason: 'timer' });
    }, wait);
  }
  function buildPayloadFromItem(item) {
    var payload = {
      project: PROJECT,
      card_id: item.card_id,
      card_title: item.card_title || item.card_id,
      text: item.text || '',
      page_url: item.page_url || (location.origin + location.pathname),
      client_note_id: item.client_note_id
    };
    if (item.kind === 'decision' && item.decision) {
      payload.decision = item.decision;
      if (item.decision_label) payload.decision_label = item.decision_label;
    }
    return payload;
  }
  function cleanupConfirmedLocal(item) {
    if (item.kind === 'note') {
      var dr = lsGet(DRAFT_LS(item.card_id));
      if (dr != null && dr.trim() === (item.text || '').trim()) lsDel(DRAFT_LS(item.card_id));
      if (els.sheet && current && current.cardId === item.card_id && !els.sending && els.ta && els.ta.value.trim() === (item.text || '').trim()) {
        els.ta.value = '';
        updateComposer();
      }
    }
  }
  function upsertCacheItem(item) {
    var replaced = false;
    for (var i = 0; i < OUTBOX.length; i++) {
      if (OUTBOX[i].client_note_id === item.client_note_id) {
        OUTBOX[i] = item;
        replaced = true;
        break;
      }
    }
    if (!replaced) OUTBOX.push(item);
    OUTBOX.sort(function (a, b) { return (a.created_at || 0) - (b.created_at || 0); });
  }
  function removeCacheItem(cid) {
    OUTBOX = OUTBOX.filter(function (x) { return x.client_note_id !== cid; });
  }
  function runFlushCore(opts) {
    opts = opts || {};
    var forceCid = opts.forceCid || '';
    var ignoreBackoff = !!opts.ignoreBackoff;
    var results = {};
    var sentCount = 0;
    var batchStopResponse = null;

    if (ignoreBackoff || forceCid) flushBackoffUntil = 0;

    return Store.listOutbox(PROJECT).then(function (rawItems) {
      var hasStaleSending = rawItems.some(function (it) { return it.state === 'sending'; });
      if (!hasStaleSending) return rawItems;
      // Внутри эксклюзивного замка любые подвисшие 'sending' записи — результат закрытой вкладки;
      // возвращаем их в 'queued' для идемпотентной проверки/доставки.
      var nowFix = Date.now();
      return Store.updateOutboxItems(PROJECT, function (it) {
        if (it.state === 'sending') {
          return Object.assign({}, it, { state: 'queued', next_retry_at: Math.min(it.next_retry_at || nowFix, nowFix) });
        }
        return null;
      }).then(function () { return Store.listOutbox(PROJECT); });
    }).then(function (items) {
      OUTBOX = items;
      if (!items.length) {
        refreshAll();
        scheduleRetryTimer();
        return { skipped: false, results: results, sentCount: 0, batchStopResponse: null };
      }

      if (!getKey()) {
        var noKeyResp = recentAuthFailureResp();
        return Store.updateOutboxItems(PROJECT, function (it) {
          if (it.state === 'queued' || it.state === 'sending') {
            return Object.assign({}, it, {
              state: 'paused_auth',
              last_error: noKeyResp.error,
              last_error_text: failText(noKeyResp, 'Запись сохранена в очереди.')
            });
          }
          return null;
        }).then(function () {
          return syncOutboxCache();
        }).then(function () {
          if (forceCid) results[forceCid] = noKeyResp;
          refreshAll();
          scheduleRetryTimer();
          return { skipped: false, results: results, sentCount: 0, batchStopResponse: noKeyResp };
        });
      }

      var idx = 0;
      var stopBatch = false;

      function processNext() {
        if (stopBatch || idx >= items.length) {
          return syncOutboxCache().then(function () {
            refreshAll();
            scheduleRetryTimer();
            broadcastSync({ flushDone: true, sentCount: sentCount, pendingCount: OUTBOX.length });
            return { skipped: false, results: results, sentCount: sentCount, batchStopResponse: batchStopResponse };
          });
        }
        var item = items[idx++];
        var isForced = !!(forceCid && item.client_note_id === forceCid);
        if (!isForced) {
          if (item.state !== 'queued') return processNext();
          var now0 = Date.now();
          var retryAt = Math.max(item.next_retry_at || 0, flushBackoffUntil || 0);
          if (!ignoreBackoff && retryAt > now0) return processNext();
          if (item.created_at && (now0 - item.created_at) >= MAX_RETRY_AGE_MS) {
            var expired = Object.assign({}, item, {
              state: 'failed',
              last_error: item.last_error || 'expired',
              last_error_text: 'Не удалось отправить за 7 дней — можно повторить вручную или скопировать.'
            });
            upsertCacheItem(expired);
            return Store.putOutboxItem(expired).then(processNext);
          }
        }

        var sendingItem = Object.assign({}, item, { state: 'sending' });
        upsertCacheItem(sendingItem);
        return Store.putOutboxItem(sendingItem).then(function () {
          return postNoteIdempotent(buildPayloadFromItem(sendingItem));
        }).then(function (r) {
          results[item.client_note_id] = r;
          var now = Date.now();

          if (isConfirmedNote(r, item.client_note_id)) {
            sentCount += 1;
            lastAuthFailure = null;
            if (!NOTES.some(function (n) { return n.id === r.json.note.id; })) NOTES.push(r.json.note);
            if (authStatus !== 'active') setAuthStatus('active');
            removeCacheItem(item.client_note_id);
            return Store.delOutboxItem(item.client_note_id).then(function () {
              cleanupConfirmedLocal(item);
              return processNext();
            });
          }

          if (r.kind === 'auth') {
            stopBatch = true;
            batchStopResponse = r;
            clearKeyIfInvalid(r, { skipOutboxPause: true });
            return Store.updateOutboxItems(PROJECT, function (it) {
              if (it.client_note_id === item.client_note_id || it.state === 'queued' || it.state === 'sending') {
                return Object.assign({}, it, {
                  state: 'paused_auth',
                  last_error: r.error || 'bad_key',
                  last_error_text: failText(r, 'Запись сохранена в очереди.')
                });
              }
              return null;
            }).then(processNext);
          }

          if (r.kind === 'forbidden' && r.error === 'device_pending') {
            stopBatch = true;
            batchStopResponse = r;
            setAuthStatus('pending');
            return Store.updateOutboxItems(PROJECT, function (it) {
              if (it.client_note_id === item.client_note_id || it.state === 'queued' || it.state === 'sending') {
                return Object.assign({}, it, {
                  state: 'paused_auth',
                  last_error: 'device_pending',
                  last_error_text: FORBIDDEN_TEXT.device_pending
                });
              }
              return null;
            }).then(processNext);
          }

          if (r.kind === 'forbidden') {
            stopBatch = true;
            batchStopResponse = r;
            return Store.updateOutboxItems(PROJECT, function (it) {
              if (it.client_note_id === item.client_note_id || it.state === 'queued' || it.state === 'sending') {
                return Object.assign({}, it, {
                  state: 'paused_config',
                  last_error: r.error || 'forbidden',
                  last_error_text: failText(r, 'Запись сохранена в очереди.')
                });
              }
              return null;
            }).then(processNext);
          }

          if (r.kind === 'rejected') {
            var rejItem = Object.assign({}, item, {
              state: 'rejected',
              last_error: r.error || 'rejected',
              last_error_text: failText(r, '')
            });
            upsertCacheItem(rejItem);
            return Store.putOutboxItem(rejItem).then(processNext);
          }

          // rate | server | foreign | network | timeout -> backoff до 7 дней, затем failed; останов батча без шторма
          var nextAttempts = (item.attempts || 0) + 1;
          var isExpired = !!(item.created_at && (now - item.created_at) >= MAX_RETRY_AGE_MS);
          var nextItem;
          if (isExpired) {
            nextItem = Object.assign({}, item, {
              state: 'failed',
              attempts: nextAttempts,
              last_error: r.error || r.kind,
              last_error_text: 'Не удалось отправить за 7 дней — можно повторить вручную или скопировать.'
            });
          } else {
            var delay = backoffDelay(nextAttempts);
            var nextRetry = now + delay;
            nextItem = Object.assign({}, item, {
              state: 'queued',
              attempts: nextAttempts,
              next_retry_at: nextRetry,
              last_error: r.error || r.kind,
              last_error_text: failText(r, 'Отправится автоматически.')
            });
            if (r.kind === 'network' || r.kind === 'timeout' || r.kind === 'rate' || r.kind === 'server' || r.kind === 'foreign') {
              flushBackoffUntil = Math.max(flushBackoffUntil, nextRetry);
              stopBatch = true;
              batchStopResponse = r;
            }
          }
          upsertCacheItem(nextItem);
          return Store.putOutboxItem(nextItem).then(processNext);
        });
      }

      return processNext();
    });
  }

  function onLockUnavailable(opts) {
    if (!(opts && (opts.ignoreBackoff || opts.forceCid))) return;
    if (holdingFlushLock) {
      mergePendingWakeup(opts);
      return;
    }
    if (opts.reason !== 'remote_wakeup') {
      remoteWakeupPending = {
        ignoreBackoff: !!opts.ignoreBackoff,
        forceCid: opts.forceCid || ''
      };
      broadcastSync({
        wakeup: true,
        ignoreBackoff: !!opts.ignoreBackoff,
        forceCid: opts.forceCid || '',
        reason: opts.reason || 'wakeup'
      });
    }
  }

  function runFlushUnderLock(initialOpts) {
    holdingFlushLock = true;
    remoteWakeupPending = null;
    var curOpts = initialOpts || {};
    var combinedResults = {};
    var totalSent = 0;
    var lastBatchStop = null;
    var passes = 0;
    var MAX_WAKEUP_PASSES = 6;

    function loop() {
      passes += 1;
      return runFlushCore(curOpts).then(function (res) {
        if (res && res.results) {
          Object.keys(res.results).forEach(function (k) { combinedResults[k] = res.results[k]; });
        }
        totalSent += (res && res.sentCount) || 0;
        lastBatchStop = (res && res.batchStopResponse) || null;
        if (pendingWakeupOpts && passes < MAX_WAKEUP_PASSES) {
          curOpts = pendingWakeupOpts;
          pendingWakeupOpts = null;
          return loop();
        }
        pendingWakeupOpts = null;
        holdingFlushLock = false;
        return { skipped: false, results: combinedResults, sentCount: totalSent, batchStopResponse: lastBatchStop };
      }, function (err) {
        pendingWakeupOpts = null;
        holdingFlushLock = false;
        throw err;
      });
    }
    return loop();
  }

  function flushOutbox(opts) {
    opts = opts || {};
    var waitForLock = !!opts.waitForLock;
    var lockName = 'jn-flush:' + PROJECT;

    function runWithFallbackLock() {
      if (localFlushPromise) {
        if (!waitForLock) {
          onLockUnavailable(opts);
          return localFlushPromise;
        }
        return localFlushPromise.then(function () { return runWithFallbackLock(); });
      }
      var p = runFlushUnderLock(opts).then(function (res) {
        localFlushPromise = null;
        return res;
      }, function (err) {
        localFlushPromise = null;
        throw err;
      });
      localFlushPromise = p;
      return p;
    }

    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      var lockEntered = false;
      var lockOpt = waitForLock ? {} : { ifAvailable: true };
      var lockReq;
      try {
        lockReq = navigator.locks.request(lockName, lockOpt, function (lock) {
          lockEntered = true;
          if (!lock) {
            onLockUnavailable(opts);
            return { skipped: true, reason: 'locked', results: {}, sentCount: 0 };
          }
          return runFlushUnderLock(opts);
        });
      } catch (e) {
        return runWithFallbackLock();
      }
      return lockReq.catch(function (err) {
        if (lockEntered) throw err;
        return runWithFallbackLock();
      });
    }
    return runWithFallbackLock();
  }

  function resumePausedAuth() {
    if (!getKey()) return Promise.resolve();
    if (resumingPausedAuth) return resumingPausedAuth;
    var now = Date.now();
    var p = Store.updateOutboxItems(PROJECT, function (it) {
      if (it.state === 'paused_auth') {
        return Object.assign({}, it, {
          state: 'queued',
          next_retry_at: now,
          last_error: '',
          last_error_text: ''
        });
      }
      return null;
    }).then(function (changed) {
      return syncOutboxCache().then(function () {
        refreshAll();
        if (changed && changed.length) {
          return flushOutbox({ ignoreBackoff: true, waitForLock: true, reason: 'resume_auth' });
        }
      });
    }).then(function (res) {
      resumingPausedAuth = null;
      return res;
    }, function (err) {
      resumingPausedAuth = null;
      throw err;
    });
    resumingPausedAuth = p;
    return p;
  }

  function loadNotes() {
    if (!getKey()) { NOTES = []; refreshAll(); return Promise.resolve({ kind: 'auth', status: 401, json: null, error: 'key_required' }); }
    if (loadingNotes) return loadingNotes;
    loadingNotes = api('GET', '?project=' + encodeURIComponent(PROJECT)).then(function (r) {
      loadingNotes = null;
      if (r.kind === 'ok' && r.json && Array.isArray(r.json.notes)) {
        NOTES = r.json.notes;
        if (authStatus !== 'active') setAuthStatus('active');
        refreshAll();
        if (OUTBOX.some(function (x) { return x.state === 'paused_auth'; })) {
          resumePausedAuth();
        }
      } else if (r.kind === 'forbidden' && r.error === 'device_pending') {
        setAuthStatus('pending');
      }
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
  function outboxHasProblem() {
    return OUTBOX.some(function (x) {
      return x.state === 'paused_auth' || x.state === 'paused_config' || x.state === 'rejected' || x.state === 'failed';
    });
  }
  function setBtn(btn, n) {
    var lab = btn.getAttribute('data-jn-label') || '';
    var isPage = btn.getAttribute('data-jn-card') === '__page__';
    var pend = isPage ? OUTBOX.length : outboxFor(btn.getAttribute('data-jn-card')).length;
    btn.classList.toggle('jn-has', n > 0 || pend > 0);
    btn.textContent = '';
    btn.appendChild(createIconSvg());
    if (lab) btn.appendChild(el('span', '', lab));
    if (n > 0) btn.appendChild(el('span', 'jn-n', String(n)));
    if (isPage && pend > 0) {
      var badge = el('span', 'jn-pending-badge' + (outboxHasProblem() ? ' jn-badge-err' : ''), 'Ждут отправки: ' + pend);
      badge.setAttribute('data-jn-pending-badge', 'true');
      btn.appendChild(badge);
    }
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
    setBtn(btn, notesFor(id).length);
  }
  function mountPage() {
    var slot = document.querySelector('[data-note-page-slot]');
    var btn;
    if (slot) { btn = el('button', 'jn-page-btn'); btn.setAttribute('data-jn-label', 'Пометка'); }
    else { btn = el('button', 'jn-page-fab'); btn.setAttribute('data-jn-label', 'Пометка'); }
    btn.type = 'button'; btn.setAttribute('data-jn-card', '__page__'); btn.setAttribute('aria-label', 'Пометка по странице');
    btn.addEventListener('click', function () { openSheet('__page__', PAGE_TITLE, btn); });
    (slot || document.body).appendChild(btn);
    setBtn(btn, notesFor('__page__').length);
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
        detail: { project: PROJECT, notes: NOTES.slice(), outbox: OUTBOX.slice(), pendingCount: OUTBOX.length }
      }));
    } catch (e) {}
  }
  function refreshAll() {
    document.querySelectorAll('[data-jn-card]').forEach(function (b) { setBtn(b, notesFor(b.getAttribute('data-jn-card')).length); });
    activeCards().forEach(function (c) { updateStrip(c, c.getAttribute('data-note-card')); });
    if (current) {
      renderOutboxBar();
      renderList();
    }
    emitChange();
  }

  // --- шторка / поповер
  function setState(s) { if (els.sheet) els.sheet.setAttribute('data-ux-state', s); }
  function status(msg, err, actionLabel, action) {
    if (!els.status) return;
    var st = els.status; st.textContent = ''; st.className = 'jn-status' + (err ? ' jn-err' : '');
    st.setAttribute('role', err ? 'alert' : 'status');
    if (msg) st.appendChild(document.createTextNode(msg));
    if (actionLabel) { var b = el('button', '', actionLabel); b.type = 'button'; b.addEventListener('click', action); st.appendChild(document.createTextNode(' ')); st.appendChild(b); }
  }
  function fmtTime(s) { var m = /^(\d\d)\.(\d\d) (\d\d:\d\d)/.exec(s || ''); return m ? m[1] + '.' + m[2] + ' · ' + m[3] : (s || ''); }
  function outboxStateLabel(it) {
    if (it.state === 'sending') return 'Отправляется…';
    if (it.state === 'queued') return 'Ждёт отправки';
    if (it.state === 'paused_auth') return it.last_error === 'device_pending' ? 'Ждёт подтверждения в Telegram' : 'Нужна перепривязка';
    if (it.state === 'paused_config') return 'Ошибка настройки';
    if (it.state === 'rejected') return 'Не принято сервером';
    if (it.state === 'failed') return 'Не отправлено (7 дн.)';
    return 'В очереди';
  }
  function renderOutboxBar() {
    var bar = els.outboxBar;
    if (!bar) return;
    bar.textContent = '';
    if (!OUTBOX.length) { bar.hidden = true; return; }
    bar.hidden = false;
    var hasPendingDev = OUTBOX.some(function (x) { return x.state === 'paused_auth' && x.last_error === 'device_pending'; });
    var hasPausedAuth = OUTBOX.some(function (x) { return x.state === 'paused_auth' && x.last_error !== 'device_pending'; });
    var hasPausedCfg = OUTBOX.some(function (x) { return x.state === 'paused_config'; });
    var hasQueued = OUTBOX.some(function (x) { return x.state === 'queued' || x.state === 'sending'; });
    var isErr = hasPausedAuth || hasPausedCfg || OUTBOX.some(function (x) { return x.state === 'rejected' || x.state === 'failed'; });
    bar.className = 'jn-outbox-bar' + (isErr ? ' jn-err' : '');
    var msg;
    if (hasPendingDev) msg = 'Ждёт подтверждения в Telegram · Ждут отправки: ' + OUTBOX.length;
    else if (hasPausedAuth) msg = 'Устройство отвязалось · Ждут отправки: ' + OUTBOX.length;
    else if (hasPausedCfg) msg = 'Ошибка настройки · Ждут отправки: ' + OUTBOX.length;
    else if (hasQueued) msg = 'Ждут отправки: ' + OUTBOX.length;
    else msg = 'Не отправлено: ' + OUTBOX.length;
    var left = el('span', '', msg);
    if (!isStandaloneMode()) {
      var hint = el('span', '', ' · Дождитесь отправки, прежде чем добавлять на экран Домой.');
      hint.setAttribute('data-jn-home-hint', 'true');
      left.appendChild(hint);
    }
    bar.appendChild(left);
    if (hasPendingDev) {
      var chk = el('button', '', 'Проверить'); chk.type = 'button';
      chk.addEventListener('click', function () { loadNotes(); });
      bar.appendChild(chk);
    } else if (hasQueued || hasPausedCfg) {
      var fl = el('button', '', 'Отправить сейчас'); fl.type = 'button';
      fl.addEventListener('click', function () {
        Store.updateOutboxItems(PROJECT, function (it) {
          if (it.state === 'paused_config') return Object.assign({}, it, { state: 'queued', next_retry_at: Date.now() });
          return null;
        }).then(function () { flushOutbox({ ignoreBackoff: true, waitForLock: true }); });
      });
      bar.appendChild(fl);
    }
  }
  function retrySingleOutboxItem(item) {
    var updated = Object.assign({}, item, {
      state: 'queued',
      next_retry_at: Date.now(),
      created_at: item.state === 'failed' ? Date.now() : item.created_at
    });
    Store.putOutboxItem(updated).then(function () {
      return syncOutboxCache();
    }).then(function () {
      refreshAll();
      return flushOutbox({ forceCid: item.client_note_id, ignoreBackoff: true, waitForLock: true });
    });
  }
  function removeOutboxItem(item) {
    Store.delOutboxItem(item.client_note_id).then(function () {
      return syncOutboxCache();
    }).then(function () {
      refreshAll();
      scheduleRetryTimer();
      broadcastSync({});
    });
  }
  function renderList() {
    var box = els.list; if (!box || !current) return;
    box.textContent = '';
    var pending = outboxFor(current.cardId).slice().reverse();
    var ns = notesFor(current.cardId).slice().reverse();
    if (!ns.length && !pending.length) {
      box.className = '';
      box.appendChild(el('p', 'jn-empty', current.cardId === '__page__' ? EMPTY_PAGE_TEXT : current.emptyCardText));
      return;
    }
    box.className = 'jn-list';
    pending.forEach(function (it) {
      var isErr = it.state === 'paused_auth' || it.state === 'paused_config' || it.state === 'rejected' || it.state === 'failed';
      var row = el('div', 'jn-item jn-item-pending' + (isErr ? ' jn-item-err' : ''));
      row.setAttribute('data-jn-outbox-state', it.state);
      var txt = it.text || it.decision_label || it.decision || '';
      var t = el('div', 'jn-item-t', txt); t.setAttribute('data-ux-user-content', 'true');
      var m = el('div', 'jn-item-m');
      m.appendChild(el('span', '', outboxStateLabel(it)));
      var acts = el('div', 'jn-item-acts');
      if (it.state === 'queued' || it.state === 'failed' || it.state === 'paused_config') {
        var rb = el('button', 'jn-del', 'Повторить'); rb.type = 'button';
        rb.addEventListener('click', function () { retrySingleOutboxItem(it); });
        acts.appendChild(rb);
      }
      if (isErr && txt) {
        var cb = el('button', 'jn-del', 'Скопировать'); cb.type = 'button';
        cb.addEventListener('click', function () {
          copyTextSafe(txt).then(function (ok) { if (ok) status('Текст скопирован.', false); });
        });
        acts.appendChild(cb);
      }
      var db = el('button', 'jn-del', 'Убрать'); db.type = 'button';
      db.addEventListener('click', function () { removeOutboxItem(it); });
      acts.appendChild(db);
      m.appendChild(acts);
      row.appendChild(t); row.appendChild(m); box.appendChild(row);
    });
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
      row.removeAttribute('aria-busy');
      if (clearKeyIfInvalid(r)) {
        if (els.sheet) { setState('error'); keyBlock(true, failText(r)); status(failText(r), true); }
        return;
      }
      status(failText(r, 'Пометка не удалена.'), true);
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
    if (!els.ta || !els.cta) return;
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
    els.keybox.appendChild(el('p', '', msg || 'Устройство отвязалось или не привязано — откройте свежую ссылку сопряжения или введите ключ доступа.'));
    var inp = el('input'); inp.type = 'password'; inp.placeholder = 'Вставьте ключ'; inp.autocomplete = 'off'; inp.setAttribute('aria-label', 'Ключ доступа');
    var b = el('button', 'jn-cta', 'Сохранить ключ'); b.type = 'button';
    b.setAttribute('data-ux-primary', 'true');
    function submitKey() {
      var v = inp.value.trim(); if (!v) return;
      saveAuthToken(v, 'active').then(function () {
        if (!els.sheet) return;
        keyBlock(false); status('');
        if (els.ta && !els.ta.value.trim()) focusEl(els.ta);
        return loadNotes().then(function (r) {
          if (clearKeyIfInvalid(r)) {
            if (els.sheet) {
              setState('error');
              keyBlock(true, failText(r));
              status(failText(r), true);
            }
            return;
          }
          if (r && r.kind === 'forbidden') {
            if (els.sheet) {
              setState('error');
              status(failText(r, 'Проверьте настройки проекта.'), true);
            }
            return;
          }
          return resumePausedAuth().then(function () {
            if (els.ta && els.ta.value.trim()) send();
          });
        });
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
    var outboxBar = el('div', 'jn-outbox-bar'); outboxBar.hidden = true; outboxBar.setAttribute('data-jn-outbox-bar', 'true');
    var keybox = el('div'); keybox.hidden = true;
    var st = el('div', 'jn-status');
    var cta = el('button', 'jn-cta', 'Отправить в Жарвис'); cta.type = 'button';
    cta.setAttribute('data-ux-primary', 'true'); cta.setAttribute('data-ux-action', 'mutating');
    var list = el('div');
    s.appendChild(head); s.appendChild(ta); s.appendChild(count); s.appendChild(outboxBar); s.appendChild(st); s.appendChild(keybox); s.appendChild(cta); s.appendChild(list);
    document.body.appendChild(back); document.body.appendChild(s);
    els = { sheet: s, back: back, ta: ta, cta: cta, count: count, outboxBar: outboxBar, status: st, keybox: keybox, list: list, sending: false };
    ta.addEventListener('input', function () { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 150); updateComposer(); });
    ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); if (!cta.disabled) send(); } });
    cta.addEventListener('click', send);
    window.addEventListener('keydown', onKey, true);
    if (window.visualViewport) { window.visualViewport.addEventListener('resize', place); window.visualViewport.addEventListener('scroll', place); }
    renderOutboxBar(); renderList(); updateComposer();
    if (!getKey()) keyBlock(true);
    else { place(); focusEl(ta); }
    if (getKey() && !NOTES.length) loadNotes().then(function (r) {
      if (clearKeyIfInvalid(r)) {
        if (els.sheet) { setState('error'); keyBlock(true, failText(r)); status(failText(r), true); }
        return;
      }
      if (r.kind !== 'ok' && r.kind !== 'auth' && els.status) {
        status(failText(r, 'Прошлые пометки не загрузились.'), r.kind === 'forbidden', 'Обновить', function () { status(''); loadNotes(); });
      }
    });
  }

  function resolveResponseAfterFlush(res, cid) {
    if (res && res.results && res.results[cid]) return Promise.resolve(res.results[cid]);
    if (res && res.batchStopResponse) return Promise.resolve(res.batchStopResponse);
    // Возможно, другая вкладка доставила запись пока мы ждали замок: проверим IDB и NOTES
    return Store.getOutboxItem(cid).then(function (stillThere) {
      if (!stillThere) {
        for (var i = 0; i < NOTES.length; i++) {
          if (NOTES[i].client_note_id === cid) {
            return { kind: 'ok', status: 200, json: { ok: true, note: NOTES[i] }, error: '' };
          }
        }
        return loadNotes().then(function () {
          for (var j = 0; j < NOTES.length; j++) {
            if (NOTES[j].client_note_id === cid) {
              return { kind: 'ok', status: 200, json: { ok: true, note: NOTES[j] }, error: '' };
            }
          }
          return { kind: 'network', status: 0, json: null, error: '' };
        });
      }
      return { kind: 'network', status: 0, json: null, error: stillThere.last_error || '' };
    });
  }

  function applySheetSendOutcome(sheet, cid, r) {
    var ok = isConfirmedNote(r, cid);
    if (!els.sheet || els.sheet !== sheet) return;
    els.sending = false;
    els.cta.removeAttribute('aria-busy');
    els.cta.textContent = 'Отправить в Жарвис';
    refreshAll();
    updateComposer();
    if (ok) {
      setState('sent');
      status('Ушло в Жарвис', false);
      var sh = els.sheet;
      setTimeout(function () { if (els.sheet === sh && sh.getAttribute('data-ux-state') === 'sent') { status(''); } }, 2500);
      return;
    }
    setState('error');
    if (r.kind === 'auth') {
      keyBlock(true, failText(r));
      status(failText(r), true);
      return;
    }
    status(failText(r, 'Текст сохранён в очередь.'), true, 'Повторить', function () { retryOutboxByCid(cid); });
  }

  function retryOutboxByCid(cid) {
    if (!els.sheet || els.sending) return;
    var sheet = els.sheet;
    if (!getKey()) {
      var authErr = recentAuthFailureResp();
      setState('error');
      keyBlock(true, failText(authErr));
      status(failText(authErr), true);
      return;
    }
    Store.getOutboxItem(cid).then(function (item) {
      if (!els.sheet || els.sheet !== sheet) return;
      if (!item) {
        updateComposer();
        setState('sent');
        status('Ушло в Жарвис', false);
        return;
      }
      els.sending = true;
      els.cta.disabled = true;
      els.cta.setAttribute('aria-busy', 'true');
      els.cta.textContent = 'Отправляю…';
      setState('sending');
      status('');
      var updated = Object.assign({}, item, {
        state: 'queued',
        next_retry_at: Date.now(),
        created_at: item.state === 'failed' ? Date.now() : item.created_at
      });
      upsertCacheItem(updated);
      return Store.putOutboxItem(updated).then(function () {
        return flushOutbox({ forceCid: cid, ignoreBackoff: true, waitForLock: true });
      }).then(function (res) {
        return resolveResponseAfterFlush(res, cid);
      }).then(function (r) {
        applySheetSendOutcome(sheet, cid, r);
      });
    });
  }

  function send() {
    if (!els.ta || els.sending) return;
    var text = els.ta.value.trim(); if (!text || text.length > MAXLEN) return;
    var cardId = current.cardId;
    var cardTitle = current.title;
    if (!getKey()) {
      var authErr = recentAuthFailureResp();
      setState('error');
      keyBlock(true, failText(authErr));
      status(failText(authErr), true);
      return;
    }
    var pre = resumingPausedAuth ? resumingPausedAuth.catch(function () {}) : Promise.resolve();
    els.sending = true; els.cta.disabled = true; els.cta.setAttribute('aria-busy', 'true'); els.cta.textContent = 'Отправляю…';
    setState('sending'); status('');
    saveDraft();
    var sheet = els.sheet;
    var now = Date.now();

    pre.then(function () {
      if (!els.sheet || els.sheet !== sheet || !els.ta || !els.ta.value.trim()) {
        if (els.sheet && els.sheet === sheet) {
          els.sending = false; els.cta.removeAttribute('aria-busy'); els.cta.textContent = 'Отправить в Жарвис';
          updateComposer();
        }
        return null;
      }
      // v1.8 P0: каждая новая пометка получает свой immutable client_note_id в IndexedDB.outbox
      // (без переиспользования CID_LS(cardId), чтобы 2-я офлайн-пометка никогда не перезаписывала 1-ю).
      var cid = uuid();
      var finalText = els.ta.value.trim();
      var item = {
        client_note_id: cid,
        project_id: PROJECT,
        card_id: cardId,
        card_title: cardTitle,
        kind: 'note',
        decision: '',
        decision_label: '',
        text: finalText,
        page_url: location.origin + location.pathname,
        state: 'queued',
        attempts: 0,
        created_at: now,
        next_retry_at: now,
        last_error: '',
        last_error_text: ''
      };
      upsertCacheItem(item);
      return Store.putOutboxItem(item).then(function () {
        // Сразу после атомарного коммита в outbox очищаем черновик и поле ввода —
        // запись уже видна в списке очереди и готова к отправке без дублирования в textarea.
        lsDel(DRAFT_LS(cardId));
        if (els.sheet && els.sheet === sheet && els.ta) {
          els.ta.value = '';
          refreshAll();
        }
        return flushOutbox({ forceCid: cid, ignoreBackoff: true, waitForLock: true });
      }).then(function (res) {
        return resolveResponseAfterFlush(res, cid);
      }).then(function (r) {
        return { cid: cid, r: r };
      });
    }).then(function (out) {
      if (!out) return;
      applySheetSendOutcome(sheet, out.cid, out.r);
    });
  }

  function findMatchingPendingDecision(cardId, decision, text) {
    for (var i = 0; i < OUTBOX.length; i++) {
      var x = OUTBOX[i];
      if (x && x.kind === 'decision' && x.card_id === cardId && x.decision === decision && (x.text || '') === text
          && (x.state === 'queued' || x.state === 'sending' || x.state === 'paused_auth' || x.state === 'paused_config')) {
        return x;
      }
    }
    return null;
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
      return Promise.resolve({ kind: 'auth', status: 401, json: null, error: 'key_required', message: AUTH_TEXT.key_required });
    }
    var cardTitle = String(opts.cardTitle || opts.card_title || '').trim();
    if (!cardTitle) {
      var cardEl = document.querySelector('[data-note-card="' + cardId.replace(/"/g, '\\"') + '"]');
      cardTitle = (cardEl && cardEl.getAttribute('data-note-title')) || cardId;
    }
    var explicitCid = String(opts.clientNoteId || opts.client_note_id || '').trim();
    var existing = explicitCid ? null : findMatchingPendingDecision(cardId, decision, text);
    var cid = explicitCid || (existing ? existing.client_note_id : uuid());
    var now = Date.now();

    return Store.getOutboxItem(cid).then(function (prev) {
      var item = {
        client_note_id: cid,
        project_id: PROJECT,
        card_id: cardId,
        card_title: cardTitle,
        kind: 'decision',
        decision: decision,
        decision_label: decisionLabel,
        text: text,
        page_url: location.origin + location.pathname,
        state: 'queued',
        attempts: prev ? (prev.attempts || 0) : 0,
        created_at: prev ? (prev.created_at || now) : now,
        next_retry_at: now,
        last_error: '',
        last_error_text: ''
      };
      upsertCacheItem(item);
      return Store.putOutboxItem(item);
    }).then(function () {
      return flushOutbox({ forceCid: cid, ignoreBackoff: true, waitForLock: true });
    }).then(function (res) {
      return resolveResponseAfterFlush(res, cid);
    }).then(function (r) {
      if (isConfirmedNote(r, cid)) {
        refreshAll();
        return { kind: 'ok', status: r.status, json: r.json, note: r.json.note, error: '', message: '', queued: false };
      }
      if (r.kind === 'auth' && KEY_INVALID_ERRORS[r.error]) {
        NOTES = [];
        refreshAll();
      }
      return {
        kind: r.kind,
        status: r.status,
        json: r.json,
        note: null,
        error: r.error,
        message: failText(r, 'Комментарий сохранён в очередь.'),
        queued: OUTBOX.some(function (x) { return x.client_note_id === cid; })
      };
    });
  }

  // --- карточка сопряжения (Этап 3: без автоматического POST /pair при загрузке!)
  function closePairCard() {
    if (pairEls && pairEls.card) pairEls.card.remove();
    pairEls = null;
  }
  function setPairStatus(msg, err, actionLabel, action) {
    if (!pairEls || !pairEls.status) return;
    var st = pairEls.status;
    st.textContent = '';
    st.className = 'jn-status' + (err ? ' jn-err' : '');
    st.setAttribute('role', err ? 'alert' : 'status');
    if (msg) st.appendChild(document.createTextNode(msg));
    if (actionLabel) {
      var b = el('button', '', actionLabel); b.type = 'button';
      b.addEventListener('click', action);
      st.appendChild(document.createTextNode(' '));
      st.appendChild(b);
    }
  }
  function copyTextSafe(txt) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(txt).then(function () { return true; }).catch(function () { return false; });
    }
    try {
      var inp = document.createElement('textarea');
      inp.value = txt; inp.setAttribute('readonly', '');
      inp.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(inp); inp.select();
      var ok = document.execCommand('copy');
      inp.remove();
      return Promise.resolve(!!ok);
    } catch (e) { return Promise.resolve(false); }
  }
  function showPairCard() {
    var pair = getPendingPair();
    if (!pair) return;
    closePairCard();
    var card = el('div', 'jn-pair');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Привязка браузера к Жарвису');
    card.setAttribute('data-ux-screen', 'pairing');
    card.setAttribute('data-ux-state', 'ready');
    var head = el('div', 'jn-head'), ht = el('div', 'jn-head-t');
    ht.appendChild(el('div', 'jn-over', 'Сопряжение устройства'));
    ht.appendChild(el('div', 'jn-title', 'Привязать этот браузер?'));
    var x = el('button', 'jn-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Закрыть');
    x.addEventListener('click', closePairCard);
    head.appendChild(ht); head.appendChild(x);
    var desc = el('p', 'jn-pair-p', 'Код одноразовый. Если хотите открывать сайт в Safari, не привязывайте встроенный браузер — перенесите ссылку в Safari.');
    var st = el('div', 'jn-status');
    var urlBox = el('input', 'jn-pair-url'); urlBox.type = 'text'; urlBox.readOnly = true; urlBox.hidden = true;
    urlBox.setAttribute('aria-label', 'Ссылка для открытия в Safari');
    var actions = el('div', 'jn-pair-actions');
    var bindBtn = el('button', 'jn-cta', 'Привязать этот браузер');
    bindBtn.type = 'button'; bindBtn.setAttribute('data-ux-primary', 'true'); bindBtn.setAttribute('data-jn-pair-bind', 'true');
    var safariBtn = el('button', 'jn-pair-sec', 'Открыть в Safari');
    safariBtn.type = 'button'; safariBtn.setAttribute('data-jn-pair-safari', 'true');
    actions.appendChild(bindBtn); actions.appendChild(safariBtn);
    card.appendChild(head); card.appendChild(desc); card.appendChild(st); card.appendChild(urlBox); card.appendChild(actions);
    document.body.appendChild(card);
    pairEls = { card: card, status: st, bindBtn: bindBtn, safariBtn: safariBtn, urlBox: urlBox };

    function checkPendingApproval() {
      setPairStatus('Проверяю подтверждение…', false);
      loadNotes().then(function (r) {
        if (!pairEls) return;
        if (r.kind === 'ok') {
          card.setAttribute('data-ux-state', 'active');
          setPairStatus('Устройство подтверждено.', false);
          resumePausedAuth();
          setTimeout(closePairCard, 1200);
          return;
        }
        if (r.error === 'device_pending') {
          setPairStatus('Устройство всё ещё ждёт подтверждения в Telegram.', false, 'Проверить', checkPendingApproval);
          return;
        }
        if (clearKeyIfInvalid(r)) {
          setPairStatus(failText(r), true);
          return;
        }
        setPairStatus(failText(r, 'Попробуйте проверить позже.'), true, 'Проверить', checkPendingApproval);
      });
    }

    function doBind() {
      var cur = getPendingPair();
      if (!cur || pairingBusy) return;
      pairingBusy = true;
      bindBtn.disabled = true;
      safariBtn.disabled = true;
      bindBtn.textContent = 'Привязываю…';
      card.setAttribute('data-ux-state', 'pairing');
      setPairStatus('');
      postPair(cur).then(function (r) {
        pairingBusy = false;
        if (!pairEls || pairEls.card !== card) {
          if (r.kind === 'ok' && r.json && r.json.device_token) {
            saveAuthToken(r.json.device_token, r.json.status === 'pending' ? 'pending' : 'active').then(function () {
              clearPendingPair();
              if (r.json.status !== 'pending') { loadNotes(); resumePausedAuth(); }
            });
          }
          return;
        }
        if (r.kind === 'ok' && r.json && r.json.device_token) {
          var isPend = r.json.status === 'pending';
          saveAuthToken(r.json.device_token, isPend ? 'pending' : 'active').then(function () {
            clearPendingPair();
            if (!pairEls || pairEls.card !== card) return;
            if (isPend) {
              card.setAttribute('data-ux-state', 'pending');
              bindBtn.hidden = true;
              safariBtn.hidden = true;
              setPairStatus('Устройство привязано — ждёт подтверждения в Telegram.', false, 'Проверить статус', checkPendingApproval);
            } else {
              card.setAttribute('data-ux-state', 'active');
              bindBtn.hidden = true;
              safariBtn.hidden = true;
              setPairStatus('Браузер привязан.', false);
              loadNotes();
              resumePausedAuth();
              setTimeout(closePairCard, 1200);
            }
          });
          return;
        }
        bindBtn.disabled = false;
        safariBtn.disabled = false;
        bindBtn.textContent = 'Привязать этот браузер';
        card.setAttribute('data-ux-state', 'error');
        if (r.error === 'bad_code' || r.error === 'code_expired' || r.error === 'code_used') {
          clearPendingPair();
          bindBtn.hidden = true;
          safariBtn.hidden = true;
          setPairStatus(PAIR_ERR_TEXT[r.error], true);
          return;
        }
        if (PAIR_ERR_TEXT[r.error]) {
          setPairStatus(PAIR_ERR_TEXT[r.error], true);
          return;
        }
        if (r.kind === 'rate') {
          setPairStatus('Слишком много попыток — подождите 10 минут.', true);
          return;
        }
        setPairStatus(failText(r, 'Код сохранён — можно повторить.'), true, 'Повторить', doBind);
      });
    }

    function doSafari() {
      var cur = getPendingPair();
      if (!cur) return;
      var shareUrl = location.origin + location.pathname + location.search + '#jnp=' + encodeURIComponent(cur.code);
      urlBox.value = shareUrl;
      urlBox.hidden = false;
      copyTextSafe(shareUrl).then(function (copied) {
        if (!pairEls || pairEls.card !== card) return;
        setPairStatus(
          copied
            ? 'Ссылка скопирована — откройте её в Safari (код не потрачен).'
            : 'Скопируйте ссылку ниже и откройте её в Safari (код не потрачен).',
          false
        );
      });
    }

    bindBtn.addEventListener('click', doBind);
    safariBtn.addEventListener('click', doSafari);
  }

  // --- триггеры выгрузки (без unload/beforeunload, чтобы не ломать bfcache в Safari)
  function needsPendingDeviceCheck() {
    if (!getKey()) return false;
    if (authStatus === 'pending') return true;
    return OUTBOX.some(function (x) {
      return x.state === 'paused_auth' && x.last_error === 'device_pending';
    });
  }
  function onForegroundOrOnline(reason) {
    syncOutboxCache().then(function () {
      refreshAll();
      if (needsPendingDeviceCheck()) {
        loadNotes().then(function (r) {
          if (clearKeyIfInvalid(r)) refreshAll();
        });
      }
      flushOutbox({ ignoreBackoff: true, reason: reason });
    });
  }
  function setupFlushTriggers() {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        clearRetryTimer();
        return;
      }
      if (document.visibilityState === 'visible') {
        onForegroundOrOnline('visibilitychange');
      }
    });
    window.addEventListener('pageshow', function (ev) {
      if (!(ev && ev.persisted)) return;
      onForegroundOrOnline('pageshow');
    });
    window.addEventListener('online', function () {
      onForegroundOrOnline('online');
    });
  }

  function hydrateFromStore() {
    return runAuthOp(function () {
      var seqBefore = authTokenSeq;
      return Store.migrateFallback().then(function () {
        return Promise.all([Store.getAuth(PROJECT), Store.isIdbAvailable()]);
      }).then(function (pair) {
        if (seqBefore !== authTokenSeq) return;
        var idbAuth = pair[0];
        var idbOk = pair[1];
        var lk = LS_OK ? lsGet(KEY_LS) : null;
        if (lk) {
          if (isDeviceToken(lk)) {
            var st = (idbAuth && idbAuth.device_token === lk && idbAuth.status) ? idbAuth.status : 'active';
            return _persistAuthToken(lk, st, true, seqBefore);
          }
          authToken = lk;
          authMirroredToLs = true;
          authStatus = (idbAuth && idbAuth.device_token === lk && idbAuth.status) ? idbAuth.status : 'active';
          if (!idbAuth || idbAuth.device_token !== lk) {
            return Store.putAuth({
              project_id: PROJECT,
              device_token: lk,
              status: authStatus,
              updated_at: Date.now(),
              mirror_ls: true
            });
          }
        } else if (idbAuth && idbAuth.device_token) {
          if (LS_OK && idbAuth.mirror_ls) {
            authToken = '';
            authStatus = '';
            authMirroredToLs = false;
            return Store.delAuth(PROJECT);
          }
          authToken = idbAuth.device_token;
          authStatus = idbAuth.status || 'active';
          authMirroredToLs = false;
        } else if (LS_OK || idbOk) {
          // v1.9 P2: если ключа нет ни в LS, ни в IDB (например, clearAuthToken() в соседней вкладке),
          // синхронно сбрасываем RAM-состояние wnd_-вкладки без reload().
          authToken = '';
          authStatus = '';
          authMirroredToLs = false;
        }
      });
    }).then(function () {
      return syncOutboxCache();
    });
  }

  var readyResolve = null;
  var readyPromise = new Promise(function (resolve) { readyResolve = resolve; });

  function init() {
    var st = document.createElement('style'); st.id = 'jarvis-notes-style'; st.textContent = CSS; document.head.appendChild(st);
    activeCards().forEach(mountCard);
    mountPage();
    var mo = new MutationObserver(function () {
      var n = 0;
      activeCards().forEach(function (c) { if (!c.querySelector('.jn-card-btn')) { mountCard(c); n++; } });
      if (n) refreshAll();
    });
    mo.observe(document.body, { childList: true, subtree: true });

    // best-effort persistent storage (не гарантия от 7-дневного ITP)
    try {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        navigator.storage.persist().catch(function () {});
      }
    } catch (e) {}

    setupCrossTabSync();
    setupFlushTriggers();

    if (getPendingPair()) showPairCard();

    hydrateFromStore().catch(function () {}).then(function () {
      initialized = true;
      refreshAll();
      if (readyResolve) { readyResolve(); readyResolve = null; }
      if (OUTBOX.length) {
        flushOutbox({ ignoreBackoff: true, reason: 'init' }).then(function () { loadNotes(); });
      } else {
        loadNotes();
      }
    });
  }

  var PUBLIC_API = {
    version: '1.9',
    reload: loadNotes,
    ready: function () { return readyPromise; },
    hasKey: function () { return !!getKey(); },
    hasPendingPair: function () { return !!getPendingPair(); },
    openPairing: showPairCard,
    getNotes: function (cardId) { return (cardId ? notesFor(cardId) : NOTES).slice(); },
    getOutbox: function (cardId) { return (cardId ? outboxFor(cardId) : OUTBOX).slice(); },
    getPendingCount: function () { return OUTBOX.length; },
    flushOutbox: function () { return flushOutbox({ ignoreBackoff: true, waitForLock: true, reason: 'api' }); },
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
