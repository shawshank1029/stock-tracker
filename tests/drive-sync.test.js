/*
 * 檢查 Google 雲端硬碟同步：只使用 appDataFolder（另外只多要帳號身分）、
 * 美股上傳明文、舊密文不再上傳、兩邊都改過時留較新的一份。
 * 在專案根目錄執行：node tests/drive-sync.test.js
 */
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var DriveSync = require('../drive-sync.js');
var Vault = require('../vault.js');
var Config = require('../config.js');

var passed = 0;
var failed = 0;
var CLIENT_ID = '922872283401-ia58rjpf0p9k7tn6l79l7lmmtn38an5p.apps.googleusercontent.com';
var queue = Promise.resolve();

function test(name, fn) {
  queue = queue.then(function () {
    return Promise.resolve().then(fn).then(function () {
      passed += 1;
      console.log('通過  ' + name);
    }).catch(function (error) {
      failed += 1;
      console.error('失敗  ' + name);
      console.error(error);
    });
  });
}

function memoryStorage() {
  var data = {};
  return {
    get: function (key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    set: function (key, value) {
      data[key] = String(value);
      return true;
    },
    remove: function (key) { delete data[key]; },
  };
}

function jsonResponse(status, body) {
  var text = body == null ? '' : JSON.stringify(body);
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status: status,
    text: function () { return Promise.resolve(text); },
  });
}

function textResponse(status, text) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status: status,
    text: function () { return Promise.resolve(text); },
  });
}

function createMockDrive() {
  var files = [];
  var calls = [];
  var nextId = 1;

  function fetchImpl(url, options) {
    var method = (options && options.method) || 'GET';
    var headers = (options && options.headers) || {};
    calls.push({ url: url, method: method, headers: headers, body: options && options.body });
    var auth = headers.Authorization || '';
    if (auth.indexOf('Bearer ') !== 0) return jsonResponse(401, { error: 'unauthorized' });
    var parsed = new URL(url);

    if (parsed.pathname === '/drive/v3/files' && method === 'GET') {
      if (parsed.searchParams.get('spaces') !== 'appDataFolder') {
        return jsonResponse(403, { error: 'spaces' });
      }
      var query = parsed.searchParams.get('q') || '';
      var nameMatch = query.match(/name = '([^']+)'/);
      var name = nameMatch ? nameMatch[1] : '';
      var listed = files.filter(function (file) { return file.name === name; }).map(function (file) {
        return {
          id: file.id,
          name: file.name,
          modifiedTime: file.modifiedTime,
          md5Checksum: file.md5,
        };
      });
      return jsonResponse(200, { files: listed });
    }

    if (parsed.searchParams.get('alt') === 'media' && method === 'GET') {
      var downloadId = decodeURIComponent(parsed.pathname.split('/').pop());
      var found = files.filter(function (file) { return file.id === downloadId; })[0];
      if (!found) return jsonResponse(404, { error: 'missing' });
      return textResponse(200, found.body);
    }

    if (parsed.pathname === '/upload/drive/v3/files' && method === 'POST') {
      var raw = String(options.body || '');
      var metaMatch = raw.match(/\{"name":"[^"]+","parents":\["appDataFolder"\]\}/);
      if (!metaMatch) return jsonResponse(400, { error: 'meta' });
      var meta = JSON.parse(metaMatch[0]);
      var marker = '\r\n\r\n';
      var first = raw.indexOf(marker);
      var second = raw.indexOf(marker, first + marker.length);
      var end = raw.lastIndexOf('\r\n--');
      var fileBody = raw.slice(second + marker.length, end);
      var created = {
        id: 'file-' + nextId,
        name: meta.name,
        modifiedTime: new Date(Date.UTC(2026, 10, 30, 8, nextId, 0)).toISOString(),
        md5: DriveSync.hashText(fileBody),
        body: fileBody,
      };
      nextId += 1;
      files.push(created);
      return jsonResponse(200, {
        id: created.id,
        name: created.name,
        modifiedTime: created.modifiedTime,
        md5Checksum: created.md5,
      });
    }

    if (parsed.pathname.indexOf('/upload/drive/v3/files/') === 0 && method === 'PATCH') {
      var patchId = decodeURIComponent(parsed.pathname.split('/').pop());
      var target = files.filter(function (file) { return file.id === patchId; })[0];
      if (!target) return jsonResponse(404, { error: 'missing' });
      target.body = String(options.body || '');
      target.md5 = DriveSync.hashText(target.body);
      target.modifiedTime = new Date(Date.UTC(2026, 10, 30, 9, nextId, 0)).toISOString();
      nextId += 1;
      return jsonResponse(200, {
        id: target.id,
        name: target.name,
        modifiedTime: target.modifiedTime,
        md5Checksum: target.md5,
      });
    }

    if (method === 'DELETE') {
      var deleteId = decodeURIComponent(parsed.pathname.split('/').pop());
      files = files.filter(function (file) { return file.id !== deleteId; });
      return textResponse(204, '');
    }

    return jsonResponse(404, { error: 'unknown', url: url, method: method });
  }

  return {
    fetch: fetchImpl,
    files: function () { return files; },
    calls: function () { return calls; },
    put: function (file) { files.push(file); },
  };
}

