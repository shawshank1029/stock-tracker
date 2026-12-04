/*
 * 用 Node 檢查持股計算，不需要開瀏覽器。
 * 在專案根目錄執行：node tests/portfolio.test.js
 */
'use strict';

var assert = require('assert');
var Portfolio = require('../portfolio.js');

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

function errorsOf(line, mode) {
  var parsed = Portfolio.prepareImport('代號,股數,成本\n' + line + '\n', mode || 'unit');
  assert.strictEqual(parsed.error, null);
  assert.strictEqual(parsed.rows.length, 1);
  return parsed.rows[0].errors.join('|');
}

test('加碼會重算加權平均成本，而且不改到原本那筆', function () {
  var holding = Portfolio.createHolding('AAPL', 10, 100);
  var next = Portfolio.applyBuy(holding, 10, 130);
  // (10 × 100 + 10 × 130) / 20 = 115
  assert.strictEqual(next.shares, 20);
  assert.strictEqual(next.avgCost, 115);
  assert.strictEqual(next.id, holding.id);
  assert.strictEqual(holding.shares, 10);
  assert.strictEqual(holding.avgCost, 100);
});

test('零股加碼也用同一套加權平均', function () {
  var holding = Portfolio.createHolding('AAPL', 1.5, 10);
  var next = Portfolio.applyBuy(holding, 0.5, 20);
  assert.strictEqual(next.shares, 2);
  assert.strictEqual(next.avgCost, 12.5);
});

test('除不盡的均價會四捨五入到小數第四位', function () {
  var next = Portfolio.applyBuy(Portfolio.createHolding('AAPL', 1, 10), 2, 0);
  // (10 + 0) / 3 = 3.3333...
  assert.strictEqual(next.avgCost, 3.3333);
  assert.strictEqual(next.shares, 3);
});

test('減碼只減少股數，均價不變', function () {
  var holding = Portfolio.createHolding('AAPL', 10, 100);
  var partial = Portfolio.applySell(holding, 4);
  assert.strictEqual(partial.removed, false);
  assert.strictEqual(partial.holding.shares, 6);
  assert.strictEqual(partial.holding.avgCost, 100);
  assert.strictEqual(holding.shares, 10);
});

test('賣光時標記為移除，但還不改原物件', function () {
  var holding = Portfolio.createHolding('AAPL', 1.5, 80);
  var half = Portfolio.applySell(holding, 0.5);
  assert.strictEqual(half.holding.shares, 1);
  assert.strictEqual(half.holding.avgCost, 80);

  var all = Portfolio.applySell(holding, 1.5);
  assert.strictEqual(all.removed, true);
  assert.strictEqual(all.holding, null);
  assert.strictEqual(holding.shares, 1.5);
});

test('不能賣超過持有股數，也不能賣 0 或負數', function () {
  var holding = Portfolio.createHolding('AAPL', 10, 100);
  assert.throws(function () { Portfolio.applySell(holding, 10.01); }, /不能賣超過/);
  assert.throws(function () { Portfolio.applySell(holding, 0); }, /大於 0/);
  assert.throws(function () { Portfolio.applySell(holding, -1); }, /大於 0/);
  assert.strictEqual(holding.shares, 10);
});

test('直接編輯只改股數和成本', function () {
  var holding = Portfolio.createHolding('aapl', 10, 100);
  var edited = Portfolio.applyEdit(holding, '3', '80.5');
  assert.strictEqual(edited.shares, 3);
  assert.strictEqual(edited.avgCost, 80.5);
  assert.strictEqual(edited.ticker, 'AAPL');
  assert.strictEqual(edited.id, holding.id);
});

test('同一代號不能新增第二次', function () {
  var holding = Portfolio.createHolding('AAPL', 10, 100);
  assert.throws(function () {
    Portfolio.addHolding([holding], 'aapl', 1, 50);
  }, /加碼/);
});

