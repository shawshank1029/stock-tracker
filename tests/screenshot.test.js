/*
 * 對帳單截圖的解析與 Gemini 金鑰。不打真正的 API。
 * 在專案根目錄執行：node tests/screenshot.test.js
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
      { symbol: 'AAPL', shares: 1000, avgCost: 150.5 },
      { symbol: 'BRK.B', shares: 2, avgCost: null },
      { symbol: 'MSFT', shares: 10, avgCost: 1234.5 },
    ]);
    assert.deepStrictEqual(Object.keys(result.rows[0]).sort(), ['avgCost', 'shares', 'symbol']);
  });

  test('台股接受 2330、00878、00631L，美股代號會被丟掉', function () {
    var text = '```json\n[{"symbol":"2330","shares":"100","avgCost":"580"},{"symbol":"00878","shares":200,"avgCost":null},{"code":"00631l","shares":"1,000","averageCost":"20"},{"symbol":"AAPL","shares":"1","avgCost":"1"}]\n```';
    var parsed = shot.parseScreenshotJson(text, 'tw');
    assert.deepStrictEqual(parsed.rows, [
      { symbol: '2330', shares: 100, avgCost: 580 },
      { symbol: '00878', shares: 200, avgCost: null },
      { symbol: '00631L', shares: 1000, avgCost: 20 },
    ]);
    assert.strictEqual(shot.parseScreenshotJson('不是 json', 'tw').error, shot.SHOT_ERRORS.parse);
    assert.strictEqual(shot.parseScreenshotJson('{"nope":true}', 'tw').error, shot.SHOT_ERRORS.parse);
    assert.deepStrictEqual(shot.normalizeScreenshotRows({ holdings: [] }, 'tw').rows, []);
  });

  test('請求帶圖片和 application/json，假回應可還原', function () {
    var body = shot.geminiRequest({ mimeType: 'image/jpeg', data: 'abc' });
    assert.strictEqual(body.generationConfig.responseMimeType, 'application/json');
    assert.strictEqual(body.contents[0].parts[1].inlineData.data, 'abc');
    assert.ok(shot.geminiEndpoint('test-key').indexOf('/models/gemini-2.5-flash:generateContent?key=test-key') !== -1);
    var read = shot.interpretGemini(payload('[{"symbol":"2330","shares":"1,000","avgCost":"910"}]'), 'tw');
    assert.deepStrictEqual(read.rows, [{ symbol: '2330', shares: 1000, avgCost: 910 }]);
    assert.strictEqual(shot.interpretGemini({}, 'tw').error, shot.SHOT_ERRORS.api);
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
    assert.deepStrictEqual(ok.rows, [{ symbol: '2330', shares: 1000, avgCost: 910 }]);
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
  var badApi = await shot.recognizeScreenshot({ type: 'image/png' }, {
    apiKey: 'k',
    market: 'us',
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function () { return { ok: false, json: async function () { return { error: { message: 'bad' } }; } }; },
  });
  var messy = await shot.recognizeScreenshot({ type: 'image/webp' }, {
    apiKey: 'k',
    market: 'us',
    downscale: async function () { return { data: 'abc' }; },
    fetch: async function () { return { ok: true, json: async function () { return payload('hello'); } }; },
  });
  var notImage = await shot.recognizeScreenshot({ type: 'text/plain' }, { apiKey: 'k', market: 'us' });
  test('網路、API 和看不懂的結果各有中文錯誤', function () {
    assert.strictEqual(offline.error, shot.SHOT_ERRORS.network);
    assert.strictEqual(badApi.error, shot.SHOT_ERRORS.api);
    assert.strictEqual(messy.error, shot.SHOT_ERRORS.parse);
    assert.strictEqual(notImage.error, shot.SHOT_ERRORS.notImage);
  });

  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});