function manualTimers() {
  var items = [];
  return {
    items: items,
    setTimer: function (fn, ms) {
      var id = items.length + 1;
      items.push({ id: id, fn: fn, ms: ms, cleared: false });
      return id;
    },
    clearTimer: function (id) {
      items.forEach(function (item) {
        if (item.id === id) item.cleared = true;
      });
    },
    runNext: function () {
      var pending = items.filter(function (item) { return !item.cleared && !item.ran; });
      if (!pending.length) throw new Error('沒有待執行的計時器');
      var item = pending[0];
      item.ran = true;
      return item.fn();
    },
  };
}

function baseSession(extra) {
  var options = {
    market: 'us',
    clientId: CLIENT_ID,
    storage: memoryStorage(),
    storageKey: 'stock-tracker.drive.us',
    canSync: function () { return true; },
    readLocal: function () { return extra.local.text; },
    localSnapshot: function () {
      return {
        present: !!extra.local.text,
        empty: !!extra.local.empty,
        updatedAt: extra.local.updatedAt || '',
      };
    },
    inspectRemote: function (text) {
      extra.inspected = extra.inspected || [];
      extra.inspected.push(text);
      return extra.remoteInfo(text);
    },
    applyRemote: function (text) {
      extra.applied = text;
      extra.local.text = text;
      extra.local.empty = extra.remoteInfo(text).empty;
      extra.local.updatedAt = extra.remoteInfo(text).updatedAt;
      return { ok: true };
    },
    prepareUpload: function () {
      if (extra.prepare) return extra.prepare();
      return extra.local.text;
    },
    requestToken: function (prompt, callback) {
      extra.prompts = extra.prompts || [];
      extra.prompts.push(prompt);
      callback({
        access_token: 'token-1',
        expires_in: 3600,
        scope: DriveSync.SCOPE,
      });
    },
    revoke: function (token) {
      extra.revoked = extra.revoked || [];
      extra.revoked.push(token);
    },
    drive: null,
  };
  var drive = extra.drive || createMockDrive();
  extra.drive = drive;
  options.drive = DriveSync.createDriveClient(drive.fetch);
  if (extra.timers) {
    options.setTimer = extra.timers.setTimer;
    options.clearTimer = extra.timers.clearTimer;
    options.debounceMs = 1000;
  }
  Object.keys(extra.overrides || {}).forEach(function (key) {
    options[key] = extra.overrides[key];
  });
  extra.notices = [];
  options.onNotice = function (message, kind) {
    extra.notices.push({ message: message, kind: kind });
  };
  return DriveSync.createSession(options);
}

test('設定檔裡是公開的用戶端 ID，沒有密鑰', function () {
  var source = fs.readFileSync(path.join(__dirname, '../config.js'), 'utf8');
  assert.strictEqual(Config.GOOGLE_CLIENT_ID, CLIENT_ID);
  assert.ok(/GOOGLE_CLIENT_ID\s*=\s*'922872283401-ia58rjpf0p9k7tn6l79l7lmmtn38an5p\.apps\.googleusercontent\.com'/.test(source));
  assert.strictEqual(source.indexOf('client_secret'), -1);
  assert.strictEqual(source.indexOf('GOCSPX-'), -1);
  assert.strictEqual(source.indexOf('PRIVATE KEY'), -1);
  assert.strictEqual(DriveSync.clientIdReady(Config.GOOGLE_CLIENT_ID), true);
  assert.strictEqual(DriveSync.clientIdReady(''), false);
  assert.strictEqual(DriveSync.clientIdReady('   '), false);
  assert.strictEqual(DriveSync.clientIdProblem('GOCSPX-secret'), 'secret');
});

