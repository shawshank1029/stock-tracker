/*
 * 台股清單與報價解析。不需要開瀏覽器，也不會打到證交所。
 * 在專案根目錄執行：node tests/tw-portfolio.test.js
 */
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var TwHoldings = require('../tw/holdings.js');
var TwPrices = require('../tw/prices.js');
var TwShare = require('../tw/share.js');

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

test('台股金額寫成 NT$，不會變成 $ 或 US$', function () {
  assert.strictEqual(TwHoldings.formatTwd(580), 'NT$580.00');
  assert.strictEqual(TwHoldings.formatTwd(1040), 'NT$1,040.00');
  assert.strictEqual(TwHoldings.formatTwd(150.5), 'NT$150.50');
  assert.strictEqual(TwHoldings.formatTwd(15), 'NT$15.00');
  assert.strictEqual(TwHoldings.formatTwd(-1.5), '-NT$1.50');
  assert.strictEqual(TwHoldings.formatTwd(0), 'NT$0.00');
  assert.strictEqual(TwHoldings.formatTwd(NaN), '—');
  ['NT$580.00', 'NT$1,040.00', '-NT$1.50'].forEach(function (text) {
    assert.ok(text.indexOf('US$') === -1);
    assert.ok(!/^\$/.test(text));
    assert.ok(text.indexOf('NT$') !== -1);
  });
});

test('台股代號接受上市、ETF 與上櫃常見寫法', function () {
  ['2330', '0050', '00878', '006208', '00631L', '6488'].forEach(function (code) {
    assert.strictEqual(TwHoldings.codeError(code), null);
    assert.strictEqual(TwHoldings.createHolding(code, 1, 1).ticker, code);
  });
  assert.strictEqual(TwHoldings.normalizeCode(' ００６３１ｌ '), '00631L');
  assert.ok(TwHoldings.codeError('AAPL'));
  assert.ok(TwHoldings.codeError('233'));
  assert.ok(TwHoldings.codeError('00631LL'));
  assert.ok(TwHoldings.codeError(''));
});

test('加碼減碼和美股同一套算法', function () {
  var holding = TwHoldings.createHolding('2330', 10, 100);
  var next = TwHoldings.applyBuy(holding, 10, 130);
  assert.strictEqual(next.shares, 20);
  assert.strictEqual(next.avgCost, 115);
  assert.strictEqual(holding.shares, 10);
  var sold = TwHoldings.applySell(next, 5);
  assert.strictEqual(sold.removed, false);
  assert.strictEqual(sold.holding.shares, 15);
  assert.strictEqual(sold.holding.avgCost, 115);
  assert.strictEqual(TwHoldings.applySell(holding, 10).removed, true);
  assert.throws(function () { TwHoldings.applySell(holding, 11); }, /不能賣超過/);
});

test('同一代號不能新增第二次', function () {
  var holding = TwHoldings.createHolding('0050', 1, 90);
  assert.throws(function () { TwHoldings.addHolding([holding], '0050', 1, 80); }, /加碼/);
});

test('頁面 CSV 用每股成本，可再讀回來', function () {
  var holdings = [
    TwHoldings.createHolding('2330', 1000, 580),
    TwHoldings.createHolding('00878', 2000, 21.55),
    TwHoldings.createHolding('00631L', 10, 27.7),
  ];
  var csv = TwHoldings.holdingsToCsv(holdings);
  assert.strictEqual(csv.indexOf('\uFEFF'), -1);
  assert.ok(csv.indexOf('代號,股數,成本\n') === 0);
  assert.ok(csv.indexOf('2330,1000,580\n') !== -1);
  assert.ok(csv.indexOf('00878,2000,21.55\n') !== -1);
  var parsed = TwHoldings.prepareImport(csv);
  assert.strictEqual(parsed.rows.length, 3);
  assert.strictEqual(parsed.rows[0].avgCost, 580);
  assert.strictEqual(parsed.rows[1].ticker, '00878');
  assert.strictEqual(parsed.rows[2].ticker, '00631L');
});

