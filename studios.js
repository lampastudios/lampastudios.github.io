/*
 * Voice Studios: невеликий плагін для Lampa/Lumio.
 * Підслуховує відповіді балансерів (сторінки зі списком озвучень) і запам'ятовує всі студії фільму.
 * Коли глядач вмикає фільм у зовнішньому плеєрі Voice, передає всі студії як список якостей.
 * Voice показує цей список і зберігає позицію при перемиканні студії.
 * Файл online.js не змінюється; порядок завантаження плагінів не важливий.
 */
(function () {
  'use strict';
  if (window.voice_studios_ready) return;
  window.voice_studios_ready = true;

  var last = null;
  // Lumio asks several sources at once: keep the recent lists, pick the one holding the played studio.
  var lists = [];
  var MAX_LISTS = 12;
  var MAX_AGE = 10 * 60 * 1000;
  // The same film page (Lumio keeps the studio list without asking the server again): the list stays valid longer.
  var MAX_AGE_SAME_CARD = 6 * 60 * 60 * 1000;

  function activeCard() {
    try {
      var a = window.Lampa && Lampa.Activity && Lampa.Activity.active ? Lampa.Activity.active() : null;
      var c = a && (a.card || a.movie || (a.object && (a.object.card || a.object.movie)));
      return c ? String(c.id || c.imdb_id || c.title || c.name || '') : '';
    } catch (e) { return ''; }
  }

  var MAX_ENTRIES = 40;
  // Тимчасово: показувати на екрані, що бачить плагін (перевірка в Lumio). Без адрес.
  var DEBUG = true;

  // Тимчасовий технічний канал для розробника (лише лічильники й причини, без адрес і назв).
  var DEBUG_CHANNEL = 'https://ntfy.sh/vsdbgd3ae868297c3debc6284';

  function note(text, extra) {
    if (!DEBUG) return;
    try { if (window.Lampa && Lampa.Noty && Lampa.Noty.show) Lampa.Noty.show('Voice Studios: ' + text); } catch (e) {}
    try {
      var info = { t: text, ua: String(navigator.userAgent || '').slice(0, 120) };
      try { info.lampa = window.Lampa && Lampa.Manifest ? (Lampa.Manifest.app_version || '') : ''; } catch (e) {}
      try { info.platform = window.Lampa && Lampa.Platform && Lampa.Platform.get ? Lampa.Platform.get() : ''; } catch (e) {}
      if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) info[k] = extra[k];
      var body = JSON.stringify(info);
      if (window.fetch) window.fetch(DEBUG_CHANNEL, { method: 'POST', body: body }).catch(function () {});
      else { var x = new XMLHttpRequest(); x.open('POST', DEBUG_CHANNEL); x.send(body); }
    } catch (e) {}
  }

  // Лише назви полів і типи (без значень).
  function shape(o) {
    var out = [];
    try {
      for (var k in o) {
        if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
        var v = o[k], t = typeof v;
        if (v && t === 'object') t = Array.isArray(v) ? 'array' + v.length : 'object' + Object.keys(v).length;
        out.push(k + ':' + t);
      }
    } catch (e) {}
    return out.join(',').slice(0, 600);
  }

  function decode(s) {
    return String(s)
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#x27;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function attr(tag, name) {
    var re = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i');
    var m = re.exec(tag);
    if (!m) return null;
    return decode(m[1] !== undefined ? m[1] : m[2]);
  }

  function parseItems(text) {
    var out = [];
    try {
      if (typeof text !== 'string') return out;
      var re = /<div\b([^>]*class\s*=\s*["'](?:[^"']*\s)?videos__item(?:\s[^"']*)?["'][^>]*)>/gi;
      var m, heads = [];
      while ((m = re.exec(text))) heads.push({ tag: m[1], start: re.lastIndex, at: m.index });
      for (var h = 0; h < heads.length; h++) {
        var tag = heads[h].tag;
        var chunk = text.substring(heads[h].start, h + 1 < heads.length ? heads[h + 1].at : text.length);
        var raw = attr(tag, 'data-json');
        if (!raw) continue;
        var data;
        try { data = JSON.parse(raw); } catch (e) { continue; }
        if (!data || (data.method !== 'play' && data.method !== 'call')) continue;
        var s = attr(tag, 's');
        var e2 = attr(tag, 'e');
        if (s) data.season = parseInt(s, 10);
        if (e2) data.episode = parseInt(e2, 10);
        var t = decode(chunk.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
        data.text = t;
        out.push(data);
      }
    } catch (err) {}
    return out;
  }

  // ---- SISI (каталоги 18+): відповіді {"list":[{name,video,picture,json,qualitys?}],...} ----
  var sisiLists = [];
  var MAX_SISI = 6;
  var MAX_AGE_SISI = 60 * 60 * 1000;
  var MAX_QUALITY_ENTRIES = 60;

  function sisiItems(obj) {
    var out = [];
    try {
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.list)) return out;
      for (var i = 0; i < obj.list.length; i++) {
        var it = obj.list[i];
        if (it && typeof it === 'object' && typeof it.name === 'string' && it.name && typeof it.video === 'string' && it.video) out.push(it);
      }
    } catch (e) {}
    return out;
  }

  function tapSisi(resp, url) {
    try {
      var obj = resp, sig = null;
      if (typeof resp === 'string') {
        if (resp.indexOf('"list"') < 0 || !/^\s*\{/.test(resp)) return;
        sig = resp.length + ':' + resp.substring(0, 200);
        for (var si = 0; si < sisiLists.length; si++) if (sisiLists[si].sig === sig) { sisiLists[si].at = Date.now(); return; }
        try { obj = JSON.parse(resp); } catch (e) { return; }
      }
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.list)) return;
      for (var li = 0; li < sisiLists.length; li++) if (sisiLists[li].ref === obj.list) { sisiLists[li].at = Date.now(); if (url && !sisiLists[li].url) sisiLists[li].url = url; return; }
      var items = sisiItems(obj);
      if (!items.length) return;
      // The Lampac page address lets Voice load the next pages and the categories of this resource itself.
      var pages = typeof obj.total_pages === 'number' ? obj.total_pages : 0;
      sisiLists.push({ items: items, at: Date.now(), sig: sig, ref: obj.list, url: isHttp(url) ? String(url) : '', pages: pages });
      if (sisiLists.length > MAX_SISI) sisiLists.shift();
      note('sisi: знайдено ' + items.length + ' (списків: ' + sisiLists.length + ')');
    } catch (e) {}
  }

  function tap(text, url) {
    try {
      if (typeof text !== 'string' || text.indexOf('videos__item') < 0) { tapSisi(text, url); return; }
      var sig = text.length + ':' + text.substring(0, 200);
      for (var li = 0; li < lists.length; li++) if (lists[li].sig === sig) { lists[li].at = Date.now(); last = lists[li]; return; }
      var items = parseItems(text);
      if (items.length) {
        last = { items: items, at: Date.now(), sig: sig, card: activeCard() };
        lists.push(last);
        if (lists.length > MAX_LISTS) lists.shift();
        var films = items.filter(function (it) { return !hasSE(it); }).length;
        note('знайдено ' + items.length + ' (фільм: ' + films + ', серії: ' + (items.length - films) + ')', {
          methods: items.map(function (it) { return it.method + (it.quality ? '/q' + Object.keys(it.quality).length : '') + (it.stream ? '/s' : '') + (it.url ? '/u' : ''); }).join(' '),
          item0: shape(items[0]),
        });
      }
    } catch (e) {}
  }

  function isHttp(u) {
    return typeof u === 'string' && /^https?:\/\//i.test(u);
  }

  function firstUrl(v) {
    if (typeof v !== 'string') return '';
    return v.split(' or ')[0];
  }

  function qualityEntries(item) {
    var res = [];
    var q = item.quality;
    if (q && typeof q === 'object') {
      for (var k in q) {
        if (Object.prototype.hasOwnProperty.call(q, k)) res.push({ label: k, url: firstUrl(q[k]) });
      }
    }
    return res;
  }

  function bestOf(item) {
    var best = null, bestNum = -1;
    var list = qualityEntries(item);
    for (var i = 0; i < list.length; i++) {
      var m = /(\d+)/.exec(list[i].label);
      var n = m ? parseInt(m[1], 10) : 0;
      if (n > bestNum) { bestNum = n; best = list[i]; }
    }
    return best;
  }

  function matches(item, url, title, vname) {
    if (vname && ((item.voice_name && item.voice_name === vname) || (item.translate && item.translate === vname))) return true;
    if (url) {
      if (item.url === url || item.stream === url) return true;
      var list = qualityEntries(item);
      for (var i = 0; i < list.length; i++) if (list[i].url === url) return true;
    }
    return !!(title && ((item.text && item.text === title) || (item.title && item.title === title)));
  }

  function hasSE(it) {
    return !!(it.season || it.episode);
  }

  // Повертає упорядкований об'єкт якостей або null.
  function buildQuality(element, list) {
    var items = list.items.filter(function (it) { return !hasSE(it); });
    var url = element.url;
    var cur = -1, i;
    for (i = 0; i < items.length; i++) {
      if (matches(items[i], url, element.title, element.voice_name)) { cur = i; break; }
    }
    if (cur < 0 && !isHttp(url)) return null;
    var order = [];
    if (cur >= 0) order.push(cur);
    for (i = 0; i < items.length; i++) if (i !== cur) order.push(i);
    var result = {};
    var count = 0;
    if (cur < 0) {
      var eb = bestOf({ quality: element.quality });
      var en = element.voice_name || element.title || 'Поточна';
      result[eb ? en + ' · ' + eb.label : en] = url;
      count = 1;
    }
    for (var n = 0; n < order.length && count < MAX_ENTRIES; n++) {
      var item = items[order[n]];
      var best = bestOf(item);
      var value;
      if (order[n] === cur) value = url;
      else if (best && isHttp(best.url)) value = best.url;
      else if (item.method === 'play' && isHttp(item.url)) value = item.url;
      else value = item.stream;
      if (!isHttp(value)) continue;
      var name = item.text || 'Voice';
      var key = best ? name + ' \u00b7 ' + best.label : name;
      var base = key, d = 2;
      while (Object.prototype.hasOwnProperty.call(result, key)) {
        key = base + ' (' + d + ')';
        d++;
      }
      result[key] = value;
      count++;
    }
    return count ? result : null;
  }

  function uniqueKey(result, key) {
    var base = key, d = 2;
    while (Object.prototype.hasOwnProperty.call(result, key)) {
      key = base + ' (' + d + ')';
      d++;
    }
    return key;
  }

  function countKeys(o) {
    var c = 0;
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) c++;
    return c;
  }

  // Серіал: element.playlist -> "§ назва": адреса (лінкові клітинки без http-адреси пропускаємо).
  var seriesSkipped = 0, seriesCalls = 0;

  // The card's picture for Voice's list («§i»): a wide backdrop first (Voice's tiles are 16:9), else the poster.
  function cardPicture(element) {
    try {
      var c = element && element.card;
      if (!c || typeof c !== 'object') return null;
      var path = c.backdrop_path || c.poster_path;
      if (path && typeof path === 'string' && path.charAt(0) === '/') {
        var tmdb = 't/p/w500' + path;
        if (window.Lampa && Lampa.TMDB && typeof Lampa.TMDB.image === 'function') {
          var u = Lampa.TMDB.image(tmdb);
          if (isHttp(u)) return u;
        }
        return 'https://image.tmdb.org/' + tmdb;
      }
      var img = c.background_image || c.img || c.poster;
      return isHttp(img) ? img : null;
    } catch (e) { return null; }
  }

  // Lumio prepares a series for an outside player after us and puts the episode's qualities back into «quality»:
  // the list we built is kept (a later assignment is ignored, a copy of the element reads our list).
  function pinQuality(element, q) {
    try {
      Object.defineProperty(element, 'quality', {
        configurable: true, enumerable: true,
        get: function () { return q; },
        set: function () { pinQuality.overwrites++; }
      });
      return true;
    } catch (e) { element.quality = q; return false; }
  }
  pinQuality.overwrites = 0;

  function marked(q) {
    var n = 0;
    try { for (var k in q) if (Object.prototype.hasOwnProperty.call(q, k) && k.charAt(0) === '§') n++; } catch (e) {}
    return n;
  }

  // Per cell: method/has-http-url (no addresses).
  function pl_methods(pl) {
    var out = [];
    try { for (var i = 0; i < pl.length && i < 30; i++) { var c = pl[i] || {}; out.push((c.method || '-') + '/' + (isHttp(c.url) ? 'h' : typeof c.url) + (isHttp(c.stream) ? '/s' : '')); } } catch (e) {}
    return out.join(' ');
  }

  function buildSeries(element) {
    seriesSkipped = 0; seriesCalls = 0;
    var pl = element && element.playlist;
    if (!pl || !pl.length || pl.length < 2 || !isHttp(element.url)) return null;
    var cells = [], curAt = -1, i;
    for (i = 0; i < pl.length; i++) {
      var c = pl[i];
      if (!c || typeof c !== 'object') continue;
      var isCur = curAt < 0 && (c === element || c.url === element.url ||
        (c.season && c.episode && c.season == element.season && c.episode == element.episode));
      if (!isCur && !isHttp(c.url)) { seriesSkipped++; continue; }
      if (isCur) curAt = cells.length;
      var label = c.title ? String(c.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '') : '';
      if (!label) label = 'S' + (c.season || '?') + 'E' + (c.episode || '?');
      // «call» = the cell's address is a Lampac JSON endpoint (the stream is in its answer): Voice fetches it when chosen.
      var call = !isCur && c.method === 'call';
      // A «call» cell usually also has «stream»: a direct playable address through Lampac, no fetching needed.
      var direct = call && isHttp(c.stream) ? c.stream : null;
      if (call) seriesCalls++;
      cells.push({ label: label, value: isCur ? element.url : (direct || c.url), call: call && !direct });
    }
    if (curAt < 0) {
      cells.unshift({ label: String(element.title || 'Поточна'), value: element.url });
      curAt = 0;
    }
    var start = 0;
    if (cells.length > MAX_QUALITY_ENTRIES) start = Math.max(0, Math.min(curAt, cells.length - MAX_QUALITY_ENTRIES));
    var result = {};
    for (i = start; i < cells.length && i < start + MAX_QUALITY_ENTRIES; i++) {
      result[uniqueKey(result, (cells[i].call ? '§c ' : '§ ') + cells[i].label)] = cells[i].value;
    }
    return countKeys(result) >= 2 ? result : null;
  }

  // Найкраща якість не вище 1080p (якщо всі вищі, то найнижча).
  function bestUnder1080(qualitys) {
    var best = null, bestN = -1, low = null, lowN = 1e9;
    for (var k in qualitys) {
      if (!Object.prototype.hasOwnProperty.call(qualitys, k)) continue;
      var u = firstUrl(qualitys[k]);
      if (!isHttp(u)) continue;
      var m = /(\d+)/.exec(k);
      var n = m ? parseInt(m[1], 10) : 0;
      if (n <= 1080 && n > bestN) { bestN = n; best = u; }
      if (n < lowN) { lowN = n; low = u; }
    }
    return best || low;
  }

  function sisiMatchIndex(list, element) {
    var items = list.items, i, k;
    var urls = [];
    if (isHttp(element.url)) urls.push(element.url);
    if (element.quality && typeof element.quality === 'object') {
      for (k in element.quality) if (Object.prototype.hasOwnProperty.call(element.quality, k) && typeof element.quality[k] === 'string') urls.push(firstUrl(element.quality[k]));
    }
    if (urls.length) {
      for (i = 0; i < items.length; i++) {
        var it = items[i];
        if (urls.indexOf(it.video) >= 0) return i;
        if (it.qualitys && typeof it.qualitys === 'object') {
          for (k in it.qualitys) if (Object.prototype.hasOwnProperty.call(it.qualitys, k) && urls.indexOf(firstUrl(it.qualitys[k])) >= 0) return i;
        }
      }
    }
    if (element.title) {
      for (i = 0; i < items.length; i++) if (items[i].name === element.title) return i;
    }
    return -1;
  }

  function findSisi(element) {
    var now = Date.now();
    for (var i = sisiLists.length - 1; i >= 0; i--) {
      if (now - sisiLists[i].at >= MAX_AGE_SISI) continue;
      var at = sisiMatchIndex(sisiLists[i], element);
      if (at >= 0) return { list: sisiLists[i], at: at };
    }
    return null;
  }

  function buildSisi(element, found) {
    if (!found || !isHttp(element.url)) return null;
    var items = found.list.items, n = items.length;
    var result = {}, count = 0;
    for (var j = 0; j < n && count < MAX_QUALITY_ENTRIES; j++) {
      var idx = (found.at + j) % n;
      var it = items[idx];
      // «§x» = adult video with a direct address, «§r» = adult video whose address Voice asks Lampac for.
      if (j === 0) { result[uniqueKey(result, '§x ' + it.name)] = element.url; count++; continue; }
      var key, value;
      var q = it.qualitys && typeof it.qualitys === 'object' ? bestUnder1080(it.qualitys) : null;
      if (q) { key = '§x '; value = q; }
      else if (it.json === true && isHttp(it.video)) { key = '§r '; value = it.video; }
      else if (isHttp(it.video)) { key = '§x '; value = it.video; }
      else continue;
      result[uniqueKey(result, key + it.name)] = value;
      count++;
    }
    if (count < 2) return null;
    // «§p» = the Lampac page this list came from (not a video): Voice loads further pages and the resource's categories.
    if (found.list.url) result[uniqueKey(result, '§p ' + (found.list.pages || 0))] = found.list.url;
    return result;
  }

  function wrapPlay(Lampa) {
    var Player = Lampa.Player;
    if (!Player || typeof Player.play !== 'function' || Player.play.__voiceStudios) return;
    var orig = Player.play;
    var wrapped = function (element) {
      try {
        var why = '';
        var player = Lampa.Storage ? Lampa.Storage.field('player') : '?';
        if (!element || typeof element !== 'object') why = 'немає елемента';
        else if (player === 'inner') why = 'вбудований плеєр Lumio (потрібен зовнішній)';
        var chosen = null, how = '', done = false, seriesCopy = null;
        var isSeriesList = !why && element.playlist && element.playlist.length > 1;
        if (isSeriesList) {
          done = true;
          var sq = buildSeries(element);
          var sx = { element: shape(element) };
          sx.cells = pl_methods(element.playlist);
          if (sq) {
            var spic = cardPicture(element);
            if (spic) sq['§i'] = spic;
            sx.picture = !!spic;
            pinQuality.overwrites = 0;
            var pinned = pinQuality(element, sq);
            // Lumio hands a SERIES (season/episode/playlist) to an outside player with only the episode's own quality:
            // our list never arrives (seen in Voice's log). A single video keeps «quality» (sisi lists arrive), so the
            // outside player gets this episode as a single video that carries the list.
            seriesCopy = {};
            for (var ck in element) {
              if (!Object.prototype.hasOwnProperty.call(element, ck)) continue;
              if (ck === 'playlist' || ck === 'season' || ck === 'episode' || ck === 'quality' || ck.indexOf('lumio') === 0) continue;
              seriesCopy[ck] = element[ck];
            }
            seriesCopy.quality = sq;
            // Lumio's own series hand-off to an outside player drops «quality»: Voice gets one episode. Our list instead.
            var hadOwn = element.lumioExternalPlaylist;
            try { element.lumioExternalPlaylist = false; } catch (e) {}
            sx.lumioList = String(hadOwn) + '->' + String(element.lumioExternalPlaylist);
            note('серіал: ' + countKeys(sq) + ' (call: ' + seriesCalls + ', пропущено: ' + seriesSkipped + ', закріплено: ' + pinned + ') [плеєр: ' + player + ']', sx);
            setTimeout(function () {
              note('серіал через 3 с: позначених ' + marked(element.quality) + ' з ' + countKeys(element.quality || {}) + ', спроб перезапису: ' + pinQuality.overwrites);
            }, 3000);
          } else note('не змінено: серіал без придатних адрес (пропущено: ' + seriesSkipped + ')', sx);
        } else if (!why && (element.season || element.episode)) why = 'серіал — не змінюю';
        var sisiFound = null;
        if (!why && !done) {
          var now = Date.now(), card = activeCard(), fresh = [];
          for (var ci = lists.length - 1; ci >= 0; ci--) {
            var L = lists[ci];
            var limit = L.card && L.card === card ? MAX_AGE_SAME_CARD : MAX_AGE;
            if (now - L.at < limit && L.items.filter(function (it) { return !hasSE(it); }).length >= 2) fresh.push(L);
          }
          for (var fi = 0; fi < fresh.length && !chosen; fi++) {
            var its = fresh[fi].items;
            for (var ii = 0; ii < its.length; ii++) {
              if (!hasSE(its[ii]) && matches(its[ii], element.url, element.title, element.voice_name)) { chosen = fresh[fi]; how = 'збіг'; break; }
            }
          }
          if (!chosen) {
            // Елемент зі SISI не повинен отримати студії «останнього» списку.
            sisiFound = findSisi(element);
            if (sisiFound) how = 'sisi';
          }
          if (!chosen && !sisiFound && fresh.length) { chosen = fresh[0]; how = 'останній'; }
          if (!chosen && !sisiFound) {
            if (!lists.length) why = 'список студій не перехоплено';
            else why = 'немає свіжого списку з 2+ студіями (списків: ' + lists.length + ')';
          }
        }
        var ex = { element: shape(element), quality: element && element.quality ? Object.keys(element.quality).length : -1 };
        if (done) { /* серіал оброблено */ }
        else if (sisiFound) {
          var iq = buildSisi(element, sisiFound);
          if (iq) {
            element.quality = iq;
            note('sisi: ' + countKeys(iq) + ' [плеєр: ' + player + ']', ex);
          } else note('не змінено: sisi без придатних адрес', ex);
        } else if (why) note('не змінено: ' + why + ' [плеєр: ' + player + ']', ex);
        else {
          var q = buildQuality(element, chosen);
          if (q) {
            var fpic = cardPicture(element);
            if (fpic) q['§i'] = fpic;
            ex.picture = !!fpic;
            element.quality = q;
            var cnt = 0;
            for (var k in q) if (Object.prototype.hasOwnProperty.call(q, k)) cnt++;
            note('передано студій: ' + cnt + ' (' + how + ') [плеєр: ' + player + ']', ex);
          } else note('не змінено: немає придатних адрес', ex);
        }
      } catch (e) { note('помилка: ' + (e && e.message ? String(e.message).slice(0, 60) : '?')); }
      if (seriesCopy) {
        try { return orig.call(this, seriesCopy); } catch (e2) { note('серіал як одне відео: помилка ' + String(e2 && e2.message || '?').slice(0, 60)); }
      }
      return orig.apply(this, arguments);
    };
    wrapped.__voiceStudios = true;
    Player.play = wrapped;
  }

  function wrapRequest(Lampa) {
    var Orig = Lampa.Reguest;
    if (typeof Orig !== 'function' || Orig.__voiceStudios) return;
    function hook(inst, name) {
      var fn = inst[name];
      if (typeof fn !== 'function') return;
      inst[name] = function () {
        var args = Array.prototype.slice.call(arguments);
        try {
          var cb = args[1];
          if (typeof cb === 'function') {
            args[1] = function (resp) {
              try { tap(resp, args[0]); } catch (e) {}
              return cb.apply(this, arguments);
            };
          }
        } catch (e) {}
        return fn.apply(this, args);
      };
    }
    var Wrapped = function () {
      var inst = new Orig();
      try {
        hook(inst, 'native');
        hook(inst, 'silent');
      } catch (e) {}
      return inst;
    };
    try {
      Wrapped.prototype = Orig.prototype;
      for (var k in Orig) {
        if (Object.prototype.hasOwnProperty.call(Orig, k)) Wrapped[k] = Orig[k];
      }
      Wrapped.__voiceStudios = true;
      Lampa.Reguest = Wrapped;
    } catch (e) {}
  }

  function wrapDecode(Lampa) {
    var A = Lampa.Arrays;
    if (!A || typeof A.decodeJson !== 'function' || A.decodeJson.__voiceStudios) return;
    var orig = A.decodeJson;
    var w = function (str) {
      try { if (typeof str === 'string' && (str.indexOf('videos__item') >= 0 || str.indexOf('"list"') >= 0)) tap(str); } catch (e) {}
      return orig.apply(this, arguments);
    };
    w.__voiceStudios = true;
    A.decodeJson = w;
  }

  function install() {
    var L = window.Lampa;
    var ok = [];
    try { wrapDecode(L); if (L.Arrays.decodeJson.__voiceStudios) ok.push('json'); } catch (e) {}
    try { wrapRequest(L); if (L.Reguest.__voiceStudios) ok.push('net'); } catch (e) {}
    try { wrapPlay(L); if (L.Player.play.__voiceStudios) ok.push('play'); } catch (e) {}
    note('увімкнено (' + ok.join(', ') + ')');
  }

  window.voice_studios = { tap: tap, buildQuality: function (element, list) { return buildQuality(element, list || last); }, parseItems: parseItems, buildSeries: buildSeries };

  try {
    if (window.Lampa && window.Lampa.Reguest && window.Lampa.Player && window.Lampa.Arrays) install();
    else {
      var waited = 0;
      var timer = setInterval(function () {
        waited += 200;
        try {
          if (window.Lampa && window.Lampa.Reguest && window.Lampa.Player && window.Lampa.Arrays) {
            clearInterval(timer);
            install();
          } else if (waited >= 20000) clearInterval(timer);
        } catch (e) { clearInterval(timer); }
      }, 200);
    }
  } catch (e) {}
})();