test('雲端硬碟範圍只有 appDataFolder，另外只多要帳號身分', function () {
  var source = fs.readFileSync(path.join(__dirname, '../drive-sync.js'), 'utf8');
  var found = source.match(/https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]+/g) || [];
  var unique = {};
  found.forEach(function (item) { unique[item] = true; });
  assert.deepStrictEqual(Object.keys(unique).sort(), [
    'https://www.googleapis.com/auth/drive.appdata',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
  ]);
  assert.strictEqual(source.indexOf('https://www.googleapis.com/auth/drive.file'), -1);
  assert.strictEqual(source.indexOf('https://www.googleapis.com/auth/drive"'), -1);
  assert.strictEqual(DriveSync.SCOPE, 'https://www.googleapis.com/auth/drive.appdata');
  assert.ok(DriveSync.SCOPE_REQUEST.indexOf('openid') !== -1);
  assert.ok(DriveSync.SCOPE_REQUEST.indexOf('email') !== -1);
  assert.ok(DriveSync.SCOPE_REQUEST.indexOf('profile') !== -1);
  assert.strictEqual(DriveSync.scopeAllowed(DriveSync.SCOPE), true);
  assert.strictEqual(DriveSync.scopeAllowed(DriveSync.SCOPE_REQUEST), true);
  assert.strictEqual(DriveSync.scopeAllowed(''), true);
  assert.strictEqual(DriveSync.scopeAllowed(DriveSync.SCOPE + ' https://www.googleapis.com/auth/userinfo.email openid'), true);
  assert.strictEqual(DriveSync.scopeAllowed('https://www.googleapis.com/auth/drive'), false);
  assert.strictEqual(DriveSync.scopeAllowed(DriveSync.SCOPE + ' https://www.googleapis.com/auth/drive.file'), false);
  assert.strictEqual(DriveSync.scopeAllowed('openid email profile'), false);
});

test('說明有寫到測試模式', function () {
  var readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  assert.ok(readme.indexOf('測試') !== -1);
  assert.ok(readme.indexOf('測試使用者') !== -1);
  assert.ok(readme.indexOf(CLIENT_ID) !== -1);
  assert.ok(readme.indexOf('stock-tracker-516308') !== -1);
});

test('衝突時留較新的修改，空白清單不會蓋掉雲端', function () {
  assert.deepStrictEqual(
    DriveSync.reconcile({
      localPresent: true,
      remotePresent: true,
      localEmpty: false,
      remoteEmpty: false,
      localDirty: true,
      remoteChanged: true,
      hadBaseline: true,
      localUpdatedAt: '2026-11-30T02:00:00.000Z',
      remoteUpdatedAt: '2026-11-30T03:00:00.000Z',
    }),
    { action: 'download', conflict: true, reason: 'remote-newer' }
  );
  assert.deepStrictEqual(
    DriveSync.reconcile({
      localPresent: true,
      remotePresent: true,
      localEmpty: false,
      remoteEmpty: false,
      localDirty: true,
      remoteChanged: true,
      hadBaseline: true,
      localUpdatedAt: '2026-11-30T04:00:00.000Z',
      remoteUpdatedAt: '2026-11-30T03:00:00.000Z',
    }),
    { action: 'upload', conflict: true, reason: 'local-newer' }
  );
  assert.deepStrictEqual(
    DriveSync.reconcile({
      localPresent: true,
      remotePresent: true,
      localEmpty: true,
      remoteEmpty: false,
      localDirty: true,
      remoteChanged: true,
      hadBaseline: false,
      localUpdatedAt: '2026-11-30T09:00:00.000Z',
      remoteUpdatedAt: '2026-11-30T01:00:00.000Z',
    }),
    { action: 'download', conflict: false, reason: 'local-empty' }
  );
  assert.deepStrictEqual(
    DriveSync.reconcile({
      localPresent: true,
      remotePresent: true,
      localEmpty: true,
      remoteEmpty: false,
      localDirty: true,
      remoteChanged: false,
      hadBaseline: true,
      localUpdatedAt: '2026-11-30T09:00:00.000Z',
      remoteUpdatedAt: '',
    }),
    { action: 'upload', conflict: false, reason: 'local-only' }
  );
  assert.strictEqual(DriveSync.MESSAGES.conflictRemote.indexOf('這台裝置和雲端都有修改'), 0);
  assert.strictEqual(DriveSync.MESSAGES.conflictLocal.indexOf('這台裝置和雲端都有修改'), 0);
  assert.ok(DriveSync.MESSAGES.missingClientId.indexOf('GOOGLE_CLIENT_ID') !== -1);
});

