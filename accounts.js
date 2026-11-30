/*
 * accounts.js
 * 依 Google 帳號把本機資料分開。不碰畫面。
 *
 * 身分優先用 userinfo 的 sub（同一人換信箱也不會變成另一份），沒有 sub 才用 email。
 * 鍵名形如 stock-tracker.us.acct.<id>.holdings。id 只留安全字元。
 * 「local」是還沒連結 Google 時的這一台；第一次登入會把這份搬進那個帳號，
 * 之後換帳號不會再搬走，也不會跟另一個帳號混在一起。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.Accounts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var LOCAL_ID = 'local';
  var US_FIELDS = [
    'holdings', 'settings', 'transactions', 'holder', 'updatedAt',
    'quotes', 'history', 'sort', 'index', 'csvOpen',
  ];
  var TW_FIELDS = [
    'holdings', 'holder', 'updatedAt', 'quotes', 'months', 'indexMonths',
    'series', 'names', 'sort', 'chart', 'indexView', 'csvOpen',
  ];

  var LEGACY = {
    us: {
      vault: 'stock-tracker.vault',
      holdings: 'stock-tracker.holdings',
      settings: 'stock-tracker.settings',
      transactions: 'stock-tracker.transactions',
      quotes: 'stock-tracker.quotes',
      history: 'stock-tracker.history',
      sort: 'stock-tracker.sort',
      index: 'stock-tracker.index',
      csvOpen: 'stock-tracker.csvOpen',
      drive: 'stock-tracker.drive.us',
    },
    tw: {
      holdings: 'stock-tracker.tw.holdings',
      holder: 'stock-tracker.tw.holder',
      updatedAt: 'stock-tracker.tw.updatedAt',
      quotes: 'stock-tracker.tw.quotes',
      months: 'stock-tracker.tw.months',
      indexMonths: 'stock-tracker.tw.indexMonths',
      series: 'stock-tracker.tw.series',
      names: 'stock-tracker.tw.names',
      sort: 'stock-tracker.tw.sort',
      chart: 'stock-tracker.tw.chart',
      indexView: 'stock-tracker.tw.indexView',
      csvOpen: 'stock-tracker.tw.csvOpen',
      drive: 'stock-tracker.drive.tw',
    },
  };

  function sanitizeId(raw) {
    var text = String(raw == null ? '' : raw).replace(/^\s+|\s+$/g, '');
    if (!text) return '';
    var safe = text.replace(/[^A-Za-z0-9._@+-]/g, '_');
    if (!safe || safe.length > 128) return safe.slice(0, 128);
    return safe;
  }

  function accountIdFromProfile(profile) {
    if (!profile || typeof profile !== 'object') return '';
    var sub = typeof profile.sub === 'string' ? profile.sub.trim() : '';
    var email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
    var safe = sanitizeId(sub || email);
    if (!safe || safe === LOCAL_ID) safe = sub && email ? sanitizeId(email) : '';
    if (!safe || safe === LOCAL_ID) return '';
    return safe;
  }

  function profileFromUserInfo(data) {
    if (!data || typeof data !== 'object') return null;
    var id = accountIdFromProfile(data);
    if (!id) return null;
    var name = typeof data.name === 'string' ? data.name : '';
    if (!name && typeof data.given_name === 'string') name = data.given_name;
    return {
      id: id,
      sub: typeof data.sub === 'string' ? data.sub : '',
      email: typeof data.email === 'string' ? data.email : '',
      name: name,
    };
  }

  function cleanName(value) {
    if (typeof value !== 'string') return '';
    return Array.from(value.replace(/^\s+|\s+$/g, '')).slice(0, 40).join('');
  }

  // 持有人已經有字就留著。空的才用 Google 顯示名稱，使用者之後仍可改。
  function holderOrDefault(current, displayName) {
    var existing = cleanName(current);
    if (existing) return existing;
    return cleanName(displayName);
  }

  function keysFor(market, accountId) {
    var id = sanitizeId(accountId) || LOCAL_ID;
    if (id !== LOCAL_ID && id === '') id = LOCAL_ID;
    var which = market === 'tw' ? 'tw' : 'us';
    var prefix = 'stock-tracker.' + which + '.acct.' + id + '.';
    var fields = which === 'tw' ? TW_FIELDS : US_FIELDS;
    var keys = { id: id, market: which, prefix: prefix };
    fields.forEach(function (field) {
      keys[field] = prefix + field;
    });
    keys.drive = 'stock-tracker.drive.' + which + '.acct.' + id;
    return keys;
  }

  function sessionKey(market) {
    return 'stock-tracker.session.' + (market === 'tw' ? 'tw' : 'us');
  }

  function claimKey(market) {
    return 'stock-tracker.legacyClaim.' + (market === 'tw' ? 'tw' : 'us');
  }

  function ownerKey(market) {
    return keysFor(market, LOCAL_ID).prefix + 'owner';
  }

  function readSession(storage, market) {
    var raw = storage.get(sessionKey(market));
    if (!raw) return null;
    try {
      var data = JSON.parse(raw);
      var id = data && sanitizeId(data.id);
      if (!id) return null;
      return {
        id: id,
        email: typeof data.email === 'string' ? data.email : '',
        name: typeof data.name === 'string' ? data.name : '',
      };
    } catch (error) {
      return null;
    }
  }

  function writeSession(storage, market, profile) {
    var id = profile && sanitizeId(profile.id);
    if (!id) return false;
    storage.set(sessionKey(market), JSON.stringify({
      id: id,
      email: profile.email || '',
      name: profile.name || '',
    }));
    return true;
  }

  function clearSession(storage, market) {
    removeKey(storage, sessionKey(market));
  }

  function removeKey(storage, key) {
    if (!storage || !key) return;
    if (typeof storage.remove === 'function') storage.remove(key);
    else if (typeof storage.removeItem === 'function') storage.removeItem(key);
  }

  function parseJson(raw) {
    if (raw == null || raw === '') return null;
    try { return JSON.parse(raw); } catch (error) { return null; }
  }

  function portfolioPresent(storage, market, accountId) {
    var keys = keysFor(market, accountId);
    var holdings = parseJson(storage.get(keys.holdings));
    if (Array.isArray(holdings) && holdings.length > 0) return true;
    var transactions = parseJson(storage.get(keys.transactions));
    if (Array.isArray(transactions) && transactions.length > 0) return true;
    var settings = parseJson(storage.get(keys.settings));
    if (settings && typeof settings === 'object' && typeof settings.apiKey === 'string' && settings.apiKey.trim()) {
      return true;
    }
    return false;
  }

  function copyIfPresent(storage, from, to) {
    var value = storage.get(from);
    if (value == null || value === '') return false;
    storage.set(to, value);
    return true;
  }

  // 舊的明文鍵（沒有帳號）只搬給第一個還沒有資料的帳號，搬完就刪掉，避免下一個人再領走。
  function adoptLegacyPlaintext(storage, market, accountId) {
    var which = market === 'tw' ? 'tw' : 'us';
    var claim = storage.get(claimKey(which)) || '';
    if (claim) return { moved: false, reason: 'claimed' };
    if (portfolioPresent(storage, which, accountId)) return { moved: false, reason: 'account-has-data' };
    var legacy = LEGACY[which];
    var keys = keysFor(which, accountId);
    var any = false;
    Object.keys(legacy).forEach(function (field) {
      if (field === 'vault' || field === 'drive') return;
      if (!keys[field]) return;
      if (copyIfPresent(storage, legacy[field], keys[field])) any = true;
    });
    if (!any) return { moved: false, reason: 'empty' };
    storage.set(claimKey(which), keys.id);
    Object.keys(legacy).forEach(function (field) {
      if (field === 'vault') return;
      removeKey(storage, legacy[field]);
    });
    return { moved: true };
  }

  // 尚未登入時寫在 local 的清單，只搬進第一個登入且自己還沒有資料的 Google 帳號。
  function adoptLocalBucket(storage, market, accountId) {
    var which = market === 'tw' ? 'tw' : 'us';
    var id = sanitizeId(accountId);
    if (!id || id === LOCAL_ID) return { moved: false, reason: 'local' };
    if (portfolioPresent(storage, which, id)) return { moved: false, reason: 'account-has-data' };
    var owner = storage.get(ownerKey(which)) || '';
    if (owner && owner !== id) return { moved: false, reason: 'owned-by-other' };
    if (!portfolioPresent(storage, which, LOCAL_ID)) return { moved: false, reason: 'local-empty' };
    var from = keysFor(which, LOCAL_ID);
    var to = keysFor(which, id);
    US_FIELDS.concat(TW_FIELDS).forEach(function (field) {
      if (!from[field] || !to[field]) return;
      if (copyIfPresent(storage, from[field], to[field])) removeKey(storage, from[field]);
    });
    storage.set(ownerKey(which), id);
    return { moved: true };
  }

  function clearAccount(storage, market, accountId) {
    var keys = keysFor(market, accountId);
    Object.keys(keys).forEach(function (field) {
      if (field === 'id' || field === 'market' || field === 'prefix') return;
      removeKey(storage, keys[field]);
    });
  }

  function clearLegacy(storage, market) {
    var which = market === 'tw' ? 'tw' : 'us';
    var legacy = LEGACY[which];
    Object.keys(legacy).forEach(function (field) {
      removeKey(storage, legacy[field]);
    });
    removeKey(storage, claimKey(which));
  }

  function writeUsPayload(storage, accountId, payload) {
    var keys = keysFor('us', accountId);
    var body = payload || {};
    var settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    storage.set(keys.holdings, JSON.stringify(Array.isArray(body.holdings) ? body.holdings : []));
    storage.set(keys.settings, JSON.stringify(settings));
    storage.set(keys.transactions, JSON.stringify(Array.isArray(body.transactions) ? body.transactions : []));
    storage.set(keys.holder, typeof body.holder === 'string' ? body.holder : '');
    storage.set(keys.updatedAt, typeof body.updatedAt === 'string' ? body.updatedAt : '');
    return keys;
  }

  function readUsPayload(storage, accountId) {
    var keys = keysFor('us', accountId);
    var holdings = parseJson(storage.get(keys.holdings));
    var settings = parseJson(storage.get(keys.settings));
    var transactions = parseJson(storage.get(keys.transactions));
    return {
      holdings: Array.isArray(holdings) ? holdings : [],
      settings: settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {},
      transactions: Array.isArray(transactions) ? transactions : [],
      holder: storage.get(keys.holder) || '',
      updatedAt: storage.get(keys.updatedAt) || '',
    };
  }

  function pickNewerPayload(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    var aMs = Date.parse(a.updatedAt || '');
    var bMs = Date.parse(b.updatedAt || '');
    if (!Number.isFinite(aMs)) aMs = 0;
    if (!Number.isFinite(bMs)) bMs = 0;
    return bMs > aMs ? b : a;
  }

  return {
    LOCAL_ID: LOCAL_ID,
    LEGACY: LEGACY,
    sanitizeId: sanitizeId,
    accountIdFromProfile: accountIdFromProfile,
    profileFromUserInfo: profileFromUserInfo,
    cleanName: cleanName,
    holderOrDefault: holderOrDefault,
    keysFor: keysFor,
    sessionKey: sessionKey,
    claimKey: claimKey,
    readSession: readSession,
    writeSession: writeSession,
    clearSession: clearSession,
    removeKey: removeKey,
    portfolioPresent: portfolioPresent,
    adoptLegacyPlaintext: adoptLegacyPlaintext,
    adoptLocalBucket: adoptLocalBucket,
    clearAccount: clearAccount,
    clearLegacy: clearLegacy,
    writeUsPayload: writeUsPayload,
    readUsPayload: readUsPayload,
    pickNewerPayload: pickNewerPayload,
  };
});
