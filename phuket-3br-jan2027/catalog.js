(function () {
  "use strict";

  var DATA = window.PHUKET_CATALOG_DATA;
  if (!DATA || !Array.isArray(DATA.listings)) return;

  var state = {
    windowMode: "7n", // "7n" | "10n"
    area: "all",      // "all" | "bangtao" | "cherngtalay" | "surin" | "kamala"
    tier: "all",      // "all" | "1" | "2" | "3"
    sort: "rank",     // "rank" | "price" | "dist"
    photoIdx: {},
    lightbox: null
  };

  var gridEl = document.getElementById("catalog-grid");
  var countEl = document.getElementById("results-count");
  var windowSummaryEl = document.getElementById("window-summary");
  var kpiAvailableEl = document.getElementById("kpi-available");
  var kpiRangeEl = document.getElementById("kpi-range");
  var kpiPerPersonEl = document.getElementById("kpi-per-person");
  var agenciesWrapEl = document.getElementById("agencies-content");
  var agenciesUpdatedEl = document.getElementById("agencies-updated");
  var sortSelectEl = document.getElementById("sort-select");

  var lbEl = document.getElementById("lightbox");
  var lbImgEl = document.getElementById("lightbox-img");
  var lbCapEl = document.getElementById("lightbox-caption");
  var lbPrevEl = document.getElementById("lightbox-prev");
  var lbNextEl = document.getElementById("lightbox-next");
  var lbCloseEl = document.getElementById("lightbox-close");

  function fmtUsd(n) {
    if (typeof n !== "number" || !isFinite(n)) return "";
    return "$" + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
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

  function getPrice(item, mode) {
    return mode === "10n" ? item.price10 : item.price7;
  }

  function getPerPerson(item, mode) {
    return mode === "10n" ? item.perPerson10 : item.perPerson7;
  }

  function getUrl(item, mode) {
    return mode === "10n" ? (item.url10 || item.url7) : item.url7;
  }

  function isAvailableInMode(item, mode) {
    if (item.sourceKind === "agency") return true;
    return getPrice(item, mode) !== null;
  }

  function computeWindowKpis() {
    var mode = state.windowMode;
    var priced = DATA.listings.filter(function (x) {
      return getPrice(x, mode) !== null;
    });
    var withinCap = priced.filter(function (x) {
      return getPrice(x, mode) <= DATA.meta.budgetCapUsd;
    });
    var prices = priced.map(function (x) { return getPrice(x, mode); });
    var minP = prices.length ? Math.min.apply(null, prices) : 0;
    var maxP = prices.length ? Math.max.apply(null, prices) : 0;
    var minPP = priced.length
      ? Math.min.apply(null, priced.map(function (x) { return getPerPerson(x, mode); }))
      : 0;

    if (kpiAvailableEl) {
      kpiAvailableEl.textContent = priced.length + " из " + DATA.listings.length;
    }
    if (kpiRangeEl) {
      kpiRangeEl.textContent = priced.length ? (fmtUsd(minP) + " – " + fmtUsd(maxP)) : "По запросу";
    }
    if (kpiPerPersonEl) {
      kpiPerPersonEl.textContent = priced.length ? ("от " + fmtUsd(minPP) + "/чел.") : "—";
    }
    if (windowSummaryEl) {
      if (mode === "7n") {
        windowSummaryEl.textContent =
          "Окно 13–20.01 (7 ночей): " + withinCap.length + " лотов в лимите до $2 000 · оба концерта внутри окна";
      } else {
        windowSummaryEl.textContent =
          "Окно 10–20.01 (10 ночей): " + priced.length + " свободных на Airbnb (" + withinCap.length + " в лимите до $2 000)";
      }
    }
  }

  function filteredListings() {
    var mode = state.windowMode;
    var list = DATA.listings.filter(function (item) {
      if (state.area !== "all" && item.areas.indexOf(state.area) === -1) return false;
      if (state.tier !== "all" && String(item.tier) !== state.tier) return false;
      return true;
    });

    list.sort(function (a, b) {
      var aAvail = isAvailableInMode(a, mode) ? 0 : 1;
      var bAvail = isAvailableInMode(b, mode) ? 0 : 1;
      if (aAvail !== bAvail) return aAvail - bAvail;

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

  function renderPriceBlock(item) {
    var mode = state.windowMode;
    var price = getPrice(item, mode);
    var pp = getPerPerson(item, mode);
    var cap = DATA.meta.budgetCapUsd;

    if (item.sourceKind === "agency") {
      return (
        '<div class="price-row">' +
          '<div class="price-note">' + esc(item.priceNote) + '</div>' +
        '</div>'
      );
    }

    if (price === null) {
      var otherLabel = mode === "10n"
        ? "Занято на 10–20.01 · 7н: " + fmtUsd(item.price7) + " (" + fmtUsd(item.perPerson7) + "/чел.)"
        : "Только окно 10–20.01 · 10н: " + fmtUsd(item.price10) + " (" + fmtUsd(item.perPerson10) + "/чел.)";
      return (
        '<div class="price-row">' +
          '<div class="price-note">' + esc(otherLabel) + '</div>' +
        '</div>'
      );
    }

    var overBudget = price > cap;
    var flagHtml = overBudget
      ? '<span class="price-flag"><span class="dot dot-bad" aria-hidden="true"></span>Выше $2 000</span>'
      : '<span class="price-flag"><span class="dot dot-ok" aria-hidden="true"></span>В бюджете</span>';

    return (
      '<div class="price-row">' +
        '<div class="price-main" data-numeric="true">' +
          '<span class="price-total">' + esc(fmtUsd(price)) + '</span>' +
          '<span class="price-split">' + esc(fmtUsd(pp)) + '/чел. · ' + (mode === "10n" ? "10н" : "7н") + '</span>' +
        '</div>' +
        flagHtml +
      '</div>'
    );
  }

  function renderMedia(item) {
    if (!item.photos || !item.photos.length) {
      return (
        '<div class="lot-media lot-media-direct">' +
          '<div class="direct-top">' +
            '<span>#' + item.rank + ' · ' + esc(item.tierLabel) + '</span>' +
            '<span>' + esc(item.source) + '</span>' +
          '</div>' +
          '<div class="direct-mid">' +
            '<div class="direct-title">Прямой каталог агентства</div>' +
            '<div class="direct-sub">Запрашиваем живую ставку на январь и свежее видео комнат</div>' +
          '</div>' +
          '<div class="direct-top">' +
            '<span>' + esc(item.areaLabel) + '</span>' +
            '<span>' + esc(fmtKm(item.distKm)) + ' до Lotus Arena</span>' +
          '</div>' +
        '</div>'
      );
    }

    var idx = state.photoIdx[item.id] || 0;
    var total = item.photos.length;
    var dotsHtml = item.photos.map(function (_p, i) {
      return '<span class="media-dot' + (i === idx ? " is-active" : "") + '"></span>';
    }).join("");

    var badgeText = "#" + item.rank + " · " + item.tierLabel + (item.tag ? " · " + item.tag : "");

    return (
      '<div class="lot-media" data-lot-id="' + esc(item.id) + '">' +
        '<button type="button" class="lot-photo-btn" data-action="lightbox" data-lot-id="' + esc(item.id) + '" aria-label="Открыть фото: ' + esc(item.name) + '">' +
          '<img class="lot-photo" src="' + esc(item.photos[idx]) + '" alt="' + esc(item.name) + '" loading="lazy" decoding="async">' +
        '</button>' +
        '<span class="media-rank">' + esc(badgeText) + '</span>' +
        (total > 1
          ? '<div class="media-nav">' +
              '<button type="button" class="media-arrow" data-action="prev-photo" data-lot-id="' + esc(item.id) + '" aria-label="Предыдущее фото">' +
                '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>' +
              '</button>' +
              '<button type="button" class="media-arrow" data-action="next-photo" data-lot-id="' + esc(item.id) + '" aria-label="Следующее фото">' +
                '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>' +
              '</button>' +
            '</div>' +
            '<div class="media-dots" aria-hidden="true">' + dotsHtml + '</div>' +
            '<span class="media-counter">' + (idx + 1) + '/' + total + '</span>'
          : "") +
      '</div>'
    );
  }

  function renderCard(item) {
    var mode = state.windowMode;
    var avail = isAvailableInMode(item, mode);
    var url = getUrl(item, mode);
    var ratingStr = item.reviews
      ? item.rating + " (" + item.reviews + ")"
      : item.rating;

    var ctaLabel = item.sourceKind === "airbnb"
      ? "Открыть на Airbnb"
      : "Открыть в каталоге";

    var secondaryBtn = "";
    if (item.contactUrl) {
      secondaryBtn =
        '<a class="btn-secondary" href="' + esc(item.contactUrl) + '" target="_blank" rel="noopener noreferrer">' +
          esc(item.contactLabel || "Контакт") +
        '</a>';
    }

    return (
      '<article class="lot-card' + (avail ? "" : " is-unavailable") + '"' +
        ' data-note-card="' + esc(item.id) + '"' +
        ' data-note-title="#' + item.rank + ' ' + esc(item.name) + '"' +
        ' data-surface="grouped">' +
        renderMedia(item) +
        '<div class="lot-body">' +
          '<div class="lot-top">' +
            '<div class="lot-meta-line">' +
              '<span>' + esc(item.areaLabel) + ' · ' + esc(fmtKm(item.distKm)) + ' до Lotus Arena</span>' +
              '<span>' + esc(ratingStr) + '</span>' +
            '</div>' +
            '<h2 class="lot-title">' + esc(item.name) + '</h2>' +
            '<div class="lot-rooms">' + esc(item.rooms) + ' · ' + esc(item.host) + '</div>' +
          '</div>' +
          renderPriceBlock(item) +
          '<div class="lot-facts">' +
            '<div class="fact-row">' +
              '<span class="fact-k">Свет</span>' +
              '<span class="fact-v"><span class="dot dot-' + esc(item.elecTone) + '" aria-hidden="true"></span><span>' + esc(item.elecShort) + '</span></span>' +
            '</div>' +
            '<div class="fact-row">' +
              '<span class="fact-k">Депозит</span>' +
              '<span class="fact-v"><span class="dot dot-' + esc(item.depositTone) + '" aria-hidden="true"></span><span>' + esc(item.depositShort) + '</span></span>' +
            '</div>' +
          '</div>' +
          '<div class="lot-notes">' +
            '<div class="note-line"><span class="note-k">Плюсы</span><span class="note-v">' + esc(item.pros) + '</span></div>' +
            '<div class="note-line"><span class="note-k">Риски</span><span class="note-v">' + esc(item.risks) + '</span></div>' +
          '</div>' +
          '<div class="lot-actions">' +
            '<a class="btn-primary" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' +
              esc(ctaLabel) +
              '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>' +
            '</a>' +
            secondaryBtn +
          '</div>' +
        '</div>' +
      '</article>'
    );
  }

  function renderCatalog() {
    computeWindowKpis();
    var items = filteredListings();
    if (countEl) {
      countEl.textContent = "Показано " + items.length + " из " + DATA.listings.length;
    }

    if (!items.length) {
      gridEl.innerHTML =
        '<div class="empty-state" style="grid-column: 1 / -1;">' +
          '<p>По выбранным фильтрам лотов нет</p>' +
          '<button type="button" class="btn-secondary" id="reset-filters-btn">Сбросить фильтры</button>' +
        '</div>';
      var resetBtn = document.getElementById("reset-filters-btn");
      if (resetBtn) {
        resetBtn.addEventListener("click", function () {
          state.area = "all";
          state.tier = "all";
          syncFilterButtons();
          renderCatalog();
        });
      }
      return;
    }

    gridEl.innerHTML = items.map(renderCard).join("");
  }

  function syncFilterButtons() {
    document.querySelectorAll("[data-window]").forEach(function (btn) {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-window") === state.windowMode ? "true" : "false");
    });
    document.querySelectorAll("[data-area]").forEach(function (btn) {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-area") === state.area ? "true" : "false");
    });
    document.querySelectorAll("[data-tier]").forEach(function (btn) {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-tier") === state.tier ? "true" : "false");
    });
  }

  function stepPhoto(lotId, delta) {
    var item = DATA.listings.find(function (x) { return x.id === lotId; });
    if (!item || !item.photos || item.photos.length < 2) return;
    var cur = state.photoIdx[lotId] || 0;
    var next = (cur + delta + item.photos.length) % item.photos.length;
    state.photoIdx[lotId] = next;

    var mediaEl = gridEl.querySelector('.lot-media[data-lot-id="' + lotId + '"]');
    if (!mediaEl) return;
    var img = mediaEl.querySelector(".lot-photo");
    if (img) img.src = item.photos[next];
    var counter = mediaEl.querySelector(".media-counter");
    if (counter) counter.textContent = (next + 1) + "/" + item.photos.length;
    var dots = mediaEl.querySelectorAll(".media-dot");
    dots.forEach(function (d, i) {
      d.classList.toggle("is-active", i === next);
    });
  }

  function openLightbox(lotId) {
    var item = DATA.listings.find(function (x) { return x.id === lotId; });
    if (!item || !item.photos || !item.photos.length) return;
    var idx = state.photoIdx[lotId] || 0;
    state.lightbox = { item: item, idx: idx };
    updateLightbox();
    lbEl.hidden = false;
    document.body.style.overflow = "hidden";
    if (lbCloseEl) lbCloseEl.focus();
  }

  function updateLightbox() {
    if (!state.lightbox) return;
    var item = state.lightbox.item;
    var idx = state.lightbox.idx;
    lbImgEl.src = item.photos[idx];
    lbImgEl.alt = item.name;
    lbCapEl.textContent = "#" + item.rank + " " + item.name + " · " + (idx + 1) + " / " + item.photos.length;
    var multi = item.photos.length > 1;
    lbPrevEl.hidden = !multi;
    lbNextEl.hidden = !multi;
  }

  function closeLightbox() {
    state.lightbox = null;
    lbEl.hidden = true;
    document.body.style.overflow = "";
  }

  function stepLightbox(delta) {
    if (!state.lightbox) return;
    var photos = state.lightbox.item.photos;
    if (photos.length < 2) return;
    state.lightbox.idx = (state.lightbox.idx + delta + photos.length) % photos.length;
    state.photoIdx[state.lightbox.item.id] = state.lightbox.idx;
    updateLightbox();
    stepPhoto(state.lightbox.item.id, 0);
  }

  function fmtTimeShort(iso) {
    if (!iso) return "";
    var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
    if (!m) return iso;
    return m[3] + "." + m[2] + " · " + m[4] + " ICT";
  }

  function renderAgencies(payload) {
    if (!agenciesWrapEl || !payload) return;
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

    var talksHtml = talks.length
      ? talks.map(function (t) {
          var optsHtml = "";
          if (Array.isArray(t.options) && t.options.length) {
            optsHtml = '<div class="talk-meta">Предложено вариантов: ' + t.options.length + '</div>';
          }
          return (
            '<div class="talk-item">' +
              '<div class="talk-head">' +
                '<span class="talk-name">' + esc(t.name) + '</span>' +
                '<span class="talk-status"><span class="dot dot-' + esc(t.tone || "neutral") + '" aria-hidden="true"></span>' + esc(t.status_label || "В работе") + '</span>' +
              '</div>' +
              '<div class="talk-summary">' + esc(t.summary) + '</div>' +
              optsHtml +
              '<div class="talk-meta">' + esc(t.channel) + (t.contact ? " · " + esc(t.contact) : "") + (t.last_reply_at ? " · " + esc(fmtTimeShort(t.last_reply_at)) : "") + '</div>' +
            '</div>'
          );
        }).join("")
      : '<div class="talk-summary">Живых ответов от агентств пока нет — новые предложения появятся здесь автоматически после синхронизации.</div>';

    var queueItems = [];
    var extraWaCount = 0;
    tgList.forEach(function (x) {
      var cleanName = String(x.name || "").replace(/\s*\([^)]*\)\s*$/, "").trim() || x.name;
      queueItems.push('<span class="queue-item"><span class="queue-ch">TG</span><span>' + esc(cleanName) + '</span></span>');
    });
    waList.forEach(function (x) {
      var rawName = String(x.name || "");
      if (rawName.indexOf("R145") !== -1) {
        extraWaCount += 1;
        return;
      }
      var cleanName = rawName.replace(/\s*\([^)]*\)\s*$/, "").trim() || rawName;
      queueItems.push('<span class="queue-item"><span class="queue-ch">WA</span><span>' + esc(cleanName) + '</span></span>');
    });
    if (extraWaCount > 0) {
      queueItems.push('<span class="queue-item"><span class="queue-ch">WA</span><span>Ещё ' + extraWaCount + ' локальных агентств</span></span>');
    }

    agenciesWrapEl.innerHTML =
      '<div class="panel-block" data-surface="grouped">' +
        '<div class="panel-subhead">' +
          '<span>Ответы и дожимы</span>' +
          '<span class="panel-submeta">' + talks.length + ' в диалоге</span>' +
        '</div>' +
        '<div class="talk-list">' + talksHtml + '</div>' +
      '</div>' +
      '<div class="panel-block" data-surface="grouped">' +
        '<div class="panel-subhead">' +
          '<span>Отправленные запросы (Волна 1–2)</span>' +
          '<span class="panel-submeta">' + (stats.wa_delivered + stats.tg_delivered) + ' доставлено</span>' +
        '</div>' +
        '<div class="outreach-stats" data-numeric="true">' +
          '<div><div class="outreach-num">' + stats.tg_delivered + '</div><div class="outreach-lbl">Telegram</div></div>' +
          '<div><div class="outreach-num">' + stats.wa_delivered + '</div><div class="outreach-lbl">WhatsApp</div></div>' +
          '<div><div class="outreach-num">' + stats.replied + '</div><div class="outreach-lbl">Ответили</div></div>' +
        '</div>' +
        '<div class="queue-list">' + queueItems.join("") + '</div>' +
      '</div>';
  }

  function loadLiveTalks() {
    renderAgencies(DATA.fallbackTalks);
    if (typeof fetch !== "function" || location.protocol === "file:") return;
    fetch("talks.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (json) {
        if (json && typeof json === "object") renderAgencies(json);
      })
      .catch(function () {});
  }

  /* Event Wiring */
  document.addEventListener("click", function (ev) {
    var winBtn = ev.target.closest("[data-window]");
    if (winBtn) {
      state.windowMode = winBtn.getAttribute("data-window");
      syncFilterButtons();
      renderCatalog();
      return;
    }

    var areaBtn = ev.target.closest("[data-area]");
    if (areaBtn) {
      state.area = areaBtn.getAttribute("data-area");
      syncFilterButtons();
      renderCatalog();
      return;
    }

    var tierBtn = ev.target.closest("[data-tier]");
    if (tierBtn) {
      state.tier = tierBtn.getAttribute("data-tier");
      syncFilterButtons();
      renderCatalog();
      return;
    }

    var actBtn = ev.target.closest("[data-action]");
    if (actBtn) {
      var act = actBtn.getAttribute("data-action");
      var lotId = actBtn.getAttribute("data-lot-id");
      if (act === "prev-photo") {
        ev.preventDefault();
        stepPhoto(lotId, -1);
      } else if (act === "next-photo") {
        ev.preventDefault();
        stepPhoto(lotId, 1);
      } else if (act === "lightbox") {
        openLightbox(lotId);
      }
    }
  });

  if (sortSelectEl) {
    sortSelectEl.addEventListener("change", function () {
      state.sort = sortSelectEl.value;
      renderCatalog();
    });
  }

  if (lbCloseEl) lbCloseEl.addEventListener("click", closeLightbox);
  if (lbPrevEl) lbPrevEl.addEventListener("click", function () { stepLightbox(-1); });
  if (lbNextEl) lbNextEl.addEventListener("click", function () { stepLightbox(1); });
  if (lbEl) {
    lbEl.addEventListener("click", function (ev) {
      if (ev.target === lbEl) closeLightbox();
    });
  }

  document.addEventListener("keydown", function (ev) {
    if (!state.lightbox) return;
    if (ev.key === "Escape") closeLightbox();
    else if (ev.key === "ArrowLeft") stepLightbox(-1);
    else if (ev.key === "ArrowRight") stepLightbox(1);
  });

  syncFilterButtons();
  renderCatalog();
  loadLiveTalks();
})();
