/*
 * 檢查頁面持股和舊的加碼、減碼算法接得起來，股價欄位不會在改股數時丟掉。
 * 在專案根目錄執行：node tests/portfolio-bridge.test.js
 */
'use strict';

var assert = require('assert');
var Portfolio = require('../portfolio.js');
var TwHoldings = require('../tw/holdings.js');

var passed = 0;
var failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('通過  ' + name);
  } catch (error) {
    failed += 1;
    console.error('失敗  ' + name);
    console.error(error);
  }
}

import('../lib/portfolio-bridge.js').then(function (bridge) {
  var list = [{
    symbol: 'AAPL',
    shares: 10,
    cost: 100,
    price: 120,
    dayChangeRatio: 0.02,
    volume: 1000,
    pricedAt: '2026-12-04',
  }];

  test('加碼重算均價，並留下上次股價', function () {
    var result = bridge.buyMore(list, 'AAPL', 10, 130, Portfolio);
    assert.strictEqual(result.list[0].shares, 20);
    assert.strictEqual(result.list[0].cost, 115);
    assert.strictEqual(result.list[0].price, 120);
    assert.strictEqual(result.list[0].pricedAt, '2026-12-04');
  });

  test('減碼不改均價，賣超過持有會被拒絕，賣光會移除', function () {
    var sold = bridge.sellSome(list, 'AAPL', 4, Portfolio);
    assert.strictEqual(sold.removed, false);
    assert.strictEqual(sold.list[0].shares, 6);
    assert.strictEqual(sold.list[0].cost, 100);
    assert.strictEqual(sold.list[0].price, 120);
    var tooMuch = bridge.sellSome(list, 'AAPL', 11, Portfolio);
    assert.ok(tooMuch.error.indexOf('不能賣超過') !== -1);
    var gone = bridge.sellSome(list, 'AAPL', 10, Portfolio);
    assert.strictEqual(gone.removed, true);
    assert.strictEqual(gone.list.length, 0);
  });

  test('直接編輯不重算，台股加碼走台股代號', function () {
    var edited = bridge.editPosition(list, 'AAPL', 8, 90, Portfolio);
    assert.strictEqual(edited.list[0].shares, 8);
    assert.strictEqual(edited.list[0].cost, 90);
    assert.strictEqual(edited.list[0].volume, 1000);
    var tw = bridge.addPosition([], '2330', 10, 580, TwHoldings);
    assert.strictEqual(tw.list[0].symbol, '2330');
    var again = bridge.buyMore(tw.list, '2330', 10, 600, TwHoldings);
    assert.strictEqual(again.list[0].shares, 20);
    assert.strictEqual(again.list[0].cost, 590);
  });

  test('報價寫回同一列，沒有價格的代號不進合計用的對照', function () {
    var next = bridge.applyQuote(list, 'AAPL', {
      price: 130,
      dayChangeRatio: -0.01,
      volume: 50,
      datetime: '2026-12-04T15:00:00',
    });
    assert.strictEqual(next[0].price, 130);
    assert.strictEqual(next[0].cost, 100);
    assert.strictEqual(bridge.priceOf(next)('AAPL'), 130);
    assert.strictEqual(bridge.priceOf([{ symbol: 'X', shares: 1, cost: 1 }])('X'), null);
  });

  test('走勢只留合法的日線，並能切 1 個月', function () {
    var points = bridge.cleanPoints([
      { date: '2026-01-01', open: 1, high: 2, low: 1, close: 1.5, volume: 10 },
      { date: '2026-12-01', open: 3, high: 1, low: 2, close: 2, volume: 1 },
      { date: '2026-12-02', open: 2, high: 4, low: 2, close: 3, volume: -1 },
    ]);
    assert.strictEqual(points.length, 2);
    assert.strictEqual(points[1].volume, 0);
    var sliced = bridge.sliceSeries(points, '1m', '2026-12-04');
    assert.deepStrictEqual(sliced.map(function (item) { return item.date; }), ['2026-12-02']);
  });

  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});