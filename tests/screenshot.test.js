/*
 * 對帳單截圖的解析與 Gemini 金鑰。不打真正的 API。
 * 在專案根目錄執行：node tests/screenshot.test.js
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

function memoryStorage() {
  var data = {};
  return {
    data: data,
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem: function (key, value) { data[key] = String(value); },
    removeItem: function (key) { delete data[key]; },
  };
}

function payload(text) {
  return { candidates: [{ content: { parts: [{ text: text }] } }] };
}

import('../lib/screenshot.js').then(async function (shot) {
  const pageId = 'Abcd1234Efgh5678hijk';

  test('Gemini 金鑰只進 nwb.gemini. 開頭的鍵', function () {
    var storage = memoryStorage();
    storage.setItem('nwb.twelvedata.' + pageId, 'twelve');
    assert.strictEqual(shot.geminiStorageKey(pageId), 'nwb.gemini.' + pageId);
    assert.strictEqual(shot.writeGeminiKey(storage, pageId, '  gemini-key  '), 'gemini-key');
    assert.strictEqual(shot.readGeminiKey(storage, pageId), 'gemini-key');
    assert.strictEqual(storage.data['nwb.twelvedata.' + pageId], 'twelve');
    shot.writeGeminiKey(storage, pageId, '   ');
    assert.strictEqual(shot.readGeminiKey(storage, pageId), '');
    assert.strictEqual(storage.data['nwb.gemini.' + pageId], undefined);
    assert.throws(function () { shot.geminiStorageKey('../private'); });
  });

  test('去掉逗號、字串數字、代號大寫，丟掉不合格的列', function () {
    var result = shot.normalizeScreenshotRows([
      { symbol: 'aapl', shares: '1,000', avgCost: '150.5' },
      { symbol: 'brk.b', shares: '2', avgCost: null },
      { ticker: 'msft', shares: '10', cost: '1，234.5' },
      { symbol: 'aapl', shares: '5', avgCost: '1' },
      { symbol: 'tsla', side: '現股賣出', shares: '4', price: '20' },
      { symbol: 'meta', shares: '-3', price: '10' },
      { symbol: '2330', shares: '1', avgCost: '580' },
      { symbol: '你好', shares: '1', avgCost: '1' },
      { symbol: 'GOOG', shares: '0', avgCost: '1' },
      { symbol: 'NVDA', shares: 'abc', avgCost: '1' },
      { symbol: 'AMD', shares: '3', avgCost: '-1' },
      { symbol: '', shares: '1', avgCost: '1' },
      null,
      '不是物件',
    ], 'us');
    assert.deepStrictEqual(result.rows, [
      { symbol: 'AAPL', side: 'buy', shares: 1000, price: 150.5 },
      { symbol: 'BRK.B', side: 'buy', shares: 2, price: null },
      { symbol: 'MSFT', side: 'buy', shares: 10, price: 1234.5 },
      { symbol: 'AAPL', side: 'buy', shares: 5, price: 1 },
      { symbol: 'TSLA', side: 'sell', shares: 4, price: 20 },
      { symbol: 'META', side: 'sell', shares: 3, price: 10 },
    ]);
    assert.deepStrictEqual(Object.keys(result.rows[0]).sort(), ['price', 'shares', 'side', 'symbol']);
    assert.ok(shot.SCREENSHOT_PROMPT.indexOf('現股賣出') !== -1);
  });

  test('台股接受 2330、00878、00631L，美股代號會被丟掉', function () {
    var text = '```json\n[{"symbol":"2330","side":"現股買進","shares":"100","price":"580"},{"symbol":"00878","shares":200,"avgCost":null},{"code":"00631l","shares":"1,000","averageCost":"20"},{"symbol":"AAPL","shares":"1","avgCost":"1"}]\n```';
    var parsed = shot.parseScreenshotJson(text, 'tw');
    assert.deepStrictEqual(parsed.rows, [
      { symbol: '2330', side: 'buy', shares: 100, price: 580 },
      { symbol: '00878', side: 'buy', shares: 200, price: null },
      { symbol: '00631L', side: 'buy', shares: 1000, price: 20 },
    ]);
    assert.strictEqual(shot.parseScreenshotJson('不是 json', 'tw').error, shot.SHOT_ERRORS.parse);
    assert.strictEqual(shot.parseScreenshotJson('{"nope":true}', 'tw').error, shot.SHOT_ERRORS.parse);
    assert.deepStrictEqual(shot.normalizeScreenshotRows({ holdings: [] }, 'tw').rows, []);
  });

  test('請求帶圖片和 application/json，假回應可還原', function () {
    var body = shot.geminiRequest({ mimeType: 'image/jpeg', data: 'abc' });
    assert.strictEqual(body.generationConfig.responseMimeType, 'application/json');
    assert.strictEqual(body.contents[0].parts[1].inlineData.data, 'abc');
    assert.ok(shot.geminiEndpoint('test-key').indexOf('/models/gemini-3.5-flash-lite:generateContent?key=test-key') !== -1);
    var read = shot.interpretGemini(payload('[{"symbol":"2330","shares":"1,000","avgCost":"910"}]'), 'tw');
    assert.deepStrictEqual(read.rows, [{ symbol: '2330', side: 'buy', shares: 1000, price: 910 }]);
    assert.strictEqual(shot.interpretGemini({}, 'tw').error, 'Gemini 沒有回傳內容。沒有辨識到內容。');
  });

  var calls = 0;
  var seen = {};
  var ok = await shot.recognizeScreenshot(
    { type: 'image/jpeg' },
    {
      apiKey: ' test-key ',
      market: 'tw',
      downscale: async function () { return { mimeType: 'image/jpeg', data: 'abc', width: 10, height: 10 }; },
      fetch: async function (url, init) {
        if (String(url).indexOf(':generateContent') === -1) {
          return {
            ok: true,
            json: async function () {
              return { models: [{ name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] }] };
            },
          };
        }
        calls += 1;
        seen.url = url;
        seen.body = JSON.parse(init.body);
        return {
          ok: true,
          json: async function () {
            return payload('[{"symbol":"2330","shares":"1,000","avgCost":"910"},{"symbol":"壞掉","shares":"1","avgCost":"1"}]');
          },
        };
      },
    }
  );
  test('假的 Gemini 回應只留下合格的列', function () {
    assert.strictEqual(calls, 1);
    assert.ok(seen.url.indexOf('key=test-key') !== -1);
    assert.strictEqual(seen.body.generationConfig.responseMimeType, 'application/json');
    assert.deepStrictEqual(ok.rows, [
      { symbol: '2330', side: 'buy', shares: 1000, price: 910 },
      { symbol: '', name: '壞掉', side: 'buy', shares: 1, price: 1 },
    ]);
  });

  var missing = await shot.recognizeScreenshot({ type: 'image/jpeg' }, {
    apiKey: '  ',
    market: 'tw',
    fetch: function () { throw new Error('不該打到網路'); },
  });
  test('沒有金鑰不會打網路', function () {
    assert.strictEqual(missing.error, shot.SHOT_ERRORS.missingKey);
  });

  var offline = await shot.recognizeScreenshot({ type: 'image/jpeg' }, {
    apiKey: 'k',
    market: 'us',
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function () { throw new Error('offline'); },
  });
  var badCalls = 0;
  var badApi = await shot.recognizeScreenshot({ type: 'image/png' }, {
    apiKey: 'secret-key-value',
    market: 'us',
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function (url) {
      if (String(url).indexOf(':generateContent') === -1) {
        return { ok: false, status: 500, json: async function () { return {}; } };
      }
      badCalls += 1;
      return {
        ok: false,
        status: 400,
        json: async function () {
          return { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } };
        },
      };
    },
  });
  var denied = await shot.recognizeScreenshot({ type: 'image/png' }, {
    apiKey: 'secret-key-value',
    market: 'us',
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function () {
      return { ok: false, status: 403, json: async function () { return { error: { status: 'PERMISSION_DENIED', message: 'API has not been used' } }; } };
    },
  });
  var leaked = [];
  var originalWarn = console.warn;
  console.warn = function () { leaked.push(Array.prototype.slice.call(arguments)); };
  var messyKey = await shot.recognizeScreenshot({ type: 'image/png' }, {
    apiKey: 'secret-key-value',
    market: 'us',
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function (url) {
      return {
        ok: false,
        status: 400,
        json: async function () {
          return { error: { status: 'INVALID_ARGUMENT', message: 'bad ' + 'secret-key-value' + ' see ' + url } };
        },
      };
    },
  });
  console.warn = originalWarn;
  var models = [];
  var fallback = await shot.recognizeScreenshot({ type: 'image/jpeg' }, {
    apiKey: 'secret-key-value',
    market: 'tw',
    models: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite'],
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function (url) {
      models.push(url);
      if (url.indexOf('gemini-2.5-flash-lite') !== -1) {
        return { ok: true, status: 200, json: async function () { return payload('[{"symbol":"2330","shares":"10","avgCost":"580"}]'); } };
      }
      var status = url.indexOf('gemini-2.0-flash') !== -1 ? 429 : 503;
      var code = status === 429 ? 'RESOURCE_EXHAUSTED' : 'UNAVAILABLE';
      return { ok: false, status: status, json: async function () { return { error: { status: code, message: 'busy' } }; } };
    },
  });
  var blocked = shot.interpretGemini({
    promptFeedback: { blockReason: 'SAFETY' },
    candidates: [{ finishReason: 'SAFETY' }],
  }, 'tw');
  var truncated = shot.interpretGemini({
    candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '' }] } }],
  }, 'tw');
  var messy = await shot.recognizeScreenshot({ type: 'image/webp' }, {
    apiKey: 'k',
    market: 'us',
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function () { return { ok: true, json: async function () { return payload('hello'); } }; },
  });
  var notImage = await shot.recognizeScreenshot({ type: 'text/plain' }, { apiKey: 'k', market: 'us' });
  test('網路、金鑰、權限和看不懂的結果各有中文錯誤', function () {
    assert.strictEqual(offline.error, shot.SHOT_ERRORS.network);
    assert.strictEqual(badCalls, 1);
    assert.ok(badApi.error.indexOf('HTTP 400') !== -1);
    assert.ok(badApi.error.indexOf('INVALID_ARGUMENT') !== -1);
    assert.ok(badApi.error.indexOf('金鑰不正確') !== -1);
    assert.ok(denied.error.indexOf('HTTP 403') !== -1);
    assert.ok(denied.error.indexOf('PERMISSION_DENIED') !== -1);
    assert.ok(denied.error.indexOf('還沒開啟') !== -1);
    assert.strictEqual(messyKey.error.indexOf('secret-key-value'), -1);
    assert.strictEqual(messyKey.error.indexOf('http'), -1);
    assert.strictEqual(JSON.stringify(leaked).indexOf('secret-key-value'), -1);
    assert.strictEqual(JSON.stringify(leaked).indexOf('generativelanguage.googleapis.com'), -1);
    assert.strictEqual(messy.error, shot.SHOT_ERRORS.parse);
    assert.strictEqual(notImage.error, shot.SHOT_ERRORS.notImage);
  });
  test('404、429、503 會依序改試下一個模型，200 但沒有內容會寫原因', function () {
    assert.strictEqual(models.length, 3);
    assert.ok(models[0].indexOf('gemini-2.5-flash:generateContent') !== -1);
    assert.ok(models[1].indexOf('gemini-2.0-flash:generateContent') !== -1);
    assert.ok(models[2].indexOf('gemini-2.5-flash-lite:generateContent') !== -1);
    assert.deepStrictEqual(fallback.rows, [{ symbol: '2330', side: 'buy', shares: 10, price: 580 }]);
    assert.ok(blocked.error.indexOf('SAFETY') !== -1);
    assert.ok(blocked.error.indexOf('安全篩選') !== -1);
    assert.ok(truncated.error.indexOf('MAX_TOKENS') !== -1);
    assert.strictEqual(shot.geminiFailureHint(429, 'RESOURCE_EXHAUSTED', ''), '免費額度用完了，請稍後再試。');
    assert.strictEqual(shot.geminiFailureHint(503, 'UNAVAILABLE', ''), 'Gemini 暫時忙碌，請稍後再試。');
    assert.strictEqual(shot.geminiFailureHint(404, 'NOT_FOUND', ''), '這個模型目前找不到。');
  });

  test('模型清單優先 flash-lite，再依版本，並排除不適合的模型', function () {
    var ranked = shot.rankGeminiModels({
      models: [
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.5-flash-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.0-flash-live', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['countTokens'] },
      ],
    });
    assert.deepStrictEqual(ranked, [
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-2.5-flash',
    ]);
  });

  var storage = memoryStorage();
  var now = 1700000000000;
  var listCalls = 0;
  var picked = [];
  function listingFetch(url) {
    if (String(url).indexOf(':generateContent') === -1) {
      listCalls += 1;
      assert.ok(String(url).indexOf('secret-key-value') !== -1);
      return Promise.resolve({
        ok: true,
        json: async function () {
          return {
            nextPageToken: listCalls === 1 ? 'page-2' : '',
            models: listCalls === 1
              ? [{ name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] }]
              : [
                { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
                { name: 'models/gemini-3.5-flash-preview', supportedGenerationMethods: ['generateContent'] },
              ],
          };
        },
      });
    }
    picked.push(String(url));
    if (String(url).indexOf('gemini-3.5-flash-lite') !== -1) {
      return Promise.resolve({
        ok: false,
        status: 404,
        json: async function () { return { error: { status: 'NOT_FOUND', message: 'no longer available' } }; },
      });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async function () { return payload('[{"symbol":"2330","shares":"1","avgCost":"1"}]'); },
    });
  }
  var firstPick = await shot.recognizeScreenshot({ type: 'image/jpeg' }, {
    apiKey: 'secret-key-value',
    market: 'tw',
    storage: storage,
    now: now,
    downscale: async function () { return { data: 'abc' }; },
    fetch: listingFetch,
  });
  var listsAfterFirst = listCalls;
  var secondPick = await shot.recognizeScreenshot({ type: 'image/jpeg' }, {
    apiKey: 'secret-key-value',
    market: 'tw',
    storage: storage,
    now: now + 60 * 1000,
    downscale: async function () { return { data: 'abc' }; },
    fetch: listingFetch,
  });
  var stale = await shot.chooseGeminiModels('secret-key-value', {
    storage: storage,
    now: now + shot.MODEL_CACHE_MS + 5,
    fetch: async function () {
      listCalls += 1;
      return { ok: false, status: 500, json: async function () { return {}; } };
    },
  });
  test('查得到的模型會記一天，404 改試下一個，清單失敗用固定候選', function () {
    assert.deepStrictEqual(firstPick.rows, [{ symbol: '2330', side: 'buy', shares: 1, price: 1 }]);
    assert.ok(picked[0].indexOf('gemini-3.5-flash-lite') !== -1);
    assert.ok(picked[1].indexOf('gemini-2.0-flash') !== -1);
    assert.strictEqual(listsAfterFirst, 2);
    assert.strictEqual(listCalls, 3);
    assert.deepStrictEqual(secondPick.rows, [{ symbol: '2330', side: 'buy', shares: 1, price: 1 }]);
    assert.deepStrictEqual(stale, shot.GEMINI_FALLBACK_MODELS);
    var keys = Object.keys(storage.data);
    assert.strictEqual(keys.length, 1);
    assert.strictEqual(keys[0].indexOf('secret-key-value'), -1);
    assert.ok(keys[0].indexOf(shot.MODEL_CACHE_PREFIX) === 0);
  });

  test('截圖對照現有持股，沿用 CSV 的加權和減碼', function () {
    var existing = [
      { ticker: 'AAPL', shares: 10, avgCost: 100 },
      { ticker: '2330', shares: 10, avgCost: 100 },
    ];
    var rows = [
      { symbol: 'AAPL', side: 'buy', shares: 10, price: 200 },
      { symbol: 'AAPL', side: 'sell', shares: 4, price: 999 },
      { symbol: 'MSFT', side: 'buy', shares: 2, price: 50 },
      { symbol: 'NVDA', side: 'sell', shares: 5, price: 1 },
    ];
    var compared = shot.compareTrades(existing, rows, Portfolio.planImport);
    assert.strictEqual(compared[0].originalText, '10 股 / 100');
    assert.strictEqual(compared[0].mergedText, '16 股 / 150');
    assert.strictEqual(compared[0].warning, '');
    assert.strictEqual(compared[1].originalText, '—');
    assert.strictEqual(compared[1].mergedText, '2 股 / 50');
    assert.ok(compared[2].warning.indexOf('沒有持股可以賣出') !== -1);

    var soldOut = shot.compareTrades(
      [{ ticker: 'AAPL', shares: 10, avgCost: 100 }],
      [{ symbol: 'AAPL', side: 'sell', shares: 10, price: 1 }],
      Portfolio.planImport
    );
    assert.strictEqual(soldOut[0].mergedText, '將移除');

    var tooMany = shot.compareTrades(
      [{ ticker: 'AAPL', shares: 3, avgCost: 80 }],
      [{ symbol: 'AAPL', side: 'sell', shares: 5, price: 1 }],
      Portfolio.planImport
    );
    assert.ok(tooMany[0].warning.indexOf('要賣') !== -1);
    assert.strictEqual(tooMany[0].originalText, '3 股 / 80');

    var tw = shot.compareTrades(
      [{ ticker: '2330', shares: 10, avgCost: 100 }],
      [{ symbol: '2330', side: 'buy', shares: 10, price: 200 }],
      TwHoldings.planImport
    );
    assert.strictEqual(tw[0].mergedText, '20 股 / 150');

    var existing = [{ ticker: 'AAPL', shares: 10, avgCost: 100 }];
    var trades = [
      { symbol: 'AAPL', side: 'buy', shares: 10, price: 200 },
      { symbol: 'MSFT', side: 'sell', shares: 1, price: 1 },
      { symbol: 'NVDA', side: 'buy', shares: 2, price: 40 },
    ];
    var written = shot.planCheckedTrades(existing, trades, ['AAPL', 'NVDA'], Portfolio.planImport);
    assert.strictEqual(written.error, null);
    assert.deepStrictEqual(written.holdings.map(function (item) { return item.ticker; }), ['AAPL', 'NVDA']);
    assert.strictEqual(written.holdings[0].shares, 20);
    assert.strictEqual(written.holdings[0].avgCost, 150);
    assert.strictEqual(written.holdings[1].shares, 2);
    assert.strictEqual(written.holdings[1].avgCost, 40);
    var skipped = shot.planCheckedTrades(existing, trades, ['MSFT'], Portfolio.planImport);
    assert.ok(skipped.error.indexOf('沒有持股可以賣出') !== -1);
    assert.strictEqual(skipped.holdings, null);
    var cleared = shot.planCheckedTrades(
      existing,
      [{ symbol: 'AAPL', side: 'sell', shares: 10, price: 1 }],
      ['AAPL'],
      Portfolio.planImport
    );
    assert.strictEqual(cleared.error, null);
    assert.strictEqual(cleared.holdings.length, 0);
    var over = shot.planCheckedTrades(
      [{ ticker: 'AAPL', shares: 3, avgCost: 80 }],
      [{ symbol: 'AAPL', side: 'sell', shares: 5, price: 1 }],
      ['AAPL'],
      Portfolio.planImport
    );
    assert.ok(over.error.indexOf('要賣') !== -1);
    assert.strictEqual(over.holdings, null);
    assert.strictEqual(shot.planCheckedTrades(existing, trades, [], Portfolio.planImport).error, '請勾選要寫入的代號。');
  });

  test('台股公司名稱對得到唯一代號，對不到就不能寫入', function () {
    var names = { '2330': '台積電', '2881': '富邦金', '2882': '國泰金', '2891': '中信金' };
    assert.ok(shot.SCREENSHOT_PROMPT.indexOf('name') !== -1);
    var named = shot.normalizeScreenshotRows([
      { name: '台積電', side: 'buy', shares: '10', price: '580' },
      { symbol: '台積電', side: 'sell', shares: '2', price: '590' },
      { name: '中信', shares: '1', price: '30' },
      { name: '不存在的公司', shares: '1', price: '1' },
    ], 'tw');
    assert.strictEqual(named.rows.length, 4);
    assert.strictEqual(named.rows[0].symbol, '');
    assert.strictEqual(named.rows[0].name, '台積電');
    var resolved = shot.resolveTwNames(named.rows, names);
    assert.strictEqual(resolved[0].symbol, '2330');
    assert.strictEqual(resolved[0].unresolved, false);
    assert.strictEqual(resolved[1].symbol, '2330');
    assert.strictEqual(resolved[1].side, 'sell');
    assert.strictEqual(resolved[2].unresolved, true);
    assert.deepStrictEqual(resolved[2].candidates, ['2891']);
    assert.strictEqual(resolved[3].unresolved, true);
    var both = shot.resolveTwNames([{ name: '富邦金', shares: 1, price: 1, side: 'buy' }, { name: '富邦金', shares: 1, price: 1, side: 'buy' }], { '2881': '富邦金', '2881A': '富邦金' });
    assert.strictEqual(both[0].unresolved, true);
    assert.deepStrictEqual(both[0].candidates, ['2881', '2881A']);
    var kept = shot.resolveTwNames([{ symbol: '0050', name: '台積電', shares: 1, price: 1, side: 'buy' }], names);
    assert.strictEqual(kept[0].symbol, '0050');
    assert.strictEqual(kept[0].unresolved, false);
    var us = shot.normalizeScreenshotRows([{ name: '台積電', shares: '1', price: '1' }], 'us');
    assert.deepStrictEqual(us.rows, []);
    var plan = shot.planCheckedTrades(
      [],
      resolved,
      ['2330', ''],
      TwHoldings.planImport
    );
    assert.strictEqual(plan.error, null);
    assert.strictEqual(plan.holdings.length, 1);
    assert.strictEqual(plan.holdings[0].ticker, '2330');
    assert.strictEqual(plan.holdings[0].shares, 8);
  });

  test('多張截圖的同一代號會加總，錯誤訊息用白話，成本可以帶幣別', function () {
    var key = shot.explainShotError('HTTP 400 INVALID_ARGUMENT API key not valid. Please pass a valid API key.');
    assert.strictEqual(key.message, '金鑰無效，請到 AI Studio 重新產生。');
    assert.ok(key.raw.indexOf('API key not valid') !== -1);
    var empty = shot.explainShotError('看不懂這張截圖的辨識結果。');
    assert.strictEqual(empty.message, '沒有讀到任何交易，請確認截圖清楚、有包含股票和股數。');
    var rows = [
      { symbol: 'AAPL', side: 'buy', shares: 10, price: 100 },
      { symbol: 'AAPL', side: 'buy', shares: 10, price: 200 },
    ];
    var plain = shot.compareTrades([], rows, Portfolio.planImport);
    assert.strictEqual(plain[0].mergedText, '20 股 / 150');
    var usd = shot.compareTrades([], rows, Portfolio.planImport, function (value) { return 'US$' + value; });
    assert.strictEqual(usd[0].mergedText, '20 股 / US$150');
    var twd = shot.compareTrades(
      [{ ticker: '2330', shares: 10, avgCost: 100 }],
      [{ symbol: '2330', side: 'buy', shares: 10, price: 200 }],
      TwHoldings.planImport,
      function (value) { return 'NT$' + value; }
    );
    assert.strictEqual(twd[0].originalText, '10 股 / NT$100');
    assert.strictEqual(twd[0].mergedText, '20 股 / NT$150');
  });

  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});
