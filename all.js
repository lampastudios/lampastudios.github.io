/*
 * Lampa Studios — все в одному: один плагін для Lumio/Lampa, що підвантажує онлайн-плагіни формату Lampac
 * разом із плагіном студій (studios.js). Сам нічого не показує й нікуди не надсилає.
 * Додати: Налаштування → Розширення → Додати плагін → https://lampastudios.github.io/all.js
 */
(function () {
  'use strict';
  if (window.lampa_studios_all_ready) return;
  window.lampa_studios_all_ready = true;

  var PLUGINS = [
    'https://lampastudios.github.io/studios.js',
    'http://lampaua.mooo.com/online.js',
    'http://lampaua.mooo.com/online/js/',
    'http://skaz.tv/onlines.js',
    'http://smotret24.ru/online.js'
  ];

  function load() {
    try {
      if (window.Lampa && Lampa.Utils && Lampa.Utils.putScriptAsync) {
        // One by one: a dead server does not block the others.
        PLUGINS.forEach(function (url) {
          try { Lampa.Utils.putScriptAsync([url], function () {}); } catch (e) {}
        });
        return true;
      }
    } catch (e) {}
    return false;
  }

  if (!load()) {
    var waited = 0;
    var timer = setInterval(function () {
      waited += 200;
      if (load() || waited >= 20000) clearInterval(timer);
    }, 200);
  }
})();
