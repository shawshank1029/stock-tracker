/*
 * vault.js
 * 把持股、交易和設定（含 API 金鑰）加密後再放進 localStorage。
 *
 * 做法（瀏覽器內建的 Web Crypto，不需要額外套件）：
 *   1. 用 PBKDF2（SHA-256、隨機鹽、很多次）從密碼做出一把 AES 金鑰。
 *   2. 用 AES-GCM 加密。每次保存都換一組新的 IV，避免同一把金鑰重複使用 IV。
 *   3. 存進 localStorage 的只有鹽、IV 和密文，加上解開時需要的演算法名稱與次數。
 *
 * 這裡故意不存密碼、密碼哈希，也不存「用來核對密碼」的另一段資料。
 * 密碼錯的時候，AES-GCM 的驗證會失敗，畫面就顯示密碼不正確。
 * 金鑰（CryptoKey）只留在記憶體，extractable 設成 false，不能被匯出。
 *
 * 同一個檔案可以給網頁用（window.Vault），也可以給 node 測試用。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.Vault = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // OWASP 對 PBKDF2-SHA256 的建議次數（2023）。次數寫進密文旁邊，
  // 以後若要調整，舊資料仍用當初的次數來解。
  var ITERATIONS = 600000;
  var MIN_ITERATIONS = 100000;
  var MAX_ITERATIONS = 2000000;
  var SALT_BYTES = 16;
  var IV_BYTES = 12;

  // 這些鍵以前是明文。設定密碼時要收進加密資料，成功後再刪掉。
  var SENSITIVE_KEYS = [
    'stock-tracker.holdings',
    'stock-tracker.settings',
    'stock-tracker.transactions',
  ];

  function supported() {
    var cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
    return !!(
      cryptoObj &&
      cryptoObj.subtle &&
      typeof cryptoObj.getRandomValues === 'function' &&
      typeof TextEncoder === 'function' &&
      typeof TextDecoder === 'function'
    );
  }

  function fail(code) {
    var error = new Error(code);
    error.name = 'VaultError';
    error.code = code;
    return error;
  }

  function assertPassword(password) {
    if (!supported()) throw fail('unsupported');
    if (typeof password !== 'string' || password.length === 0) throw fail('empty-password');
  }

  // 太短就提醒，但不禁止。空字串沒有密碼可提醒。
  // 不在這裡放一份「常見密碼」清單，避免倉庫裡出現任何密碼。
  function passwordWarning(password) {
    if (typeof password !== 'string' || password.length === 0) return '';
    if (password.length < 8) {
      return '這個密碼比較短，容易被猜到。你還是可以繼續用，請務必自己記住。';
    }
    return '';
  }

  function randomBytes(length) {
    var bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }

  function bytesToBase64(bytes) {
    // 不用 Function.apply，手機 Safari 對很大的參數清單會失敗。
    var chunkSize = 0x8000;
    var binary = '';
    for (var i = 0; i < bytes.length; i += chunkSize) {
      var end = Math.min(i + chunkSize, bytes.length);
      var parts = new Array(end - i);
      for (var j = i; j < end; j += 1) parts[j - i] = String.fromCharCode(bytes[j]);
      binary += parts.join('');
    }
    return btoa(binary);
  }

  function base64ToBytes(text) {
    if (typeof text !== 'string' || text.length === 0) return null;
    if (text.length % 4 === 1) return null;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
    try {
      var binary = atob(text);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return bytes;
    } catch (error) {
      return null;
    }
  }

  function deriveKey(password, salt, iterations) {
    var encoded = new TextEncoder().encode(password);
    return globalThis.crypto.subtle.importKey(
      'raw',
      encoded,
      'PBKDF2',
      false,
      ['deriveKey']
    ).then(function (material) {
      return globalThis.crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          salt: salt,
          iterations: iterations,
          hash: 'SHA-256',
        },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    });
  }

  // 用已經導出的金鑰再加密一次。鹽和次數維持不變，IV 每次都換新的。
  function seal(key, salt, iterations, payload) {
    if (!supported()) return Promise.reject(fail('unsupported'));
    if (!key || !salt || salt.length < SALT_BYTES) return Promise.reject(fail('corrupt'));
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
      return Promise.reject(fail('corrupt'));
    }
    var plain;
    try {
      plain = new TextEncoder().encode(JSON.stringify(payload));
    } catch (error) {
      return Promise.reject(fail('corrupt'));
    }
    var iv = randomBytes(IV_BYTES);
    return globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv },
      key,
      plain
    ).then(function (cipherBuffer) {
      return {
        v: 1,
        kdf: 'PBKDF2',
        kdfHash: 'SHA-256',
        iterations: iterations,
        salt: bytesToBase64(salt),
        iv: bytesToBase64(iv),
        ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
      };
    });
  }

  // 第一次設定密碼，或更換密碼：新的鹽、新的金鑰。
  // 密碼是空的時也回傳被拒絕的 Promise，呼叫端用 await 或 .then 都接得到。
  function create(password, payload) {
    try {
      assertPassword(password);
    } catch (error) {
      return Promise.reject(error);
    }
    var salt = randomBytes(SALT_BYTES);
    return deriveKey(password, salt, ITERATIONS).then(function (key) {
      return seal(key, salt, ITERATIONS, payload).then(function (envelope) {
        return {
          key: key,
          salt: salt,
          iterations: ITERATIONS,
          envelope: envelope,
          payload: payload,
        };
      });
    });
  }

  function parseEnvelope(raw) {
    var data = raw;
    if (typeof raw === 'string') {
      if (!raw) return null;
      try {
        data = JSON.parse(raw);
      } catch (error) {
        return null;
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (data.v !== 1) return null;
    if (data.kdf !== 'PBKDF2' || data.kdfHash !== 'SHA-256') return null;
    if (!Number.isInteger(data.iterations)) return null;
    if (data.iterations < MIN_ITERATIONS || data.iterations > MAX_ITERATIONS) return null;
    if (typeof data.salt !== 'string' || typeof data.iv !== 'string' || typeof data.ciphertext !== 'string') {
      return null;
    }
    var salt = base64ToBytes(data.salt);
    var iv = base64ToBytes(data.iv);
    var ciphertext = base64ToBytes(data.ciphertext);
    if (!salt || salt.length < SALT_BYTES) return null;
    if (!iv || iv.length !== IV_BYTES) return null;
    // GCM 驗證標籤本身就有 16 bytes。更短代表不是這套格式。
    if (!ciphertext || ciphertext.length < 16) return null;
    return {
      v: 1,
      kdf: 'PBKDF2',
      kdfHash: 'SHA-256',
      iterations: data.iterations,
      salt: data.salt,
      iv: data.iv,
      ciphertext: data.ciphertext,
    };
  }

  function open(password, envelope) {
    try {
      assertPassword(password);
    } catch (error) {
      return Promise.reject(error);
    }
    var parsed = parseEnvelope(envelope);
    if (!parsed) return Promise.reject(fail('corrupt'));
    var salt = base64ToBytes(parsed.salt);
    var iv = base64ToBytes(parsed.iv);
    var ciphertext = base64ToBytes(parsed.ciphertext);
    return deriveKey(password, salt, parsed.iterations).then(function (key) {
      return globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv },
        key,
        ciphertext
      ).then(function (buffer) {
        var text = new TextDecoder().decode(buffer);
        var payload;
        try {
          payload = JSON.parse(text);
        } catch (error) {
          throw fail('corrupt');
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw fail('corrupt');
        return {
          key: key,
          salt: salt,
          iterations: parsed.iterations,
          envelope: parsed,
          payload: payload,
        };
      }, function () {
        // 密碼錯，或密文被改過，GCM 都會失敗。不要把細節透出去。
        throw fail('wrong-password');
      });
    });
  }

  function parseJson(text) {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (error) {
      return { ok: false };
    }
  }

  // 把舊的明文收成一份要加密的物件。讀不起來就停下來，呼叫端不該刪掉原文。
  function payloadFromLegacy(stored) {
    var source = stored || {};
    var payload = {
      holdings: [],
      settings: { apiKey: '', colorMode: 'us', chartStyle: 'line' },
      transactions: [],
    };

    if (source.holdings != null && source.holdings !== '') {
      var holdings = parseJson(source.holdings);
      if (!holdings.ok || !Array.isArray(holdings.value)) {
        return { ok: false, error: '舊的持股清單讀不起來，所以沒有改動原本的資料。' };
      }
      payload.holdings = holdings.value;
    }

    if (source.settings != null && source.settings !== '') {
      var settings = parseJson(source.settings);
      if (!settings.ok || !settings.value || typeof settings.value !== 'object' || Array.isArray(settings.value)) {
        return { ok: false, error: '舊的設定讀不起來，所以沒有改動原本的資料。' };
      }
      payload.settings = settings.value;
    }

    if (source.transactions != null && source.transactions !== '') {
      var transactions = parseJson(source.transactions);
      if (!transactions.ok) {
        return { ok: false, error: '舊的交易紀錄讀不起來，所以沒有改動原本的資料。' };
      }
      payload.transactions = transactions.value;
    }

    return { ok: true, payload: payload };
  }

  return {
    ITERATIONS: ITERATIONS,
    supported: supported,
    passwordWarning: passwordWarning,
    create: create,
    open: open,
    seal: seal,
    parseEnvelope: parseEnvelope,
    payloadFromLegacy: payloadFromLegacy,
    sensitiveStorageKeys: function () {
      return SENSITIVE_KEYS.slice();
    },
  };
});