test('單檔損益與成本為 0 時的報酬率', function () {
  var stats = Portfolio.positionStats(Portfolio.createHolding('AAPL', 10, 100), 110);
  assert.strictEqual(stats.cost, 1000);
  assert.strictEqual(stats.market, 1100);
  assert.strictEqual(stats.pl, 100);
  assert.strictEqual(stats.plPct, 0.1);

  var gift = Portfolio.positionStats(Portfolio.createHolding('AAPL', 1, 0), 10);
  assert.strictEqual(gift.pl, 10);
  assert.strictEqual(gift.plPct, null);

  var missing = Portfolio.positionStats(Portfolio.createHolding('AAPL', 10, 100), null);
  assert.strictEqual(missing.market, null);
  assert.strictEqual(missing.cost, 1000);
});

test('有持股缺股價時，不計算總市值與總損益', function () {
  var holdings = [
    Portfolio.createHolding('AAPL', 10, 100),
    Portfolio.createHolding('MSFT', 2, 50),
  ];
  var partial = Portfolio.summarize(holdings, function (ticker) {
    return ticker === 'AAPL' ? 110 : null;
  });
  assert.strictEqual(partial.complete, false);
  assert.strictEqual(partial.missing, 1);
  assert.strictEqual(partial.totalCost, 1100);
  assert.strictEqual(partial.totalMarket, null);
  assert.strictEqual(partial.pl, null);

  var full = Portfolio.summarize(holdings, function (ticker) {
    return ticker === 'AAPL' ? 110 : 40;
  });
  assert.strictEqual(full.totalMarket, 1180);
  assert.strictEqual(full.pl, 80);
  assert.ok(Math.abs(full.plPct - (80 / 1100)) < 1e-12);
});

test('空白範本含 UTF-8 BOM 與三個中文欄位', function () {
  var template = Portfolio.csvTemplate();
  assert.strictEqual(template.codePointAt(0), 0xfeff);
  assert.ok(template.indexOf('代號,股數,成本\r\n') === 1);
  var parsed = Portfolio.prepareImport(template, 'unit');
  assert.ok(parsed.error);
  assert.strictEqual(parsed.rows.length, 0);
});

test('目前持股可寫成頁面上的 CSV，再用單位成本讀回來', function () {
  var holdings = [
    Portfolio.createHolding('aapl', 10, 150.5),
    Portfolio.createHolding('BRK.B', 2.5, 420),
    Portfolio.createHolding('MSFT', 1, 0),
  ];
  var odd = Portfolio.applyBuy(Portfolio.createHolding('NVDA', 1, 10), 2, 0);
  holdings.push(odd);

  var csv = Portfolio.holdingsToCsv(holdings);
  assert.strictEqual(csv.indexOf('\uFEFF'), -1);
  assert.strictEqual(csv.indexOf('代號,股數,成本\n'), 0);
  assert.ok(csv.indexOf('AAPL,10,150.5\n') !== -1);
  assert.ok(csv.indexOf('BRK.B,2.5,420\n') !== -1);
  assert.ok(csv.indexOf('MSFT,1,0\n') !== -1);
  assert.ok(csv.indexOf('NVDA,3,3.3333\n') !== -1);

  var parsed = Portfolio.prepareImport(csv, 'unit');
  assert.strictEqual(parsed.error, null);
  assert.strictEqual(parsed.rows.length, 4);
  parsed.rows.forEach(function (row, index) {
    assert.strictEqual(row.errors.length, 0);
    assert.strictEqual(row.ticker, holdings[index].ticker);
    assert.strictEqual(row.shares, holdings[index].shares);
    assert.strictEqual(row.avgCost, holdings[index].avgCost);
  });

  var replaced = Portfolio.importHoldings([], parsed.rows, 'replace');
  assert.strictEqual(replaced[0].shares, 10);
  assert.strictEqual(replaced[0].avgCost, 150.5);
  assert.strictEqual(replaced[3].avgCost, 3.3333);

  assert.strictEqual(Portfolio.holdingsToCsv([]), '代號,股數,成本\n');
  assert.strictEqual(Portfolio.holdingsToCsv(null), '代號,股數,成本\n');
});

test('寫出 CSV 時，欄位裡的逗號會加上引號', function () {
  var csv = Portfolio.holdingsToCsv([{ ticker: 'AA,PL', shares: 1, avgCost: 2 }]);
  assert.ok(csv.indexOf('"AA,PL",1,2\n') !== -1);
  var parsed = Portfolio.prepareImport(csv, 'unit');
  assert.strictEqual(parsed.rows[0].ticker, 'AA,PL');
  assert.ok(parsed.rows[0].errors.join('').indexOf('代號格式') !== -1);
});

