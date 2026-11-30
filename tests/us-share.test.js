/*
 * 美股分享連結：只含持股與持有人、不含 API 金鑰，
 * 分享檢視不會讀寫這台瀏覽器裡的資料。
 * 在專案根目錄執行：node tests/us-share.test.js
 */
'use strict';

var assert = require('assert');
var UsShare = require('../share.js');
var Prices = require('../prices.js');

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
    writes: [],
    reads: [],
    getItem: function (key) {
      this.reads.push(key);
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem: function (key, value) {
      this.writes.push(key);
      data[key] = String(value);
    },
    removeItem: function (key) {
      this.writes.push('remove:' + key);
      delete data[key];
    },
  };
}

test('美股分享連結可以來回還原，而且不會帶上金鑰', function () {
  var sentinel = 'SENTINEL_API_9f3c2a7b';
  return UsShare.encodeShare({
    holder: '  王佳興  ',
    generatedAt: '2026-11-30T00:45:00.000Z',
    holdings: [{ ticker: 'aapl', shares: 2, avgCost: 10 }],
    apiKey: sentinel,
    settings: { apiKey: sentinel },
  }).then(function (token) {
    assert.strictEqual(token.indexOf(sentinel), -1);
    assert.strictEqual(token.indexOf('apiKey'), -1);
    var url = UsShare.buildUrl('https://shawshank1029.github.io/stock-tracker/?a=1#old', token);
    assert.ok(url.indexOf('#share=') !== -1);
    assert.strictEqual(url.indexOf(sentinel), -1);
    var peeked = UsShare.peekHash(url.split('#')[1] ? '#' + url.split('#')[1] : '');
    assert.strictEqual(peeked.shareMode, true);
    return UsShare.decodeShare(peeked.token).then(function (decoded) {
      assert.strictEqual(decoded.ok, true);
      assert.strictEqual(decoded.market, 'us');
      assert.strictEqual(decoded.holder, '王佳興');
      assert.strictEqual(decoded.holdings[0].ticker, 'AAPL');
      assert.strictEqual(decoded.holdings[0].shares, 2);
      assert.strictEqual(decoded.apiKey, undefined);
      assert.strictEqual(UsShare.formatStamp(decoded.generatedAt), '2026/11/30 08:45');
    });
  });
});

test('沒有 m:us 的片段不會當成美股分享', function () {
  var token = Buffer.from(
    '{"v":1,"n":"王佳興","t":"2026-11-30T00:45:00.000Z","h":[["2330",1,1]]}',
    'utf8'
  ).toString('base64url');
  return UsShare.decodeShare(token).then(function (decoded) {
    assert.strictEqual(decoded.ok, false);
    assert.ok(decoded.error);
    assert.strictEqual(decoded.holdings, undefined);
  });
});

test('分享模式不讀也不寫檢視者自己的資料', function () {
  var sentinel = 'SENTINEL_API_9f3c2a7b';
  var storage = memoryStorage({
    'stock-tracker.us.acct.viewer.holdings': '[{"ticker":"MSFT","shares":1,"avgCost":1}]',
    'stock-tracker.us.acct.viewer.settings': JSON.stringify({ apiKey: sentinel }),
    'stock-tracker.vault': 'old-vault',
    'stock-tracker.drive.us.acct.viewer': 'cursor',
    'stock-tracker.session.us': '{"id":"viewer"}',
    'stock-tracker.tw.holdings': '[{"ticker":"2330"}]',
  });
  var gate = UsShare.guardStorage(storage, { shareMode: true });
  assert.strictEqual(gate.get('stock-tracker.us.acct.viewer.settings'), null);
  assert.strictEqual(gate.get('stock-tracker.vault'), null);
  assert.strictEqual(gate.get('stock-tracker.session.us'), null);
  assert.strictEqual(gate.get('stock-tracker.tw.holdings'), null);
  assert.strictEqual(gate.set('stock-tracker.us.acct.viewer.holdings', '[]'), false);
  assert.strictEqual(gate.set('stock-tracker.us.acct.viewer.settings', '{}'), false);
  assert.strictEqual(gate.remove('stock-tracker.vault'), false);
  assert.deepStrictEqual(storage.writes, []);
  assert.deepStrictEqual(storage.reads, []);
  assert.ok(storage.data['stock-tracker.us.acct.viewer.settings'].indexOf(sentinel) !== -1);
  assert.strictEqual(storage.data['stock-tracker.vault'], 'old-vault');
  var open = UsShare.guardStorage(storage, { shareMode: false });
  assert.strictEqual(open.get('stock-tracker.vault'), 'old-vault');
});

test('公開報價把 TradingView 的百分數換成比例，而且不需要金鑰', function () {
  var mapped = Prices.mapScannerQuotes({
    data: [
      { s: 'NASDAQ:AAPL', d: ['AAPL', 358.54, 0.8324427695596031, 22683910, 'Apple Inc.', 'stock'] },
      { s: 'NYSE:BRK.B', d: ['BRK.B', 580.79, 0.25, 100, 'Berkshire', 'stock'] },
    ],
  }, ['AAPL', 'IBM', 'BRK.B']);
  assert.strictEqual(mapped.AAPL.price, 358.54);
  assert.ok(Math.abs(mapped.AAPL.dayChangeRatio - 0.008324427695596031) < 1e-12);
  assert.strictEqual(mapped.AAPL.tvSymbol, 'NASDAQ:AAPL');
  assert.strictEqual(mapped.AAPL.source, 'tradingview');
  assert.strictEqual(mapped['BRK.B'].price, 580.79);
  assert.ok(mapped.IBM.error);
  assert.strictEqual(JSON.stringify(mapped).indexOf('apikey'), -1);
});

queue.then(function () {
  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});