test('美股上傳明文而且可以含自己的金鑰，舊密文不准再上傳', function () {
  return Vault.create('abc', {
    holdings: [{ ticker: 'AAPL', shares: 2, avgCost: 10 }],
    settings: { apiKey: 'SENTINEL_API_9f3c2a7b', colorMode: 'us' },
    transactions: [{ id: 't1' }],
    updatedAt: '2026-11-30T00:00:00.000Z',
  }).then(function (created) {
    var envelopeText = JSON.stringify(created.envelope);
    assert.strictEqual(DriveSync.isUsEnvelope(envelopeText), true);
    assert.strictEqual(envelopeText.indexOf('SENTINEL_API_9f3c2a7b'), -1);
    assert.throws(function () {
      DriveSync.assertUsDocument(envelopeText);
    }, function (error) { return error.code === 'envelope'; });
    var plain = DriveSync.stringifyUs({
      updatedAt: '2026-11-30T00:00:00.000Z',
      holder: '王佳興',
      holdings: [{ ticker: 'AAPL', shares: 2, avgCost: 10 }],
      transactions: [{ id: 't1' }],
      settings: { apiKey: 'SENTINEL_API_9f3c2a7b', colorMode: 'us', chartStyle: 'line' },
    });
    assert.strictEqual(DriveSync.assertUsDocument(plain), plain);
    var parsed = DriveSync.parseUs(plain);
    assert.strictEqual(parsed.encrypted, false);
    assert.strictEqual(parsed.market, 'us');
    assert.strictEqual(parsed.settings.apiKey, 'SENTINEL_API_9f3c2a7b');
    assert.strictEqual(parsed.holder, '王佳興');
    assert.strictEqual(DriveSync.parseUs(envelopeText), null);

    var tw = DriveSync.stringifyTw({
      updatedAt: '2026-11-30T00:00:00.000Z',
      holder: ' 王佳興 ',
      holdings: [{ ticker: '2330', shares: 1, avgCost: 580 }],
      transactions: [],
      settings: {},
      quotes: { '2330': { price: 999 } },
    });
    var parsed = DriveSync.parseTw(tw);
    assert.strictEqual(parsed.encrypted, false);
    assert.strictEqual(parsed.market, 'tw');
    assert.strictEqual(parsed.holder, '王佳興');
    assert.strictEqual(parsed.holdings.length, 1);
    assert.strictEqual(DriveSync.portfolioTitle('tw', '王佳興'), '王佳興的台股組合');
    assert.strictEqual(DriveSync.portfolioTitle('us', '王佳興'), '王佳興的美股組合');
    assert.strictEqual(DriveSync.portfolioTitle('us', '   '), '美股投資組合');
    assert.strictEqual(DriveSync.portfolioTitle('tw', ''), '台股投資組合');
    assert.strictEqual(DriveSync.cleanHolder('  ' + '名'.repeat(50)), '名'.repeat(40));
    assert.deepStrictEqual(parsed.transactions, []);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(parsed, 'quotes'), false);
    assert.strictEqual(tw.indexOf('quotes'), -1);
    assert.strictEqual(DriveSync.parseTw(envelopeText), null);
  });
});

test('沒有用戶端 ID 或範圍過寬時不會上傳', function () {
  var prompts = 0;
  var empty = baseSession({
    local: { text: '{"ciphertext":"abc"}', empty: false, updatedAt: '2026-11-30T00:00:00.000Z' },
    remoteInfo: function () { return { ok: true, empty: true, updatedAt: '' }; },
    overrides: {
      clientId: '',
      requestToken: function () { prompts += 1; },
    },
  });
  return empty.connect().then(function (result) {
    assert.strictEqual(result.reason, 'missing-client-id');
    assert.strictEqual(prompts, 0);
    assert.ok(empty.notice().indexOf('GOOGLE_CLIENT_ID') !== -1);
    var secret = baseSession({
      local: { text: 'x', empty: false, updatedAt: '' },
      remoteInfo: function () { return { ok: true, empty: true, updatedAt: '' }; },
      overrides: { clientId: 'GOCSPX-not-a-client-id' },
    });
    return secret.connect();
  }).then(function (result) {
    assert.strictEqual(result.reason, 'secret');
    var wide = {
      local: { text: 'LOCAL', empty: false, updatedAt: '2026-11-30T00:00:00.000Z' },
      remoteInfo: function () { return { ok: true, empty: true, updatedAt: '' }; },
    };
    var session = baseSession(wide);
    session = DriveSync.createSession({
      market: 'us',
      clientId: CLIENT_ID,
      storage: memoryStorage(),
      canSync: function () { return true; },
      readLocal: function () { return 'LOCAL-ENVELOPE'; },
      localSnapshot: function () { return { empty: false, updatedAt: '2026-11-30T00:00:00.000Z' }; },
      inspectRemote: function () { return { ok: true, empty: true, updatedAt: '' }; },
      applyRemote: function () { return { ok: true }; },
      prepareUpload: function () { return 'LOCAL-ENVELOPE'; },
      requestToken: function (prompt, callback) {
        callback({
          access_token: 'too-wide',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/drive',
        });
      },
      revoke: function (token) { wide.revoked = token; },
      drive: DriveSync.createDriveClient(wide.drive.fetch),
      onNotice: function (message) { wide.notice = message; },
    });
    return session.connect();
  }).then(function (result) {
    assert.strictEqual(result.reason, 'scope');
    assert.strictEqual(result.ok, false);
  });
});