test('單位成本與總成本兩種讀法', function () {
  var text = '代號,股數,成本\naapl, 10 , 150\nMSFT,2,800\n';
  var unit = Portfolio.prepareImport(text, 'unit');
  assert.strictEqual(unit.rows[0].ticker, 'AAPL');
  assert.strictEqual(unit.rows[0].shares, 10);
  assert.strictEqual(unit.rows[0].avgCost, 150);
  assert.strictEqual(unit.rows[1].avgCost, 800);

  var total = Portfolio.prepareImport(text, 'total');
  assert.strictEqual(total.rows[0].avgCost, 15);
  assert.strictEqual(total.rows[1].avgCost, 400);
  assert.strictEqual(total.rows[0].line, 2);
  assert.strictEqual(total.rows[1].line, 3);
});

test('BOM、引號裡的千分位，以及總成本換算', function () {
  var text = '\uFEFF代號,股數,成本\r\n"AAPL","1,000","1,500.50"\r\n';
  var parsed = Portfolio.prepareImport(text, 'total');
  assert.strictEqual(parsed.rows[0].shares, 1000);
  assert.strictEqual(parsed.rows[0].cost, 1500.5);
  assert.strictEqual(parsed.rows[0].avgCost, 1.5005);
  assert.strictEqual(parsed.rows[0].errors.length, 0);
});

test('分號或 TAB 分隔也能讀', function () {
  var semi = Portfolio.prepareImport('代號;股數;成本\nAAPL;4;40\n', 'unit');
  assert.strictEqual(semi.rows[0].ticker, 'AAPL');
  assert.strictEqual(semi.rows[0].shares, 4);
  assert.strictEqual(semi.rows[0].avgCost, 40);

  var tabs = Portfolio.prepareImport('代號\t股數\t成本\nMSFT\t2\t80\n', 'unit');
  assert.strictEqual(tabs.rows[0].ticker, 'MSFT');
  assert.strictEqual(tabs.rows[0].avgCost, 80);
});

test('Big5（Windows Excel 常見編碼）能還原中文標題', function () {
  var big5 = Buffer.from('a54eb8b92caad1bcc62ca6a8a5bb0a4141504c2c322c32300a', 'hex');
  var text = Portfolio.decodeCsvBuffer(big5);
  var parsed = Portfolio.prepareImport(text, 'unit');
  assert.strictEqual(parsed.rows.length, 1);
  assert.strictEqual(parsed.rows[0].ticker, 'AAPL');
  assert.strictEqual(parsed.rows[0].shares, 2);
  assert.strictEqual(parsed.rows[0].avgCost, 20);
});

test('不合法的列會被標出來', function () {
  assert.ok(errorsOf(',1,1').indexOf('代號不能空白') !== -1);
  assert.ok(errorsOf('AAPL,0,1').indexOf('股數必須大於 0') !== -1);
  assert.strictEqual(errorsOf('AAPL,-2,1'), '');
  var sold = Portfolio.prepareImport('AAPL,-2,1\n', 'unit');
  assert.strictEqual(sold.rows[0].side, 'sell');
  assert.strictEqual(sold.rows[0].shares, 2);
  assert.ok(errorsOf('AAPL,abc,1').indexOf('股數必須是數字') !== -1);
  assert.ok(errorsOf('AAPL,1,-5').indexOf('成本不能是負數') !== -1);
  assert.ok(errorsOf('BAD TICKER,1,1').indexOf('代號格式') !== -1);
  assert.ok(errorsOf('AAPL,1').indexOf('三欄') !== -1);

  var duplicated = Portfolio.prepareImport('代號,股數,成本\nAAPL,1,10\nAAPL,2,20\n', 'unit');
  assert.strictEqual(duplicated.rows[0].errors.length, 0);
  assert.strictEqual(duplicated.rows[1].errors.length, 0);
  var combined = Portfolio.importHoldings([], duplicated.rows, 'replace');
  assert.strictEqual(combined.length, 1);
  assert.strictEqual(combined[0].shares, 3);
  assert.strictEqual(combined[0].avgCost, 16.6667);
});