test('空白範本、空內容、重複代號與美股代號會被擋下', function () {
  var template = TwHoldings.csvTemplate();
  assert.strictEqual(template.codePointAt(0), 0xfeff);
  assert.ok(TwHoldings.prepareImport(template).error);
  assert.ok(TwHoldings.prepareImport('').error);
  var bad = TwHoldings.prepareImport('代號,股數,成本\nAAPL,1,1\n2330,0,1\n2330,1,10\n2330,2,20\n');
  assert.ok(bad.rows[0].errors.join('').indexOf('代號格式') !== -1);
  assert.ok(bad.rows[1].errors.join('').indexOf('股數') !== -1);
  assert.strictEqual(bad.rows[2].errors.length, 0);
  assert.ok(bad.rows[3].errors.join('').indexOf('重複') !== -1);
});

test('合併會加權，有問題的列不會進來', function () {
  var existing = [TwHoldings.createHolding('2330', 10, 100)];
  var parsed = TwHoldings.prepareImport('代號,股數,成本\n2330,10,200\n6488,5,50\nBAD,1,1\n');
  var merged = TwHoldings.importHoldings(existing, parsed.rows, 'merge');
  assert.deepStrictEqual(merged.map(function (item) { return item.ticker; }), ['2330', '6488']);
  assert.strictEqual(merged[0].shares, 20);
  assert.strictEqual(merged[0].avgCost, 150);
  assert.strictEqual(existing[0].shares, 10);
});

test('上市當日行情可解析漲跌與成交股數', function () {
  var csv = [
    '日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數',
    '"1151130","2330","台積電","60149120","136238209770","2225.00","2295.00","2205.00","2280.00","100.0000","113791"',
    '"1151130","00631L","元大台灣50正2","583098616","15856111015","26.89","27.93","26.51","27.73","2.3300","110982"',
    '"1151130","00632R","元大台灣50反1","432044563","4686981456","10.89","11.00","10.68","10.74","-0.5100","31667"',
  ].join('\n');
  var parsed = TwPrices.parseListedSnapshot(csv);
  assert.strictEqual(parsed.error, null);
  assert.strictEqual(parsed.tradeDate, '2026-11-30');
  assert.strictEqual(parsed.byCode['2330'].price, 2280);
  assert.strictEqual(parsed.byCode['2330'].change, 100);
  assert.strictEqual(parsed.byCode['2330'].volume, 60149120);
  assert.strictEqual(parsed.byCode['2330'].name, '台積電');
  assert.strictEqual(parsed.byCode['00631L'].price, 27.73);
  var down = TwPrices.quoteFromDaily(parsed.byCode['00632R']);
  assert.strictEqual(down.dayChange, -0.51);
  assert.ok(Math.abs(down.dayChangeRatio - (-0.51 / 11.25)) < 1e-12);
  assert.strictEqual(TwPrices.marketLabel('twse'), '上市');
  assert.strictEqual(TwPrices.marketLabel('tpex'), '上櫃');
});

test('個股月線與加權指數月線的民國日期', function () {
  var stock = TwPrices.parseStockMonth({
    stat: 'OK',
    title: '115年11月 2330 台積電           各日成交資訊',
    data: [['115/11/30', '60,149,120', '136,238,209,770', '2,225.00', '2,295.00', '2,205.00', '2,280.00', '+100.00', '113,791', '']],
  });
  assert.strictEqual(stock.error, null);
  assert.strictEqual(stock.name, '台積電');
  assert.strictEqual(stock.points[0].date, '2026-11-30');
  assert.strictEqual(stock.points[0].close, 2280);
  assert.strictEqual(stock.points[0].change, 100);
  assert.strictEqual(stock.points[0].volume, 60149120);

  var index = TwPrices.parseIndexMonth({
    stat: 'OK',
    data: [['115/11/02', '45,034.53', '45,156.17', '44,399.10', '44,920.14']],
  });
  assert.strictEqual(index.points[0].date, '2026-11-02');
  assert.strictEqual(index.points[0].close, 44920.14);
  var missing = TwPrices.parseStockMonth({ stat: '很抱歉，沒有符合條件的資料!', data: [] });
  assert.ok(missing.error.indexOf('沒有') !== -1);
});