test('美股上傳明文，衝突時雲端較新的會蓋回這台', function () {
  var sentinel = 'SENTINEL_API_9f3c2a7b';
  var localText = DriveSync.stringifyUs({
    holder: '王佳興',
    holdings: [{ id: 'h1', ticker: 'MSFT', shares: 3, avgCost: 100 }],
    settings: { apiKey: sentinel, colorMode: 'us', chartStyle: 'line' },
    transactions: [{ id: 'buy-1', ticker: 'MSFT' }],
    updatedAt: '2026-11-30T01:00:00.000Z',
  });
  var state = {
    text: localText,
    empty: false,
    updatedAt: '2026-11-30T01:00:00.000Z',
  };
  var drive = createMockDrive();
  var notices = [];
  var session = DriveSync.createSession({
    market: 'us',
    clientId: CLIENT_ID,
    storage: memoryStorage(),
    canSync: function () { return true; },
    readLocal: function () { return state.text; },
    localSnapshot: function () {
      return { present: !!state.text, empty: state.empty, updatedAt: state.updatedAt };
    },
    inspectRemote: function (text) {
      var doc = DriveSync.parseUs(text);
      if (!doc) return { ok: false };
      return { ok: true, empty: DriveSync.portfolioEmpty(doc), updatedAt: doc.updatedAt || '' };
    },
    applyRemote: function (text) {
      var doc = DriveSync.parseUs(text);
      if (!doc) return { ok: false };
      state.text = text;
      state.updatedAt = doc.updatedAt;
      state.empty = DriveSync.portfolioEmpty(doc);
      state.payload = doc;
      return { ok: true };
    },
    prepareUpload: function () { return state.text; },
    requestToken: function (prompt, callback) {
      callback({ access_token: 'token-1', expires_in: 3600, scope: DriveSync.SCOPE });
    },
    drive: DriveSync.createDriveClient(drive.fetch),
    onNotice: function (message, kind) { notices.push({ message: message, kind: kind }); },
  });
  return session.connect().then(function (result) {
    assert.strictEqual(result.action, 'upload');
    var stored = drive.files()[0];
    assert.strictEqual(stored.name, 'stock-tracker-us.json');
    assert.strictEqual(stored.body, localText);
    assert.ok(stored.body.indexOf(sentinel) !== -1);
    assert.ok(stored.body.indexOf('MSFT') !== -1);
    var upload = drive.calls().filter(function (call) { return call.method === 'POST'; })[0];
    assert.ok(upload.body.indexOf('"parents":["appDataFolder"]') !== -1);
    assert.strictEqual(upload.url.indexOf('spaces=appDataFolder') === -1, true);
    var remoteText = DriveSync.stringifyUs({
      holder: '王佳興',
      holdings: [{ id: 'h2', ticker: 'AAPL', shares: 1, avgCost: 20 }],
      settings: { apiKey: sentinel, colorMode: 'tw', chartStyle: 'candle' },
      transactions: [],
      updatedAt: '2026-11-30T05:00:00.000Z',
    });
    var file = drive.files()[0];
    file.body = remoteText;
    file.md5 = DriveSync.hashText(remoteText);
    file.modifiedTime = '2026-11-30T05:00:01.000Z';
    state.text = DriveSync.stringifyUs({
      holdings: [{ id: 'h1', ticker: 'MSFT', shares: 4, avgCost: 100 }],
      settings: { apiKey: sentinel, colorMode: 'us', chartStyle: 'line' },
      transactions: [{ id: 'buy-1', ticker: 'MSFT' }],
      updatedAt: '2026-11-30T02:00:00.000Z',
    });
    state.updatedAt = '2026-11-30T02:00:00.000Z';
    return session.syncNow();
  }).then(function (result) {
    assert.strictEqual(result.action, 'download');
    assert.strictEqual(result.conflict, true);
    assert.strictEqual(state.payload.holdings[0].ticker, 'AAPL');
    assert.strictEqual(state.payload.settings.apiKey, sentinel);
    assert.strictEqual(state.payload.holder, '王佳興');
    var conflict = notices.filter(function (item) { return item.kind === 'conflict'; }).pop();
    assert.ok(conflict.message.indexOf('這台裝置和雲端都有修改') !== -1);
    assert.ok(conflict.message.indexOf('雲端較新') !== -1);
  });
});

