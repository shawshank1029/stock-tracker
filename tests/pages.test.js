/*
 * 檢查兩個頁面的標記和樣式，不需要開瀏覽器。
 * 在專案根目錄執行：node tests/pages.test.js
 */
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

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

function read(name) {
  return fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
}

var usHtml = read('index.html');
var twHtml = read('tw/index.html');
var css = read('style.css');
var usApp = read('app.js');
var twApp = read('tw/app.js');
var chart = read('chart-view.js');

test('兩頁頁首都是大的美股／台股切換，而且標出目前這一頁', function () {
  [usHtml, twHtml].forEach(function (html) {
    assert.ok(html.indexOf('class="market-switch"') !== -1);
    assert.ok(html.indexOf('🇺🇸 美股') !== -1);
    assert.ok(html.indexOf('🇹🇼 台股') !== -1);
    assert.ok(html.indexOf('aria-current="page"') !== -1);
    assert.ok(html.indexOf('class="market-nav"') === -1);
  });
  assert.ok(css.indexOf('.market-switch a') !== -1);
  assert.ok(css.indexOf('font-size: 1.7rem') !== -1);
  assert.ok(css.indexOf('.market-switch a[aria-current="page"]') !== -1);
});

test('美股持股 CSV 的標題是按鈕，桌面樣式沒有把它的點擊關掉', function () {
  assert.ok(usHtml.indexOf('id="csv-toggle"') !== -1);
  assert.ok(usHtml.indexOf('type="button" class="csv-toggle"') !== -1);
  assert.ok(usApp.indexOf("byId('csv-toggle').addEventListener('click'") !== -1);
  assert.ok(css.indexOf('pointer-events: none') === -1);
  assert.ok(css.indexOf('z-index: 2') !== -1);
  var widget = css.slice(css.indexOf('.index-widget {'), css.indexOf('.index-widget {') + 220);
  assert.ok(widget.indexOf('overflow: hidden') !== -1);
});

test('台股持股 CSV 預設收合，記住的鍵和美股頁分開', function () {
  assert.ok(twHtml.indexOf('id="csv-toggle"') !== -1);
  assert.ok(twHtml.indexOf('type="button" class="csv-toggle"') !== -1);
  assert.ok(twHtml.indexOf('aria-expanded="false"') !== -1);
  assert.ok(twHtml.indexOf('aria-controls="csv-body"') !== -1);
  assert.ok(twHtml.indexOf('id="csv-body" class="csv-body" hidden') !== -1);
  assert.ok(twApp.indexOf("byId('csv-toggle').addEventListener('click'") !== -1);
  assert.ok(twApp.indexOf("var CSV_OPEN_KEY = 'stock-tracker.tw.csvOpen'") !== -1);
  assert.ok(twApp.indexOf('stock-tracker.csvOpen') === -1);
  assert.ok(usApp.indexOf("var CSV_OPEN_KEY = 'stock-tracker.csvOpen'") !== -1);
  assert.ok(usApp.indexOf('stock-tracker.tw.csvOpen') === -1);
});

test('台股頁有唯讀分享連結，美股頁沒有', function () {
  assert.ok(twHtml.indexOf('id="share-btn"') !== -1);
  assert.ok(twHtml.indexOf('產生分享連結') !== -1);
  assert.ok(twHtml.indexOf('id="share-banner"') !== -1);
  assert.ok(twHtml.indexOf('開啟我自己的台股頁') !== -1);
  assert.ok(twHtml.indexOf('id="share-own-link" href="./"') !== -1);
  assert.ok(twHtml.indexOf('id="share-url-box"') !== -1);
  assert.ok(twHtml.indexOf('src="holdings.js"') < twHtml.indexOf('src="share.js"'));
  assert.ok(twHtml.indexOf('src="share.js"') < twHtml.indexOf('src="app.js"'));
  assert.ok(twApp.indexOf('已複製分享連結') !== -1);
  assert.ok(twApp.indexOf('分享檢視・資料時間 ') !== -1);
  assert.ok(twApp.indexOf('TwShare.guardStorage') !== -1);
  assert.ok(css.indexOf('.share-banner') !== -1);
  assert.ok(css.indexOf('.toast') !== -1);
  assert.strictEqual(usHtml.indexOf('產生分享連結'), -1);
  assert.strictEqual(usHtml.indexOf('share.js'), -1);
  assert.strictEqual(usApp.indexOf('TwShare'), -1);
  assert.strictEqual(usApp.indexOf('share-btn'), -1);
});

test('台股頁的金額與範本說明使用 NT$，不使用 US$', function () {
  assert.ok(twApp.indexOf('US$') === -1);
  assert.ok(twHtml.indexOf('US$') === -1);
  assert.ok(twApp.indexOf('formatSignedMoney(quote.dayChange)') !== -1);
  assert.ok(twApp.indexOf('TwHoldings.formatTwd') !== -1);
  assert.ok(twHtml.indexOf('新台幣（NT$）') !== -1);
  assert.ok(twHtml.indexOf('NT$580') !== -1);
  assert.ok(chart.indexOf("currency: 'TWD'") === -1);
  assert.ok(chart.indexOf("'NT$'") !== -1);
});

console.log('');
console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
if (failed > 0) process.exit(1);