test('FinMind 日線可變成報價，名稱留最新的一筆', function () {
  var parsed = TwPrices.parseFinMindPrices({
    msg: 'success',
    status: 200,
    data: [
      { date: '2026-11-27', stock_id: '6488', Trading_Volume: 1000, open: 570, max: 580, min: 560, close: 570, spread: 4 },
      { date: '2026-11-30', stock_id: '6488', Trading_Volume: 6750131, open: 550, max: 570, min: 540, close: 562, spread: -8 },
    ],
  });
  assert.strictEqual(parsed.points.length, 2);
  var quote = TwPrices.quoteFromPoints(parsed.points, { name: '環球晶', market: 'tpex', source: 'finmind' });
  assert.strictEqual(quote.price, 562);
  assert.strictEqual(quote.dayChange, -8);
  assert.strictEqual(quote.volume, 6750131);
  assert.strictEqual(quote.datetime, '2026-11-30');
  assert.ok(Math.abs(quote.dayChangeRatio - (-8 / 570)) < 1e-12);

  var names = TwPrices.parseFinMindNames({
    data: [
      { stock_id: '2330', stock_name: '舊名', type: 'emerging', date: '2020-01-01' },
      { stock_id: '2330', stock_name: '台積電', type: 'twse', date: '2026-11-30' },
      { stock_id: '6488', stock_name: '環球晶', type: 'tpex', date: '2026-11-30' },
    ],
  });
  assert.strictEqual(names['2330'].name, '台積電');
  assert.strictEqual(names['2330'].market, 'twse');
  assert.strictEqual(names['6488'].market, 'tpex');
});

test('區間會涵蓋跨月，而且只切出需要的日期', function () {
  assert.deepStrictEqual(TwPrices.monthsForRange('1m', '2026-11-30'), ['20261001', '20261101']);
  assert.strictEqual(TwPrices.monthsForRange('6m', '2026-11-30').length, 7);
  assert.strictEqual(TwPrices.monthsForRange('1y', '2026-11-30')[0], '20251101');
  assert.strictEqual(TwPrices.rangeStart('1m', '2026-11-30'), '2026-10-30');
  assert.strictEqual(TwPrices.rangeStart('1y', '2026-03-31'), '2025-03-31');
  var points = [
    { date: '2026-10-01', close: 1 },
    { date: '2026-11-30', close: 2 },
  ];
  assert.strictEqual(TwPrices.slicePoints(points, '1m', '2026-11-30').length, 1);
  assert.strictEqual(TwPrices.isCurrentMonth('20261101', '2026-11-30'), true);
  assert.strictEqual(TwPrices.isCurrentMonth('20261001', '2026-11-30'), false);
});

test('台北日期用 Asia/Taipei，不跟電腦時區走', function () {
  var evening = new Date('2026-11-29T16:30:00Z');
  assert.strictEqual(TwPrices.taipeiToday(evening), '2026-11-30');
  assert.strictEqual(TwPrices.taipeiHour(evening), 0);
  assert.strictEqual(TwPrices.rocToIso('1151130'), '2026-11-30');
  assert.strictEqual(TwPrices.rocToIso('115/11/02'), '2026-11-02');
});