test('這台較新時會上傳，並用中文說明兩邊都改過', function () {
  var state = {
    text: '',
    updatedAt: '2026-11-30T01:00:00.000Z',
    empty: false,
  };
  var drive = createMockDrive();
  var notices = [];
  function remoteInfo() {
    return { ok: true, empty: false, updatedAt: '2026-11-30T01:00:00.000Z' };
  }
  var session = DriveSync.createSession({
    market: 'us',
    clientId: CLIENT_ID,
    storage: memoryStorage(),
    canSync: function () { return true; },
    readLocal: function () { return state.text; },
    localSnapshot: function () {
      return { present: !!state.text, empty: false, updatedAt: state.updatedAt };
    },
    inspectRemote: function () { return remoteInfo(); },
    applyRemote: function (text) {
      state.text = text;
      return { ok: true };
    },
    prepareUpload: function () { return state.text; },
    requestToken: function (prompt, callback) {
      callback({ access_token: 'token-1', expires_in: 3600, scope: DriveSync.SCOPE });
    },
    drive: DriveSync.createDriveClient(drive.fetch),
    onNotice: function (message, kind) { notices.push({ message: message, kind: kind }); },
  });
  state.text = DriveSync.stringifyUs({
    holdings: [{ ticker: 'IBM', shares: 1, avgCost: 1 }],
    settings: { apiKey: '' },
    transactions: [],
    updatedAt: state.updatedAt,
  });
  return session.connect().then(function () {
    var first = drive.files()[0].body;
    state.text = DriveSync.stringifyUs({
      holdings: [{ ticker: 'IBM', shares: 2, avgCost: 1 }],
      settings: { apiKey: '' },
      transactions: [],
      updatedAt: '2026-11-30T06:00:00.000Z',
    });
    state.updatedAt = '2026-11-30T06:00:00.000Z';
    drive.files()[0].body = first;
    drive.files()[0].md5 = 'remote-also-changed';
    drive.files()[0].modifiedTime = '2026-11-30T04:00:00.000Z';
    return session.syncNow();
  }).then(function (result) {
    assert.strictEqual(result.conflict, true);
    assert.strictEqual(result.action, 'upload');
    assert.strictEqual(drive.files()[0].body, state.text);
    assert.ok(drive.files()[0].body.indexOf('IBM') !== -1);
    var conflict = notices.filter(function (item) { return item.kind === 'conflict'; }).pop();
    assert.ok(conflict.message.indexOf('保留較新的這一台') !== -1);
  });
});

test('台股用另一個檔案，而且標成沒有加密', function () {
  var holdings = [{ id: 'tw1', ticker: '2330', shares: 10, avgCost: 580 }];
  var drive = createMockDrive();
  var session = DriveSync.createSession({
    market: 'tw',
    clientId: CLIENT_ID,
    storage: memoryStorage(),
    storageKey: 'stock-tracker.drive.tw',
    canSync: function () { return true; },
    readLocal: function () {
      return DriveSync.stringifyTw({
        updatedAt: '2026-11-30T01:00:00.000Z',
        holdings: holdings,
        transactions: [],
        settings: {},
      });
    },
    localSnapshot: function () {
      return { present: true, empty: holdings.length === 0, updatedAt: '2026-11-30T01:00:00.000Z' };
    },
    inspectRemote: function (text) {
      var doc = DriveSync.parseTw(text);
      if (!doc) return { ok: false };
      return { ok: true, empty: DriveSync.portfolioEmpty(doc), updatedAt: doc.updatedAt };
    },
    applyRemote: function () { return { ok: true }; },
    prepareUpload: function () {
      return DriveSync.stringifyTw({
        updatedAt: '2026-11-30T01:00:00.000Z',
        holdings: holdings,
        transactions: [],
        settings: {},
      });
    },
    requestToken: function (prompt, callback) {
      callback({ access_token: 'token-1', expires_in: 3600, scope: DriveSync.SCOPE });
    },
    drive: DriveSync.createDriveClient(drive.fetch),
  });
  return session.connect().then(function (result) {
    assert.strictEqual(result.action, 'upload');
    var file = drive.files()[0];
    assert.strictEqual(file.name, 'stock-tracker-tw.json');
    var doc = JSON.parse(file.body);
    assert.strictEqual(doc.encrypted, false);
    assert.strictEqual(doc.market, 'tw');
    assert.strictEqual(doc.holdings[0].ticker, '2330');
    assert.deepStrictEqual(doc.transactions, []);
    assert.deepStrictEqual(doc.settings, {});
  });
});

