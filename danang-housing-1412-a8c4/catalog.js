/* Danang Housing Guide — внешний скрипт каталога (вынесен для строгого CSP без unsafe-inline). */
(function() {
  document.documentElement.classList.add('js-ready');
  const _dataEl = document.getElementById('catalog-data');
  const _data = _dataEl ? JSON.parse(_dataEl.textContent || '{}') : {};
  const ITEMS = Array.isArray(_data.items) ? _data.items : [];
  const REALTORS = Array.isArray(_data.realtors) ? _data.realtors : [];
  const bySlug = Object.fromEntries(ITEMS.map(x => [x.slug, x]));
  const FAV_KEY = 'danang_guide_favs_v1';
  const FAV_SEED_KEY = 'danang_guide_favs_seed_v4';
  const DEFAULT_FAVS = ['airbnb-ami-mountain-sea', 'bk-ngoc-thuong-han-river', 'nia_phuoctruong_11_5m'];

  let favs = new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
    if (Array.isArray(raw)) favs = new Set(raw);
    if (!localStorage.getItem(FAV_SEED_KEY)) {
      DEFAULT_FAVS.forEach(s => favs.add(s));
      localStorage.setItem(FAV_SEED_KEY, '1');
    }
  } catch (e) {
    DEFAULT_FAVS.forEach(s => favs.add(s));
  }

  let filterFunnel = 'all';
  let filterCond = null;
  let filterPlatform = null;
  let searchQ = '';
  let selectedSlug = null;
  let lbPhotos = [];
  let lbIdx = 0;

  const SEARCH_ALIASES = {
    airbnb: 'эирбнб аирбнб эйрбнб аэрбнб эйрбнби bnb airbnb',
    booking: 'букинг букинге booking',
    whatsapp: 'ватсап вотсап вацап ватсапп wa whatsapp',
    telegram: 'телеграм телега тг tg telegram travelask травеласк',
    facebook: 'фейсбук фб fb facebook',
    agoda: 'агода agoda',
    nhatot: 'нятот нхатот nhatot',
    rentalfm: 'ренталфм рентал rentalfm',
  };

  function normalizeSearchText(raw) {
    return String(raw || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  }

  function buildSearchHaystack(it) {
    const pKey = String(it.platform || '').toLowerCase();
    const aliases = SEARCH_ALIASES[pKey] || '';
    const sigText = (it.signals || []).map(s => (s.k || '') + ' ' + (s.v || '')).join(' ');
    const numStr = String(it.num || '').trim();
    const parts = [
      it.name,
      it.address,
      it.contact,
      it.zone_label,
      numStr,
      numStr ? ('#' + numStr) : '',
      it.platform,
      it.platform_label,
      it.platform_display,
      it.ad_url,
      it.price_fx,
      it.pros,
      it.cons,
      it.work,
      it.deposit_cancel,
      it.step_line,
      it.room_type,
      it.talk_summary,
      it.talk_channel,
      sigText,
      it.is_fresh_0812 ? 'свежие 08.12 волна 3' : '',
      aliases,
    ];
    return normalizeSearchText(parts.join(' '));
  }

  ITEMS.forEach(it => { it._hay = buildSearchHaystack(it); });

  const isMobile = () => window.matchMedia('(max-width: 860px)').matches;
  const mapEl = document.getElementById('map');
  const listOverlay = document.getElementById('listOverlay');
  const scheduleOverlay = document.getElementById('scheduleOverlay');
  const decisionsOverlay = document.getElementById('decisionsOverlay');
  const finalOverlay = document.getElementById('finalOverlay');
  const leftPanel = document.getElementById('leftPanel');
  const lpBackdrop = document.getElementById('lpBackdrop');
  const lpCloseBtn = document.getElementById('lpCloseBtn');
  const modeSwitchEl = document.querySelector('.mode-switch');
  const rightPanel = document.getElementById('rightPanel');
  const rpScroll = document.getElementById('rpScroll');
  const lightboxEl = document.getElementById('lightbox');
  const lbStage = lightboxEl && lightboxEl.querySelector('.lb-stage');
  const btnViewMap = document.getElementById('btnViewMap');
  const btnViewList = document.getElementById('btnViewList');
  const btnViewSchedule = document.getElementById('btnViewSchedule');
  const btnViewDecisions = document.getElementById('btnViewDecisions');
  const btnViewFinal = document.getElementById('btnViewFinal');
  const decisionsTabCnt = document.getElementById('decisionsTabCnt');
  const searchInput = document.getElementById('searchInput');
  const lpMeta = document.getElementById('lpMeta');
  const lpEmpty = document.getElementById('lpEmpty');
  const listEmpty = document.getElementById('listEmpty');
  const favChip = document.getElementById('favChip');

  // Unified layer manager (list -> filters .lp -> detail .rp -> lightbox .lb) with iOS Safari/TG WebView scroll-lock + inert
  let modalLocked = false;
  let savedScrollY = 0;
  let savedListScrollTop = 0;
  let savedScheduleScrollTop = 0;
  let savedDecisionsScrollTop = 0;
  let savedFinalScrollTop = 0;

  function syncLayerState() {
    const isLbOpen = !!(lightboxEl && lightboxEl.classList.contains('is-open'));
    const isDetailOpen = !!(rightPanel && !rightPanel.hidden && isMobile());
    const isFiltersOpen = !!(leftPanel && leftPanel.classList.contains('is-open') && isMobile());
    const needLock = isLbOpen || isDetailOpen || isFiltersOpen;

    if (needLock && !modalLocked) {
      savedScrollY = window.scrollY || document.documentElement.scrollTop || 0;
      savedListScrollTop = listOverlay ? listOverlay.scrollTop : 0;
      savedScheduleScrollTop = scheduleOverlay ? scheduleOverlay.scrollTop : 0;
      savedDecisionsScrollTop = decisionsOverlay ? decisionsOverlay.scrollTop : 0;
      savedFinalScrollTop = finalOverlay ? finalOverlay.scrollTop : 0;
      document.body.classList.add('is-modal-open');
      document.body.style.top = (-savedScrollY) + 'px';
      modalLocked = true;
    } else if (!needLock && modalLocked) {
      document.body.classList.remove('is-modal-open');
      document.body.style.top = '';
      modalLocked = false;
      window.scrollTo(0, savedScrollY);
      if (listOverlay) listOverlay.scrollTop = savedListScrollTop;
      if (scheduleOverlay) scheduleOverlay.scrollTop = savedScheduleScrollTop;
      if (decisionsOverlay) decisionsOverlay.scrollTop = savedDecisionsScrollTop;
      if (finalOverlay) finalOverlay.scrollTop = savedFinalScrollTop;
    }

    if (lpBackdrop) lpBackdrop.classList.toggle('is-open', isFiltersOpen);
    if (mapEl) mapEl.inert = needLock;
    if (listOverlay) listOverlay.inert = needLock;
    if (scheduleOverlay) scheduleOverlay.inert = needLock;
    if (decisionsOverlay) decisionsOverlay.inert = needLock;
    if (finalOverlay) finalOverlay.inert = needLock;
    if (modeSwitchEl) modeSwitchEl.inert = needLock;
    if (leftPanel) leftPanel.inert = isLbOpen || isDetailOpen;
    if (rightPanel) rightPanel.inert = isLbOpen;
  }

  function closeFilters() {
    if (leftPanel && leftPanel.classList.contains('is-open')) {
      leftPanel.classList.remove('is-open');
      syncLayerState();
    }
  }

  function toggleFilters() {
    if (!leftPanel) return;
    leftPanel.classList.toggle('is-open');
    syncLayerState();
  }

  if (lpBackdrop) {
    lpBackdrop.onclick = closeFilters;
    lpBackdrop.addEventListener('touchmove', e => {
      if (lpBackdrop.classList.contains('is-open')) e.preventDefault();
    }, { passive: false });
  }
  if (lpCloseBtn) lpCloseBtn.onclick = closeFilters;
  window.addEventListener('resize', syncLayerState);

  function closeInspector() {
    rightPanel.hidden = true;
    document.body.classList.remove('inspector-open');
    selectedSlug = null;
    syncLayerState();
    syncMarkersAndList();
  }

  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  function syncStarButtons() {
    document.querySelectorAll('[data-star-slug]').forEach(btn => {
      const on = favs.has(btn.dataset.starSlug);
      btn.classList.toggle('is-on', on);
      btn.textContent = on ? '★' : '☆';
    });
    const rpBtn = document.getElementById('rpFavBtn');
    if (rpBtn && selectedSlug) {
      const on = favs.has(selectedSlug);
      rpBtn.classList.toggle('is-on', on);
      rpBtn.textContent = on ? '★' : '☆';
    }
  }
  function toggleFav(slug) {
    if (!slug) return;
    if (favs.has(slug)) favs.delete(slug); else favs.add(slug);
    saveFavs();
    syncMarkersAndList();
  }
  function saveFavs() {
    try { localStorage.setItem(FAV_KEY, JSON.stringify([...favs])); } catch (e) {}
    const cnum = favChip && favChip.querySelector('.cnum');
    if (cnum) cnum.textContent = String(favs.size);
    syncStarButtons();
  }
  document.addEventListener('click', e => {
    const sb = e.target.closest && e.target.closest('[data-star-slug]');
    if (!sb) return;
    e.preventDefault();
    e.stopPropagation();
    toggleFav(sb.dataset.starSlug);
  });
  saveFavs();

  // Initialize Leaflet Map (OpenStreetMap crisp light tiles — exact 3up-places vibe, no API key)
  let map = null;
  const markers = new Map();
  if (window.L) {
    map = L.map('map', { zoomControl: true, attributionControl: true }).setView([16.063, 108.238], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);
    ITEMS.forEach(it => {
      const icon = L.divIcon({
        className: '',
        html: '<div class="pin-dot" style="background:' + it.funnel_color + '"></div>',
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      });
      const m = L.marker([it.lat, it.lng], { icon }).addTo(map);
      m.on('click', () => openItem(it.slug, true));
      markers.set(it.slug, m);
    });
  }

  function matchesFilters(it, ignorePlatform) {
    if (filterFunnel === 'all') {
      if (it.funnel === 'dropped') return false;
    } else if (filterFunnel === 'needs_decision') {
      if (it.funnel === 'dropped' || !it.needs_decision) return false;
    } else if (it.funnel !== filterFunnel) {
      return false;
    }
    if (filterCond === 'wave3' && !it.is_fresh_0812) return false;
    if (filterCond === 'zero_dep' && !it.all_in_zero_dep) return false;
    if (filterCond === 'under15' && !(it.total_num > 0 && it.total_num <= 15.0)) return false;
    if (filterCond === 'desk_ok' && !(it.signals[2] && it.signals[2].t === 'ok')) return false;
    if (filterCond === 'fav' && !favs.has(it.slug)) return false;
    if (!ignorePlatform && filterPlatform && String(it.platform || '').toLowerCase() !== filterPlatform) {
      return false;
    }
    const q = normalizeSearchText(searchQ);
    if (q) {
      const tokens = q.split(' ').filter(Boolean);
      const hay = it._hay || buildSearchHaystack(it);
      if (!tokens.every(t => hay.includes(t))) return false;
    }
    return true;
  }

  function getFilteredItems() {
    return ITEMS.filter(it => matchesFilters(it, false));
  }

  function updatePlatformChipCounts() {
    const pCounts = {};
    ITEMS.forEach(it => {
      if (!matchesFilters(it, true)) return;
      const pk = String(it.platform || '').toLowerCase();
      if (pk) pCounts[pk] = (pCounts[pk] || 0) + 1;
    });
    document.querySelectorAll('[data-platform]').forEach(btn => {
      const pk = btn.dataset.platform;
      const cnt = pCounts[pk] || 0;
      const cnum = btn.querySelector('.cnum');
      if (cnum) cnum.textContent = String(cnt);
      btn.classList.toggle('is-on', filterPlatform === pk);
    });
  }

  function syncMarkersAndList(opts) {
    const fitMap = !!(opts && opts.fitMap);
    const vis = getFilteredItems();
    const visSet = new Set(vis.map(x => x.slug));
    if (lpMeta) lpMeta.textContent = vis.length + ' показано · ' + REALTORS.length + ' риэлторов в WA';
    if (lpEmpty) lpEmpty.hidden = vis.length > 0;
    if (listEmpty) {
      listEmpty.hidden = vis.length > 0;
      if (vis.length === 0) {
        const et = listEmpty.querySelector('.list-empty-t');
        const es = listEmpty.querySelector('.list-empty-s');
        const eb = listEmpty.querySelector('.list-empty-btn');
        if (filterFunnel === 'needs_decision' && !filterCond && !filterPlatform && !normalizeSearchText(searchQ)) {
          if (et) et.textContent = 'Пока нет объектов, ждущих решения';
          if (es) es.textContent = 'Как только появятся варианты после просмотра или на одобрение, они попадут сюда';
          if (eb) eb.textContent = 'Показать все варианты';
        } else {
          if (et) et.textContent = 'Ничего не найдено';
          if (es) es.textContent = 'Попробуйте изменить запрос или сбросить активные фильтры';
          if (eb) eb.textContent = 'Сбросить фильтры';
        }
      }
    }
    updatePlatformChipCounts();

    // Keep right inspector consistent with filtered set (only in map/list catalog modes, not #viewings/#decisions/#final overlays)
    const inOverlayTab = document.body.classList.contains('view-schedule') || document.body.classList.contains('view-decisions') || document.body.classList.contains('view-final');
    if (selectedSlug && !visSet.has(selectedSlug) && !inOverlayTab) {
      if (vis.length === 0) {
        rightPanel.hidden = true;
        document.body.classList.remove('inspector-open');
        selectedSlug = null;
        syncLayerState();
      } else if (!isMobile()) {
        openItem(vis[0].slug, false, true);
      } else {
        rightPanel.hidden = true;
        document.body.classList.remove('inspector-open');
        selectedSlug = null;
        syncLayerState();
      }
    } else if (!selectedSlug && vis.length > 0 && fitMap && !isMobile() && !document.body.classList.contains('view-list')) {
      openItem(vis[0].slug, false, true);
    }

    if (map) {
      ITEMS.forEach(it => {
        const m = markers.get(it.slug);
        if (!m) return;
        const show = visSet.has(it.slug);
        if (show && !map.hasLayer(m)) m.addTo(map);
        if (!show && map.hasLayer(m)) map.removeLayer(m);
        const el = m.getElement && m.getElement();
        if (el) {
          const dot = el.querySelector('.pin-dot');
          if (dot) dot.classList.toggle('is-sel', it.slug === selectedSlug);
        }
      });
      if (fitMap && vis.length > 0 && !document.body.classList.contains('view-list')) {
        if (vis.length === 1) {
          map.setView([vis[0].lat, vis[0].lng], Math.min(15, Math.max(map.getZoom(), 14)), { animate: true });
        } else {
          const bounds = L.latLngBounds(vis.map(x => [x.lat, x.lng]));
          map.fitBounds(bounds, {
            maxZoom: 15,
            paddingTopLeft: isMobile() ? [24, 24] : [348, 36],
            paddingBottomRight: isMobile() ? [24, 72] : [420, 48],
            animate: true,
          });
        }
      }
    }

    // Sync list cards
    const stageCounts = { view_ready: 0, waiting: 0, candidates: 0, dropped: 0 };
    document.querySelectorAll('.lcard[data-slug]').forEach(el => {
      const slug = el.dataset.slug;
      const fn = el.dataset.funnel;
      const show = visSet.has(slug);
      el.hidden = !show;
      if (show && stageCounts[fn] !== undefined) stageCounts[fn] += 1;
    });
    ['view_ready', 'waiting', 'candidates'].forEach(st => {
      const sec = document.getElementById('listStage-' + st);
      if (sec) sec.hidden = stageCounts[st] === 0;
      const c = document.querySelector('[data-stage-cnt="' + st + '"]');
      if (c) c.textContent = String(stageCounts[st]);
    });
    const listRealtorsEl = document.getElementById('listRealtors');
    if (listRealtorsEl) {
      listRealtorsEl.hidden = (filterFunnel === 'needs_decision' || filterFunnel === 'dropped');
    }
    const droppedSec = document.getElementById('listStage-dropped');
    if (droppedSec) {
      if (filterFunnel === 'dropped') {
        droppedSec.hidden = stageCounts.dropped === 0;
        droppedSec.open = stageCounts.dropped > 0;
      } else {
        droppedSec.hidden = (filterFunnel !== 'all') || (stageCounts.dropped === 0 && (!!filterCond || !!filterPlatform || !!normalizeSearchText(searchQ)));
      }
    }
    syncStarButtons();
  }

  function openItem(slug, panMap, skipSync) {
    const it = bySlug[slug];
    if (!it) return;
    selectedSlug = slug;
    const isFav = favs.has(slug);

    const slides = (it.photos || []).map((ph, i) =>
      '<button class="rp-slide" type="button" data-lb-idx="' + i + '"><img src="' + esc(ph) + '" alt="' + esc(it.name) + '"></button>'
    ).join('');
    const vidBtn = it.video
      ? '<a class="rp-vid-btn" href="' + esc(it.video) + '" target="_blank" rel="noopener noreferrer">▶ Видео</a>'
      : '';
    const tagsHtml = (it.signals || []).slice(2).map(s =>
      '<span class="mtag">' + esc(s.v) + '</span>'
    ).join('');

    const noteCardAttrs = it.funnel !== 'dropped'
      ? ' data-note-card="' + esc(it.slug) + '" data-note-title="' + esc('#' + it.num + ' · ' + it.name) + '"'
      : '';

    rpScroll.innerHTML = ''
      + '<div class="rp-body"' + noteCardAttrs + '>'
      + '<div class="rp-head">'
      +   '<div><h2 class="rp-title">#' + esc(it.num) + ' ' + esc(it.name) + '</h2>'
      +   '<div class="rp-addr">' + esc(it.address) + '</div></div>'
      +   '<button class="rp-close" type="button" id="rpCloseBtn" aria-label="Закрыть">&times;</button>'
      + '</div>'
      + '<div class="rp-acts">'
      +   '<a class="btn-maps" href="' + esc(it.maps) + '" target="_blank" rel="noopener noreferrer">Google Maps</a>'
      +   '<a class="btn-ico" href="' + esc(it.ad_url) + '" target="_blank" rel="noopener noreferrer" title="' + esc(it.platform_label) + '" aria-label="Открыть объявление">↗</a>'
      +   (it.funnel !== 'dropped' ? '<span class="rp-note-slot" data-note-slot></span>' : '')
      +   '<button class="btn-ico' + (isFav ? ' is-on' : '') + '" type="button" id="rpFavBtn" title="В избранное" aria-label="В избранное">' + (isFav ? '★' : '☆') + '</button>'
      +   '<button class="btn-ico" type="button" data-jump-dir="-1" aria-label="Предыдущий вариант">‹</button>'
      +   '<button class="btn-ico" type="button" data-jump-dir="1" aria-label="Следующий вариант">›</button>'
      + '</div>'
      + (it.photos.length ? (
          '<div class="rp-media">'
          + '<div class="rp-track" id="rpTrack">' + slides + '</div>'
          + (it.photos.length > 1 ? '<button class="rp-nav-arrow rp-nav-prev" type="button" id="rpPrevPh" aria-label="Назад">‹</button><button class="rp-nav-arrow rp-nav-next" type="button" id="rpNextPh" aria-label="Вперёд">›</button>' : '')
          + vidBtn
          + '<span class="rp-cnt" id="rpPhCnt">1 / ' + it.photos.length + '</span>'
          + '</div>'
        ) : '')
      + (it.price_fx ? '<div class="rp-price-hero">' + esc(it.price_fx) + '</div>' : '')
      + '<div class="mtags">'
      +   '<span class="mtag"><i class="dot" style="background:' + esc(it.funnel_color) + '"></i>' + esc(it.funnel_label) + '</span>'
      +   tagsHtml
      + '</div>'
      + '<div class="rp-step"><strong>Сейчас:</strong> ' + esc(it.step_line) + '</div>'
      + ((it.funnel !== 'dropped' || isPostViewingItem(it, decisionsMap[slug])) ? '<div class="dec-slot rp-dec-slot" data-dec-slot="' + esc(it.slug) + '" data-dec-ctx="inspector" data-dec-open="true"></div>' : '')
      + (it.funnel !== 'dropped' ? '<div class="rp-note-preview" data-note-preview-slot></div>' : '')
      + '<div>'
      +   '<div class="rp-desc-lbl">Описание</div>'
      +   '<p class="rp-desc">' + esc(it.pros) + '</p>'
      +   (it.cons ? '<p class="rp-cons"><strong>Нюансы:</strong> ' + esc(it.cons) + '</p>' : '')
      + '</div>'
      + '<div class="rp-meta-sec">'
      +   '<h3>Статус и источник</h3>'
      +   '<div class="rp-row"><i class="dot" style="background:' + esc(it.funnel_color) + '"></i><div><div class="rp-row-t">' + esc(it.contact) + '</div><div class="rp-row-s">' + esc(it.talk_updated ? ('Обновлено ' + it.talk_updated) : it.platform_display) + '</div></div></div>'
      +   '<div class="rp-row"><i class="dot dot-ok"></i><div><div class="rp-row-t">' + esc(it.map_precision_label || 'Точка на карте') + '</div><div class="rp-row-s">Координаты сверены с Google Maps</div></div></div>'
      +   (it.construction_dist_m > 0
            ? '<div class="rp-row"><i class="dot ' + (it.construction_dist_m >= 300 ? 'dot-ok' : 'dot-warn') + '"></i><div><div class="rp-row-t">Ближайшая стройка в ' + esc(it.construction_dist_m) + ' м</div><div class="rp-row-s">Проверено по карте шума Дананга' + (it.nearest_construction && it.nearest_construction !== 'нет ближайших именованных' ? (' · ' + esc(it.nearest_construction)) : '') + '</div></div></div>'
            : '')
      +   '<dl class="rp-kv">'
      +     '<dt>Цена</dt><dd>' + esc(it.price_total) + (it.price_fx ? '<span class="rp-fx">' + esc(it.price_fx) + '</span>' : '') + '</dd>'
      +     '<dt>Условия</dt><dd>' + esc(it.deposit_cancel) + '</dd>'
      +     '<dt>Работа</dt><dd>' + esc(it.work) + '</dd>'
      +     '<dt>Исходник</dt><dd><a href="' + esc(it.ad_url) + '" target="_blank" rel="noopener noreferrer">' + esc(it.platform_label) + ' ↗</a></dd>'
      +   '</dl>'
      + '</div>'
      + '</div>';

    rightPanel.hidden = false;
    document.body.classList.add('inspector-open');
    rpScroll.scrollTop = 0;
    syncLayerState();
    renderDecisionSlotsFor(slug);

    // Bind inspector controls
    document.getElementById('rpCloseBtn').onclick = closeInspector;
    document.getElementById('rpFavBtn').onclick = () => {
      if (favs.has(slug)) favs.delete(slug); else favs.add(slug);
      saveFavs();
      openItem(slug, false);
      syncMarkersAndList();
    };
    rpScroll.querySelectorAll('[data-jump-dir]').forEach(b => {
      b.onclick = () => {
        const dir = Number(b.dataset.jumpDir || 0);
        const vis = getFilteredItems();
        if (!vis.length) return;
        const pos = vis.findIndex(x => x.slug === selectedSlug);
        const nextIdx = pos < 0 ? 0 : (pos + dir + vis.length) % vis.length;
        openItem(vis[nextIdx].slug, true);
      };
    });
    const track = document.getElementById('rpTrack');
    const cntEl = document.getElementById('rpPhCnt');
    if (track) {
      const updateCnt = () => {
        const w = track.clientWidth || 1;
        const i = Math.max(0, Math.min(it.photos.length - 1, Math.round(track.scrollLeft / w)));
        if (cntEl) cntEl.textContent = (i + 1) + ' / ' + it.photos.length;
      };
      track.addEventListener('scroll', updateCnt, { passive: true });
      const prevPh = document.getElementById('rpPrevPh');
      const nextPh = document.getElementById('rpNextPh');
      if (prevPh) prevPh.onclick = () => track.scrollBy({ left: -track.clientWidth, behavior: 'smooth' });
      if (nextPh) nextPh.onclick = () => track.scrollBy({ left: track.clientWidth, behavior: 'smooth' });
      track.querySelectorAll('[data-lb-idx]').forEach(btn => {
        btn.onclick = () => openLightbox(it.name, it.photos, Number(btn.dataset.lbIdx));
      });
    }

    if (panMap && map) {
      map.panTo([it.lat, it.lng], { animate: true });
    }
    if (!skipSync) syncMarkersAndList();
  }

  function openRealtorInspector(idx) {
    const r = REALTORS[idx];
    if (!r) return;
    selectedSlug = null;
    rpScroll.innerHTML = ''
      + '<div class="rp-head">'
      +   '<div><h2 class="rp-title">' + esc(r.name) + '</h2><div class="rp-addr">' + esc(r.channel) + '</div></div>'
      +   '<button class="rp-close" type="button" id="rpCloseBtn" aria-label="Закрыть">&times;</button>'
      + '</div>'
      + '<div class="rp-step"><strong>' + esc(r.stage_label) + '</strong> · ' + esc(r.updated_msk) + '</div>'
      + '<p class="rp-desc">' + esc(r.summary) + '</p>';
    rightPanel.hidden = false;
    document.body.classList.add('inspector-open');
    rpScroll.scrollTop = 0;
    syncLayerState();
    renderDecisionSlotsFor(slug);
    document.getElementById('rpCloseBtn').onclick = closeInspector;
  }

  function openLightbox(title, photos, idx) {
    if (!photos || !photos.length) return;
    lbPhotos = photos;
    lbIdx = idx || 0;
    document.getElementById('lbTitle').textContent = title;
    renderLb();
    lightboxEl.classList.add('is-open');
    syncLayerState();
  }
  function closeLightbox() {
    lightboxEl.classList.remove('is-open');
    syncLayerState();
  }
  function renderLb() {
    document.getElementById('lbImg').src = lbPhotos[lbIdx] || '';
    document.getElementById('lbCounter').textContent = (lbIdx + 1) + ' / ' + lbPhotos.length;
  }
  function lbStep(delta) {
    if (!lbPhotos.length) return;
    lbIdx = (lbIdx + delta + lbPhotos.length) % lbPhotos.length;
    renderLb();
  }
  document.getElementById('lbClose').onclick = closeLightbox;
  document.getElementById('lbPrev').onclick = () => lbStep(-1);
  document.getElementById('lbNext').onclick = () => lbStep(1);
  if (lightboxEl) {
    lightboxEl.addEventListener('touchmove', e => {
      if (lightboxEl.classList.contains('is-open')) e.preventDefault();
    }, { passive: false });
    lightboxEl.addEventListener('wheel', e => {
      if (lightboxEl.classList.contains('is-open')) e.preventDefault();
    }, { passive: false });
  }
  if (lbStage) {
    let lbTouchX = 0, lbTouchY = 0;
    lbStage.addEventListener('touchstart', e => {
      if (e.touches && e.touches.length === 1) {
        lbTouchX = e.touches[0].clientX;
        lbTouchY = e.touches[0].clientY;
      }
    }, { passive: true });
    lbStage.addEventListener('touchend', e => {
      if (!e.changedTouches || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - lbTouchX;
      const dy = e.changedTouches[0].clientY - lbTouchY;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
        lbStep(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  }
  document.addEventListener('keydown', e => {
    if (lightboxEl && lightboxEl.classList.contains('is-open')) {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') lbStep(-1);
      else if (e.key === 'ArrowRight') lbStep(1);
    } else if (e.key === 'Escape' && rightPanel && !rightPanel.hidden && isMobile()) {
      closeInspector();
    } else if (e.key === 'Escape' && leftPanel && leftPanel.classList.contains('is-open') && isMobile()) {
      closeFilters();
    }
  });

  function setViewMode(mode, opts) {
    const isList = mode === 'list';
    const isSchedule = mode === 'schedule';
    const isDecisions = mode === 'decisions';
    const isFinal = mode === 'final';
    const isMap = !isList && !isSchedule && !isDecisions && !isFinal;
    document.body.classList.toggle('view-list', isList);
    document.body.classList.toggle('view-schedule', isSchedule);
    document.body.classList.toggle('view-decisions', isDecisions);
    document.body.classList.toggle('view-final', isFinal);
    btnViewMap.classList.toggle('is-on', isMap);
    btnViewList.classList.toggle('is-on', isList);
    if (btnViewSchedule) btnViewSchedule.classList.toggle('is-on', isSchedule);
    if (btnViewDecisions) btnViewDecisions.classList.toggle('is-on', isDecisions);
    if (btnViewFinal) btnViewFinal.classList.toggle('is-on', isFinal);
    btnViewMap.setAttribute('aria-selected', String(isMap));
    btnViewList.setAttribute('aria-selected', String(isList));
    if (btnViewSchedule) btnViewSchedule.setAttribute('aria-selected', String(isSchedule));
    if (btnViewDecisions) btnViewDecisions.setAttribute('aria-selected', String(isDecisions));
    if (btnViewFinal) btnViewFinal.setAttribute('aria-selected', String(isFinal));
    if ((isDecisions || isFinal) && !(opts && opts.keepInspector)) {
      closeInspector();
    }
    if (isSchedule || isList || isDecisions || isFinal) window.scrollTo(0, 0);
    if (isMap && map) setTimeout(() => map.invalidateSize(), 60);
    if (!(opts && opts.skipHash)) {
      try {
        const curH = (window.location.hash || '').toLowerCase();
        const nextHash = isFinal ? '#final' : (isDecisions ? '#decisions' : (isSchedule ? '#viewings' : ''));
        if (nextHash) {
          if (curH !== nextHash) history.replaceState(null, '', window.location.pathname + window.location.search + nextHash);
        } else if (curH === '#final' || curH === '#decisions' || curH === '#viewings' || curH === '#schedule') {
          history.replaceState(null, '', window.location.pathname + window.location.search);
        }
      } catch (_) {}
    }
  }

  btnViewMap.onclick = () => setViewMode('map');
  btnViewList.onclick = () => setViewMode('list');
  if (btnViewSchedule) btnViewSchedule.onclick = () => setViewMode('schedule');
  if (btnViewDecisions) btnViewDecisions.onclick = () => setViewMode('decisions');
  if (btnViewFinal) btnViewFinal.onclick = () => setViewMode('final');
  const decOpenCatalogBtn = document.getElementById('decOpenCatalogBtn');
  if (decOpenCatalogBtn) decOpenCatalogBtn.onclick = () => setViewMode('list');

  if (scheduleOverlay) {
    scheduleOverlay.addEventListener('click', e => {
      if (e.target.closest && e.target.closest('a, .dec-slot, [data-dec-slot]')) return;
      const btn = e.target.closest && e.target.closest('[data-vs-open]');
      if (btn) {
        e.preventDefault();
        openItem(btn.dataset.vsOpen, false);
        return;
      }
      const row = e.target.closest && e.target.closest('.vs-row[data-vs-slug]');
      if (row) openItem(row.dataset.vsSlug, false);
    });
  }

  function refreshViewingDayLabels() {
    const upcomingEl = document.getElementById('vsUpcomingDays');
    const pastDetails = document.getElementById('vsPastDetails');
    const pastBody = document.getElementById('vsPastBody');
    if (!upcomingEl) return;
    let todayIso = '';
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date());
      const mp = Object.fromEntries(parts.map(p => [p.type, p.value]));
      todayIso = mp.year + '-' + mp.month + '-' + mp.day;
    } catch (_) { return; }
    const todayMs = Date.parse(todayIso + 'T00:00:00Z');
    document.querySelectorAll('.vs-day[data-vs-date]').forEach(sec => {
      const iso = sec.dataset.vsDate;
      const ms = Date.parse(iso + 'T00:00:00Z');
      if (!Number.isFinite(ms)) return;
      const diffDays = Math.round((ms - todayMs) / 86400000);
      const rel = sec.querySelector('[data-vs-rel]');
      if (rel) {
        if (diffDays === 0) { rel.textContent = 'Сегодня'; rel.hidden = false; }
        else if (diffDays === 1) { rel.textContent = 'Завтра'; rel.hidden = false; }
        else if (diffDays === 2) { rel.textContent = 'Послезавтра'; rel.hidden = false; }
        else { rel.textContent = ''; rel.hidden = true; }
      }
      const dayKind = diffDays < 0 ? 'past' : (diffDays === 0 ? 'today' : 'future');
      sec.querySelectorAll('.vs-dec-slot').forEach(slotEl => {
        slotEl.dataset.vsDayKind = dayKind;
      });
      if (diffDays < 0 && pastBody && sec.parentElement === upcomingEl) {
        pastBody.appendChild(sec);
        if (pastDetails) {
          pastDetails.hidden = false;
          const sum = pastDetails.querySelector('.vs-past-sum');
          if (sum) sum.textContent = 'Прошедшие дни (' + pastBody.querySelectorAll('.vs-day').length + ') ▾';
        }
      }
    });
  }
  refreshViewingDayLabels();

  function setFunnelFilter(val) {
    filterFunnel = val;
    document.querySelectorAll('[data-funnel-filter]').forEach(x => {
      const on = x.dataset.funnelFilter === filterFunnel;
      x.classList.toggle('is-on', on);
      x.setAttribute('aria-pressed', String(on));
    });
    syncMarkersAndList({ fitMap: true });
  }

  function resetAllFilters() {
    filterFunnel = 'all';
    filterCond = null;
    filterPlatform = null;
    searchQ = '';
    searchInput.value = '';
    document.querySelectorAll('[data-funnel-filter]').forEach(x => {
      const on = x.dataset.funnelFilter === 'all';
      x.classList.toggle('is-on', on);
      x.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('[data-cond]').forEach(x => x.classList.remove('is-on'));
    document.querySelectorAll('[data-platform]').forEach(x => x.classList.remove('is-on'));
    syncMarkersAndList({ fitMap: true });
  }

  document.querySelectorAll('[data-funnel-filter]').forEach(b => {
    b.onclick = () => {
      setFunnelFilter(b.dataset.funnelFilter);
      if (isMobile() && b.closest('#leftPanel')) closeFilters();
    };
  });
  document.querySelectorAll('[data-cond]').forEach(b => {
    b.onclick = () => {
      const c = b.dataset.cond;
      filterCond = (filterCond === c) ? null : c;
      document.querySelectorAll('[data-cond]').forEach(x => x.classList.toggle('is-on', x.dataset.cond === filterCond));
      syncMarkersAndList({ fitMap: true });
      if (isMobile()) closeFilters();
    };
  });
  document.querySelectorAll('[data-platform]').forEach(b => {
    b.onclick = () => {
      const pk = b.dataset.platform;
      filterPlatform = (filterPlatform === pk) ? null : pk;
      document.querySelectorAll('[data-platform]').forEach(x => x.classList.toggle('is-on', x.dataset.platform === filterPlatform));
      syncMarkersAndList({ fitMap: true });
      if (isMobile()) closeFilters();
    };
  });
  searchInput.addEventListener('input', () => {
    searchQ = searchInput.value;
    syncMarkersAndList({ fitMap: true });
  });
  searchInput.addEventListener('search', () => {
    searchQ = searchInput.value;
    syncMarkersAndList({ fitMap: true });
  });
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchQ = searchInput.value;
      syncMarkersAndList({ fitMap: true });
      if (isMobile()) closeFilters();
    } else if (e.key === 'Escape' && searchInput.value) {
      e.preventDefault();
      e.stopPropagation();
      searchInput.value = '';
      searchQ = '';
      syncMarkersAndList({ fitMap: true });
    }
  });
  document.querySelectorAll('[data-reset-filters]').forEach(btn => {
    btn.onclick = resetAllFilters;
  });

  const rMoreBtn = document.getElementById('realtorsMoreBtn');
  if (rMoreBtn) {
    rMoreBtn.onclick = () => {
      const box = document.getElementById('realtorsChipBox');
      const exp = box.classList.toggle('realtors-expanded');
      rMoreBtn.textContent = exp ? 'свернуть' : ('ещё ' + (REALTORS.length - 6));
    };
  }
  document.querySelectorAll('[data-realtor-idx]').forEach(b => {
    b.onclick = () => {
      openRealtorInspector(Number(b.dataset.realtorIdx));
      if (isMobile()) closeFilters();
    };
  });
  document.querySelectorAll('[data-open-slug]').forEach(b => {
    b.onclick = (e) => {
      if (b.tagName === 'A') e.preventDefault();
      openItem(b.dataset.openSlug, true);
    };
  });
  document.querySelectorAll('.lcard-thumb').forEach(box => {
    const track = box.querySelector('[data-card-track]');
    const cnt = box.querySelector('[data-card-cnt]');
    const slides = box.querySelectorAll('[data-card-lb]');
    if (!track) return;
    const total = slides.length;
    const updateCardCnt = () => {
      const w = track.clientWidth || 1;
      const i = Math.max(0, Math.min(total - 1, Math.round(track.scrollLeft / w)));
      if (cnt) cnt.textContent = (i + 1) + ' / ' + total;
    };
    track.addEventListener('scroll', updateCardCnt, { passive: true });
    const prev = box.querySelector('[data-card-prev]');
    const next = box.querySelector('[data-card-next]');
    if (prev) prev.onclick = (e) => { e.stopPropagation(); track.scrollBy({ left: -track.clientWidth, behavior: 'smooth' }); };
    if (next) next.onclick = (e) => { e.stopPropagation(); track.scrollBy({ left: track.clientWidth, behavior: 'smooth' }); };
    slides.forEach(sl => {
      sl.onclick = () => {
        const it = bySlug[sl.dataset.cardLb];
        if (it) openLightbox(it.name, it.photos, Number(sl.dataset.lbIdx || 0));
      };
    });
  });
  document.querySelectorAll('[data-open-filters]').forEach(b => {
    b.onclick = toggleFilters;
  });

  // --- Quick 1-tap Decisions Controller (single source of truth via window.jarvisNotes)
  const POST_VIEWING_CODES = new Set(['viewed_like', 'viewed_maybe', 'viewed_reject', 'viewing_missed']);
  const POST_VIEWING_STAGES = new Set(['viewing_confirmed', 'viewed']);
  const DECISION_PROFILES = {
    pre_viewing: {
      title: 'Решение',
      defaultHint: 'Выбрать вердикт в 1 тап',
      placeholder: 'Короткий комментарий (необязательно)',
      ariaLabel: 'Комментарий к решению',
      timeMode: 'msk',
      opts: [
        { code: 'view', label: 'На просмотр', dot: 'var(--ac)' },
        { code: 'shortlist', label: 'В шортлист', dot: 'var(--warn)' },
        { code: 'take', label: 'Беру', dot: 'var(--ok)' },
        { code: 'reject', label: 'Отказ', dot: 'var(--bad)' },
      ],
    },
    post_viewing: {
      title: 'Итог просмотра',
      defaultHint: 'Отметить после визита в 1 тап',
      placeholder: 'Заметка после просмотра: плюсы, минусы, шум, стол…',
      ariaLabel: 'Заметка после просмотра',
      timeMode: 'danang',
      opts: [
        { code: 'take', label: 'Беру', dot: 'var(--ok)' },
        { code: 'viewed_like', label: 'Понравилась', dot: 'var(--ac)' },
        { code: 'viewed_maybe', label: 'Средне · запас', dot: 'var(--warn)' },
        { code: 'viewed_reject', label: 'В архив', dot: 'var(--bad)' },
        { code: 'viewing_missed', label: 'Не сходил', dot: 'var(--tx2)' },
      ],
    },
  };
  const DECISION_META_BY_CODE = {};
  const DEC_LABEL_TO_CODE = {
    'сходил · нравится': 'viewed_like',
    'нравится · в топ': 'viewed_like',
    'сходил · средне': 'viewed_maybe',
    'сходил · не подходит': 'viewed_reject',
    'не нравится': 'viewed_reject',
    'не подходит · в архив': 'viewed_reject',
    'не подходит · архив': 'viewed_reject',
    'не сходил · перенести': 'viewing_missed',
  };
  const DEC_CODE_TO_LABEL = {};
  Object.values(DECISION_PROFILES).forEach(prof => {
    prof.opts.forEach(opt => {
      if (!DECISION_META_BY_CODE[opt.code]) DECISION_META_BY_CODE[opt.code] = opt;
      DEC_LABEL_TO_CODE[opt.label.toLowerCase()] = opt.code;
      if (!DEC_CODE_TO_LABEL[opt.code]) DEC_CODE_TO_LABEL[opt.code] = opt.label;
    });
  });
  const decDrafts = {};
  const decPending = {};
  const decStatusMsg = {};
  const decPendingCid = {};
  const decViewingsExpanded = {};
  const decViewingsEditing = {};
  let decisionsMap = {};

  function isPostViewingItem(it, picked) {
    if (!it) return false;
    const st = String(it.talk_stage || '').trim().toLowerCase();
    if (st === 'viewed') return true;
    if (picked && POST_VIEWING_CODES.has(picked.code)) return true;
    if (it.viewing_iso) {
      const vMs = Date.parse(it.viewing_iso);
      if (Number.isFinite(vMs) && Date.now() >= vMs) return true;
    }
    return false;
  }
  function resolveDecisionProfile(slot, it, picked) {
    if (slot && slot.dataset && slot.dataset.decProfile === 'post_viewing') return 'post_viewing';
    if (isPostViewingItem(it, picked)) return 'post_viewing';
    if (slot && slot.dataset && slot.dataset.decCtx === 'inspector') {
      const st = String((it && it.talk_stage) || '').trim().toLowerCase();
      if (POST_VIEWING_STAGES.has(st)) return 'post_viewing';
    }
    return 'pre_viewing';
  }
  function getNotesApi() {
    return window.jarvisNotes || window.__jarvisNotes || null;
  }
  function makeDecUuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  function parseDecisionNote(text) {
    const m = /^\[РЕШЕНИЕ:\s*([^\]]+)\](?:\s*[—-]\s*(.*))?$/s.exec(String(text || '').trim());
    if (!m) return null;
    const label = m[1].trim();
    const code = DEC_LABEL_TO_CODE[label.toLowerCase()] || 'custom';
    return { code, label, comment: (m[2] || '').trim() };
  }
  function fmtMskBadge(raw) {
    const m = /^(\d\d)\.(\d\d) (\d\d:\d\d)/.exec(String(raw || ''));
    return m ? (m[1] + '.' + m[2] + ' · ' + m[3] + ' МСК') : '';
  }
  function fmtNowMskShort() {
    try {
      return new Intl.DateTimeFormat('ru-RU', {
        timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
      }).format(new Date()).replace(',', ' ·') + ' МСК';
    } catch (e) { return ''; }
  }
  function fmtDanangFromDate(dt) {
    try {
      return new Intl.DateTimeFormat('ru-RU', {
        timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
      }).format(dt).replace(',', ' ·');
    } catch (e) { return ''; }
  }
  function fmtDanangBadgeFromMsk(rawMsk) {
    const m = /^(\d\d)\.(\d\d)\s+(\d\d):(\d\d)/.exec(String(rawMsk || ''));
    if (!m) return '';
    const yr = new Date().getUTCFullYear();
    const utcMs = Date.UTC(yr, Number(m[2]) - 1, Number(m[1]), Number(m[3]) - 3, Number(m[4]));
    if (!Number.isFinite(utcMs)) return '';
    return fmtDanangFromDate(new Date(utcMs));
  }
  function fmtDanangBadgeFromTs(rawTs) {
    if (rawTs == null || rawTs === '') return '';
    const num = Number(rawTs);
    if (Number.isFinite(num) && num > 1000000000) {
      return fmtDanangFromDate(new Date(num < 1e12 ? num * 1000 : num));
    }
    const parsedMs = Date.parse(String(rawTs));
    if (Number.isFinite(parsedMs)) return fmtDanangFromDate(new Date(parsedMs));
    return '';
  }
  function fmtNowDanangShort() {
    return fmtDanangFromDate(new Date());
  }
  function extractDecisionFromNote(n) {
    if (!n || !n.card_id || !bySlug[n.card_id]) return null;
    const parsed = parseDecisionNote(n.text);
    const rawCode = String(n.decision || '').trim().toLowerCase();
    const rawLabel = String(n.decision_label || '').trim();
    const tsMsk = fmtMskBadge(n.created_at_msk) || fmtNowMskShort();
    const tsLocal = (n.created_at_danang ? String(n.created_at_danang).trim() : '')
      || fmtDanangBadgeFromTs(n.created_at)
      || fmtDanangBadgeFromMsk(n.created_at_msk)
      || fmtNowDanangShort();
    if (rawCode) {
      const label = rawLabel || DEC_CODE_TO_LABEL[rawCode] || (parsed && parsed.label) || rawCode;
      const comment = parsed ? parsed.comment : String(n.text || '').trim();
      return {
        code: rawCode,
        label,
        comment,
        ts: tsMsk,
        ts_local: tsLocal,
        note_id: n.id,
      };
    }
    if (!parsed) return null;
    return {
      code: parsed.code,
      label: parsed.label,
      comment: parsed.comment,
      ts: tsMsk,
      ts_local: tsLocal,
      note_id: n.id,
    };
  }
  function syncDecisionsQueue() {
    const groupSections = [...document.querySelectorAll('.dec-group[data-dec-group]')];
    const groupsMap = {};
    let fallbackGroupKey = '';
    groupSections.forEach(sec => {
      const key = sec.dataset.decGroup;
      const list = sec.querySelector('[data-dec-group-list]');
      const cntEl = sec.querySelector('[data-dec-group-cnt]');
      if (key && list) {
        groupsMap[key] = { sec, list, cntEl, rem: 0 };
        fallbackGroupKey = key;
      }
    });
    const resolvedWrap = document.getElementById('decResolvedWrap');
    const resolvedList = document.getElementById('decResolvedList');
    const resolvedCnt = document.getElementById('decResolvedCnt');
    const progBox = document.getElementById('decProgressBox');
    const progText = document.getElementById('decProgressText');
    const progMeta = document.getElementById('decProgressMeta');
    const progFill = document.getElementById('decProgressFill');
    const emptyBox = document.getElementById('decEmptyBox');
    const allDoneBox = document.getElementById('decAllDoneBox');
    const allDoneTitle = document.getElementById('decAllDoneTitle');
    if (!groupSections.length || !resolvedList) return;

    const allCards = [...document.querySelectorAll('.dcard[data-dec-card-slug]')];
    allCards.sort((a, b) => Number(a.dataset.decOrder || 0) - Number(b.dataset.decOrder || 0));

    let totalActive = 0;
    let remaining = 0;
    let resolvedNum = 0;

    allCards.forEach(card => {
      const slug = card.dataset.decCardSlug;
      const it = bySlug[slug];
      if (!it || !it.needs_decision || it.funnel === 'dropped') {
        card.hidden = true;
        return;
      }
      card.hidden = false;
      totalActive += 1;
      const picked = !!decisionsMap[slug];
      card.classList.toggle('is-resolved', picked);
      if (picked) {
        resolvedNum += 1;
        if (card.parentElement !== resolvedList) resolvedList.appendChild(card);
      } else {
        const grp = groupsMap[card.dataset.decTier] || groupsMap[fallbackGroupKey];
        if (grp) {
          grp.rem += 1;
          remaining += 1;
          if (card.parentElement !== grp.list) grp.list.appendChild(card);
        }
      }
    });

    Object.values(groupsMap).forEach(grp => {
      grp.sec.hidden = grp.rem === 0;
      if (grp.cntEl) grp.cntEl.textContent = String(grp.rem);
    });
    if (resolvedWrap) resolvedWrap.hidden = resolvedNum === 0;
    if (resolvedCnt) resolvedCnt.textContent = String(resolvedNum);
    if (emptyBox) emptyBox.hidden = totalActive > 0;
    if (allDoneBox) allDoneBox.hidden = !(totalActive > 0 && remaining === 0);
    if (allDoneTitle) allDoneTitle.textContent = 'Все карточки разобраны · ' + totalActive + ' из ' + totalActive;
    if (progBox) progBox.hidden = totalActive === 0;
    if (progText) {
      progText.textContent = remaining > 0
        ? ('Осталось разобрать ' + remaining + ' из ' + totalActive)
        : ('Всё разобрано · ' + totalActive + ' из ' + totalActive);
    }
    if (progMeta) progMeta.textContent = resolvedNum + ' разобрано';
    if (progFill) progFill.style.width = totalActive > 0 ? Math.round((resolvedNum / totalActive) * 100) + '%' : '0%';
    if (decisionsTabCnt) {
      decisionsTabCnt.textContent = String(remaining);
      decisionsTabCnt.hidden = remaining <= 0;
    }
  }
  function rebuildDecisionsFromNotes(notes) {
    const next = {};
    if (Array.isArray(notes)) {
      notes.forEach(n => {
        const entry = extractDecisionFromNote(n);
        if (entry) next[n.card_id] = entry;
      });
    }
    decisionsMap = next;
    renderAllDecisionSlots();
    syncDecisionsQueue();
  }
  function renderDecisionSlot(slot) {
    const slug = slot.dataset.decSlot;
    const it = bySlug[slug];
    const ctx = slot.dataset.decCtx || '';
    const picked = decisionsMap[slug] || null;
    if (!it || (ctx !== 'viewings' && !isPostViewingItem(it, picked) && it.funnel === 'dropped')) { slot.textContent = ''; return; }
    const profileKey = resolveDecisionProfile(slot, it, picked);
    const prof = DECISION_PROFILES[profileKey] || DECISION_PROFILES.pre_viewing;
    const isPost = profileKey === 'post_viewing';
    const isViewings = ctx === 'viewings';
    const shouldOpen = slot.dataset.decOpen === 'true' || !!picked;
    if (!shouldOpen) { slot.textContent = ''; return; }
    slot.dataset.decActiveProfile = profileKey;
    const busy = !!decPending[slug];
    const stInfo = decStatusMsg[slug] || null;
    const draftVal = decDrafts[slug] || '';
    const pickedDot = picked
      ? ((DECISION_META_BY_CODE[picked.code] || {}).dot || 'var(--ok)')
      : '';
    const pickedTs = picked ? (prof.timeMode === 'danang' ? (picked.ts_local || '') : (picked.ts || '')) : '';

    // In #viewings: compact summary when verdict already saved (unless user clicked "Изменить / дописать")
    if (isViewings && picked && !decViewingsEditing[slug] && !busy) {
      const noteHtml = picked.comment
        ? '<div class="vs-dec-note">' + esc(picked.comment) + '</div>'
        : '';
      const okMsgHtml = (stInfo && stInfo.text && stInfo.ok)
        ? '<div class="dec-msg is-ok" role="status"><span>' + esc(stInfo.text) + '</span></div>'
        : '';
      slot.innerHTML = ''
        + '<div class="vs-dec-summary">'
        +   '<div class="vs-dec-summary-top">'
        +     '<span class="dec-picked-badge"><i class="dot" style="background:' + pickedDot + '"></i>' + esc(picked.label) + (pickedTs ? ' · ' + esc(pickedTs) : '') + '</span>'
        +     '<button class="vs-dec-edit" type="button" data-dec-edit="' + esc(slug) + '">Изменить / дописать</button>'
        +   '</div>'
        +   noteHtml
        +   okMsgHtml
        + '</div>';
      const vsRow = slot.closest('.vs-row');
      if (vsRow) {
        vsRow.classList.add('has-decision');
        vsRow.dataset.decisionCode = picked.code;
      }
      return;
    }

    // In #viewings: future slots without verdict stay collapsed behind a 1-tap toggle button
    const dayKind = slot.dataset.vsDayKind || 'today';
    if (isViewings && !picked && dayKind === 'future' && !decViewingsExpanded[slug] && !busy) {
      slot.innerHTML = '<button class="vs-dec-toggle" type="button" data-dec-expand="' + esc(slug) + '">Отметить просмотр</button>';
      const vsRow = slot.closest('.vs-row');
      if (vsRow) {
        vsRow.classList.remove('has-decision');
        delete vsRow.dataset.decisionCode;
      }
      return;
    }

    const headRight = picked
      ? '<span class="dec-picked-badge"><i class="dot" style="background:' + pickedDot + '"></i>' + esc(picked.label) + (pickedTs ? ' · ' + esc(pickedTs) : '') + '</span>'
      : '<span class="dec-hint">' + esc(isPost ? prof.defaultHint : (it.decision_hint || prof.defaultHint)) + '</span>';
    const btnsHtml = prof.opts.map(opt => {
      const isPicked = picked && picked.code === opt.code;
      return '<button class="dec-btn' + (isPicked ? ' is-picked' : '') + '" type="button"'
        + ' data-dec-slug="' + esc(slug) + '" data-dec-code="' + esc(opt.code) + '" data-dec-label="' + esc(opt.label) + '"'
        + ' data-ux-action="mutating"'
        + (busy ? ' disabled aria-busy="true"' : '')
        + '><i class="dot" style="background:' + opt.dot + '"></i>' + esc(opt.label) + '</button>';
    }).join('');
    const savedNoteHtml = (picked && picked.comment)
      ? '<div class="dec-saved-note" data-dec-saved-note><span class="dec-saved-note-lbl">' + (isPost ? 'Заметка: ' : 'Комментарий: ') + '</span>' + esc(picked.comment) + '</div>'
      : '';
    let statusHtml = '<div class="dec-msg" role="status"></div>';
    if (stInfo && stInfo.text) {
      const cls = stInfo.err ? 'dec-msg is-err' : (stInfo.ok ? 'dec-msg is-ok' : 'dec-msg');
      const role = stInfo.err ? 'alert' : 'status';
      statusHtml = '<div class="' + cls + '" role="' + role + '"><span>' + esc(stInfo.text) + '</span>'
        + (stInfo.retryCode ? '<button class="dec-retry" type="button" data-dec-retry="' + esc(slug) + '" data-dec-code="' + esc(stInfo.retryCode) + '" data-dec-label="' + esc(stInfo.retryLabel || '') + '"' + (stInfo.retryNoteUpdate ? ' data-dec-retry-note="1"' : '') + '>Повторить</button>' : '')
        + '</div>';
    }
    const inputHtml = isPost
      ? '<textarea class="dec-input dec-textarea" rows="2" maxlength="600" data-dec-input="' + esc(slug) + '"'
        + ' placeholder="' + esc(prof.placeholder) + '" aria-label="' + esc(prof.ariaLabel) + '"'
        + (busy ? ' disabled' : '') + '>' + esc(draftVal) + '</textarea>'
      : '<input class="dec-input" type="text" maxlength="400" data-dec-input="' + esc(slug) + '"'
        + ' value="' + esc(draftVal) + '"'
        + ' placeholder="' + esc(prof.placeholder) + '" aria-label="' + esc(prof.ariaLabel) + '"'
        + (busy ? ' disabled' : '') + '>';
    let noteActsHtml = '';
    if (isPost && (picked || (isViewings && dayKind === 'future'))) {
      const saveDisabled = busy || !draftVal.trim();
      const saveBtn = picked
        ? '<button class="dec-save-note" type="button" data-dec-save-note="' + esc(slug) + '" data-ux-action="mutating"' + (saveDisabled ? ' disabled' : '') + (busy ? ' aria-busy="true"' : '') + '>Сохранить заметку</button>'
        : '';
      const collapseBtn = isViewings && (picked || dayKind === 'future')
        ? '<button class="dec-collapse-btn" type="button" data-dec-collapse="' + esc(slug) + '"' + (busy ? ' disabled' : '') + '>Свернуть</button>'
        : '';
      if (saveBtn || collapseBtn) {
        noteActsHtml = '<div class="dec-note-acts">' + saveBtn + collapseBtn + '</div>';
      }
    }
    slot.innerHTML = ''
      + '<div class="dec-head"><span class="dec-lbl">' + esc(prof.title) + '</span>' + headRight + '</div>'
      + '<div class="dec-btns' + (isPost ? ' dec-btns--post' : '') + '">' + btnsHtml + '</div>'
      + inputHtml
      + noteActsHtml
      + savedNoteHtml
      + statusHtml;
    const card = slot.closest('.lcard, .dcard, .vs-row');
    if (card) {
      card.classList.toggle('has-decision', !!picked);
      if (picked) card.dataset.decisionCode = picked.code;
      else delete card.dataset.decisionCode;
    }
  }
  function renderDecisionSlotsFor(slug) {
    document.querySelectorAll('[data-dec-slot="' + slug + '"]').forEach(renderDecisionSlot);
  }
  function renderAllDecisionSlots() {
    document.querySelectorAll('[data-dec-slot]').forEach(renderDecisionSlot);
  }
  function submitDecision(slug, code, label, triggerEl, opts) {
    const it = bySlug[slug];
    if (!it || decPending[slug]) return;
    const isNoteUpdate = !!(opts && opts.isNoteUpdate);
    const notesApi = getNotesApi();
    const comment = String(decDrafts[slug] || '').trim();
    if (isNoteUpdate && !comment) {
      decStatusMsg[slug] = { text: 'Напишите или надиктуйте заметку перед сохранением.', err: true };
      renderDecisionSlotsFor(slug);
      return;
    }
    const payloadText = '[РЕШЕНИЕ: ' + label + ']' + (comment ? ' — ' + comment : '');
    const cardTitle = '#' + it.num + ' · ' + it.name;
    if (!notesApi || typeof notesApi.submitDecision !== 'function') {
      decStatusMsg[slug] = { text: 'Модуль пометок ещё загружается — попробуйте снова.', err: true, retryCode: code, retryLabel: label, retryNoteUpdate: isNoteUpdate };
      renderDecisionSlotsFor(slug);
      return;
    }
    if (!notesApi.hasKey()) {
      decStatusMsg[slug] = { text: 'Нужен ключ пометок — открыла окно ввода, решение уже подставлено.', err: false };
      renderDecisionSlotsFor(slug);
      notesApi.openForCard(slug, cardTitle, triggerEl, payloadText);
      return;
    }
    const cidKey = slug + ':' + code + (isNoteUpdate ? ':note' : '');
    if (isNoteUpdate && !(opts && opts.isRetry)) {
      decPendingCid[cidKey] = makeDecUuid();
    } else if (!decPendingCid[cidKey]) {
      decPendingCid[cidKey] = makeDecUuid();
    }
    decPending[slug] = true;
    decStatusMsg[slug] = { text: isNoteUpdate ? 'Сохраняю заметку…' : ('Отправляю решение «' + label + '» в Жильё…'), err: false };
    renderDecisionSlotsFor(slug);
    notesApi.submitDecision({
      cardId: slug,
      cardTitle: cardTitle,
      decision: code,
      decisionLabel: label,
      text: comment,
      clientNoteId: decPendingCid[cidKey],
    }).then(res => {
      decPending[slug] = false;
      if (res && res.kind === 'ok' && res.note) {
        delete decPendingCid[cidKey];
        decDrafts[slug] = '';
        decViewingsEditing[slug] = false;
        decStatusMsg[slug] = { text: isNoteUpdate ? ('Заметка сохранена: ' + label) : ('Отправлено в Жильё: ' + label), ok: true };
        rebuildDecisionsFromNotes(notesApi.getNotes());
        return;
      }
      if (res && res.kind === 'auth') {
        decStatusMsg[slug] = { text: 'Ключ не подошёл — открыла окно пометок, чтобы ввести ключ заново.', err: true };
        renderDecisionSlotsFor(slug);
        notesApi.openForCard(slug, cardTitle, triggerEl, payloadText);
        return;
      }
      const errTxt = (res && res.message) || 'Сбой отправки. Комментарий сохранён.';
      decStatusMsg[slug] = { text: errTxt, err: true, retryCode: code, retryLabel: label, retryNoteUpdate: isNoteUpdate };
      renderDecisionSlotsFor(slug);
    });
  }
  window.addEventListener('jarvis-notes:change', ev => {
    const notes = (ev && ev.detail && Array.isArray(ev.detail.notes))
      ? ev.detail.notes
      : (getNotesApi() ? getNotesApi().getNotes() : []);
    rebuildDecisionsFromNotes(notes);
  });
  document.addEventListener('input', e => {
    const inp = e.target.closest && e.target.closest('[data-dec-input]');
    if (!inp) return;
    const slug = inp.dataset.decInput;
    decDrafts[slug] = inp.value;
    document.querySelectorAll('[data-dec-input="' + slug + '"]').forEach(other => {
      if (other !== inp && other.value !== inp.value) other.value = inp.value;
    });
    const canSave = !decPending[slug] && !!inp.value.trim();
    document.querySelectorAll('[data-dec-save-note="' + slug + '"]').forEach(btn => {
      btn.disabled = !canSave;
    });
  });
  document.addEventListener('click', e => {
    const expBtn = e.target.closest && e.target.closest('[data-dec-expand]');
    if (expBtn) {
      e.preventDefault();
      e.stopPropagation();
      const slug = expBtn.dataset.decExpand;
      decViewingsExpanded[slug] = true;
      renderDecisionSlotsFor(slug);
      return;
    }
    const editBtn = e.target.closest && e.target.closest('[data-dec-edit]');
    if (editBtn) {
      e.preventDefault();
      e.stopPropagation();
      const slug = editBtn.dataset.decEdit;
      const picked = decisionsMap[slug];
      if (!decDrafts[slug] && picked && picked.comment) decDrafts[slug] = picked.comment;
      decViewingsEditing[slug] = true;
      renderDecisionSlotsFor(slug);
      const focusEl = document.querySelector('#scheduleOverlay [data-dec-input="' + slug + '"]');
      if (focusEl) focusEl.focus();
      return;
    }
    const colBtn = e.target.closest && e.target.closest('[data-dec-collapse]');
    if (colBtn) {
      e.preventDefault();
      e.stopPropagation();
      const slug = colBtn.dataset.decCollapse;
      decViewingsEditing[slug] = false;
      decViewingsExpanded[slug] = false;
      renderDecisionSlotsFor(slug);
      return;
    }
    const saveNoteBtn = e.target.closest && e.target.closest('[data-dec-save-note]');
    if (saveNoteBtn) {
      e.preventDefault();
      e.stopPropagation();
      const slug = saveNoteBtn.dataset.decSaveNote;
      const picked = decisionsMap[slug];
      if (picked) {
        submitDecision(slug, picked.code, picked.label, saveNoteBtn, { isNoteUpdate: true });
      }
      return;
    }
    const btn = e.target.closest && e.target.closest('[data-dec-slug]');
    if (btn) {
      e.preventDefault();
      e.stopPropagation();
      submitDecision(btn.dataset.decSlug, btn.dataset.decCode, btn.dataset.decLabel, btn);
      return;
    }
    const rbtn = e.target.closest && e.target.closest('[data-dec-retry]');
    if (rbtn) {
      e.preventDefault();
      e.stopPropagation();
      submitDecision(rbtn.dataset.decRetry, rbtn.dataset.decCode, rbtn.dataset.decLabel, rbtn, {
        isNoteUpdate: rbtn.dataset.decRetryNote === '1',
        isRetry: true,
      });
    }
  });
  renderAllDecisionSlots();
  syncDecisionsQueue();
  document.addEventListener('DOMContentLoaded', () => {
    const api = getNotesApi();
    if (api) rebuildDecisionsFromNotes(api.getNotes());
  });

  function applyHashRoute(rawH) {
    const h = String(rawH || '').trim();
    const low = h.toLowerCase();
    if (low.startsWith('#p=')) {
      const targetSlug = decodeURIComponent(h.slice(3)).trim();
      setViewMode(isMobile() ? 'schedule' : 'map', { skipHash: true });
      if (targetSlug && bySlug[targetSlug]) openItem(targetSlug, true);
      return true;
    }
    if (low === '#final') {
      setViewMode('final', { skipHash: true });
      return true;
    }
    if (low === '#decisions') {
      setViewMode('decisions', { skipHash: true });
      return true;
    }
    if (low === '#viewings' || low === '#schedule') {
      setViewMode('schedule', { skipHash: true });
      return true;
    }
    return false;
  }

  window.addEventListener('hashchange', () => {
    applyHashRoute(window.location.hash || '');
  });

  // Initial state: #p=<slug> -> open card; #decisions -> Decisions; #viewings/#schedule -> Schedule; Desktop -> Map; Mobile -> List
  if (!applyHashRoute(window.location.hash || '')) {
    if (isMobile()) {
      setViewMode('list', { skipHash: true });
    } else {
      setViewMode('map', { skipHash: true });
      if (ITEMS.length) openItem(ITEMS[0].slug, true);
    }
  }
  syncMarkersAndList();
})();
