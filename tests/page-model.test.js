/*
 * 檢查頁面文件欄位、持股佔位，以及金鑰只會進指定的 localStorage 鍵。
 * 在專案根目錄執行：node tests/page-model.test.js
 */
'use strict';

var assert = require('assert');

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

function memoryStorage() {
  var data = {};
  return {
    data: data,
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem: function (key, value) { data[key] = String(value); },
    removeItem: function (key) { delete data[key]; },
  };
}

import('../lib/page-model.js').then(function (model) {
  test('新頁面只有名稱、市場、salt、擁有者和空的持股', function () {
    var page = model.buildNewPage({
      name: '  王佳興的美股  ',
      market: 'us',
      salt: '00112233445566778899aabbccddeeff',
      ownerUid: 'abc123',
      apiKey: '不該出現',
      password: '也不該出現',
    });
    assert.deepStrictEqual(page, {
      name: '王佳興的美股',
      market: 'us',
      salt: '00112233445566778899aabbccddeeff',
      ownerUid: 'abc123',
      holdings: [],
    });
    assert.deepStrictEqual(Object.keys(page).sort(), model.pageFieldNames().sort());
  });

  test('頁面名稱、市場和密碼有中文錯誤訊息', function () {
    assert.strictEqual(model.validateName(''), '請填頁面名稱');
    assert.strictEqual(model.validateName('字'.repeat(41)), '頁面名稱最多 40 個字');
    assert.strictEqual(model.validateName('字'.repeat(40)), '');
    assert.deepStrictEqual(model.renamePayload('  王佳興的美股  '), { name: '王佳興的美股' });
    assert.strictEqual(model.renamePayload('   ').error, '請填頁面名稱');
    assert.strictEqual(model.renamePayload('字'.repeat(41)).error, '頁面名稱最多 40 個字');
    assert.strictEqual(Object.keys(model.renamePayload('新名字')).join(','), 'name');
    assert.strictEqual(model.validateMarket('hk'), '請選擇美股或台股');
    assert.strictEqual(model.validateNewPassword('short', 'short'), '編輯密碼至少要 8 個字元');
    assert.strictEqual(model.validateNewPassword('long-enough', 'other-pass'), '兩次輸入的密碼不一樣');
    assert.strictEqual(model.validateNewPassword('long-enough', 'long-enough'), '');
    assert.strictEqual(model.marketLabel('us'), '美股');
    assert.strictEqual(model.marketLabel('tw'), '台股');
  });

  test('美股和台股代號分開檢查，寫入時不帶多餘欄位', function () {
    var us = model.addHolding([], { symbol: 'brk.b', shares: '10', cost: '150.5' }, 'us');
    assert.deepStrictEqual(us.list, [{ symbol: 'BRK.B', shares: 10, cost: 150.5 }]);
    assert.strictEqual(model.addHolding([], { symbol: '2330', shares: '1', cost: '1' }, 'us').error, '美股代號請用英文字，例如 AAPL');

    var tw = model.addHolding([], { symbol: '00631l', shares: '1000', cost: '20' }, 'tw');
    assert.strictEqual(tw.list[0].symbol, '00631L');
    assert.strictEqual(model.addHolding(tw.list, { symbol: '0050', shares: '1', cost: '0' }, 'tw').list[1].cost, 0);
    assert.strictEqual(model.addHolding(tw.list, { symbol: '00631L', shares: '1', cost: '1' }, 'tw').error, '這一檔已經在清單裡');
    assert.strictEqual(model.addHolding([], { symbol: 'AAPL', shares: '1', cost: '1' }, 'tw').error, '台股代號請用數字，例如 2330 或 00631L');
    assert.ok(model.addHolding([], { symbol: '2330', shares: '0', cost: '1' }, 'tw').error);

    var written = model.holdingsWrite([{
      symbol: '2330',
      shares: 10,
      cost: 580,
      apiKey: 'secret',
    }]);
    assert.deepStrictEqual(written, { holdings: [{ symbol: '2330', shares: 10, cost: 580 }] });
    var named = model.holdingsWrite([{ symbol: '2330', shares: 1, cost: 580, name: '台積電' }]);
    assert.strictEqual(named.holdings[0].name, undefined);
    var priced = model.holdingsWrite([{
      symbol: 'AAPL',
      shares: 2,
      cost: 100,
      price: 110,
      dayChangeRatio: 0.01,
      volume: 1000,
      pricedAt: '2026-12-04',
      apiKey: 'nope',
    }]);
    assert.deepStrictEqual(priced.holdings[0], {
      symbol: 'AAPL',
      shares: 2,
      cost: 100,
      price: 110,
      dayChangeRatio: 0.01,
      volume: 1000,
      pricedAt: '2026-12-04',
    });
    assert.strictEqual(model.formatHoldingLine(written.holdings[0], 'tw').indexOf('元') !== -1, true);
    assert.strictEqual(model.formatHoldingLine({ shares: 10, cost: 150 }, 'us').indexOf('美元') !== -1, true);
  });

  test('Twelve Data 金鑰只使用 nwb.twelvedata. 開頭的 localStorage 鍵', function () {
    var storage = memoryStorage();
    var pageId = 'AbC123def456';
    assert.strictEqual(model.apiKeyStorageKey(pageId), 'nwb.twelvedata.' + pageId);
    assert.strictEqual(model.writeApiKey(storage, pageId, '  my-key  '), 'my-key');
    assert.strictEqual(model.readApiKey(storage, pageId), 'my-key');
    assert.deepStrictEqual(Object.keys(storage.data), ['nwb.twelvedata.' + pageId]);
    model.writeApiKey(storage, pageId, '   ');
    assert.strictEqual(model.readApiKey(storage, pageId), '');
    assert.strictEqual(Object.keys(storage.data).length, 0);
    assert.throws(function () {
      model.apiKeyStorageKey('../private/auth');
    });
  });

  test('頁面編號只接受 Firestore 自動編號那種字元', function () {
    assert.strictEqual(model.validPageId('Abcd1234Efgh5678hijk'), true);
    assert.strictEqual(model.validPageId(''), false);
    assert.strictEqual(model.validPageId('a/b'), false);
    assert.strictEqual(model.validPageId('..'), false);
  });

  test('金鑰區塊有存的時候收合，還沒設定就展開', function () {
    assert.strictEqual(model.keySectionOpen(true), false);
    assert.strictEqual(model.keySectionOpen(false), true);
    assert.strictEqual(model.keySectionLabel('Gemini 金鑰', true), 'Gemini 金鑰（已存）');
    assert.strictEqual(model.keySectionLabel('Twelve Data 金鑰', false), 'Twelve Data 金鑰（尚未設定）');
  });

  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});
