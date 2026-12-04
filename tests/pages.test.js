/*
 * 檢查首頁標記、快取版號，以及金鑰不會跟著頁面寫進 Firestore。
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

var html = read('index.html');
var twHtml = read('tw/index.html');
var css = read('style.css');
var site = read('lib/site.js');
var versionJs = read('lib/version.js');
var tool = read('tools/new-password-hash.html');
var readme = read('README.md');
var version = versionJs.match(/ASSET_VERSION = '([^']+)'/)[1];
var sdk = versionJs.match(/FIREBASE_SDK_VERSION = '([^']+)'/)[1];

test('網站標題是 Next Warren Buffett，文案是繁體中文頁面', function () {
  assert.ok(html.indexOf('<html lang="zh-TW">') !== -1);
  assert.ok(html.indexOf('<title>Next Warren Buffett</title>') !== -1);
  assert.ok(html.indexOf('>Next Warren Buffett</a>') !== -1);
  assert.ok(html.indexOf('建立新頁面') !== -1);
  assert.ok(html.indexOf('>編輯</button>') !== -1);
  assert.strictEqual(html.split('id="page-name"').length - 1, 1);
  assert.ok(html.indexOf('id="opened-name"') !== -1);
  assert.ok(html.indexOf('class="dialog-scroll"') !== -1);
  assert.ok(html.indexOf('https://twelvedata.com/') !== -1);
  assert.ok(html.indexOf('https://aistudio.google.com/apikey') !== -1);
  assert.ok(html.indexOf('id="twelve-details"') !== -1);
  assert.ok(html.indexOf('id="gemini-details"') !== -1);
  assert.ok(html.indexOf('Gemini 金鑰（尚未設定）') !== -1);
  assert.ok(site.indexOf('keySectionOpen') !== -1);
  assert.ok(html.indexOf('上傳對帳單截圖') !== -1);
  assert.ok(html.indexOf('id="shot-dialog"') !== -1);
  assert.ok(html.indexOf('accept="image/*"') !== -1);
  assert.ok(html.indexOf('name="viewport"') !== -1);
  assert.ok(html.indexOf('class="nwb"') !== -1);
});

test('JS 和 CSS 都帶同一個 ?v=，Firebase 用模組 CDN 且沒有 Analytics', function () {
  assert.ok(html.indexOf('style.css?v=' + version) !== -1);
  assert.ok(html.indexOf('lib/site.js?v=' + version) !== -1);
  assert.ok(html.indexOf('type="module"') !== -1);
  assert.ok(twHtml.indexOf('style.css?v=' + version) !== -1);
  assert.ok(tool.indexOf('style.css?v=' + version) !== -1);
  assert.ok(tool.indexOf('lib/password.js?v=' + version) !== -1);
  assert.ok(site.indexOf('./firebase-config.js?v=' + version) !== -1);
  assert.ok(site.indexOf('./version.js?v=' + version) !== -1);
  assert.ok(site.indexOf('./password.js?v=' + version) !== -1);
  assert.ok(site.indexOf('./page-model.js?v=' + version) !== -1);
  assert.ok(site.indexOf('FIREBASE_SDK_VERSION') !== -1);
  assert.ok(site.indexOf("import(sdkBase + '/firebase-app.js')") !== -1);
  assert.ok(site.indexOf("import(sdkBase + '/firebase-auth.js')") !== -1);
  assert.ok(site.indexOf("import(sdkBase + '/firebase-firestore.js')") !== -1);
  assert.strictEqual(sdk, '11.10.0');
  assert.strictEqual(site.indexOf('firebase-analytics'), -1);
  assert.strictEqual(html.indexOf('firebase-analytics'), -1);
  assert.strictEqual(html.indexOf('gtag'), -1);
});

test('舊的整站密碼、雲端硬碟和台股頁不再是入口', function () {
  assert.strictEqual(html.indexOf('id="gate"'), -1);
  assert.strictEqual(html.indexOf('drive-sync'), -1);
  assert.strictEqual(html.indexOf('vault.js'), -1);
  assert.strictEqual(html.indexOf('src="app.js"'), -1);
  assert.strictEqual(html.indexOf('config.js'), -1);
  assert.strictEqual(html.indexOf('產生分享連結'), -1);
  assert.ok(twHtml.indexOf('url=../') !== -1);
  assert.ok(twHtml.indexOf('Next Warren Buffett') !== -1);
  assert.strictEqual(twHtml.indexOf('src="app.js"'), -1);
  assert.strictEqual(twHtml.indexOf('產生分享連結'), -1);
  assert.ok(readme.indexOf('不使用 Google 登入') !== -1);
});

test('建立頁面把雜湊寫進 private/auth，持股寫入不含金鑰', function () {
  var createFn = site.slice(site.indexOf('async function createPage'), site.indexOf('async function saveHoldings'));
  var saveFn = site.slice(site.indexOf('async function saveHoldings'), site.indexOf('function wire'));
  assert.ok(createFn.indexOf("docRef('pages', id, 'private', 'auth')") !== -1);
  assert.ok(createFn.indexOf('buildNewPage') !== -1);
  assert.ok(!/password\s*:/.test(createFn));
  assert.ok(saveFn.indexOf('holdingsWrite') !== -1);
  assert.ok(saveFn.indexOf('updateDoc') !== -1);
  assert.strictEqual(saveFn.indexOf('localStorage'), -1);
  assert.strictEqual(saveFn.indexOf('twelve'), -1);
  assert.strictEqual(saveFn.indexOf('gemini'), -1);
  assert.ok(site.indexOf('readGeminiKey(localStorage') !== -1);
  assert.ok(site.indexOf('writeGeminiKey(localStorage') !== -1);
  assert.strictEqual(site.indexOf('localStorage.setItem'), -1);
  assert.strictEqual(site.indexOf('sessionStorage'), -1);
  assert.strictEqual(site.indexOf('innerHTML'), -1);
  assert.ok(site.indexOf('readApiKey(localStorage') !== -1);
  assert.ok(site.indexOf('writeApiKey(localStorage') !== -1);
  assert.strictEqual(site.indexOf('stock-tracker.vault'), -1);
});

test('手機樣式把輸入字級固定在 16px，按鈕有夠大的點擊範圍', function () {
  assert.ok(css.indexOf('body.nwb input[type="text"]') !== -1);
  var block = css.slice(css.indexOf('body.nwb input[type="text"]'), css.indexOf('body.nwb input[type="text"]') + 220);
  assert.ok(block.indexOf('font-size: 16px') !== -1);
  assert.ok(css.indexOf('min-height: 48px') !== -1);
  assert.ok(css.indexOf('env(safe-area-inset-bottom)') !== -1);
});

test('README 的重設密碼腳本和程式用同一組迭代次數', function () {
  var passwordJs = read('lib/password.js');
  assert.ok(passwordJs.indexOf('export const PBKDF2_ITERATIONS = 100000;') !== -1);
  var start = readme.indexOf("python3 - <<'PY'");
  assert.ok(start !== -1);
  var block = readme.slice(start, start + 500);
  assert.ok(block.indexOf('binascii.unhexlify') !== -1);
  assert.ok(block.indexOf('pbkdf2_hmac') !== -1);
  assert.ok(block.indexOf('100000') !== -1);
  assert.ok(readme.indexOf('firestore.rules') !== -1);
  assert.ok(readme.indexOf('shawshank1029.github.io') !== -1);
  assert.ok(readme.indexOf('private/auth') !== -1);
  assert.ok(readme.indexOf('不要啟用 Firebase Hosting') !== -1 || readme.indexOf('不要改成 Firebase Hosting') !== -1);
});

console.log('');
console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
if (failed > 0) process.exit(1);
