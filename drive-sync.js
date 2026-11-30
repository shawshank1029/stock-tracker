/*
 * drive-sync.js
 * 把持股同步到使用者自己的 Google 雲端硬碟。
 *
 * 只用 drive.appdata 這個範圍，檔案放在 appDataFolder（應用程式專用的隱藏資料夾）。
 * 這個權杖讀不到使用者的其他檔案。存取權杖只留在記憶體，不寫進 localStorage。
 *
 * 美股上傳的內容必須是 vault.js 產生的加密封套，和 localStorage 裡的密文同一份。
 * 台股頁沒有密碼，所以台股檔案是明文，並標成 encrypted: false。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.DriveSync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  var FILES_URL = 'https://www.googleapis.com/drive/v3/files';
  var UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
  var FILE_NAMES = {
    us: 'stock-tracker-us.json',
    tw: 'stock-tracker-tw.json',
  };
  var DEBOUNCE_MS = 1000;

  var MESSAGES = {
    missingClientId: '還沒填 Google 用戶端 ID，所以無法連結。請在 config.js 把 GOOGLE_CLIENT_ID 設成你的用戶端 ID，存檔後重新整理。做法寫在說明的「用 Google 雲端硬碟同步」。',
    looksLikeSecret: 'config.js 裡的值看起來像用戶端密鑰，不是用戶端 ID。請改貼以 .apps.googleusercontent.com 結尾的用戶端 ID。密鑰不要放進這個專案。',
    needReconnect: 'Google 登入已過期或需要再確認。請再按一次「連結 Google 雲端硬碟」。',
    gisNotReady: 'Google 登入元件還在載入。請再按一次「連結 Google 雲端硬碟」。',
    gisFailed: '載入 Google 登入元件失敗。請檢查網路後再試。',
    scopeRejected: '這次授權可以碰到應用程式資料夾以外的內容，已取消，不會用來同步。',
    disconnected: '已中斷連結。這台裝置不再自動上傳。雲端裡的那一份還在，之後可以再連結。',
    syncing: '正在和 Google 雲端硬碟同步…',
    uploaded: '已上傳到 Google 雲端硬碟。',
    downloaded: '已從 Google 雲端硬碟載入較新的資料。',
    inSync: '已與 Google 雲端硬碟同步。',
    conflictLocal: '這台裝置和雲端都有修改，已保留較新的這一台，並上傳覆蓋雲端。',
    conflictRemote: '這台裝置和雲端都有修改，已改用雲端較新的版本。這台裝置上較舊的修改已被取代。',
    conflictKeepLocal: '這台裝置和雲端都有修改，但沒有可比對的修改時間，已保留這台裝置的資料並上傳。',
    cannotOpenCloud: '雲端的資料用目前的密碼打不開，所以沒有覆蓋這台裝置。請用當初加密的那組密碼解鎖後再同步。',
    cannotReadCloud: '雲端的台股資料讀不起來，所以沒有覆蓋這台裝置。',
    offline: '目前連不到 Google 雲端硬碟，這台裝置的資料仍在。',
    forbidden: 'Google 拒絕存取。請確認已啟用 Google Drive API，而且同意的範圍是雲端硬碟的應用程式資料夾。',
    uploadRejected: '沒有上傳。美股要上傳的必須是已經用密碼加密的內容。',
    localEmpty: '這台裝置還沒有持股，已改用雲端的資料。',
    fileProtocol: '請用 https 或本機的 http://localhost 開啟，才能連結 Google。不要直接雙擊檔案。',
  };

  function clientIdProblem(id) {
    if (typeof id !== 'string') return 'empty';
    var trimmed = id.trim();
    if (!trimmed) return 'empty';
    if (trimmed.indexOf('GOCSPX-') === 0 || trimmed.indexOf('-----BEGIN') !== -1) return 'secret';
    return '';
  }

  function clientIdReady(id) {
    return clientIdProblem(id) === '';
  }

  function hashText(text) {
    var h1 = 0x811c9dc5;
    var h2 = 0x01000193;
    var str = String(text == null ? '' : text);
    for (var i = 0; i < str.length; i += 1) {
      var code = str.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code + 1;
      h2 = Math.imul(h2, 0x01000193);
    }
    return (h1 >>> 0).toString(16) + ':' + (h2 >>> 0).toString(16) + ':' + str.length;
  }

  function parseTime(value) {
    if (typeof value !== 'string' || !value) return null;
    var ms = Date.parse(value);
    if (!Number.isFinite(ms)) return null;
    return ms;
  }

  function decision(action, conflict, reason) {
    return { action: action, conflict: conflict, reason: reason };
  }

  // local / remote 都相對「上次成功同步」來看有沒有改過。
  // 第一次連結時，空白的這一台不會蓋掉雲端已有的持股。
  function reconcile(input) {
    var source = input || {};
    var localPresent = !!source.localPresent;
    var remotePresent = !!source.remotePresent;
    if (!localPresent && !remotePresent) return decision('none', false, 'empty');
    if (localPresent && !remotePresent) return decision('upload', false, 'no-remote');
    if (!localPresent && remotePresent) return decision('download', false, 'no-local');

    if (source.localEmpty && !source.remoteEmpty && !source.hadBaseline) {
      return decision('download', false, 'local-empty');
    }
    if (!source.localEmpty && source.remoteEmpty && !source.hadBaseline) {
      return decision('upload', false, 'remote-empty');
    }

    var localDirty = !!source.localDirty;
    var remoteChanged = !!source.remoteChanged;
    if (!localDirty && !remoteChanged) return decision('none', false, 'in-sync');
    if (localDirty && !remoteChanged) return decision('upload', false, 'local-only');
    if (!localDirty && remoteChanged) return decision('download', false, 'remote-only');

    var localMs = parseTime(source.localUpdatedAt);
    var remoteMs = parseTime(source.remoteUpdatedAt);
    if (localMs == null && remoteMs == null) return decision('upload', true, 'tie-keep-local');
    if (remoteMs == null || (localMs != null && localMs >= remoteMs)) {
      return decision('upload', true, 'local-newer');
    }
    return decision('download', true, 'remote-newer');
  }

  function portfolioEmpty(doc) {
    if (!doc || typeof doc !== 'object') return true;
    var holdings = Array.isArray(doc.holdings) ? doc.holdings : [];
    var transactions = Array.isArray(doc.transactions) ? doc.transactions : [];
    var settings = doc.settings && typeof doc.settings === 'object' && !Array.isArray(doc.settings) ? doc.settings : {};
    var apiKey = typeof settings.apiKey === 'string' ? settings.apiKey.trim() : '';
    return holdings.length === 0 && transactions.length === 0 && !apiKey;
  }

  function assertUsEnvelope(text) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      var broken = new Error('not-envelope');
      broken.code = 'not-envelope';
      throw broken;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      var invalid = new Error('not-envelope');
      invalid.code = 'not-envelope';
      throw invalid;
    }
    var banned = ['holdings', 'transactions', 'settings', 'apiKey', 'password', 'plaintext'];
    for (var i = 0; i < banned.length; i += 1) {
      if (Object.prototype.hasOwnProperty.call(data, banned[i])) {
        var leaked = new Error('plaintext');
        leaked.code = 'plaintext';
        throw leaked;
      }
    }
    if (data.kdf !== 'PBKDF2' || data.kdfHash !== 'SHA-256') {
      var kdf = new Error('not-envelope');
      kdf.code = 'not-envelope';
      throw kdf;
    }
    if (typeof data.ciphertext !== 'string' || data.ciphertext.length < 16) {
      var cipher = new Error('not-envelope');
      cipher.code = 'not-envelope';
      throw cipher;
    }
    if (typeof data.salt !== 'string' || typeof data.iv !== 'string') {
      var salt = new Error('not-envelope');
      salt.code = 'not-envelope';
      throw salt;
    }
    return text;
  }

  function cleanHolder(value) {
    if (typeof value !== 'string') return '';
    var trimmed = value.replace(/^\s+|\s+$/g, '');
    return Array.from(trimmed).slice(0, 40).join('');
  }

  function portfolioTitle(market, holder) {
    var name = cleanHolder(holder);
    if (market === 'tw') return name ? name + '的台股組合' : '台股投資組合';
    return name ? name + '的美股組合' : '美股投資組合';
  }

  function copySettings(settings) {
    var clean = {};
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return clean;
    Object.keys(settings).forEach(function (key) {
      if (key === 'quotes' || key === 'months' || key === 'series' || key === 'apiKey') return;
      clean[key] = settings[key];
    });
    return clean;
  }

  function buildTwDocument(doc) {
    var source = doc || {};
    return {
      v: 1,
      market: 'tw',
      encrypted: false,
      updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : '',
      holder: cleanHolder(source.holder),
      holdings: Array.isArray(source.holdings) ? source.holdings : [],
      transactions: Array.isArray(source.transactions) ? source.transactions : [],
      settings: copySettings(source.settings),
    };
  }

  function stringifyTw(doc) {
    return JSON.stringify(buildTwDocument(doc));
  }

  function parseTw(text) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      return null;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (data.encrypted !== false || data.market !== 'tw') return null;
    if (data.ciphertext || data.password) return null;
    if (!Array.isArray(data.holdings)) return null;
    return buildTwDocument(data);
  }

  function pickNewest(files) {
    var list = Array.isArray(files) ? files.slice() : [];
    list.sort(function (a, b) {
      var aMs = parseTime(a && a.modifiedTime) || 0;
      var bMs = parseTime(b && b.modifiedTime) || 0;
      return bMs - aMs;
    });
    return list.length ? list[0] : null;
  }

  function scopeAllowed(scope) {
    if (scope == null || scope === '') return true;
    var parts = String(scope).split(/[\s,]+/).filter(Boolean);
    if (!parts.length) return true;
    for (var i = 0; i < parts.length; i += 1) {
      if (parts[i] !== SCOPE) return false;
    }
    return true;
  }

  function createDriveClient(fetchImpl) {
    var fetchFn = fetchImpl;
    if (!fetchFn && typeof globalThis !== 'undefined') fetchFn = globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('需要 fetch 才能呼叫 Google 雲端硬碟');
    }
    fetchFn = fetchFn.bind(typeof globalThis !== 'undefined' ? globalThis : null);

    function request(token, url, options) {
      var headers = { Authorization: 'Bearer ' + token };
      if (options.headers) {
        Object.keys(options.headers).forEach(function (key) {
          headers[key] = options.headers[key];
        });
      }
      return fetchFn(url, {
        method: options.method || 'GET',
        headers: headers,
        body: options.body,
      }).then(function (response) {
        return response.text().then(function (text) {
          if (!response.ok) {
            var error = new Error('drive-http');
            error.status = response.status;
            error.body = text;
            throw error;
          }
          if (options.raw) return text;
          if (!text) return null;
          return JSON.parse(text);
        });
      });
    }

    function listByName(token, name) {
      var params = new URLSearchParams();
      params.set('spaces', 'appDataFolder');
      params.set('pageSize', '10');
      params.set('fields', 'files(id,name,modifiedTime,md5Checksum)');
      params.set('q', "name = '" + String(name).replace(/'/g, "\\'") + "'");
      return request(token, FILES_URL + '?' + params.toString(), { method: 'GET' }).then(function (data) {
        return data && Array.isArray(data.files) ? data.files : [];
      });
    }

    function download(token, fileId) {
      var url = FILES_URL + '/' + encodeURIComponent(fileId) + '?alt=media';
      return request(token, url, { method: 'GET', raw: true });
    }

    function uploadNew(token, name, fileBody) {
      var boundary = 'stocktracker' + Math.random().toString(16).slice(2);
      var meta = JSON.stringify({ name: name, parents: ['appDataFolder'] });
      var body = [
        '--' + boundary,
        'Content-Type: application/json; charset=UTF-8',
        '',
        meta,
        '--' + boundary,
        'Content-Type: application/json; charset=UTF-8',
        '',
        fileBody,
        '--' + boundary + '--',
        '',
      ].join('\r\n');
      var url = UPLOAD_URL + '?uploadType=multipart&fields=' + encodeURIComponent('id,name,modifiedTime,md5Checksum');
      return request(token, url, {
        method: 'POST',
        headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
        body: body,
      });
    }

    function uploadExisting(token, fileId, fileBody) {
      var url = UPLOAD_URL + '/' + encodeURIComponent(fileId)
        + '?uploadType=media&fields=' + encodeURIComponent('id,name,modifiedTime,md5Checksum');
      return request(token, url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: fileBody,
      });
    }

    function remove(token, fileId) {
      return request(token, FILES_URL + '/' + encodeURIComponent(fileId), { method: 'DELETE' }).then(function () {
        return true;
      });
    }

    return {
      listByName: listByName,
      download: download,
      uploadNew: uploadNew,
      uploadExisting: uploadExisting,
      remove: remove,
    };
  }

  function defaultCursor() {
    return {
      linked: false,
      fileId: '',
      syncedHash: '',
      remoteMd5: '',
      remoteModifiedTime: '',
      localUpdatedAt: '',
    };
  }

  function readCursor(storage, storageKey) {
    var raw = storage.get(storageKey);
    if (!raw) return defaultCursor();
    try {
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return defaultCursor();
      return {
        linked: !!data.linked,
        fileId: typeof data.fileId === 'string' ? data.fileId : '',
        syncedHash: typeof data.syncedHash === 'string' ? data.syncedHash : '',
        remoteMd5: typeof data.remoteMd5 === 'string' ? data.remoteMd5 : '',
        remoteModifiedTime: typeof data.remoteModifiedTime === 'string' ? data.remoteModifiedTime : '',
        localUpdatedAt: typeof data.localUpdatedAt === 'string' ? data.localUpdatedAt : '',
      };
    } catch (error) {
      return defaultCursor();
    }
  }

  function createSession(options) {
    var settings = options || {};
    var market = settings.market === 'tw' ? 'tw' : 'us';
    var fileName = FILE_NAMES[market];
    var storageKey = settings.storageKey || ('stock-tracker.drive.' + market);
    var storage = settings.storage;
    var debounceMs = Number.isFinite(settings.debounceMs) ? settings.debounceMs : DEBOUNCE_MS;
    var setTimer = settings.setTimer || function (fn, ms) { return setTimeout(fn, ms); };
    var clearTimer = settings.clearTimer || function (id) { clearTimeout(id); };
    var drive = settings.drive || createDriveClient(settings.fetch);
    var cursor = readCursor(storage, storageKey);
    var accessToken = '';
    var tokenExpiresAt = 0;
    var pushTimer = null;
    var working = null;
    var pending = false;
    var generation = 0;
    var silentAttempted = false;
    var lastNotice = '';

    function saveCursor() {
      var saved = {
        linked: !!cursor.linked,
        fileId: cursor.fileId || '',
        syncedHash: cursor.syncedHash || '',
        remoteMd5: cursor.remoteMd5 || '',
        remoteModifiedTime: cursor.remoteModifiedTime || '',
        localUpdatedAt: cursor.localUpdatedAt || '',
      };
      storage.set(storageKey, JSON.stringify(saved));
    }

    function notify(message, kind) {
      lastNotice = message || '';
      if (typeof settings.onNotice === 'function') settings.onNotice(message, kind || 'info');
    }

    function emitState() {
      if (typeof settings.onState === 'function') {
        settings.onState({
          linked: !!cursor.linked,
          hasToken: tokenValid(),
        });
      }
    }

    function tokenValid() {
      return !!accessToken && Date.now() < tokenExpiresAt;
    }

    function canSync() {
      if (typeof settings.canSync === 'function') return !!settings.canSync();
      return true;
    }

    function currentGeneration() {
      return generation;
    }

    function messageFor(choice) {
      if (choice.reason === 'local-empty') return MESSAGES.localEmpty;
      if (choice.conflict && choice.reason === 'tie-keep-local') return MESSAGES.conflictKeepLocal;
      if (choice.conflict && choice.action === 'upload') return MESSAGES.conflictLocal;
      if (choice.conflict && choice.action === 'download') return MESSAGES.conflictRemote;
      if (choice.action === 'upload') return MESSAGES.uploaded;
      if (choice.action === 'download') return MESSAGES.downloaded;
      return MESSAGES.inSync;
    }

    function kindFor(choice) {
      if (choice.conflict) return 'conflict';
      if (choice.action === 'download') return 'download';
      return 'info';
    }

    function remoteChanged(file) {
      if (!file) return false;
      if (cursor.remoteMd5 && file.md5Checksum) return file.md5Checksum !== cursor.remoteMd5;
      if (cursor.remoteModifiedTime && file.modifiedTime) return file.modifiedTime !== cursor.remoteModifiedTime;
      return true;
    }

    function rememberFile(file, body) {
      cursor.fileId = file && file.id ? file.id : cursor.fileId;
      cursor.syncedHash = hashText(body);
      cursor.remoteMd5 = file && file.md5Checksum ? file.md5Checksum : '';
      cursor.remoteModifiedTime = file && file.modifiedTime ? file.modifiedTime : '';
      cursor.linked = true;
      saveCursor();
    }

    function deleteExtras(token, files, keepId) {
      var extras = (files || []).filter(function (file) {
        return file && file.id && file.id !== keepId;
      });
      return extras.reduce(function (chain, file) {
        return chain.then(function () {
          return drive.remove(token, file.id).catch(function () { return null; });
        });
      }, Promise.resolve());
    }

    function doWork(gen) {
      var localText = '';
      return Promise.resolve()
        .then(function () { return settings.readLocal(); })
        .then(function (text) {
          localText = typeof text === 'string' ? text : '';
          return drive.listByName(accessToken, fileName);
        })
        .then(function (files) {
          var newest = pickNewest(files);
          var changed = remoteChanged(newest);
          if (!newest || !changed) {
            return { files: files, newest: newest, changed: changed, remoteText: '', inspected: null };
          }
          return drive.download(accessToken, newest.id).then(function (remoteText) {
            return Promise.resolve(settings.inspectRemote(remoteText)).then(function (inspected) {
              return {
                files: files,
                newest: newest,
                changed: true,
                remoteText: remoteText,
                inspected: inspected || { ok: false },
              };
            });
          });
        })
        .then(function (found) {
          if (gen !== currentGeneration()) return { ok: false, reason: 'cancelled' };
          var snapshot = settings.localSnapshot() || {};
          var localHash = localText ? hashText(localText) : '';
          var dirty = !!localText && localHash !== cursor.syncedHash;
          if (!cursor.syncedHash && localText) dirty = true;
          var inspected = found.inspected;
          if (found.changed && (!inspected || !inspected.ok)) {
            notify(market === 'tw' ? MESSAGES.cannotReadCloud : MESSAGES.cannotOpenCloud, 'error');
            return { ok: false, reason: 'cannot-open' };
          }
          var remoteUpdatedAt = '';
          if (inspected && inspected.ok) {
            remoteUpdatedAt = inspected.updatedAt || (found.newest && found.newest.modifiedTime) || '';
          }
          var choice = reconcile({
            localPresent: !!localText,
            remotePresent: !!found.newest,
            localEmpty: !!snapshot.empty,
            remoteEmpty: inspected && inspected.ok ? !!inspected.empty : !found.newest,
            localDirty: dirty,
            remoteChanged: found.changed,
            hadBaseline: !!cursor.syncedHash,
            localUpdatedAt: snapshot.updatedAt || '',
            remoteUpdatedAt: remoteUpdatedAt,
          });

          if (choice.action === 'download') {
            if (gen !== currentGeneration()) return { ok: false, reason: 'cancelled' };
            return Promise.resolve(settings.applyRemote(found.remoteText)).then(function (applied) {
              if (gen !== currentGeneration()) return { ok: false, reason: 'cancelled' };
              if (!applied || !applied.ok) {
                if (applied && applied.error === 'locked') return { ok: false, reason: 'locked' };
                notify(market === 'tw' ? MESSAGES.cannotReadCloud : MESSAGES.cannotOpenCloud, 'error');
                return { ok: false, reason: 'cannot-open' };
              }
              return Promise.resolve(settings.readLocal()).then(function (after) {
                if (gen !== currentGeneration()) return { ok: false, reason: 'cancelled' };
                rememberFile(found.newest, typeof after === 'string' && after ? after : found.remoteText);
                notify(messageFor(choice), kindFor(choice));
                return deleteExtras(accessToken, found.files, found.newest.id).then(function () {
                  return { ok: true, action: 'download', conflict: choice.conflict, reason: choice.reason };
                });
              });
            });
          }

          if (choice.action === 'upload') {
            if (gen !== currentGeneration()) return { ok: false, reason: 'cancelled' };
            return Promise.resolve(settings.prepareUpload()).then(function (body) {
              if (gen !== currentGeneration()) return { ok: false, reason: 'cancelled' };
              if (typeof body !== 'string' || !body) {
                notify(MESSAGES.offline, 'error');
                return { ok: false, reason: 'no-body' };
              }
              if (market === 'us') assertUsEnvelope(body);
              var write = found.newest
                ? drive.uploadExisting(accessToken, found.newest.id, body)
                : drive.uploadNew(accessToken, fileName, body);
              return write.then(function (saved) {
                if (gen !== currentGeneration()) return { ok: false, reason: 'cancelled' };
                if (!saved || !saved.id) {
                  notify(MESSAGES.offline, 'error');
                  return { ok: false, reason: 'upload' };
                }
                rememberFile(saved, body);
                notify(messageFor(choice), kindFor(choice));
                return deleteExtras(accessToken, found.files, saved.id).then(function () {
                  return { ok: true, action: 'upload', conflict: choice.conflict, reason: choice.reason };
                });
              });
            });
          }

          if (found.newest && !cursor.fileId) {
            cursor.fileId = found.newest.id;
            saveCursor();
          }
          notify(MESSAGES.inSync, 'info');
          return { ok: true, action: 'none', conflict: false, reason: choice.reason };
        })
        .catch(function (error) {
          if (error && (error.code === 'plaintext' || error.code === 'not-envelope')) {
            notify(MESSAGES.uploadRejected, 'error');
            return { ok: false, reason: 'plaintext' };
          }
          var status = error && error.status;
          if (status === 401) {
            accessToken = '';
            tokenExpiresAt = 0;
            emitState();
            notify(MESSAGES.needReconnect, 'error');
            return { ok: false, reason: 'unauthorized' };
          }
          if (status === 403) {
            notify(MESSAGES.forbidden, 'error');
            return { ok: false, reason: 'forbidden' };
          }
          notify(MESSAGES.offline, 'error');
          return { ok: false, reason: 'error' };
        });
    }

    function reconcileNow() {
      if (working) {
        pending = true;
        return working;
      }
      var gen = currentGeneration();
      working = doWork(gen).then(function (result) {
        working = null;
        if (pending && gen === currentGeneration()) {
          pending = false;
          return reconcileNow();
        }
        pending = false;
        return result;
      }, function (error) {
        working = null;
        pending = false;
        return Promise.reject(error);
      });
      return working;
    }

    // 回傳 { ok } 。範圍若超出 appDataFolder，撤銷權杖且不使用。
    function takeToken(response) {
      if (!response || response.error || !response.access_token) {
        return { ok: false, reason: 'need-reconnect' };
      }
      if (!scopeAllowed(response.scope)) {
        accessToken = '';
        tokenExpiresAt = 0;
        if (settings.revoke) {
          try { settings.revoke(response.access_token); } catch (error) { /* 過寬的權杖不留下 */ }
        }
        notify(MESSAGES.scopeRejected, 'error');
        emitState();
        return { ok: false, reason: 'scope' };
      }
      accessToken = response.access_token;
      var seconds = Number(response.expires_in);
      if (!Number.isFinite(seconds) || seconds < 60) seconds = 3600;
      tokenExpiresAt = Date.now() + Math.max(30, seconds - 60) * 1000;
      cursor.linked = true;
      saveCursor();
      emitState();
      return { ok: true };
    }

    function askToken(prompt, callback) {
      if (typeof settings.requestToken !== 'function') {
        callback({ error: 'no-token-provider' });
        return;
      }
      settings.requestToken(prompt, callback);
    }

    function afterToken(response) {
      if (response && response.error === 'gis-not-ready') {
        return Promise.resolve({ ok: false, reason: 'gis-not-ready' });
      }
      var taken = takeToken(response);
      if (!taken.ok) {
        if (taken.reason !== 'scope') notify(MESSAGES.needReconnect, 'error');
        return Promise.resolve({ ok: false, reason: taken.reason });
      }
      if (!canSync()) return Promise.resolve({ ok: false, reason: 'locked' });
      notify(MESSAGES.syncing, 'info');
      return reconcileNow();
    }

    function syncNow() {
      if (!canSync()) return Promise.resolve({ ok: false, reason: 'locked' });
      var problem = clientIdProblem(settings.clientId);
      if (problem === 'empty') {
        notify(MESSAGES.missingClientId, 'info');
        return Promise.resolve({ ok: false, reason: 'missing-client-id' });
      }
      if (problem === 'secret') {
        notify(MESSAGES.looksLikeSecret, 'error');
        return Promise.resolve({ ok: false, reason: 'secret' });
      }
      if (!tokenValid()) {
        return new Promise(function (resolve) {
          askToken('', function (response) {
            afterToken(response).then(resolve);
          });
        });
      }
      notify(MESSAGES.syncing, 'info');
      return reconcileNow();
    }

    function connect() {
      var problem = clientIdProblem(settings.clientId);
      if (problem === 'empty') {
        notify(MESSAGES.missingClientId, 'info');
        return Promise.resolve({ ok: false, reason: 'missing-client-id' });
      }
      if (problem === 'secret') {
        notify(MESSAGES.looksLikeSecret, 'error');
        return Promise.resolve({ ok: false, reason: 'secret' });
      }
      return new Promise(function (resolve) {
        askToken('consent', function (response) {
          afterToken(response).then(resolve);
        });
      });
    }

    function disconnect() {
      var token = accessToken;
      generation += 1;
      pending = false;
      if (pushTimer) clearTimer(pushTimer);
      pushTimer = null;
      accessToken = '';
      tokenExpiresAt = 0;
      cursor = defaultCursor();
      saveCursor();
      if (token && settings.revoke) {
        try { settings.revoke(token); } catch (error) { /* 中斷時撤銷失敗仍清掉本地狀態 */ }
      }
      notify(MESSAGES.disconnected, 'info');
      emitState();
    }

    function onLocalChanged() {
      if (!cursor.linked || !canSync()) return;
      var snapshot = settings.localSnapshot ? settings.localSnapshot() : null;
      if (snapshot && snapshot.updatedAt) {
        cursor.localUpdatedAt = snapshot.updatedAt;
        saveCursor();
      }
      if (pushTimer) clearTimer(pushTimer);
      pushTimer = setTimer(function () {
        pushTimer = null;
        if (!cursor.linked || !canSync()) return null;
        return syncNow();
      }, debounceMs);
    }

    function cancelPending() {
      generation += 1;
      pending = false;
      if (pushTimer) clearTimer(pushTimer);
      pushTimer = null;
    }

    function syncIfLinked() {
      if (!cursor.linked || !canSync()) return Promise.resolve({ ok: false, reason: 'idle' });
      if (!tokenValid() && typeof settings.gisReady === 'function' && !settings.gisReady()) {
        return Promise.resolve({ ok: false, reason: 'gis-not-ready' });
      }
      if (!tokenValid() && silentAttempted) return Promise.resolve({ ok: false, reason: 'need-reconnect' });
      if (!tokenValid()) silentAttempted = true;
      return syncNow();
    }

    function onLocalWiped() {
      cancelPending();
      cursor.syncedHash = '';
      cursor.remoteMd5 = '';
      cursor.remoteModifiedTime = '';
      cursor.localUpdatedAt = '';
      saveCursor();
    }

    function notifyMissing() {
      var problem = clientIdProblem(settings.clientId);
      if (problem === 'secret') notify(MESSAGES.looksLikeSecret, 'error');
      else if (problem === 'empty') notify(MESSAGES.missingClientId, 'info');
      emitState();
    }

    emitState();

    return {
      connect: connect,
      disconnect: disconnect,
      syncNow: syncNow,
      syncIfLinked: syncIfLinked,
      onLocalChanged: onLocalChanged,
      onLocalWiped: onLocalWiped,
      cancelPending: cancelPending,
      notifyMissing: notifyMissing,
      tokenValid: tokenValid,
      isLinked: function () { return !!cursor.linked; },
      notice: function () { return lastNotice; },
    };
  }

  var gisState = 'idle';
  var gisLoading = null;

  function gisReady() {
    return typeof globalThis !== 'undefined'
      && globalThis.google
      && globalThis.google.accounts
      && globalThis.google.accounts.oauth2;
  }

  function loadGisScript() {
    if (gisReady()) {
      gisState = 'ready';
      return Promise.resolve(true);
    }
    if (typeof document === 'undefined') return Promise.resolve(false);
    if (gisLoading) return gisLoading;
    gisState = 'loading';
    gisLoading = new Promise(function (resolve) {
      var existing = document.getElementById('google-gsi-client');
      function finish(ok) {
        gisState = ok && gisReady() ? 'ready' : 'failed';
        if (!ok) gisState = 'failed';
        resolve(gisState === 'ready');
      }
      if (existing) {
        if (gisReady()) finish(true);
        else {
          existing.addEventListener('load', function () { finish(true); });
          existing.addEventListener('error', function () { finish(false); });
        }
        return;
      }
      var script = document.createElement('script');
      script.id = 'google-gsi-client';
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = function () { finish(true); };
      script.onerror = function () { finish(false); };
      document.head.appendChild(script);
    });
    return gisLoading;
  }

  function preload(clientId) {
    if (!clientIdReady(clientId)) return;
    if (typeof location !== 'undefined' && location.protocol === 'file:') return;
    loadGisScript().catch(function () { gisState = 'failed'; });
  }

  function mount(options) {
    var settings = options || {};
    var connectBtn = document.getElementById(settings.connectId || 'drive-connect');
    var disconnectBtn = document.getElementById(settings.disconnectId || 'drive-disconnect');
    var statusEl = document.getElementById(settings.statusId || 'drive-status');
    var noticeEl = document.getElementById(settings.noticeId || 'drive-notice');
    var tokenClient = null;
    var pendingCallback = null;

    function settle(response) {
      var callback = pendingCallback;
      pendingCallback = null;
      if (callback) callback(response || {});
    }

    function ensureClient() {
      if (tokenClient) return tokenClient;
      if (!gisReady()) return null;
      tokenClient = globalThis.google.accounts.oauth2.initTokenClient({
        client_id: String(settings.clientId || '').trim(),
        scope: SCOPE,
        callback: function (response) { settle(response); },
        error_callback: function (error) {
          settle({ error: (error && error.type) || 'popup_failed' });
        },
      });
      return tokenClient;
    }

    settings.requestToken = function (prompt, callback) {
      var client = ensureClient();
      if (!client) {
        callback({ error: 'gis-not-ready' });
        return;
      }
      if (pendingCallback) {
        callback({ error: 'busy' });
        return;
      }
      pendingCallback = callback;
      try {
        // 必須在使用者點擊的當下呼叫，手機 Safari 才不會擋下登入視窗。
        client.requestAccessToken({
          prompt: prompt === 'consent' ? 'consent' : '',
        });
      } catch (error) {
        settle({ error: 'popup_failed' });
      }
    };
    settings.gisReady = gisReady;
    settings.revoke = function (token) {
      if (gisReady() && globalThis.google.accounts.oauth2.revoke) {
        globalThis.google.accounts.oauth2.revoke(token);
      }
    };
    settings.onNotice = function (message, kind) {
      if (statusEl) statusEl.textContent = message || '';
      if (noticeEl) {
        var important = kind === 'conflict' || kind === 'error';
        noticeEl.hidden = !important;
        noticeEl.textContent = important ? (message || '') : '';
      }
      if (typeof options.onMirror === 'function' && (kind === 'conflict' || kind === 'error' || kind === 'download')) {
        options.onMirror(message);
      }
    };
    settings.onState = function (ui) {
      if (connectBtn) {
        var showConnect = !ui.linked || !ui.hasToken;
        connectBtn.hidden = !showConnect;
        connectBtn.textContent = ui.linked ? '重新連結 Google 雲端硬碟' : '連結 Google 雲端硬碟';
      }
      if (disconnectBtn) disconnectBtn.hidden = !ui.linked;
    };

    var session = createSession(settings);
    if (connectBtn) {
      connectBtn.addEventListener('click', function () {
        if (!clientIdReady(settings.clientId)) {
          session.connect();
          return;
        }
        if (typeof location !== 'undefined' && location.protocol === 'file:') {
          if (statusEl) statusEl.textContent = MESSAGES.fileProtocol;
          return;
        }
        if (!gisReady()) {
          if (gisState === 'failed') {
            if (statusEl) statusEl.textContent = MESSAGES.gisFailed;
            return;
          }
          loadGisScript().then(function (ok) {
            if (statusEl) statusEl.textContent = ok ? MESSAGES.gisNotReady : MESSAGES.gisFailed;
          });
          return;
        }
        session.connect();
      });
    }
    if (disconnectBtn) {
      disconnectBtn.addEventListener('click', function () {
        session.disconnect();
      });
    }
    var fileOrigin = typeof location !== 'undefined' && location.protocol === 'file:';
    if (!clientIdReady(settings.clientId)) session.notifyMissing();
    else if (fileOrigin) {
      if (statusEl) statusEl.textContent = MESSAGES.fileProtocol;
    } else {
      preload(settings.clientId);
      loadGisScript().then(function () {
        session.syncIfLinked();
      });
    }
    return session;
  }

  return {
    SCOPE: SCOPE,
    FILE_NAMES: FILE_NAMES,
    DEBOUNCE_MS: DEBOUNCE_MS,
    MESSAGES: MESSAGES,
    clientIdReady: clientIdReady,
    clientIdProblem: clientIdProblem,
    hashText: hashText,
    reconcile: reconcile,
    cleanHolder: cleanHolder,
    portfolioTitle: portfolioTitle,
    portfolioEmpty: portfolioEmpty,
    assertUsEnvelope: assertUsEnvelope,
    stringifyTw: stringifyTw,
    parseTw: parseTw,
    pickNewest: pickNewest,
    scopeAllowed: scopeAllowed,
    createDriveClient: createDriveClient,
    createSession: createSession,
    preload: preload,
    mount: mount,
  };
});
