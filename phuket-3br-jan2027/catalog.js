(function () {
  "use strict";

  var DATA = window.PHUKET_CATALOG_DATA;
  if (!DATA || !Array.isArray(DATA.listings)) return;

  var isMobile = function () {
    return window.matchMedia("(max-width: 767px)").matches;
  };

  var state = {
    view: "map",            // "map" | "list" | "agencies"
    windowMode: "7n",       // "7n" | "10n"
    area: "all",            // "all" | "bangtao_ct" | "thalang" | "kamala_surin" | "naiyang" | "east_center"
    budget: "within_cap",   // "within_cap" | "target" | "over_cap"
    format: "all",          // "all" | "whole" | "hotel3"
    query: "",
    sort: "rank",
    selectedId: null,
    photoIdx: {},
    lightbox: null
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
  var agenciesViewEl = document.getElementById("agencies-view");
  var agenciesContentEl = document.getElementById("agencies-content");
  var agenciesUpdatedEl = document.getElementById("agencies-updated");
  var searchInputEl = document.getElementById("search-input");
  var sortSelectEl = document.getElementById("sort-select");
  var statShownEl = document.getElementById("stat-shown");
  var statOnmapEl = document.getElementById("stat-onmap");
  var statMinppEl = document.getElementById("stat-minpp");
  var brandDatesEl = document.getElementById("brand-dates");
  var lpTotalEl = document.getElementById("lp-total-count");
  var lpAgenciesLinkEl = document.getElementById("lp-agencies-link");
  var mobFilterDotEl = document.getElementById("mob-filter-dot");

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

  var ROOM_LABELS = {
    cover: "Обложка",
    living: "Гостиная",
    bedroom1: "Спальня 1",
    bedroom2: "Спальня 2",
    bedroom3: "Спальня 3",
    bathroom1: "Санузел 1",
    bathroom2: "Санузел 2",
    kitchen: "Кухня",
    dining: "Столовая",
    dining_patio: "Столовая",
    dining_or_extra: "Столовая",
    gym: "Зал",
    pool: "Бассейн",
    balcony: "Балкон",
    courtyard: "Двор",
    terrace_yard: "Терраса",
    backyard_patio: "Патио",
    yard_patio: "Патио",
    exterior: "Территория",
    exterior_extra: "Территория"
  };

  function photoLabel(src) {
    if (!src) return "";
    var m = String(src).match(/\/\d+_([a-z0-9_]+)\.[^.]+$/i);
    if (!m) return "";
    return ROOM_LABELS[m[1].toLowerCase()] || "";
  }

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

  function getPrice(item, mode) {
    return mode === "10n" ? item.price10 : item.price7;
  }

  function getPerPerson(item, mode) {
    return mode === "10n" ? item.perPerson10 : item.perPerson7;
  }

  function getBudgetStatus(item, mode) {
    return mode === "10n" ? item.budgetStatus10 : item.budgetStatus7;
  }

  function getUrl(item, mode) {
    return mode === "10n" ? (item.url10 || item.url7) : item.url7;
  }

  function isAvailableInMode(item, mode) {
    if (item.sourceKind === "agency") return true;
    return getPrice(item, mode) !== null;
  }

  function isOverCapInMode(item, mode) {
    var st = getBudgetStatus(item, mode);
    if (st === "over_cap") return true;
    var p = getPrice(item, mode);
    return p !== null && p > DATA.meta.budgetCapUsd;
  }

  function budgetMeta(item, mode) {
    var p = getPrice(item, mode);
    var st = getBudgetStatus(item, mode);
    var targetUsd = (DATA.meta && DATA.meta.targetMaxUsd) || 1000;
    var capUsd = (DATA.meta && DATA.meta.budgetCapUsd) || 1200;
    if (item.sourceKind === "agency") {
      return { tone: "bad", pinCls: "pin-bad", label: "Выше " + fmtUsd(capUsd) + " · запрос" };
    }
    if (p === null) {
      return { tone: "neutral", pinCls: "pin-bad", label: mode === "10n" ? "Проверено на 7н" : "Только 10н" };
    }
    if (st === "target") {
      return { tone: "ok", pinCls: "pin-ok", label: "Цель ≤ " + fmtUsd(targetUsd) };
    }
    if (st === "buffer" || st === "buffer_edge") {
      return { tone: "warn", pinCls: "pin-warn", label: "Буфер ≤ " + fmtUsd(capUsd) };
    }
    return { tone: "bad", pinCls: "pin-bad", label: "Выше " + fmtUsd(capUsd) };
  }

  function matchesFilters(item, opts) {
    var mode = state.windowMode;
    var area = opts && opts.area !== undefined ? opts.area : state.area;
    var budget = opts && opts.budget !== undefined ? opts.budget : state.budget;
    var format = opts && opts.format !== undefined ? opts.format : state.format;
    var q = (opts && opts.query !== undefined ? opts.query : state.query).trim().toLowerCase();

    if (area !== "all" && item.areas.indexOf(area) === -1) return false;
    if (format !== "all" && (item.formatKind || "whole") !== format) return false;

    var over = isOverCapInMode(item, mode);
    var st = getBudgetStatus(item, mode);
    var p = getPrice(item, mode);
    if (budget === "within_cap") {
      if (over) return false;
      if (mode === "10n" && p === null) return false;
    }
    if (budget === "target" && st !== "target") return false;
    if (budget === "over_cap" && !over) return false;

    if (q) {
      var hay = [item.name, item.areaLabel, item.host, item.rooms, item.pros, item.source, item.formatLabel || ""].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  }

  function getFilteredListings() {
    var mode = state.windowMode;
    var list = DATA.listings.filter(function (it) { return matchesFilters(it); });
    list.sort(function (a, b) {
      var aAvail = isAvailableInMode(a, mode) ? 0 : 1;
      var bAvail = isAvailableInMode(b, mode) ? 0 : 1;
      if (aAvail !== bAvail) return aAvail - bAvail;
      var aOver = isOverCapInMode(a, mode) ? 1 : 0;
      var bOver = isOverCapInMode(b, mode) ? 1 : 0;
      if (aOver !== bOver) return aOver - bOver;

      if (state.sort === "price") {
        var pa = getPrice(a, mode);
        var pb = getPrice(b, mode);
        if (pa === null && pb === null) return a.rank - b.rank;
        if (pa === null) return 1;
        if (pb === null) return -1;
        return pa - pb;
      }
      if (state.sort === "dist") {
        return a.distKm - b.distKm;
      }
      return a.rank - b.rank;
    });
    return list;
  }

  /* Leaflet Map */
  function initMap() {
    if (typeof window.L === "undefined") return;
    var el = document.getElementById("map");
    if (!el) return;

    map = L.map(el, {
      center: [7.995, 98.335],
      zoom: 11,
      zoomControl: true,
      preferCanvas: false
    });

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19
    }).addTo(map);

    markerLayer = L.layerGroup().addTo(map);

    // Concert Venue Anchor (Lotus Arena 14.01)
    if (DATA.meta && Array.isArray(DATA.meta.concerts)) {
      DATA.meta.concerts.forEach(function (c) {
        if (typeof c.lat === "number" && typeof c.lng === "number") {
          var icon = L.divIcon({
            className: "",
            html: '<div class="venue-pin">' + esc(c.venue) + ' · ' + esc(c.date) + '</div>',
            iconSize: [140, 24],
            iconAnchor: [70, -6]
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

    var mode = state.windowMode;
    items.forEach(function (item) {
      if (typeof item.lat !== "number" || typeof item.lng !== "number") return;
      var bm = budgetMeta(item, mode);
      var isSel = item.id === state.selectedId;
      var p = getPrice(item, mode);
      var tipText = "#" + item.rank + (p ? " · " + fmtUsd(p) : "") + " · " + item.name;

      var icon = L.divIcon({
        className: "",
        html: '<div class="pinw"><span class="pin ' + bm.pinCls + (isSel ? " sel" : "") + '"></span></div>',
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      var m = L.marker([item.lat, item.lng], {
        icon: icon,
        zIndexOffset: isSel ? 500 : (bm.tone === "ok" ? 100 : 10)
      });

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
      m.setZIndexOffset(id === state.selectedId ? 500 : 50);
    });
  }

  function panToListing(item) {
    if (!map || !item || typeof item.lat !== "number" || typeof item.lng !== "number") return;
    var targetLatLng = L.latLng(item.lat, item.lng);
    if (!isMobile()) {
      // Slightly offset horizontally so pin sits cleanly between left (316px) and right (396px) panels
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
    var mode = state.windowMode;
    var onMapCount = items.filter(function (x) { return typeof x.lat === "number"; }).length;
    var priced = items.map(function (x) { return getPerPerson(x, mode); }).filter(function (v) { return typeof v === "number"; });
    var minPP = priced.length ? Math.min.apply(null, priced) : null;

    if (statShownEl) statShownEl.textContent = plural(items.length, "лот", "лота", "лотов");
    if (statOnmapEl) statOnmapEl.textContent = onMapCount + " на карте";
    if (statMinppEl) statMinppEl.textContent = minPP ? ("от " + fmtUsd(minPP) + "/чел.") : "по запросу";
    if (brandDatesEl) brandDatesEl.textContent = mode === "10n" ? "10–20.01" : "13–20.01";
    if (lpTotalEl) lpTotalEl.textContent = DATA.listings.length + " в базе";

    if (lvSubEl) {
      lvSubEl.textContent =
        plural(items.length, "вариант", "варианта", "вариантов") +
        " · окно " + (mode === "10n" ? "10–20.01 (10н)" : "13–20.01 (7н)") +
        " · цель ≤ $1 000 · буфер до $1 200";
    }

    // Update budget chip counts
    ["within_cap", "target", "over_cap"].forEach(function (b) {
      var el = document.querySelector('[data-count-budget="' + b + '"]');
      if (el) {
        el.textContent = DATA.listings.filter(function (it) {
          return matchesFilters(it, { budget: b });
        }).length;
      }
    });

    // Update format chip counts
    ["all", "whole", "hotel3"].forEach(function (f) {
      var el = document.querySelector('[data-count-format="' + f + '"]');
      if (el) {
        el.textContent = DATA.listings.filter(function (it) {
          return matchesFilters(it, { format: f });
        }).length;
      }
    });

    // Update area chip counts
    ["all", "bangtao_ct", "thalang", "kamala_surin", "naiyang", "east_center"].forEach(function (a) {
      var el = document.querySelector('[data-count-area="' + a + '"]');
      if (el) {
        el.textContent = DATA.listings.filter(function (it) {
          return matchesFilters(it, { area: a });
        }).length;
      }
    });

    // Mobile active filter indicator dot
    if (mobFilterDotEl) {
      var hasCustom = state.area !== "all" || state.budget !== "within_cap" || state.format !== "all" || Boolean(state.query.trim());
      mobFilterDotEl.hidden = !hasCustom;
    }
  }

  function syncButtons() {
    document.querySelectorAll("[data-window]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-window") === state.windowMode ? "true" : "false");
    });
    document.querySelectorAll("[data-area]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-area") === state.area ? "true" : "false");
    });
    document.querySelectorAll("[data-budget]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-budget") === state.budget ? "true" : "false");
    });
    document.querySelectorAll("[data-format]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-format") === state.format ? "true" : "false");
    });
    document.querySelectorAll("[data-switch-view]").forEach(function (b) {
      if (b.classList.contains("vsw-btn")) {
        b.setAttribute("aria-pressed", b.getAttribute("data-switch-view") === state.view ? "true" : "false");
      }
    });
  }

  /* Inspector (Right Floating Panel / Mobile Sheet) */
  function renderInspector(items) {
    if (!inspectorEl || !inspectorBodyEl) return;
    if (!state.selectedId) {
      inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
      return;
    }

    var idxInList = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === state.selectedId) {
        idxInList = i;
        break;
      }
    }
    var item = idxInList >= 0 ? items[idxInList] : DATA.listings.find(function (x) { return x.id === state.selectedId; });
    if (!item) {
      inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
      return;
    }

    var mode = state.windowMode;
    var p = getPrice(item, mode);
    var pp = getPerPerson(item, mode);
    var bm = budgetMeta(item, mode);
    var url = getUrl(item, mode);
    var ctaLabel = item.comboRooms
      ? "Номер 1 на Airbnb"
      : (item.sourceKind === "airbnb" ? "Открыть на Airbnb" : "Открыть в каталоге");
    var gmapsUrl = (typeof item.lat === "number" && typeof item.lng === "number")
      ? "https://www.google.com/maps?q=" + item.lat + "," + item.lng
      : "";
    var ratingStr = item.reviews ? ("★ " + item.rating + " (" + item.reviews + ")") : item.rating;

    var photos = Array.isArray(item.photos) ? item.photos : [];
    var pIdx = state.photoIdx[item.id] || 0;
    if (pIdx >= photos.length) pIdx = 0;
    var room = photos.length ? photoLabel(photos[pIdx]) : "";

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
          '<span>' + (room ? esc(room) + " · " : "") + (pIdx + 1) + " / " + photos.length + '</span>' +
          '<div class="rp-mdots" aria-hidden="true">' + dotsHtml + '</div>' +
        '</div>';
    } else {
      mediaHtml =
        '<div class="rp-media-direct">' +
          '<strong>Прямой каталог агентства</strong>' +
          '<span>Ждём живую январскую ставку и видеообзор · ориентир ≤ $1 200 all-in</span>' +
        '</div>';
    }

    var price7Str = item.price7
      ? (fmtUsd(item.price7) +
          (item.price7Thb ? " (" + fmtThb(item.price7Thb) + ")" : "") +
          " · " + fmtUsd(item.perPerson7) + "/чел." +
          (item.price7Orig ? " · было " + fmtUsd(item.price7Orig) : ""))
      : "Занято / по запросу";
    var price10Str = item.price10
      ? (fmtUsd(item.price10) + " (" + fmtUsd(item.perPerson10) + "/чел.)")
      : (item.exact7n ? "Проверено на 7н (13–20.01)" : "Занято / по запросу");

    var comboHtml = "";
    if (Array.isArray(item.comboRooms) && item.comboRooms.length) {
      comboHtml =
        '<div class="rfact"><span class="rfact-k">3 номера</span><span class="rfact-v"><span class="rp-combo">' +
          item.comboRooms.map(function (r) {
            return (
              '<a class="rp-combo-link" href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">' +
                esc(r.room) + " · " + esc(fmtUsd(r.price7)) + " ↗" +
              '</a>'
            );
          }).join("") +
        '</span></span></div>';
    }

    var tagsHtml =
      '<span class="rtag"><span class="cdot cdot-' + esc(bm.tone) + '" aria-hidden="true"></span>' +
        (p ? esc(fmtUsd(p)) + " · " + esc(bm.label) : esc(bm.label)) +
      '</span>' +
      (pp ? '<span class="rtag">' + esc(fmtUsd(pp)) + '/чел. · ' + (mode === "10n" ? "10н" : "7н") + '</span>' : "") +
      '<span class="rtag">' + esc(ratingStr) + '</span>' +
      '<span class="rtag">#' + item.rank + ' · ' + esc(item.formatLabel || item.tierLabel) + '</span>';

    inspectorBodyEl.innerHTML =
      '<div class="rp-hd">' +
        '<div class="rp-titles">' +
          '<h2 class="rp-title">' + esc(item.name) + '</h2>' +
          '<div class="rp-sub">' + esc(item.areaLabel) + ' · ' + esc(fmtKm(item.distKm)) + ' до Lotus Arena</div>' +
        '</div>' +
        '<button type="button" class="rp-x" id="rp-close" aria-label="Закрыть карточку">' +
          '<svg class="ic" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
        '</button>' +
      '</div>' +
      '<div class="rp-acts">' +
        '<a class="btn-main" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' +
          esc(ctaLabel) +
          '<svg class="ic" style="width:15px;height:15px" viewBox="0 0 24 24"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>' +
        '</a>' +
        (gmapsUrl
          ? '<a class="btn-ic" href="' + esc(gmapsUrl) + '" target="_blank" rel="noopener noreferrer" title="Открыть точку в Google Maps" aria-label="Google Maps">' +
              '<svg class="ic" viewBox="0 0 24 24"><path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>' +
            '</a>'
          : "") +
        '<button type="button" class="btn-ic" id="rp-copy-link" title="Скопировать ссылку на вариант" aria-label="Скопировать ссылку">' +
          '<svg class="ic" viewBox="0 0 24 24"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>' +
        '</button>' +
        '<button type="button" class="btn-ic" data-step-lot="-1"' + (items.length < 2 ? " disabled" : "") + ' title="Предыдущий" aria-label="Предыдущий вариант">' +
          '<svg class="ic" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg>' +
        '</button>' +
        '<button type="button" class="btn-ic" data-step-lot="1"' + (items.length < 2 ? " disabled" : "") + ' title="Следующий" aria-label="Следующий вариант">' +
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
        '<div class="rfact"><span class="rfact-k">7 ночей</span><span class="rfact-v">' + esc(price7Str) + '</span></div>' +
        '<div class="rfact"><span class="rfact-k">10 ночей</span><span class="rfact-v">' + esc(price10Str) + '</span></div>' +
        comboHtml +
        '<div class="rfact"><span class="rfact-k">Комнаты</span><span class="rfact-v">' + esc(item.rooms) + '</span></div>' +
        '<div class="rfact"><span class="rfact-k">Свет</span><span class="rfact-v"><span class="cdot cdot-' + esc(item.elecTone) + '"></span><span>' + esc(item.elecShort) + '</span></span></div>' +
        '<div class="rfact"><span class="rfact-k">Депозит</span><span class="rfact-v"><span class="cdot cdot-' + esc(item.depositTone) + '"></span><span>' + esc(item.depositShort) + '</span></span></div>' +
        '<div class="rfact"><span class="rfact-k">Хост</span><span class="rfact-v">' + esc(item.host) + ' · ' + esc(item.source) + '</span></div>' +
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
      var emptyMsg = state.windowMode === "10n" && state.budget !== "over_cap"
        ? "Бюджетные лоты до $1 200 проверены на 7 ночей (13–20.01). На 10 ночей варианты доступны в фильтре «Выше $1 200»."
        : "По выбранным фильтрам вариантов нет";
      var emptyAction = state.windowMode === "10n" && state.budget !== "over_cap"
        ? '<button type="button" class="chip" id="show-overcap-btn">Показать варианты выше $1 200</button>'
        : '<button type="button" class="chip" id="reset-filters-btn">Сбросить фильтры</button>';
      listGridEl.innerHTML =
        '<div class="lv-empty">' +
          '<p>' + emptyMsg + '</p>' +
          emptyAction +
        '</div>';
      return;
    }

    var mode = state.windowMode;
    listGridEl.innerHTML = items.map(function (item) {
      var p = getPrice(item, mode);
      var pp = getPerPerson(item, mode);
      var bm = budgetMeta(item, mode);
      var avail = isAvailableInMode(item, mode);
      var over = isOverCapInMode(item, mode);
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
          dotsHtml;
      } else {
        mediaHtml = '<div class="lcard-placeholder"><strong>' + esc(item.source) + '</strong><span>Прямой каталог · ждём январскую ставку</span></div>';
      }

      var origHtml = (mode === "7n" && item.price7Orig)
        ? '<span class="lcard-orig">' + esc(fmtUsd(item.price7Orig)) + '</span>'
        : "";
      var priceHtml = p
        ? '<div><span class="lcard-usd">' + esc(fmtUsd(p)) + '</span>' + origHtml + '<span class="lcard-pp">' + esc(fmtUsd(pp)) + '/чел.</span></div>'
        : '<span class="lcard-pp" style="margin:0">' + esc(item.priceNote || bm.label) + '</span>';

      return (
        '<article class="lcard' + (isSel ? " is-sel" : "") + (!avail || over ? " is-dim" : "") + '"' +
          ' data-select-lot="' + esc(item.id) + '"' +
          ' data-note-card="' + esc(item.id) + '"' +
          ' data-note-title="#' + item.rank + ' ' + esc(item.name) + '">' +
          '<div class="lcard-media" data-lot-id="' + esc(item.id) + '">' + mediaHtml + '</div>' +
          '<div class="lcard-body">' +
            '<div class="lcard-meta">' +
              '<span>#' + item.rank + ' · ' + esc(item.areaLabel) + ' · ' + esc(fmtKm(item.distKm)) + '</span>' +
              '<span>' + esc(ratingStr) + '</span>' +
            '</div>' +
            '<h3 class="lcard-title">' + esc(item.name) + '</h3>' +
            '<div class="lcard-price">' +
              priceHtml +
              '<span class="lcard-flag"><span class="cdot cdot-' + esc(bm.tone) + '"></span>' + esc(bm.label) + '</span>' +
            '</div>' +
            '<p class="lcard-pros">' + esc(item.pros) + '</p>' +
          '</div>' +
        '</article>'
      );
    }).join("");
  }

  /* Agencies View */
  function fmtTimeShort(iso) {
    if (!iso) return "";
    var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
    if (!m) return iso;
    return m[3] + "." + m[2] + " · " + m[4] + " ICT";
  }

  function renderAgencies(payload) {
    if (!agenciesContentEl || !payload) return;
    if (agenciesUpdatedEl && payload.updated_at) {
      agenciesUpdatedEl.textContent = "Обновлено " + fmtTimeShort(payload.updated_at);
    }

    var talks = Array.isArray(payload.talks) ? payload.talks : [];
    var waList = Array.isArray(payload.wa_delivered) ? payload.wa_delivered : [];
    var tgList = Array.isArray(payload.tg_delivered) ? payload.tg_delivered : [];
    var stats = payload.stats || {
      wa_delivered: waList.length,
      tg_delivered: tgList.length,
      replied: talks.length
    };

    if (lpAgenciesLinkEl) {
      lpAgenciesLinkEl.textContent = "Статус агентств" + (talks.length ? " (" + talks.length + ")" : "");
    }

    var talksHtml = talks.length
      ? talks.map(function (t) {
          return (
            '<div class="ag-talk">' +
              '<div class="ag-talk-top">' +
                '<span class="ag-talk-name">' + esc(t.name) + '</span>' +
                '<span class="ag-talk-st"><span class="cdot cdot-' + esc(t.tone || "neutral") + '"></span>' + esc(t.status_label || "В работе") + '</span>' +
              '</div>' +
              '<div class="ag-talk-sum">' + esc(t.summary) + '</div>' +
              '<div class="ag-talk-meta">' + esc(t.channel) + (t.contact ? " · " + esc(t.contact) : "") + (t.last_reply_at ? " · " + esc(fmtTimeShort(t.last_reply_at)) : "") + '</div>' +
            '</div>'
          );
        }).join("")
      : '<div class="ag-talk-sum">Живых ответов от агентств пока нет — новые предложения появятся здесь после синхронизации.</div>';

    var queueHtml = [];
    var extraWa = 0;
    tgList.forEach(function (x) {
      var clean = String(x.name || "").replace(/\s*\([^)]*\)\s*$/, "").trim() || x.name;
      queueHtml.push('<span class="ag-qitem"><span class="ag-qch">TG</span><span>' + esc(clean) + '</span></span>');
    });
    waList.forEach(function (x) {
      var raw = String(x.name || "");
      if (raw.indexOf("R145") !== -1) { extraWa += 1; return; }
      var clean = raw.replace(/\s*\([^)]*\)\s*$/, "").trim() || raw;
      queueHtml.push('<span class="ag-qitem"><span class="ag-qch">WA</span><span>' + esc(clean) + '</span></span>');
    });
    if (extraWa > 0) {
      queueHtml.push('<span class="ag-qitem"><span class="ag-qch">WA</span><span>Ещё ' + extraWa + ' локальных агентств</span></span>');
    }

    agenciesContentEl.innerHTML =
      '<div class="ag-card">' +
        '<div class="ag-hd"><span>Ответы и диалоги</span><span class="ag-meta">' + talks.length + ' в работе</span></div>' +
        '<div class="ag-talks">' + talksHtml + '</div>' +
      '</div>' +
      '<div class="ag-card">' +
        '<div class="ag-hd"><span>Отправленные запросы</span><span class="ag-meta">' + (stats.wa_delivered + stats.tg_delivered) + ' доставлено</span></div>' +
        '<div class="ag-stats">' +
          '<div><div class="ag-num">' + stats.tg_delivered + '</div><div class="ag-lbl">Telegram</div></div>' +
          '<div><div class="ag-num">' + stats.wa_delivered + '</div><div class="ag-lbl">WhatsApp</div></div>' +
          '<div><div class="ag-num">' + stats.replied + '</div><div class="ag-lbl">Ответили</div></div>' +
        '</div>' +
        '<div class="ag-queue">' + queueHtml.join("") + '</div>' +
      '</div>';
  }

  function loadLiveTalks() {
    renderAgencies(DATA.fallbackTalks);
    if (typeof fetch !== "function" || location.protocol === "file:") return;
    fetch("talks.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (json) { if (json && typeof json === "object") renderAgencies(json); })
      .catch(function () {});
  }

  /* View & Selection State */
  function setView(v) {
    state.view = v;
    document.body.setAttribute("data-view", v);
    if (listViewEl) listViewEl.hidden = v !== "list";
    if (agenciesViewEl) agenciesViewEl.hidden = v !== "agencies";
    if (v === "agencies" && inspectorEl) {
      inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
    } else if (v === "list" && inspectorEl) {
      state.selectedId = null;
      inspectorEl.hidden = true;
      document.body.classList.remove("has-inspector");
      updatePinSelection();
      renderList(getFilteredListings());
    } else if (v === "map" && map) {
      setTimeout(function () { map.invalidateSize(); }, 60);
      if (state.selectedId && !isMobile()) {
        renderInspector(getFilteredListings());
      }
    }
    if (leftPanelEl) leftPanelEl.classList.remove("is-open");
    syncButtons();
  }

  function selectListing(id, opts) {
    state.selectedId = id;
    var items = getFilteredListings();
    renderInspector(items);
    updatePinSelection();
    renderList(items);

    var item = DATA.listings.find(function (x) { return x.id === id; });
    if (item && opts && opts.pan && state.view === "map") {
      panToListing(item);
    }
    try {
      var hashPart = "#lot=" + encodeURIComponent(id);
      history.replaceState(null, "", location.pathname + location.search + hashPart);
    } catch (e) {}
  }

  function stepPhoto(lotId, delta) {
    var item = DATA.listings.find(function (x) { return x.id === lotId; });
    if (!item || !item.photos || item.photos.length < 2) return;
    var cur = state.photoIdx[lotId] || 0;
    var next = (cur + delta + item.photos.length) % item.photos.length;
    state.photoIdx[lotId] = next;
    preloadNeighbors(item.photos, next);

    // Update list card preview in-place without re-rendering whole grid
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

    if (state.selectedId === lotId) {
      renderInspector(getFilteredListings());
    }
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
      if (!stillIn && !isMobile() && items.length) {
        state.selectedId = items[0].id;
      }
      if (state.view !== "agencies") {
        renderInspector(items);
      }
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
      return (
        '<button type="button" class="lb-thumb' + (i === idx ? " is-active" : "") + '" data-lb-idx="' + i + '">' +
          '<img src="' + esc(src) + '" alt="" loading="lazy">' +
        '</button>'
      );
    }).join("");
  }

  function updateLightbox() {
    if (!state.lightbox) return;
    var item = state.lightbox.item;
    var idx = state.lightbox.idx;
    var room = photoLabel(item.photos[idx]);
    lbImgEl.src = item.photos[idx];
    lbImgEl.alt = item.name;
    lbCapEl.textContent = (idx + 1) + " / " + item.photos.length + (room ? " · " + room : "") + " · " + item.name;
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
    var winBtn = ev.target.closest("[data-window]");
    if (winBtn) {
      state.windowMode = winBtn.getAttribute("data-window");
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
      state.area = "all";
      state.budget = "within_cap";
      state.format = "all";
      state.query = "";
      if (searchInputEl) searchInputEl.value = "";
      renderAll();
      return;
    }

    if (ev.target.closest("#show-overcap-btn")) {
      state.budget = "over_cap";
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

  // Check #lot=... hash or open #1 on desktop by default (exact 3up places feel)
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
  loadLiveTalks();
})();
