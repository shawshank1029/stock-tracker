/*
 * 檢查同一台瀏覽器裡，不同 Google 帳號的持股不會混在一起，
 * 以及舊的加密資料可以解開後改存成明文。
 * 在專案根目錄執行：node tests/accounts.test.js
 */
'use strict';

var assert = require('assert');
var Accounts = require('../accounts.js');
var Vault = require('../vault.js');

var passed = 0;
var failed = 0;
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

function memoryStorage(seed) {
  var data = Object.assign({}, seed || {});
  return {
    data: data,
    get: function (key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    set: function (key, value) {
      data[key] = String(value);
    },
    remove: function (key) {
      delete data[key];
    },
  };
}

test('sub 和 email 會變成不同的鍵，不會用到 local 這個名字', function () {
  var a = Accounts.profileFromUserInfo({ sub: '111', email: 'a@example.com', name: '甲' });
  var b = Accounts.profileFromUserInfo({ sub: '222', email: 'b@example.com', name: '乙' });
  assert.notStrictEqual(a.id, b.id);
  assert.notStrictEqual(Accounts.keysFor('us', a.id).holdings, Accounts.keysFor('us', b.id).holdings);
  assert.notStrictEqual(Accounts.keysFor('us', a.id).prefix, Accounts.keysFor('tw', a.id).prefix);
  assert.strictEqual(Accounts.accountIdFromProfile({ sub: 'local', email: 'a@example.com' }), 'a@example.com');
  assert.strictEqual(Accounts.profileFromUserInfo({}), null);
});

test('兩個帳號的持股分開存，換過去就讀到另一份', function () {
  var storage = memoryStorage();
  Accounts.writeUsPayload(storage, '111', {
    holdings: [{ ticker: 'AAPL', shares: 2, avgCost: 10 }],
    settings: { apiKey: 'key-a', colorMode: 'us' },
    transactions: [],
    holder: '甲',
    updatedAt: '2026-11-30T01:00:00.000Z',
  });
  Accounts.writeUsPayload(storage, '222', {
    holdings: [{ ticker: 'MSFT', shares: 1, avgCost: 20 }],
    settings: { apiKey: 'key-b' },
    transactions: [],
    holder: '乙',
    updatedAt: '2026-11-30T02:00:00.000Z',
  });
  var first = Accounts.readUsPayload(storage, '111');
  var second = Accounts.readUsPayload(storage, '222');
  assert.strictEqual(first.holdings[0].ticker, 'AAPL');
  assert.strictEqual(first.settings.apiKey, 'key-a');
  assert.strictEqual(second.holdings[0].ticker, 'MSFT');
  assert.strictEqual(second.settings.apiKey, 'key-b');
  assert.notStrictEqual(first.settings.apiKey, second.settings.apiKey);
});

test('舊的明文只搬給第一個還沒有資料的帳號', function () {
  var storage = memoryStorage({
    'stock-tracker.holdings': JSON.stringify([{ ticker: 'AAPL', shares: 1, avgCost: 1 }]),
    'stock-tracker.settings': JSON.stringify({ apiKey: 'legacy-key' }),
  });
  var first = Accounts.adoptLegacyPlaintext(storage, 'us', '111');
  assert.strictEqual(first.moved, true);
  assert.strictEqual(Accounts.readUsPayload(storage, '111').settings.apiKey, 'legacy-key');
  assert.strictEqual(storage.get('stock-tracker.holdings'), null);
  var second = Accounts.adoptLegacyPlaintext(storage, 'us', '222');
  assert.strictEqual(second.moved, false);
  assert.deepStrictEqual(Accounts.readUsPayload(storage, '222').holdings, []);
});

test('尚未登入的 local 清單只搬進第一個 Google 帳號', function () {
  var storage = memoryStorage();
  Accounts.writeUsPayload(storage, Accounts.LOCAL_ID, {
    holdings: [{ ticker: 'IBM', shares: 3, avgCost: 4 }],
    settings: { apiKey: 'local-key' },
    transactions: [],
    holder: '',
    updatedAt: '2026-11-30T01:00:00.000Z',
  });
  assert.strictEqual(Accounts.adoptLocalBucket(storage, 'us', '111').moved, true);
  assert.strictEqual(Accounts.readUsPayload(storage, '111').holdings[0].ticker, 'IBM');
  assert.strictEqual(Accounts.portfolioPresent(storage, 'us', Accounts.LOCAL_ID), false);
  Accounts.writeUsPayload(storage, Accounts.LOCAL_ID, {
    holdings: [{ ticker: 'T', shares: 1, avgCost: 1 }],
    settings: {},
    transactions: [],
    holder: '',
    updatedAt: '2026-11-30T03:00:00.000Z',
  });
  assert.strictEqual(Accounts.adoptLocalBucket(storage, 'us', '222').reason, 'owned-by-other');
  assert.deepStrictEqual(Accounts.readUsPayload(storage, '222').holdings, []);
  assert.strictEqual(Accounts.readUsPayload(storage, Accounts.LOCAL_ID).holdings[0].ticker, 'T');
});

test('持有人已經有名字就不覆寫，空的才用顯示名稱', function () {
  assert.strictEqual(Accounts.holderOrDefault('王佳興', 'Google 名稱'), '王佳興');
  assert.strictEqual(Accounts.holderOrDefault('   ', '  Google 名稱  '), 'Google 名稱');
  assert.strictEqual(Accounts.holderOrDefault('', ''), '');
  assert.strictEqual(Accounts.holderOrDefault('', '名'.repeat(50)).length, 40);
});

test('錯密碼不會清掉加密備份；對了才改存明文，而且不會寫進另一個帳號', function () {
  var storage = memoryStorage();
  return Vault.create('old-password', {
    holdings: [{ ticker: 'AAPL', shares: 4, avgCost: 10 }],
    settings: { apiKey: 'SENTINEL_API_9f3c2a7b', colorMode: 'us', chartStyle: 'line' },
    transactions: [{ id: 't1' }],
    holder: '王佳興',
    updatedAt: '2026-11-30T01:00:00.000Z',
  }).then(function (created) {
    var text = JSON.stringify(created.envelope);
    storage.set(Accounts.LEGACY.us.vault, text);
    return Vault.open('wrong-password', text).then(function () {
      throw new Error('不該解開');
    }, function (error) {
      assert.strictEqual(error.code, 'wrong-password');
      assert.strictEqual(storage.get(Accounts.LEGACY.us.vault), text);
      assert.deepStrictEqual(Accounts.readUsPayload(storage, '111').holdings, []);
      return Vault.open('old-password', text);
    });
  }).then(function (opened) {
    Accounts.writeUsPayload(storage, '111', opened.payload);
    Accounts.removeKey(storage, Accounts.LEGACY.us.vault);
    var saved = Accounts.readUsPayload(storage, '111');
    assert.strictEqual(saved.holdings[0].ticker, 'AAPL');
    assert.strictEqual(saved.holdings[0].shares, 4);
    assert.strictEqual(saved.settings.apiKey, 'SENTINEL_API_9f3c2a7b');
    assert.strictEqual(saved.holder, '王佳興');
    assert.strictEqual(storage.get(Accounts.LEGACY.us.vault), null);
    assert.deepStrictEqual(Accounts.readUsPayload(storage, '222').holdings, []);
    assert.notStrictEqual(Accounts.readUsPayload(storage, '222').settings.apiKey, 'SENTINEL_API_9f3c2a7b');
    var older = { holdings: [{ ticker: 'T' }], updatedAt: '2026-11-30T01:00:00.000Z' };
    var newer = { holdings: [{ ticker: 'IBM' }], updatedAt: '2026-11-30T05:00:00.000Z' };
    assert.strictEqual(Accounts.pickNewerPayload(older, newer).holdings[0].ticker, 'IBM');
    assert.strictEqual(Accounts.pickNewerPayload(newer, null).holdings[0].ticker, 'IBM');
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