test('變更會合併成一次上傳，中斷連結後不再上傳', function () {
  var timers = manualTimers();
  var state = { text: '' };
  var drive = createMockDrive();
  var session = DriveSync.createSession({
    market: 'us',
    clientId: CLIENT_ID,
    storage: memoryStorage(),
    canSync: function () { return true; },
    readLocal: function () { return state.text; },
    localSnapshot: function () {
      return { present: !!state.text, empty: false, updatedAt: '2026-11-30T01:00:00.000Z' };
    },
    inspectRemote: function () {
      return { ok: true, empty: false, updatedAt: '2026-11-30T01:00:00.000Z' };
    },
    applyRemote: function (text) { state.text = text; return { ok: true }; },
    prepareUpload: function () { return state.text; },
    requestToken: function (prompt, callback) {
      callback({ access_token: 'token-1', expires_in: 3600, scope: DriveSync.SCOPE });
    },
    drive: DriveSync.createDriveClient(drive.fetch),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    debounceMs: 1000,
  });
  state.text = DriveSync.stringifyUs({
    holdings: [{ ticker: 'T', shares: 1, avgCost: 1 }],
    settings: { apiKey: '' },
    transactions: [],
    updatedAt: '2026-11-30T01:00:00.000Z',
  });
  return session.connect().then(function () {
    var uploadsBefore = drive.calls().filter(function (call) {
      return call.method === 'POST' || call.method === 'PATCH';
    }).length;
    var edited = JSON.parse(state.text);
    edited.holdings[0].shares = 2;
    edited.updatedAt = '2026-11-30T03:00:00.000Z';
    state.text = JSON.stringify(edited);
    session.onLocalChanged();
    session.onLocalChanged();
    session.onLocalChanged();
    var live = timers.items.filter(function (item) { return !item.cleared && !item.ran; });
    assert.strictEqual(live.length, 1);
    assert.strictEqual(live[0].ms, 1000);
    return Promise.resolve(timers.runNext()).then(function () {
      var uploadsAfter = drive.calls().filter(function (call) {
        return call.method === 'POST' || call.method === 'PATCH';
      }).length;
      assert.strictEqual(uploadsAfter, uploadsBefore + 1);
      session.disconnect();
      session.onLocalChanged();
      var still = timers.items.filter(function (item) { return !item.cleared && !item.ran; });
      assert.strictEqual(still.length, 0);
      assert.strictEqual(session.isLinked(), false);
    });
  });
});

test('雲端密碼打不開時不會覆蓋這台', function () {
  var localText = '';
  var applied = false;
  var drive = createMockDrive();
  var notice = '';
  return Vault.create('local-password', {
    holdings: [{ ticker: 'NVDA', shares: 1, avgCost: 5 }],
    settings: { apiKey: 'local-key' },
    transactions: [],
    updatedAt: '2026-11-30T02:00:00.000Z',
  }).then(function (localCreated) {
    localText = JSON.stringify(localCreated.envelope);
    return Vault.create('other-password', {
      holdings: [{ ticker: 'AMD', shares: 4, avgCost: 8 }],
      settings: { apiKey: 'other-key' },
      transactions: [],
      updatedAt: '2026-11-30T04:00:00.000Z',
    });
  }).then(function (remoteCreated) {
    drive.put({
      id: 'remote-1',
      name: 'stock-tracker-us.json',
      modifiedTime: '2026-11-30T04:00:00.000Z',
      md5: 'different',
      body: JSON.stringify(remoteCreated.envelope),
    });
    var session = DriveSync.createSession({
      market: 'us',
      clientId: CLIENT_ID,
      storage: memoryStorage(),
      canSync: function () { return true; },
      readLocal: function () { return localText; },
      localSnapshot: function () {
        return { present: true, empty: false, updatedAt: '2026-11-30T02:00:00.000Z' };
      },
      inspectRemote: function (text) {
        return Vault.open('local-password', text).then(function (opened) {
          return { ok: true, empty: false, updatedAt: opened.payload.updatedAt };
        }, function () {
          return { ok: false, error: 'wrong-password' };
        });
      },
      applyRemote: function () { applied = true; return { ok: true }; },
      prepareUpload: function () { return localText; },
      requestToken: function (prompt, callback) {
        callback({ access_token: 'token-1', expires_in: 3600, scope: DriveSync.SCOPE });
      },
      drive: DriveSync.createDriveClient(drive.fetch),
      onNotice: function (message) { notice = message; },
    });
    return session.connect();
  }).then(function (result) {
    assert.strictEqual(result.reason, 'cannot-open');
    assert.strictEqual(applied, false);
    assert.ok(notice.indexOf('沒有覆蓋這台裝置') !== -1);
    assert.strictEqual(drive.files()[0].body.indexOf('NVDA'), -1);
    assert.strictEqual(drive.files()[0].body.indexOf('AMD'), -1);
  });
});

