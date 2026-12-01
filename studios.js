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

  function tap(text) {
    try {
      if (typeof text !== 'string' || text.indexOf('videos__item') < 0) return;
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
        else if (element.season || element.episode || (element.playlist && element.playlist.length > 1)) why = 'серіал — не змінюю';
        var chosen = null, how = '';
        if (!why) {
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
          if (!chosen && fresh.length) { chosen = fresh[0]; how = 'останній'; }
          if (!lists.length) why = 'список студій не перехоплено';
          else if (!chosen) why = 'немає свіжого списку з 2+ студіями (списків: ' + lists.length + ')';
        }
        var ex = { element: shape(element), quality: element && element.quality ? Object.keys(element.quality).length : -1 };
        if (why) note('не змінено: ' + why + ' [плеєр: ' + player + ']', ex);
        else {
          var q = buildQuality(element, chosen);
          if (q) {
            element.quality = q;
            var cnt = 0;
            for (var k in q) if (Object.prototype.hasOwnProperty.call(q, k)) cnt++;
            note('передано студій: ' + cnt + ' (' + how + ') [плеєр: ' + player + ']', ex);
          } else note('не змінено: немає придатних адрес', ex);
        }
      } catch (e) { note('помилка: ' + (e && e.message ? String(e.message).slice(0, 60) : '?')); }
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
              try { tap(resp); } catch (e) {}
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
      try { if (typeof str === 'string' && str.indexOf('videos__item') >= 0) tap(str); } catch (e) {}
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

  window.voice_studios = { tap: tap, buildQuality: function (element, list) { return buildQuality(element, list || last); }, parseItems: parseItems };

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
