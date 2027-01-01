(function () {
  "use strict";

  var DATA = window.PHUKET_CATALOG_DATA;
  if (!DATA || !Array.isArray(DATA.listings)) return;

  var PICKS_KEY = "phuket_budget_10_20_picks_v1";

  var isMobile = function () {
    return window.matchMedia("(max-width: 767px)").matches;
  };

  function loadPicks() {
    try {
      var raw = localStorage.getItem(PICKS_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function savePicks(mapObj) {
    try {
      localStorage.setItem(PICKS_KEY, JSON.stringify(mapObj));
    } catch (e) {}
  }

  var state = {
    view: "map",         // "map" | "list" | "picks"
    pick: "active",      // "active" | "liked" | "chosen" | "all"
    source: "all",       // "all" | "airbnb" | "booking" | "agoda" | "renthub"
    budget: "all",       // "all" | "under300" | "mid" | "upper"
    format: "all",       // "all" | "whole" | "hotel" | "house"
    area: "all",         // "all" | "north_west" | "town" | "south_west"
    query: "",
    sort: "price",
    selectedId: null,
    photoIdx: {},
    lightbox: null,
    picks: loadPicks()   // { [lotId]: "like" | "choose" | "skip" }
  };

  var map = null;
  var markersById = {};
  var markerLayer = null;

  var leftPanelEl = document.getElementById("left-panel");
  var inspectorEl = document.getElementById("inspector");
  var inspectorBodyEl = document.getElementById("inspector-body");
  var listViewEl = document.getElementById("list-view");
  var listGridEl = document.getElementById("list-grid");
  var lvSubEl = document.getElementById("lv-sub");
  var searchInputEl = document.getElementById("search-input");
  var sortSelectEl = document.getElementById("sort-select");
  var statShownEl = document.getElementById("stat-shown");
  var statOnmapEl = document.getElementById("stat-onmap");
  var statMinppEl = document.getElementById("stat-minpp");
  var lpTotalEl = document.getElementById("lp-total-count");
  var mobFilterDotEl = document.getElementById("mob-filter-dot");
  var vswPicksCntEl = document.getElementById("vsw-picks-cnt");

  var lbEl = document.getElementById("lightbox");
  var lbStageEl = document.getElementById("lightbox-stage");
  var lbImgEl = document.getElementById("lightbox-img");
  var lbCapEl = document.getElementById("lightbox-caption");
  var lbThumbsEl = document.getElementById("lightbox-thumbs");
  var lbPrevEl = document.getElementById("lightbox-prev");
  var lbNextEl = document.getElementById("lightbox-next");
  var lbCloseEl = document.getElementById("lightbox-close");

  var preloaded = {};
  var suppressClickUntil = 0;

  var DECISION_META = {
    like: { code: "like", label: "Нравится", short: "♥ Нравится" },
    choose: { code: "choose", label: "Беру / приоритет", short: "✓ Беру" },
    skip: { code: "skip", label: "Не подходит", short: "✕ Скрыть" }
  };

  function preloadPhoto(src) {
    if (!src || preloaded[src]) return;
    preloaded[src] = true;
    var im = new Image();
    im.decoding = "async";
    im.src = src;
  }

  function preloadNeighbors(photos, idx) {
    if (!photos || photos.length < 2) return;
    preloadPhoto(photos[(idx + 1) % photos.length]);
    preloadPhoto(photos[(idx - 1 + photos.length) % photos.length]);
  }

  function fmtUsd(n) {
    if (typeof n !== "number" || !isFinite(n)) return "";
    return "$" + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  }

  function fmtThb(n) {
    if (typeof n !== "number" || !isFinite(n)) return "";
    return "~" + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0") + "\u00A0฿";
  }

  function fmtKm(n) {
    if (typeof n !== "number" || !isFinite(n)) return "";
    return n.toFixed(n < 1 ? 2 : 1).replace(".", ",") + "\u00A0км";
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function plural(n, one, few, many) {
    var m10 = n % 10;
    var m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return n + " " + one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return n + " " + few;
    return n + " " + many;
  }

  function getPick(id) {
    return state.picks[id] || null;
  }

  function setPick(lotId, action) {
    var item = DATA.listings.find(function (x) { return x.id === lotId; });
    if (!item) return;
    var prev = state.picks[lotId] || null;
    var next = prev === action ? null : action;
    if (next) state.picks[lotId] = next;
    else delete state.picks[lotId];
    savePicks(state.picks);

    // Sync decision to Jarvis backend if jarvis-notes is loaded & paired
    if (window.jarvisNotes && typeof window.jarvisNotes.submitDecision === "function") {
      var title = "#" + item.rank + " " + item.name + " (" + item.source + ", " + fmtUsd(item.price7) + ")";
      var decCode = next ? DECISION_META[next].code : "clear";
      var decLabel = next ? DECISION_META[next].label : "Снята отметка";
      window.jarvisNotes.submitDecision({
        cardId: item.id,
        cardTitle: title,
        decision: decCode,
        decisionLabel: decLabel
      }).catch(function () {});
    }

    renderAll();
  }

  function openNoteForLot(lotId, anchorEl) {
    var item = DATA.listings.find(function (x) { return x.id === lotId; });
    if (!item) return;
    var title = "#" + item.rank + " " + item.name + " (" + item.source + ", " + fmtUsd(item.price7) + ")";
    if (window.jarvisNotes && typeof window.jarvisNotes.openForCard === "function") {
      window.jarvisNotes.openForCard(item.id, title, anchorEl || null);
    }
  }

  function ctaLabelFor(item) {
    if (item.sourceKind === "airbnb") return "Открыть на Airbnb";
    if (item.sourceKind === "booking") return "Открыть на Booking";
    if (item.sourceKind === "agoda") return "Открыть на Agoda";
    if (item.sourceKind === "renthub") return "Открыть на RentHub";
    return "Открыть объявление";
  }

  function normRatingNum(item) {
    var v = parseFloat(item.rating);
    if (!isFinite(v)) return 0;
    // Normalize 5-point (Airbnb) to 10-point scale for fair sorting
    return v <= 5.0 ? v * 2.0 : v;
  }

  function budgetMeta(item) {
    var p = item.price7 || 0;
    if (p <= 300) return { tone: "ok", pinCls: "pin-ok", label: "До $300" };
    if (p <= 400) return { tone: "warn", pinCls: "pin-warn", label: "$301–$400" };
    return { tone: "neutral", pinCls: "pin-bad", label: "$401–$500" };
  }

  function matchesFilters(item, opts) {
    var pickF = opts && opts.pick !== undefined ? opts.pick : (state.view === "picks" ? "shortlist" : state.pick);
    var srcF = opts && opts.source !== undefined ? opts.source : state.source;
    var budF = opts && opts.budget !== undefined ? opts.budget : state.budget;
    var fmtF = opts && opts.format !== undefined ? opts.format : state.format;
    var areaF = opts && opts.area !== undefined ? opts.area : state.area;
    var q = (opts && opts.query !== undefined ? opts.query : state.query).trim().toLowerCase();

    var pk = getPick(item.id);
    if (pickF === "shortlist") {
      if (pk !== "like" && pk !== "choose") return false;
    } else if (pickF === "active") {
      if (pk === "skip") return false;
    } else if (pickF === "liked") {
      if (pk !== "like" && pk !== "choose") return false;
    } else if (pickF === "chosen") {
      if (pk !== "choose") return false;
    }

    if (srcF !== "all" && item.sourceKind !== srcF) return false;
    if (areaF !== "all" && item.areas.indexOf(areaF) === -1) return false;
    if (fmtF !== "all" && (item.formatKind || "whole") !== fmtF) return false;

    var p = item.price7 || 0;
    if (budF === "under300" && p > 300) return false;
    if (budF === "mid" && (p <= 300 || p > 400)) return false;
    if (budF === "upper" && p <= 400) return false;

    if (q) {
      var hay = [item.name, item.areaLabel, item.host, item.rooms, item.pros, item.source, item.formatLabel || ""].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  }

  function pickRank(id) {
    var pk = getPick(id);
    if (pk === "choose") return 0;
    if (pk === "like") return 1;
    if (pk === "skip") return 3;
    return 2;
  }

  function getFilteredListings() {
    var list = DATA.listings.filter(function (it) { return matchesFilters(it); });
    list.sort(function (a, b) {
      if (state.sort === "picks" || state.view === "picks") {
        var pa = pickRank(a.id), pb = pickRank(b.id);
        if (pa !== pb) return pa - pb;
        return (a.price7 || 9999) - (b.price7 || 9999);
      }
      if (state.sort === "dist") {
        return (a.distKm || 99) - (b.distKm || 99);
      }
      if (state.sort === "rating") {
        var ra = normRatingNum(a), rb = normRatingNum(b);
        if (ra !== rb) return rb - ra;
        return (a.price7 || 9999) - (b.price7 || 9999);
      }
      // Default: price ascending (skipped at bottom if visible)
      var sa = getPick(a.id) === "skip" ? 1 : 0;
      var sb = getPick(b.id) === "skip" ? 1 : 0;
      if (sa !== sb) return sa - sb;
      return (a.price7 || 9999) - (b.price7 || 9999);
    });
    return list;
  }

  /* Leaflet Map */
  function initMap() {
    if (typeof window.L === "undefined") return;
    var el = document.getElementById("map");
    if (!el) return;

    map = L.map(el, {
      center: [7.94, 98.34],
      zoom: 11,
      zoomControl: true,
      preferCanvas: false
    });

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19
    }).addTo(map);

    markerLayer = L.layerGroup().addTo(map);

    if (DATA.meta && Array.isArray(DATA.meta.concerts)) {
      DATA.meta.concerts.forEach(function (c) {
        if (typeof c.lat === "number" && typeof c.lng === "number") {
          var icon = L.divIcon({
            className: "",
            html: '<div class="venue-pin">' + esc(c.venue) + ' · ' + esc(c.date) + '</div>',
            iconSize: [160, 24],
            iconAnchor: [80, -6]
          });
          L.marker([c.lat, c.lng], { icon: icon, interactive: false, zIndexOffset: 200 }).addTo(map);
        }
      });
    }
  }

  function renderMapPins(items) {
    if (!map || !markerLayer) return;
    markerLayer.clearLayers();
    markersById = {};

    items.forEach(function (item) {
      if (typeof item.lat !== "number" || typeof item.lng !== "number") return;
      var bm = budgetMeta(item);
      var pk = getPick(item.id);
      var isSel = item.id === state.selectedId;
      var tipPrefix = pk === "choose" ? "✓ " : (pk === "like" ? "♥ " : "");
      var tipText = tipPrefix + fmtUsd(item.price7) + " · " + item.source + " · " + item.name;
      var pinCls = bm.pinCls + (isSel ? " sel" : "") + (pk ? " pin-pick-" + pk : "");

      var icon = L.divIcon({
        className: "",
        html: '<div class="pinw"><span class="pin ' + pinCls + '"></span></div>',
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      var zOff = isSel ? 600 : (pk === "choose" ? 400 : (pk === "like" ? 300 : (bm.tone === "ok" ? 100 : 10)));
      var m = L.marker([item.lat, item.lng], { icon: icon, zIndexOffset: zOff });

      m.bindTooltip(esc(tipText), {
        direction: "top",
        offset: [0, -10],
        className: "pin-tip"
      });

      m.on("click", function () {
        selectListing(item.id, { pan: true });
      });

      m.addTo(markerLayer);
      markersById[item.id] = m;
    });
  }

  function updatePinSelection() {
    if (!map) return;
    Object.keys(markersById).forEach(function (id) {
      var m = markersById[id];
      var el = m.getElement();
      if (!el) return;
      var pin = el.querySelector(".pin");
      if (pin) pin.classList.toggle("sel", id === state.selectedId);
      m.setZIndexOffset(id === state.selectedId ? 600 : 50);
    });
  }

  function panToListing(item) {
    if (!map || !item || typeof item.lat !== "number" || typeof item.lng !== "number") return;
    var targetLatLng = L.latLng(item.lat, item.lng);
    if (!isMobile()) {
      var pt = map.project(targetLatLng, Math.max(map.getZoom(), 13));
      pt.x += 40;
      var adjusted = map.unproject(pt, Math.max(map.getZoom(), 13));
      map.flyTo(adjusted, Math.max(map.getZoom(), 13), { duration: 0.45 });
    } else {
      map.flyTo(targetLatLng, Math.max(map.getZoom(), 13), { duration: 0.45 });
    }
  }

  /* Counts & Filter Chips Sync */
  function updateCounts(items) {
    var onMapCount = items.filter(function (x) { return typeof x.lat === "number"; }).length;
    var priced = items.map(function (x) { return x.perPerson7; }).filter(function (v) { return typeof v === "number"; });
    var minPP = priced.length ? Math.min.apply(null, priced) : null;

    if (statShownEl) statShownEl.textContent = plural(items.length, "лот", "лота", "лотов");
    if (statOnmapEl) statOnmapEl.textContent = onMapCount + " на карте";
    if (statMinppEl) statMinppEl.textContent = minPP ? ("от " + fmtUsd(minPP) + "/ночь") : "нет вариантов";
    if (lpTotalEl) lpTotalEl.textContent = DATA.listings.length + " в базе";

    var shortlistCount = DATA.listings.filter(function (it) {
      var pk = getPick(it.id);
      return pk === "like" || pk === "choose";
    }).length;
    if (vswPicksCntEl) {
      vswPicksCntEl.textContent = String(shortlistCount);
      vswPicksCntEl.hidden = shortlistCount === 0;
    }

    if (lvSubEl) {
      lvSubEl.textContent = state.view === "picks"
        ? (shortlistCount
            ? plural(shortlistCount, "отобранный вариант", "отобранных варианта", "отобранных вариантов") + " · лайки и «Беру» синхронизируются с Жарвисом"
            : "Отмечай понравившиеся варианты кнопками ♥ или ✓ Беру — они соберутся здесь")
        : (plural(items.length, "вариант", "варианта", "вариантов") + " · 10–20.01 (10 ночей, 1 гость) · Airbnb, Booking, Agoda, RentHub");
    }

    ["active", "liked", "chosen", "all"].forEach(function (pk) {
      var el = document.querySelector('[data-count-pick="' + pk + '"]');
      if (el) el.textContent = DATA.listings.filter(function (it) { return matchesFilters(it, { pick: pk }); }).length;
    });

    ["all", "airbnb", "booking", "agoda", "renthub"].forEach(function (s) {
      var el = document.querySelector('[data-count-source="' + s + '"]');
      if (el) el.textContent = DATA.listings.filter(function (it) { return matchesFilters(it, { source: s }); }).length;
    });

    ["all", "under300", "mid", "upper"].forEach(function (b) {
      var el = document.querySelector('[data-count-budget="' + b + '"]');
      if (el) el.textContent = DATA.listings.filter(function (it) { return matchesFilters(it, { budget: b }); }).length;
    });

    ["all", "whole", "hotel", "house"].forEach(function (f) {
      var el = document.querySelector('[data-count-format="' + f + '"]');
      if (el) el.textContent = DATA.listings.filter(function (it) { return matchesFilters(it, { format: f }); }).length;
    });

    ["all", "north_west", "town", "south_west"].forEach(function (a) {
      var el = document.querySelector('[data-count-area="' + a + '"]');
      if (el) el.textContent = DATA.listings.filter(function (it) { return matchesFilters(it, { area: a }); }).length;
    });

    if (mobFilterDotEl) {
      var hasCustom = state.pick !== "active" || state.source !== "all" || state.budget !== "all" || state.format !== "all" || state.area !== "all" || Boolean(state.query.trim());
      mobFilterDotEl.hidden = !hasCustom;
    }
  }

  function syncButtons() {
    document.querySelectorAll("[data-pick]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-pick") === state.pick ? "true" : "false");
    });
    document.querySelectorAll("[data-source]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-source") === state.source ? "true" : "false");
    });
    document.querySelectorAll("[data-budget]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-budget") === state.budget ? "true" : "false");
    });
    document.querySelectorAll("[data-format]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-format") === state.format ? "true" : "false");
    });
    document.querySelectorAll("[data-area]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-area") === state.area ? "true" : "false");
    });
    document.querySelectorAll("[data-switch-view]").forEach(function (b) {
      if (b.classList.contains("vsw-btn")) {
        b.setAttribute("aria-pressed", b.getAttribute("data-switch-view") === state.view ? "true" : "false");
      }
    });
  }

  function pickBarHtml(item, compact) {
    var pk = getPick(item.id);
    return (
      '<div class="pick-bar' + (compact ? ' pick-bar-sm' : '') + '">' +
        '<button type="button" class="pick-btn pick-like' + (pk === "like" ? " is-on" : "") + '" data-pick-act="like" data-lot-id="' + esc(item.id) + '" aria-pressed="' + (pk === "like" ? "true" : "false") + '">' +
          '<span>' + (pk === "like" ? "♥ В избранном" : "♡ Нравится") + '</span>' +
        '</button>' +
        '<button type="button" class="pick-btn pick-choose' + (pk === "choose" ? " is-on" : "") + '" data-pick-act="choose" data-lot-id="' + esc(item.id) + '" aria-pressed="' + (pk === "choose" ? "true" : "false") + '">' +
          '<span>' + (pk === "choose" ? "✓ Выбрано" : "✓ Беру") + '</span>' +
        '</button>' +
        '<button type="button" class="pick-btn pick-skip' + (pk === "skip" ? " is-on" : "") + '" data-pick-act="skip" data-lot-id="' + esc(item.id) + '" aria-pressed="' + (pk === "skip" ? "true" : "false") + '" title="Не подходит">' +
          '<span>✕</span>' +
        '</button>' +
        '<button type="button" class="pick-btn pick-note" data-open-note="' + esc(item.id) + '" title="Написать заметку в Жарвис">' +
          '<span>Заметка</span>' +
        '</button>' +
      '</div>'
    );
  }

  /* Inspector (Right Floating Panel / Mobile Sheet) */
  function renderInspector(items) {
    if (!inspectorEl || !inspectorBodyEl) return;
    if (!state.selectedId) {
      inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
      return;
    }

    var item = DATA.listings.find(function (x) { return x.id === state.selectedId; });
    if (!item) {
      inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
      return;
    }

    var bm = budgetMeta(item);
    var gmapsUrl = (typeof item.lat === "number" && typeof item.lng === "number")
      ? "https://www.google.com/maps?q=" + item.lat + "," + item.lng
      : "";
    var ratingStr = item.reviews ? ("★ " + item.rating + " (" + item.reviews + ")") : item.rating;

    var photos = Array.isArray(item.photos) ? item.photos : [];
    var pIdx = state.photoIdx[item.id] || 0;
    if (pIdx >= photos.length) pIdx = 0;

    var mediaHtml = "";
    if (photos.length) {
      var dotsHtml = photos.map(function (_s, di) {
        return '<span class="rp-mdot' + (di === pIdx ? " is-active" : "") + '"></span>';
      }).join("");
      mediaHtml =
        '<div class="rp-media" data-lot-id="' + esc(item.id) + '">' +
          '<button type="button" class="rp-photo-btn" data-action="lightbox" data-lot-id="' + esc(item.id) + '" aria-label="Открыть галерею">' +
            '<img class="rp-photo" src="' + esc(photos[pIdx]) + '" alt="' + esc(item.name) + '" decoding="async">' +
          '</button>' +
          (photos.length > 1
            ? '<div class="rp-mnav">' +
                '<button type="button" class="rp-marr" data-action="prev-photo" data-lot-id="' + esc(item.id) + '" aria-label="Предыдущее фото">' +
                  '<svg class="ic" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg>' +
                '</button>' +
                '<button type="button" class="rp-marr" data-action="next-photo" data-lot-id="' + esc(item.id) + '" aria-label="Следующее фото">' +
                  '<svg class="ic" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>' +
                '</button>' +
              '</div>'
            : "") +
        '</div>' +
        '<div class="rp-mcap">' +
          '<span>' + (pIdx + 1) + " / " + photos.length + '</span>' +
          '<div class="rp-mdots" aria-hidden="true">' + dotsHtml + '</div>' +
        '</div>';
    }

    var price7Str = fmtUsd(item.price7) +
      (item.price7Thb ? " (" + fmtThb(item.price7Thb) + ")" : "") +
      " · " + fmtUsd(item.perPerson7) + "/ночь";

    var tagsHtml =
      '<span class="rtag src-pill src-' + esc(item.sourceKind) + '">' + esc(item.source) + '</span>' +
      '<span class="rtag"><span class="cdot cdot-' + esc(bm.tone) + '" aria-hidden="true"></span>' + esc(fmtUsd(item.price7)) + ' · ' + esc(fmtUsd(item.perPerson7)) + '/ночь</span>' +
      '<span class="rtag">' + esc(ratingStr) + '</span>' +
      '<span class="rtag">' + esc(item.formatLabel || item.tierLabel) + '</span>';

    inspectorBodyEl.innerHTML =
      '<div class="rp-hd">' +
        '<div class="rp-titles">' +
          '<h2 class="rp-title">' + esc(item.name) + '</h2>' +
          '<div class="rp-sub">' + esc(item.areaLabel) + ' · ' + esc(fmtKm(item.distKm)) + ' до Банг Тао</div>' +
        '</div>' +
        '<button type="button" class="rp-x" id="rp-close" aria-label="Закрыть карточку">' +
          '<svg class="ic" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
        '</button>' +
      '</div>' +
      pickBarHtml(item, false) +
      '<div class="rp-acts">' +
        '<a class="btn-main" href="' + esc(item.url7) + '" target="_blank" rel="noopener noreferrer">' +
          esc(ctaLabelFor(item)) +
          '<svg class="ic" style="width:15px;height:15px" viewBox="0 0 24 24"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>' +
        '</a>' +
        (gmapsUrl
          ? '<a class="btn-ic" href="' + esc(gmapsUrl) + '" target="_blank" rel="noopener noreferrer" title="Google Maps" aria-label="Google Maps">' +
              '<svg class="ic" viewBox="0 0 24 24"><path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>' +
            '</a>'
          : "") +
        '<button type="button" class="btn-ic" id="rp-copy-link" title="Скопировать ссылку" aria-label="Скопировать ссылку">' +
          '<svg class="ic" viewBox="0 0 24 24"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>' +
        '</button>' +
        '<button type="button" class="btn-ic" data-step-lot="-1"' + (items.length < 2 ? " disabled" : "") + ' title="Предыдущий" aria-label="Предыдущий">' +
          '<svg class="ic" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg>' +
        '</button>' +
        '<button type="button" class="btn-ic" data-step-lot="1"' + (items.length < 2 ? " disabled" : "") + ' title="Следующий" aria-label="Следующий">' +
          '<svg class="ic" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>' +
        '</button>' +
      '</div>' +
      mediaHtml +
      '<div class="rp-tags">' + tagsHtml + '</div>' +
      '<div class="rp-desc">' +
        '<span class="rp-kicker">Плюсы и нюансы</span>' +
        '<p class="rp-text">' + esc(item.pros) + '</p>' +
        '<p class="rp-risk">Риски: ' + esc(item.risks) + '</p>' +
      '</div>' +
      '<div class="rp-facts">' +
        '<div class="rfact"><span class="rfact-k">10 ночей</span><span class="rfact-v">' + esc(price7Str) + '</span></div>' +
        '<div class="rfact"><span class="rfact-k">В ₽ / ฿</span><span class="rfact-v">' + esc((item.priceNote || "") + " · " + fmtThb(item.price7Thb)) + '</span></div>' +
        '<div class="rfact"><span class="rfact-k">Формат</span><span class="rfact-v">' + esc(item.rooms) + '</span></div>' +
        '<div class="rfact"><span class="rfact-k">Свет</span><span class="rfact-v"><span class="cdot cdot-' + esc(item.elecTone) + '"></span><span>' + esc(item.elecShort) + '</span></span></div>' +
        '<div class="rfact"><span class="rfact-k">Депозит</span><span class="rfact-v"><span class="cdot cdot-' + esc(item.depositTone) + '"></span><span>' + esc(item.depositShort) + '</span></span></div>' +
        '<div class="rfact"><span class="rfact-k">Источник</span><span class="rfact-v">' + esc(item.host) + '</span></div>' +
      '</div>' +
      '<div class="rp-notes-wrap" data-note-card="' + esc(item.id) + '" data-note-title="#' + item.rank + ' ' + esc(item.name) + '"></div>';

    inspectorEl.hidden = false;
    document.body.classList.add("has-inspector");
    if (photos.length > 1) preloadNeighbors(photos, pIdx);
  }

  /* List View Rendering */
  function renderList(items) {
    if (!listGridEl) return;
    if (!items.length) {
      var emptyMsg = state.view === "picks"
        ? "В «Моём выборе» пока пусто — нажми ♡ Нравится или ✓ Беру на любом варианте."
        : "По выбранным фильтрам вариантов нет.";
      var emptyAction = state.view === "picks"
        ? '<button type="button" class="chip" data-switch-view="list">Открыть весь список</button>'
        : '<button type="button" class="chip" id="reset-filters-btn">Сбросить фильтры</button>';
      listGridEl.innerHTML =
        '<div class="lv-empty">' +
          '<p>' + emptyMsg + '</p>' +
          emptyAction +
        '</div>';
      return;
    }

    listGridEl.innerHTML = items.map(function (item) {
      var bm = budgetMeta(item);
      var pk = getPick(item.id);
      var isSel = item.id === state.selectedId;
      var photos = Array.isArray(item.photos) ? item.photos : [];
      var pIdx = state.photoIdx[item.id] || 0;
      if (pIdx >= photos.length) pIdx = 0;
      var photo = photos.length ? photos[pIdx] : null;
      var ratingStr = item.reviews ? ("★ " + item.rating) : item.rating;

      var mediaHtml = "";
      if (photo) {
        var dotsHtml = photos.length > 1
          ? '<div class="lcard-mdots" aria-hidden="true">' +
              photos.map(function (_s, di) {
                return '<span class="lcard-mdot' + (di === pIdx ? " is-active" : "") + '"></span>';
              }).join("") +
            '</div>' +
            '<span class="lcard-mcount">' + (pIdx + 1) + '/' + photos.length + '</span>' +
            '<div class="lcard-mnav">' +
              '<button type="button" class="lcard-marr" data-action="prev-photo" data-lot-id="' + esc(item.id) + '" aria-label="Предыдущее фото">' +
                '<svg class="ic" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg>' +
              '</button>' +
              '<button type="button" class="lcard-marr" data-action="next-photo" data-lot-id="' + esc(item.id) + '" aria-label="Следующее фото">' +
                '<svg class="ic" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>' +
              '</button>' +
            '</div>'
          : "";
        mediaHtml =
          '<img class="lcard-img" src="' + esc(photo) + '" alt="' + esc(item.name) + '" loading="lazy" decoding="async">' +
          '<span class="lcard-src src-' + esc(item.sourceKind) + '">' + esc(item.source) + '</span>' +
          dotsHtml;
      }

      return (
        '<article class="lcard' + (isSel ? " is-sel" : "") + (pk ? " is-pick-" + pk : "") + '"' +
          ' data-select-lot="' + esc(item.id) + '"' +
          ' data-note-card="' + esc(item.id) + '"' +
          ' data-note-title="#' + item.rank + ' ' + esc(item.name) + '">' +
          '<div class="lcard-media" data-lot-id="' + esc(item.id) + '">' + mediaHtml + '</div>' +
          '<div class="lcard-body">' +
            '<div class="lcard-meta">' +
              '<span>' + esc(item.areaLabel) + ' · ' + esc(fmtKm(item.distKm)) + '</span>' +
              '<span>' + esc(ratingStr) + '</span>' +
            '</div>' +
            '<h3 class="lcard-title">' + esc(item.name) + '</h3>' +
            '<div class="lcard-price">' +
              '<div><span class="lcard-usd">' + esc(fmtUsd(item.price7)) + '</span><span class="lcard-pp">' + esc(fmtUsd(item.perPerson7)) + '/ночь · ' + esc(item.priceNote || "") + '</span></div>' +
            '</div>' +
            '<p class="lcard-pros">' + esc(item.pros) + '</p>' +
            pickBarHtml(item, true) +
          '</div>' +
        '</article>'
      );
    }).join("");
  }

  /* View Switching */
  function setView(v) {
    state.view = v;
    var isListMode = v === "list" || v === "picks";
    document.body.setAttribute("data-view", isListMode ? "list" : "map");
    if (listViewEl) listViewEl.hidden = !isListMode;
    if (v === "map" && map) {
      setTimeout(function () { map.invalidateSize(); }, 60);
    }
    if (leftPanelEl && isMobile()) leftPanelEl.classList.remove("is-open");
    renderAll();
  }

  function selectListing(id, opts) {
    state.selectedId = id;
    var items = getFilteredListings();
    var item = DATA.listings.find(function (x) { return x.id === id; });
    renderInspector(items);
    updatePinSelection();
    renderList(items);
    if (opts && opts.pan && item) panToListing(item);
    try {
      history.replaceState(null, "", location.pathname + location.search + "#lot=" + encodeURIComponent(id));
    } catch (e) {}
  }

  function stepPhoto(lotId, delta) {
    var item = DATA.listings.find(function (x) { return x.id === lotId; });
    if (!item || !item.photos || item.photos.length < 2) return;
    var cur = state.photoIdx[lotId] || 0;
    var next = (cur + delta + item.photos.length) % item.photos.length;
    state.photoIdx[lotId] = next;
    preloadNeighbors(item.photos, next);

    if (listGridEl) {
      var cardMedia = listGridEl.querySelector('.lcard-media[data-lot-id="' + lotId + '"]');
      if (cardMedia) {
        var img = cardMedia.querySelector(".lcard-img");
        if (img) img.src = item.photos[next];
        var cnt = cardMedia.querySelector(".lcard-mcount");
        if (cnt) cnt.textContent = (next + 1) + "/" + item.photos.length;
        cardMedia.querySelectorAll(".lcard-mdot").forEach(function (d, i) {
          d.classList.toggle("is-active", i === next);
        });
      }
    }
    if (state.selectedId === lotId) renderInspector(getFilteredListings());
  }

  function stepLot(delta) {
    var items = getFilteredListings();
    if (items.length < 2) return;
    var idx = items.findIndex(function (x) { return x.id === state.selectedId; });
    var next = idx < 0 ? 0 : (idx + delta + items.length) % items.length;
    selectListing(items[next].id, { pan: true });
  }

  function renderAll() {
    var items = getFilteredListings();
    updateCounts(items);
    renderMapPins(items);
    renderList(items);

    if (state.selectedId) {
      var stillIn = items.some(function (x) { return x.id === state.selectedId; });
      if (!stillIn && !isMobile() && items.length && state.view === "map") {
        state.selectedId = items[0].id;
      }
      renderInspector(items);
    }
    syncButtons();
  }

  /* Lightbox */
  function openLightbox(lotId) {
    var item = DATA.listings.find(function (x) { return x.id === lotId; });
    if (!item || !item.photos || !item.photos.length) return;
    var idx = state.photoIdx[lotId] || 0;
    state.lightbox = { item: item, idx: idx };
    renderLightboxThumbs();
    updateLightbox();
    lbEl.hidden = false;
    if (lbCloseEl) lbCloseEl.focus();
  }

  function renderLightboxThumbs() {
    if (!lbThumbsEl || !state.lightbox) return;
    var item = state.lightbox.item;
    var idx = state.lightbox.idx;
    if (item.photos.length < 2) {
      lbThumbsEl.hidden = true;
      lbThumbsEl.innerHTML = "";
      return;
    }
    lbThumbsEl.hidden = false;
    lbThumbsEl.innerHTML = item.photos.map(function (src, i) {
      return '<button type="button" class="lb-thumb' + (i === idx ? " is-active" : "") + '" data-lb-idx="' + i + '"><img src="' + esc(src) + '" alt="" loading="lazy"></button>';
    }).join("");
  }

  function updateLightbox() {
    if (!state.lightbox) return;
    var item = state.lightbox.item;
    var idx = state.lightbox.idx;
    lbImgEl.src = item.photos[idx];
    lbImgEl.alt = item.name;
    lbCapEl.textContent = (idx + 1) + " / " + item.photos.length + " · " + item.source + " · " + item.name;
    var multi = item.photos.length > 1;
    lbPrevEl.hidden = !multi;
    lbNextEl.hidden = !multi;
    preloadNeighbors(item.photos, idx);
    if (lbThumbsEl) {
      lbThumbsEl.querySelectorAll(".lb-thumb").forEach(function (b, i) {
        b.classList.toggle("is-active", i === idx);
      });
    }
  }

  function closeLightbox() {
    state.lightbox = null;
    lbEl.hidden = true;
  }

  function goLightbox(nextIdx) {
    if (!state.lightbox) return;
    var photos = state.lightbox.item.photos;
    var norm = ((nextIdx % photos.length) + photos.length) % photos.length;
    state.lightbox.idx = norm;
    state.photoIdx[state.lightbox.item.id] = norm;
    updateLightbox();
    renderInspector(getFilteredListings());
  }

  /* Event Wiring */
  document.addEventListener("click", function (ev) {
    var pickActBtn = ev.target.closest("[data-pick-act]");
    if (pickActBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      setPick(pickActBtn.getAttribute("data-lot-id"), pickActBtn.getAttribute("data-pick-act"));
      return;
    }

    var noteBtn = ev.target.closest("[data-open-note]");
    if (noteBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      openNoteForLot(noteBtn.getAttribute("data-open-note"), noteBtn);
      return;
    }

    var pickBtn = ev.target.closest("[data-pick]");
    if (pickBtn) {
      state.pick = pickBtn.getAttribute("data-pick");
      if (state.view === "picks") state.view = "list";
      renderAll();
      return;
    }

    var srcBtn = ev.target.closest("[data-source]");
    if (srcBtn) {
      state.source = srcBtn.getAttribute("data-source");
      renderAll();
      return;
    }

    var areaBtn = ev.target.closest("[data-area]");
    if (areaBtn) {
      state.area = areaBtn.getAttribute("data-area");
      renderAll();
      return;
    }

    var budgetBtn = ev.target.closest("[data-budget]");
    if (budgetBtn) {
      state.budget = budgetBtn.getAttribute("data-budget");
      renderAll();
      return;
    }

    var formatBtn = ev.target.closest("[data-format]");
    if (formatBtn) {
      state.format = formatBtn.getAttribute("data-format");
      renderAll();
      return;
    }

    var viewBtn = ev.target.closest("[data-switch-view]");
    if (viewBtn) {
      setView(viewBtn.getAttribute("data-switch-view"));
      return;
    }

    if (ev.target.closest("#mob-filter-open")) {
      if (leftPanelEl) leftPanelEl.classList.add("is-open");
      return;
    }

    if (ev.target.closest("#mob-filter-close")) {
      if (leftPanelEl) leftPanelEl.classList.remove("is-open");
      return;
    }

    if (ev.target.closest("#rp-close")) {
      state.selectedId = null;
      if (inspectorEl) inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
      updatePinSelection();
      renderList(getFilteredListings());
      return;
    }

    if (ev.target.closest("#rp-copy-link")) {
      var btn = ev.target.closest("#rp-copy-link");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(location.href).catch(function () {});
      }
      btn.style.color = "var(--ok)";
      setTimeout(function () { btn.style.color = ""; }, 1100);
      return;
    }

    var stepBtn = ev.target.closest("[data-step-lot]");
    if (stepBtn) {
      stepLot(parseInt(stepBtn.getAttribute("data-step-lot"), 10));
      return;
    }

    var actBtn = ev.target.closest("[data-action]");
    if (actBtn) {
      var act = actBtn.getAttribute("data-action");
      var lid = actBtn.getAttribute("data-lot-id");
      if (act === "prev-photo") { ev.preventDefault(); stepPhoto(lid, -1); }
      else if (act === "next-photo") { ev.preventDefault(); stepPhoto(lid, 1); }
      else if (act === "lightbox") {
        if (Date.now() < suppressClickUntil) { ev.preventDefault(); return; }
        openLightbox(lid);
      }
      return;
    }

    var cardEl = ev.target.closest("[data-select-lot]");
    if (cardEl && !ev.target.closest("a, button")) {
      if (Date.now() < suppressClickUntil) return;
      selectListing(cardEl.getAttribute("data-select-lot"), { pan: false });
      return;
    }

    if (ev.target.closest("#reset-filters-btn")) {
      state.pick = "active";
      state.source = "all";
      state.budget = "all";
      state.format = "all";
      state.area = "all";
      state.query = "";
      if (searchInputEl) searchInputEl.value = "";
      renderAll();
      return;
    }

    var lbThumb = ev.target.closest("[data-lb-idx]");
    if (lbThumb && state.lightbox) {
      goLightbox(parseInt(lbThumb.getAttribute("data-lb-idx"), 10));
    }
  });

  if (searchInputEl) {
    searchInputEl.addEventListener("input", function () {
      state.query = searchInputEl.value;
      renderAll();
    });
  }

  if (sortSelectEl) {
    sortSelectEl.addEventListener("change", function () {
      state.sort = sortSelectEl.value;
      renderAll();
    });
  }

  if (lbCloseEl) lbCloseEl.addEventListener("click", closeLightbox);
  if (lbPrevEl) lbPrevEl.addEventListener("click", function () { goLightbox(state.lightbox.idx - 1); });
  if (lbNextEl) lbNextEl.addEventListener("click", function () { goLightbox(state.lightbox.idx + 1); });
  if (lbEl) {
    lbEl.addEventListener("click", function (ev) {
      if (ev.target === lbEl || ev.target === lbStageEl) closeLightbox();
    });
  }

  document.addEventListener("keydown", function (ev) {
    if (state.lightbox) {
      if (ev.key === "Escape") closeLightbox();
      else if (ev.key === "ArrowLeft") goLightbox(state.lightbox.idx - 1);
      else if (ev.key === "ArrowRight") goLightbox(state.lightbox.idx + 1);
      return;
    }
    if (ev.key === "Escape" && state.selectedId) {
      state.selectedId = null;
      if (inspectorEl) inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
      updatePinSelection();
    }
  });

  /* Touch swipe on inspector photo, list card preview & lightbox */
  var touchStart = null;
  document.addEventListener("touchstart", function (ev) {
    if (!ev.touches || ev.touches.length !== 1) return;
    var t = ev.touches[0];
    var media = ev.target.closest(".rp-media[data-lot-id], .lcard-media[data-lot-id]");
    var inLb = state.lightbox && ev.target.closest("#lightbox-stage");
    if (!media && !inLb) { touchStart = null; return; }
    touchStart = { x: t.clientX, y: t.clientY, lotId: media ? media.getAttribute("data-lot-id") : null, inLb: Boolean(inLb) };
  }, { passive: true });

  document.addEventListener("touchend", function (ev) {
    if (!touchStart || !ev.changedTouches || !ev.changedTouches.length) return;
    var t = ev.changedTouches[0];
    var dx = t.clientX - touchStart.x;
    var dy = t.clientY - touchStart.y;
    var meta = touchStart;
    touchStart = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    var delta = dx < 0 ? 1 : -1;
    suppressClickUntil = Date.now() + 350;
    if (meta.inLb) goLightbox(state.lightbox.idx + delta);
    else if (meta.lotId) stepPhoto(meta.lotId, delta);
  }, { passive: true });

  /* Boot */
  initMap();

  var hashMatch = (location.hash || "").match(/lot=([^&]+)/);
  if (hashMatch) {
    var wanted = decodeURIComponent(hashMatch[1]);
    if (DATA.listings.some(function (x) { return x.id === wanted; })) {
      state.selectedId = wanted;
    }
  }
  if (!state.selectedId && !isMobile()) {
    var initial = getFilteredListings();
    if (initial.length) state.selectedId = initial[0].id;
  }

  renderAll();
})();