test('合併會把同代號加權，負股數是賣出，賣超過就整份不匯入', function () {
  var existing = [Portfolio.createHolding('AAPL', 10, 100)];
  var before = existing[0].shares;
  var parsed = Portfolio.prepareImport('代號,股數,成本\nAAPL,5,200\nAAPL,5,100\nAAPL,-4,999\n', 'unit');
  var plan = Portfolio.planImport(existing, parsed.rows, 'merge');
  assert.strictEqual(plan.error, null);
  assert.ok(plan.summary[0].indexOf('AAPL 將合併為 16 股、平均成本 125') !== -1);
  var merged = Portfolio.importHoldings(existing, parsed.rows, 'merge');
  assert.strictEqual(merged[0].shares, 16);
  assert.strictEqual(merged[0].avgCost, 125);
  assert.strictEqual(existing[0].shares, before);

  var tooMany = Portfolio.prepareImport('AAPL,-50,1\n', 'unit');
  var blocked = Portfolio.planImport(existing, tooMany.rows, 'merge');
  assert.ok(blocked.error.indexOf('這次沒有匯入') !== -1);
  assert.strictEqual(blocked.holdings, null);
  assert.throws(function () {
    Portfolio.importHoldings(existing, tooMany.rows, 'merge');
  });
  assert.strictEqual(existing[0].shares, before);

  var cleared = Portfolio.prepareImport('AAPL,-10,\n', 'unit');
  var gone = Portfolio.planImport(existing, cleared.rows, 'merge');
  assert.ok(gone.summary[0].indexOf('將合併為 0 股、平均成本 100') !== -1);
  assert.strictEqual(Portfolio.importHoldings(existing, cleared.rows, 'merge').length, 0);
});

test('合併會加權，取代會清掉沒出現的持股，有問題的列不會進來', function () {
  var existing = [
    Portfolio.createHolding('AAPL', 10, 100),
    Portfolio.createHolding('NVDA', 1, 500),
  ];
  var parsed = Portfolio.prepareImport(
    '代號,股數,成本\nAAPL,10,200\nMSFT,5,50\nBAD,0,1\n',
    'unit'
  );

  var merged = Portfolio.importHoldings(existing, parsed.rows, 'merge');
  assert.deepStrictEqual(merged.map(function (item) { return item.ticker; }), ['AAPL', 'NVDA', 'MSFT']);
  assert.strictEqual(merged[0].shares, 20);
  assert.strictEqual(merged[0].avgCost, 150);
  assert.strictEqual(merged[1].shares, 1);
  assert.strictEqual(merged[1].avgCost, 500);
  assert.strictEqual(merged[2].shares, 5);
  assert.strictEqual(merged[2].avgCost, 50);
  assert.strictEqual(existing[0].shares, 10);

  var replaced = Portfolio.importHoldings(existing, parsed.rows, 'replace');
  assert.deepStrictEqual(replaced.map(function (item) { return item.ticker; }), ['AAPL', 'MSFT']);
  assert.strictEqual(replaced[0].shares, 10);
  assert.strictEqual(replaced[0].avgCost, 200);
});

test('空檔與只有標題會給出說明，而不是丟出例外', function () {
  assert.ok(Portfolio.prepareImport('', 'unit').error);
  assert.ok(Portfolio.prepareImport('   \n  \n', 'unit').error);
  assert.ok(Portfolio.prepareImport('代號,股數,成本\n', 'total').error);
});

test('成交量用億和萬表示', function () {
  assert.strictEqual(Portfolio.formatVolume(186000000), '1.86億');
  assert.strictEqual(Portfolio.formatVolume(100000000), '1億');
  assert.strictEqual(Portfolio.formatVolume(22683900), '2,268萬');
  assert.strictEqual(Portfolio.formatVolume(10000), '1萬');
  assert.strictEqual(Portfolio.formatVolume(9999), '9,999');
  assert.strictEqual(Portfolio.formatVolume(-1), '—');
});