test('登入後先認人，游標寫進那個帳號的鍵', function () {
  var storage = memoryStorage();
  var seen = {};
  var drive = createMockDrive();
  var session;
  session = DriveSync.createSession({
    market: 'us',
    clientId: CLIENT_ID,
    storage: storage,
    storageKey: 'stock-tracker.drive.us.acct.local',
    canSync: function () { return true; },
    readLocal: function () {
      return DriveSync.stringifyUs({
        holdings: [{ ticker: 'AAPL', shares: 1, avgCost: 1 }],
        settings: { apiKey: '' },
        transactions: [],
        updatedAt: '2026-11-30T01:00:00.000Z',
      });
    },
    localSnapshot: function () {
      return { present: true, empty: false, updatedAt: '2026-11-30T01:00:00.000Z' };
    },
    inspectRemote: function () { return { ok: true, empty: true, updatedAt: '' }; },
    applyRemote: function () { return { ok: true }; },
    prepareUpload: function () {
      return DriveSync.stringifyUs({
        holdings: [{ ticker: 'AAPL', shares: 1, avgCost: 1 }],
        settings: { apiKey: '' },
        transactions: [],
        updatedAt: '2026-11-30T01:00:00.000Z',
      });
    },
    requestToken: function (prompt, callback) {
      callback({
        access_token: 'token-1',
        expires_in: 3600,
        scope: DriveSync.SCOPE + ' openid email profile',
      });
    },
    fetchProfile: function () {
      seen.fetched = true;
      return { id: 'abc123', email: 'a@example.com', name: '王佳興', sub: 'abc123' };
    },
    onAccount: function (profile) {
      seen.profile = profile;
      session.useStorageKey('stock-tracker.drive.us.acct.abc123');
    },
    drive: DriveSync.createDriveClient(drive.fetch),
  });
  return session.connect().then(function (result) {
    assert.strictEqual(result.ok, true);
    assert.strictEqual(seen.fetched, true);
    assert.strictEqual(seen.profile.id, 'abc123');
    assert.ok(storage.get('stock-tracker.drive.us.acct.abc123'));
    assert.strictEqual(storage.get('stock-tracker.drive.us.acct.local'), null);
  });
});

test('舊的加密雲端檔解開後會改存成明文', function () {
  return Vault.create('old-password', {
    holder: '王佳興',
    holdings: [{ ticker: 'NVDA', shares: 2, avgCost: 5 }],
    settings: { apiKey: 'SENTINEL_API_9f3c2a7b', colorMode: 'us' },
    transactions: [],
    updatedAt: '2026-11-30T04:00:00.000Z',
  }).then(function (created) {
    var envelopeText = JSON.stringify(created.envelope);
    var plain = DriveSync.stringifyUs(created.payload);
    var drive = createMockDrive();
    drive.put({
      id: 'remote-enc',
      name: 'stock-tracker-us.json',
      modifiedTime: '2026-11-30T04:00:00.000Z',
      md5: 'encrypted-md5',
      body: envelopeText,
    });
    var applied = '';
    var session = DriveSync.createSession({
      market: 'us',
      clientId: CLIENT_ID,
      storage: memoryStorage(),
      canSync: function () { return true; },
      readLocal: function () {
        if (applied) return applied;
        return DriveSync.stringifyUs({
          holdings: [],
          settings: { apiKey: '' },
          transactions: [],
          updatedAt: '',
        });
      },
      localSnapshot: function () {
        return { present: true, empty: true, updatedAt: '' };
      },
      inspectRemote: function (text) {
        assert.strictEqual(DriveSync.isUsEnvelope(text), true);
        return {
          ok: true,
          empty: false,
          updatedAt: '2026-11-30T04:00:00.000Z',
          wasEnvelope: true,
          rewrittenBody: plain,
        };
      },
      applyRemote: function (text) {
        applied = text;
        return { ok: true };
      },
      prepareUpload: function () { return plain; },
      requestToken: function (prompt, callback) {
        callback({ access_token: 'token-1', expires_in: 3600, scope: DriveSync.SCOPE });
      },
      drive: DriveSync.createDriveClient(drive.fetch),
    });
    return session.connect().then(function (result) {
      assert.strictEqual(result.ok, true);
      assert.strictEqual(applied, plain);
      assert.strictEqual(DriveSync.isUsEnvelope(drive.files()[0].body), false);
      assert.ok(drive.files()[0].body.indexOf('NVDA') !== -1);
      assert.ok(drive.files()[0].body.indexOf('SENTINEL_API_9f3c2a7b') !== -1);
      assert.strictEqual(JSON.parse(drive.files()[0].body).encrypted, false);
    });
  });
});

queue.then(function () {
  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});
