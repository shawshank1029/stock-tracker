/*
 * 台股清單與報價解析。不需要開瀏覽器，也不會打到證交所。
 * 在專案根目錄執行：node tests/tw-portfolio.test.js
 */
'use strict';

var assert = require('assert');
var TwHoldings = require('../tw/holdings.js');
var TwPrices = require('../tw/prices.js');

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
  assert.strictEqual(bad.rows[3].errors.length, 0);
  assert.ok(template.indexOf('負數是賣出') !== -1);
});

test('合併會把同代號加權，負股數是賣出', function () {
  var existing = [TwHoldings.createHolding('2330', 10, 100)];
  var parsed = TwHoldings.prepareImport('代號,股數,成本\n2330,10,200\n2330,-5,80\n6488,5,50\n');
  var plan = TwHoldings.planImport(existing, parsed.rows, 'merge');
  assert.ok(plan.summary[0].indexOf('2330 將合併為 15 股、平均成本 150') !== -1);
  var merged = TwHoldings.importHoldings(existing, parsed.rows, 'merge');
  assert.strictEqual(merged[0].shares, 15);
  assert.strictEqual(merged[0].avgCost, 150);
  assert.strictEqual(merged[1].ticker, '6488');
  var blocked = TwHoldings.planImport(existing, TwHoldings.prepareImport('2330,-11,1\n').rows, 'merge');
  assert.ok(blocked.error.indexOf('這次沒有匯入') !== -1);
  assert.strictEqual(existing[0].shares, 10);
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

test('三大法人、融資增減和盤中指數可以從公開 JSON 還原', function () {
  var inst = TwPrices.parseInstitutional({
    stat: 'OK',
    date: '20261204',
    data: [
      ['自營商(自行買賣)', '1', '2', '-10'],
      ['自營商(避險)', '1', '2', '-5'],
      ['投信', '1', '2', '7'],
      ['外資及陸資(不含外資自營商)', '1', '2', '-20'],
      ['外資自營商', '1', '2', '3'],
    ],
  });
  assert.strictEqual(inst.foreign, -17);
  assert.strictEqual(inst.trust, 7);
  assert.strictEqual(inst.dealer, -15);

  var margin = TwPrices.parseMarginChange({
    stat: 'OK',
    date: '20261203',
    tables: [{
      fields: ['項目', '買進', '賣出', '現金(券)償還', '前日餘額', '今日餘額'],
      data: [['融資(交易單位)', '1', '2', '3', '100', '80']],
    }],
  });
  assert.strictEqual(margin.change, -20);
  assert.strictEqual(margin.balance, 80);

  var intra = TwPrices.parseIntradayIndex({
    stat: 'OK',
    date: '20261203',
    fields: ['時間', '發行量加權股價指數'],
    data: [
      ['08:59:55', '1'],
      ['09:00:00', '10'],
      ['09:00:05', '11'],
      ['09:01:00', '12'],
      ['13:30:00', '13'],
      ['13:30:05', '14'],
    ],
  });
  var minutes = TwPrices.downsampleIntraday(intra.points, '20261203');
  assert.deepStrictEqual(minutes.map(function (point) { return point.date; }), ['09:00', '09:01', '13:30']);
  assert.strictEqual(minutes[0].close, 11);
  var bounds = TwPrices.intradayBounds('20261203');
  assert.strictEqual(bounds.from, minutes[0].time);
  assert.ok(bounds.to > bounds.from);
  assert.strictEqual(TwPrices.shiftYyyymmdd('20261201', -1), '20261130');
  assert.strictEqual(TwPrices.inTaiexSession(new Date('2026-12-04T01:00:00Z')), true);
  assert.strictEqual(TwPrices.inTaiexSession(new Date('2026-12-04T05:31:00Z')), false);
  assert.strictEqual(TwPrices.inTaiexSession(new Date('2026-12-06T02:00:00Z')), false);

  var names = TwPrices.namesOnly({
    '2330': { name: '台積電' },
    '0050': { name: '  ' },
    '9999': { name: '' },
  });
  assert.deepStrictEqual(names, { '2330': '台積電' });
  var now = 1_700_000_000_000;
  var packed = TwPrices.packNameCache(names, now);
  assert.deepStrictEqual(TwPrices.unpackNameCache(packed, now + 6 * 24 * 60 * 60 * 1000), names);
  assert.strictEqual(TwPrices.unpackNameCache(packed, now + TwPrices.TW_NAME_CACHE_MS + 1), null);
  assert.strictEqual(TwPrices.unpackNameCache('不是json', now), null);
  assert.strictEqual(TwPrices.TW_NAME_CACHE_KEY, 'nwb.tw.names');
});


queue.then(function () {
  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
});
