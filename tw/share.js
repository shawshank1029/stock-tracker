/*
 * tw/share.js
 * 把台股持股、持有人、產生時間編成網址 #share= 後面的片段，並再還原。
 * 不碰畫面，也不讀寫 localStorage。
 * 片段是精簡 JSON → UTF-8 → base64url。瀏覽器若有 CompressionStream，
 * 而且壓縮後比較短，前面會加上 z.。# 後面的內容不會送給伺服器。
 */
(function (root, factory) {
  var holdings = root.TwHoldings;
  if (!holdings && typeof module === 'object' && module.exports) holdings = require('./holdings.js');
  var api = factory(holdings);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TwShare = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (TwHoldings) {
  'use strict';

  var GENERIC_ERROR = '這份分享連結無法讀取。連結可能不完整或已損壞。';
  var MAX_HOLDINGS = 200;
  var MAX_TOKEN = 150000;
  var MAX_TEXT = 200000;

  function cleanHolder(value) {
    if (typeof value !== 'string') return '';
    var trimmed = value.replace(/^\s+|\s+$/g, '');
    return Array.from(trimmed).slice(0, 40).join('');
  }

  function fail(message) {
    return { ok: false, error: message || GENERIC_ERROR };
  }

  function isProtectedKey(key) {
    return typeof key === 'string' && (
      key.indexOf('stock-tracker.tw.') === 0 ||
      key.indexOf('stock-tracker.drive.') === 0 ||
      key.indexOf('stock-tracker.session.') === 0 ||
      key.indexOf('stock-tracker.legacyClaim.') === 0 ||
      key.indexOf('stock-tracker.us.acct.') === 0
    );
  }

  function guardStorage(storage, options) {
    function enabled() {
      if (!options) return false;
      if (typeof options.shareMode === 'function') return !!options.shareMode();
      return !!options.shareMode;
    }

    return {
      get: function (key) {
        if (enabled() && isProtectedKey(key)) return null;
        try {
          if (!storage || typeof storage.getItem !== 'function') return null;
          var value = storage.getItem(key);
          return value == null ? null : String(value);
        } catch (error) {
          return null;
        }
      },
      set: function (key, value) {
        if (enabled() && isProtectedKey(key)) return false;
        try {
          if (!storage || typeof storage.setItem !== 'function') return false;
          storage.setItem(key, String(value));
          return true;
        } catch (error) {
          return false;
        }
      },
      remove: function (key) {
        if (enabled() && isProtectedKey(key)) return false;
        try {
          if (!storage || typeof storage.removeItem !== 'function') return false;
          storage.removeItem(key);
          return true;
        } catch (error) {
          return false;
        }
      },
    };
  }

  function utf8Encode(text) {
    return new TextEncoder().encode(text);
  }

  function utf8Decode(bytes) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  function bytesToBase64Url(bytes) {
    var bin = '';
    var size = 0x8000;
    for (var i = 0; i < bytes.length; i += size) {
      var chunk = bytes.subarray(i, i + size);
      bin += String.fromCharCode.apply(null, chunk);
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function base64UrlToBytes(text) {
    if (!text || /[^A-Za-z0-9_-]/.test(text)) return null;
    var b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    var pad = b64.length % 4;
    if (pad === 1) return null;
    if (pad) b64 += '===='.slice(pad);
    var bin;
    try { bin = atob(b64); } catch (error) { return null; }
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i) & 0xff;
    return out;
  }

  function rowFrom(item) {
    if (Array.isArray(item)) return [item[0], item[1], item[2]];
    if (!item || typeof item !== 'object') return [undefined, undefined, undefined];
    return [item.ticker, item.shares, item.avgCost];
  }

  function compactPayload(input) {
    if (!TwHoldings) throw new Error('無法產生分享連結。');
    var source = input || {};
    var generatedAt = source.generatedAt;
    if (typeof generatedAt !== 'string' || Number.isNaN(Date.parse(generatedAt))) {
      throw new Error('無法產生分享連結。');
    }
    var list = source.holdings || [];
    if (!Array.isArray(list)) throw new Error('無法產生分享連結。');
    if (list.length > MAX_HOLDINGS) throw new Error('持股太多，無法放進分享連結。');
    var rows = [];
    var seen = {};
    list.forEach(function (item) {
      var fields = rowFrom(item);
      var created = TwHoldings.createHolding(fields[0], fields[1], fields[2]);
      if (seen[created.ticker]) throw new Error('已經有重複的代號 ' + created.ticker + '。');
      seen[created.ticker] = true;
      rows.push([created.ticker, created.shares, created.avgCost]);
    });
    return {
      v: 1,
      n: cleanHolder(source.holder),
      t: new Date(generatedAt).toISOString(),
      h: rows,
    };
  }

  function gzipBytes(bytes) {
    if (typeof CompressionStream !== 'function' || typeof Blob !== 'function' || typeof Response !== 'function') {
      return Promise.resolve(null);
    }
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
      return new Response(stream).arrayBuffer().then(function (buf) {
        return new Uint8Array(buf);
      }, function () { return null; });
    } catch (error) {
      return Promise.resolve(null);
    }
  }

  function gunzipToString(bytes) {
    if (typeof DecompressionStream === 'function' && typeof Blob === 'function' && typeof Response === 'function') {
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).arrayBuffer().then(function (buf) {
        return utf8Decode(new Uint8Array(buf));
      });
    }
    return new Promise(function (resolve, reject) {
      var zlib;
      try { zlib = require('zlib'); } catch (error) { reject(error); return; }
      zlib.gunzip(Buffer.from(bytes), function (error, out) {
        if (error) reject(error);
        else {
          try { resolve(utf8Decode(out)); } catch (decodeError) { reject(decodeError); }
        }
      });
    });
  }

  function encodeShare(input) {
    var payload;
    try {
      payload = compactPayload(input);
    } catch (error) {
      return Promise.reject(error);
    }
    var json = JSON.stringify(payload);
    var bytes = utf8Encode(json);
    return gzipBytes(bytes).then(function (compressed) {
      if (compressed && compressed.length > 0 && compressed.length < bytes.length) {
        return 'z.' + bytesToBase64Url(compressed);
      }
      return bytesToBase64Url(bytes);
    });
  }

  function parsePayload(text) {
    if (typeof text !== 'string' || !text || text.length > MAX_TEXT) return fail();
    var data;
    try { data = JSON.parse(text); } catch (error) { return fail(); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail();
    if (data.v !== 1) return fail();
    if (data.n != null && typeof data.n !== 'string') return fail();
    if (typeof data.t !== 'string' || Number.isNaN(Date.parse(data.t))) return fail();
    if (!Array.isArray(data.h)) return fail();
    if (data.h.length > MAX_HOLDINGS) return fail('這份分享的持股太多，無法顯示。');
    var holdings = [];
    var seen = {};
    for (var i = 0; i < data.h.length; i += 1) {
      var row = data.h[i];
      if (!Array.isArray(row) || row.length < 3) return fail();
      var created;
      try {
        created = TwHoldings.createHolding(row[0], row[1], row[2]);
      } catch (error) {
        return fail(error && error.message ? error.message : undefined);
      }
      if (seen[created.ticker]) return fail('分享裡的代號 ' + created.ticker + ' 重複了。');
      seen[created.ticker] = true;
      holdings.push(created);
    }
    return {
      ok: true,
      holder: cleanHolder(data.n || ''),
      holdings: holdings,
      generatedAt: new Date(data.t).toISOString(),
    };
  }

  function decodeShare(token) {
    var raw = String(token == null ? '' : token).replace(/^\s+|\s+$/g, '');
    if (!raw || raw.length > MAX_TOKEN) return Promise.resolve(fail());
    var compressed = false;
    if (raw.slice(0, 2) === 'z.') {
      compressed = true;
      raw = raw.slice(2);
    }
    var bytes = base64UrlToBytes(raw);
    if (!bytes || !bytes.length) return Promise.resolve(fail());
    var pending;
    try {
      pending = compressed ? gunzipToString(bytes) : Promise.resolve(utf8Decode(bytes));
    } catch (error) {
      return Promise.resolve(fail());
    }
    return Promise.resolve(pending).then(function (text) {
      return parsePayload(text);
    }).catch(function () {
      return fail();
    });
  }

  function peekHash(hash) {
    var text = String(hash == null ? '' : hash);
    if (text.charAt(0) === '#') text = text.slice(1);
    var decoded = text;
    try { decoded = decodeURIComponent(text); } catch (error) { decoded = text; }
    if (decoded.indexOf('share=') !== 0) return { shareMode: false, token: '' };
    var token = decoded.slice('share='.length);
    var cut = token.indexOf('&');
    if (cut !== -1) token = token.slice(0, cut);
    return { shareMode: true, token: token };
  }

  function buildUrl(currentHref, token) {
    var base = String(currentHref || '').split('#')[0];
    return base + '#share=' + token;
  }

  function formatStamp(iso) {
    var date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    var parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    var map = {};
    parts.forEach(function (part) { map[part.type] = part.value; });
    if (!map.year || !map.month || !map.day || map.hour == null || map.minute == null) return '';
    var hour = map.hour === '24' ? '00' : map.hour;
    return map.year + '/' + map.month + '/' + map.day + ' ' + hour + ':' + map.minute;
  }

  return {
    GENERIC_ERROR: GENERIC_ERROR,
    cleanHolder: cleanHolder,
    isProtectedKey: isProtectedKey,
    guardStorage: guardStorage,
    encodeShare: encodeShare,
    decodeShare: decodeShare,
    peekHash: peekHash,
    buildUrl: buildUrl,
    formatStamp: formatStamp,
  };
});