function memoryStorage(initial) {
  var data = Object.assign({}, initial || {});
  var reads = [];
  var writes = [];
  return {
    reads: reads,
    writes: writes,
    data: data,
    getItem: function (key) {
      reads.push(key);
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem: function (key, value) {
      writes.push(key);
      data[key] = String(value);
    },
  };
}

test('分享連結可以來回還原 00985A 與中文持有人', function () {
  var when = '2026-11-29T16:30:00.000Z';
  return TwShare.encodeShare({
    holder: '  王佳興  ',
    generatedAt: when,
    holdings: [
      { ticker: '00985A', shares: 1500, avgCost: 12.34 },
      { ticker: '00631L', shares: 10, avgCost: 27.7 },
      { ticker: '2330', shares: 1000, avgCost: 580 },
    ],
  }).then(function (token) {
    assert.ok(/^(z\.)?[A-Za-z0-9_-]+$/.test(token));
    assert.strictEqual(token.indexOf('王'), -1);
    var url = TwShare.buildUrl('https://shawshank1029.github.io/stock-tracker/tw/?a=1#old', token);
    assert.ok(url.indexOf('?a=1#share=') !== -1);
    assert.strictEqual(url.indexOf('#old'), -1);
    assert.ok(url.indexOf('#share=') > url.indexOf('?'));
    var peeked = TwShare.peekHash('#' + url.split('#')[1]);
    assert.strictEqual(peeked.shareMode, true);
    assert.strictEqual(peeked.token, token);
    return TwShare.decodeShare(peeked.token).then(function (decoded) {
      assert.strictEqual(decoded.ok, true);
      assert.strictEqual(decoded.holder, '王佳興');
      assert.strictEqual(decoded.generatedAt, when);
      assert.strictEqual(TwShare.formatStamp(decoded.generatedAt), '2026/11/30 00:30');
      assert.deepStrictEqual(decoded.holdings.map(function (item) {
        return [item.ticker, item.shares, item.avgCost];
      }), [
        ['00985A', 1500, 12.34],
        ['00631L', 10, 27.7],
        ['2330', 1000, 580],
      ]);
    });
  });
});

test('gzip 的分享連結也能還原中文名字與 00985A', function () {
  var json = JSON.stringify({
    v: 1,
    n: '王佳興',
    t: '2026-11-30T00:45:00.000Z',
    h: [['00985A', 20, 9.5], ['2330', 1000, 580]],
  });
  var gzipped = zlib.gzipSync(Buffer.from(json, 'utf8'));
  var b64 = Buffer.from(gzipped).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return TwShare.decodeShare('z.' + b64).then(function (decoded) {
    assert.strictEqual(decoded.ok, true);
    assert.strictEqual(decoded.holder, '王佳興');
    assert.strictEqual(decoded.generatedAt, '2026-11-30T00:45:00.000Z');
    assert.strictEqual(TwShare.formatStamp(decoded.generatedAt), '2026/11/30 08:45');
    assert.strictEqual(decoded.holdings[0].ticker, '00985A');
    assert.strictEqual(decoded.holdings[0].shares, 20);
    assert.strictEqual(decoded.holdings[0].avgCost, 9.5);
    assert.strictEqual(decoded.holdings[1].ticker, '2330');
  });
});

test('壞掉的分享連結用中文說明，不會交出持股', function () {
  assert.strictEqual(TwShare.peekHash('').shareMode, false);
  assert.strictEqual(TwShare.peekHash('#chart').shareMode, false);
  assert.strictEqual(TwShare.peekHash('#share=').token, '');
  var badVersion = Buffer.from(
    '{"v":2,"n":"王佳興","t":"2026-11-30T00:45:00.000Z","h":[]}',
    'utf8'
  ).toString('base64url');
  var badTicker = Buffer.from(
    '{"v":1,"n":"王佳興","t":"2026-11-30T00:45:00.000Z","h":[["AAPL",1,1]]}',
    'utf8'
  ).toString('base64url');
  var duplicated = Buffer.from(
    '{"v":1,"n":"王佳興","t":"2026-11-30T00:45:00.000Z","h":[["2330",1,1],["2330",2,2]]}',
    'utf8'
  ).toString('base64url');
  return Promise.all([
    TwShare.decodeShare(''),
    TwShare.decodeShare('%%%'),
    TwShare.decodeShare('z.aaaa'),
    TwShare.decodeShare(badVersion),
    TwShare.decodeShare(badTicker),
    TwShare.decodeShare(duplicated),
  ]).then(function (results) {
    results.forEach(function (decoded) {
      assert.strictEqual(decoded.ok, false);
      assert.ok(decoded.error);
      assert.ok(decoded.holdings == null);
    });
    assert.strictEqual(results[0].error, TwShare.GENERIC_ERROR);
    assert.strictEqual(results[1].error, TwShare.GENERIC_ERROR);
    assert.strictEqual(results[2].error, TwShare.GENERIC_ERROR);
    assert.strictEqual(results[3].error, TwShare.GENERIC_ERROR);
    assert.ok(results[4].error.indexOf('代號') !== -1);
    assert.ok(results[5].error.indexOf('2330') !== -1);
  });
});

test('分享模式不讀也不寫檢視者的台股清單與雲端硬碟', function () {
  var storage = memoryStorage({
    'stock-tracker.tw.holdings': '[{"ticker":"2330","shares":1,"avgCost":1}]',
    'stock-tracker.tw.holder': '檢視者',
    'stock-tracker.tw.quotes': '{}',
    'stock-tracker.tw.updatedAt': '2020-01-01T00:00:00.000Z',
    'stock-tracker.drive.tw': 'secret-drive',
    'stock-tracker.vault': 'us-vault',
  });
  var when = '2026-11-30T00:45:00.000Z';
  return TwShare.encodeShare({
    holder: '王佳興',
    generatedAt: when,
    holdings: [{ ticker: '00985A', shares: 20, avgCost: 9.5 }],
  }).then(function (token) {
    var peeked = TwShare.peekHash('#share=' + token);
    assert.strictEqual(peeked.shareMode, true);
    var gate = TwShare.guardStorage(storage, { shareMode: true });
    assert.strictEqual(gate.get('stock-tracker.tw.holdings'), null);
    assert.strictEqual(gate.get('stock-tracker.tw.holder'), null);
    assert.strictEqual(gate.get('stock-tracker.tw.quotes'), null);
    assert.strictEqual(gate.get('stock-tracker.drive.tw'), null);
    assert.strictEqual(gate.set('stock-tracker.tw.holdings', '[]'), false);
    assert.strictEqual(gate.set('stock-tracker.tw.holder', '王佳興'), false);
    assert.strictEqual(gate.set('stock-tracker.tw.updatedAt', when), false);
    assert.strictEqual(gate.set('stock-tracker.tw.quotes', '{"00985A":{"price":1}}'), false);
    assert.strictEqual(gate.set('stock-tracker.drive.tw', 'nope'), false);
    return TwShare.decodeShare(peeked.token).then(function (decoded) {
      assert.strictEqual(decoded.ok, true);
      assert.strictEqual(decoded.holder, '王佳興');
      assert.strictEqual(decoded.holdings[0].ticker, '00985A');
      assert.strictEqual(gate.set('stock-tracker.tw.holdings', JSON.stringify(decoded.holdings)), false);
      assert.deepStrictEqual(storage.writes, []);
      assert.deepStrictEqual(storage.reads, []);
      assert.strictEqual(storage.data['stock-tracker.tw.holdings'], '[{"ticker":"2330","shares":1,"avgCost":1}]');
      assert.strictEqual(storage.data['stock-tracker.tw.holder'], '檢視者');
      assert.strictEqual(storage.data['stock-tracker.drive.tw'], 'secret-drive');
      assert.strictEqual(storage.data['stock-tracker.vault'], 'us-vault');
    });
  });
});

test('一般模式仍可讀寫台股鍵，分享模式才擋住', function () {
  var storage = memoryStorage({ 'stock-tracker.tw.holder': '檢視者' });
  var open = TwShare.guardStorage(storage, { shareMode: false });
  assert.strictEqual(open.get('stock-tracker.tw.holder'), '檢視者');
  assert.strictEqual(open.set('stock-tracker.tw.holder', '王佳興'), true);
  assert.strictEqual(storage.data['stock-tracker.tw.holder'], '王佳興');
  var closed = TwShare.guardStorage(storage, { shareMode: function () { return true; } });
  assert.strictEqual(closed.set('stock-tracker.tw.holder', '別人'), false);
  assert.strictEqual(storage.data['stock-tracker.tw.holder'], '王佳興');
});

test('台股頁只有儲存閘門會碰到 localStorage', function () {
  var app = fs.readFileSync(path.join(__dirname, '..', 'tw', 'app.js'), 'utf8');
  assert.deepStrictEqual(app.match(/localStorage\.getItem/g), ['localStorage.getItem']);
  assert.deepStrictEqual(app.match(/localStorage\.setItem/g), ['localStorage.setItem']);
  assert.deepStrictEqual(app.match(/localStorage\.removeItem/g), ['localStorage.removeItem']);
  assert.ok(app.indexOf('TwShare.guardStorage') !== -1);
  assert.ok(app.indexOf('TwShare.peekHash') !== -1);
  var shown = app.indexOf('function decodeAndShow');
  var normal = app.indexOf('function startNormal');
  assert.ok(shown !== -1 && normal > shown);
  var body = app.slice(shown, normal);
  assert.strictEqual(body.indexOf('loadHoldings'), -1);
  assert.strictEqual(body.indexOf('mountDrive'), -1);
  assert.strictEqual(body.indexOf('localStorage'), -1);
  var initAt = app.indexOf('function init()');
  var initBody = app.slice(initAt, app.indexOf('\n  init();'));
  var shareCall = initBody.indexOf('decodeAndShow');
  var normalCall = initBody.indexOf('startNormal');
  assert.ok(shareCall !== -1 && normalCall > shareCall);
  assert.ok(initBody.indexOf('return;') !== -1 && initBody.indexOf('return;') < normalCall);
});

queue.then(function () {
  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
});