test('點欄位可以排序，沒有股價的排在最後，而且不改原本的陣列', function () {
  var apple = Portfolio.createHolding('AAPL', 10, 100);
  var msft = Portfolio.createHolding('MSFT', 2, 50);
  var nvda = Portfolio.createHolding('NVDA', 1, 500);
  var holdings = [msft, nvda, apple];
  var quotes = {
    AAPL: { price: 110, volume: 200 },
    MSFT: { price: 40, volume: 50 },
  };
  var byTicker = Portfolio.sortHoldings(holdings, quotes, { key: 'ticker', dir: 'asc' });
  assert.deepStrictEqual(byTicker.map(function (item) { return item.ticker; }), ['AAPL', 'MSFT', 'NVDA']);
  var byTickerDesc = Portfolio.sortHoldings(holdings, quotes, { key: 'ticker', dir: 'desc' });
  assert.deepStrictEqual(byTickerDesc.map(function (item) { return item.ticker; }), ['NVDA', 'MSFT', 'AAPL']);
  var byPrice = Portfolio.sortHoldings(holdings, quotes, { key: 'price', dir: 'asc' });
  assert.deepStrictEqual(byPrice.map(function (item) { return item.ticker; }), ['MSFT', 'AAPL', 'NVDA']);
  var byMarketDesc = Portfolio.sortHoldings(holdings, quotes, { key: 'market', dir: 'desc' });
  assert.strictEqual(byMarketDesc[0].ticker, 'AAPL');
  assert.strictEqual(holdings[0].ticker, 'MSFT');
  assert.strictEqual(Portfolio.sortHoldings(holdings, quotes, { key: '', dir: 'asc' }).length, 3);
});

test('市值不到 2% 的切片合併成其他', function () {
  assert.strictEqual(Portfolio.PIE_OTHER_THRESHOLD, 0.02);
  var holdings = [
    Portfolio.createHolding('AAPL', 98, 1),
    Portfolio.createHolding('MSFT', 1, 1),
    Portfolio.createHolding('NVDA', 1, 1),
  ];
  var slices = Portfolio.pieSlices(holdings, function () { return 1; });
  assert.strictEqual(slices.length, 2);
  assert.strictEqual(slices[0].label, 'AAPL');
  assert.strictEqual(slices[1].label, '其他');
  assert.ok(Math.abs(slices[1].ratio - 0.02) < 1e-12);

  var even = Portfolio.pieSlices([
    Portfolio.createHolding('AAPL', 50, 1),
    Portfolio.createHolding('MSFT', 50, 1),
  ], function () { return 1; });
  assert.deepStrictEqual(even.map(function (item) { return item.label; }), ['AAPL', 'MSFT']);

  var none = Portfolio.pieSlices([Portfolio.createHolding('AAPL', 10, 100)], function () { return null; });
  assert.strictEqual(none.length, 0);
});

test('22 檔會切成 8、8、6，進度文字是更新中 8/22', function () {
  var symbols = [];
  for (var i = 0; i < 22; i += 1) symbols.push('S' + i);
  var chunks = Portfolio.chunkSymbols(symbols, 8);
  assert.deepStrictEqual(chunks.map(function (chunk) { return chunk.length; }), [8, 8, 6]);
  assert.strictEqual(Portfolio.refreshProgressText(8, 22), '更新中 8/22…');
  assert.strictEqual(Portfolio.refreshProgressText(0, 22), '更新中 0/22…');
});

test('歷史股價快取只在同一天有效', function () {
  var today = Portfolio.todayKey(new Date(2026, 10, 28));
  assert.strictEqual(today, '2026-11-28');
  assert.strictEqual(Portfolio.historyCacheHit({ day: '2026-11-28', points: [{ date: '2026-11-27' }] }, today), true);
  assert.strictEqual(Portfolio.historyCacheHit({ day: '2026-11-27', points: [{ date: '2026-11-27' }] }, today), false);
  assert.strictEqual(Portfolio.historyCacheHit({ day: '2026-11-28', points: [] }, today), false);
  assert.strictEqual(Portfolio.historyCacheHit(null, today), false);
});

console.log('');
console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
if (failed > 0) process.exit(1);
