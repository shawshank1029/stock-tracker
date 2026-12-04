/*
 * 檢查規則檔有沒有把唯讀、密碼文件和編輯解鎖寫進去。
 * 這不是模擬器，不會連上 Firebase。在專案根目錄執行：node tests/rules.test.js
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

var root = path.join(__dirname, '..');

function read(name) {
  return fs.readFileSync(path.join(root, name), 'utf8');
}

var rules = read('firestore.rules');
var firebaseJson = JSON.parse(read('firebase.json'));
var config = read('lib/firebase-config.js');

test('規則檔是第 2 版，而且沒有整庫公開讀寫', function () {
  assert.ok(rules.indexOf("rules_version = '2';") === 0);
  assert.ok(!/allow\s+read\s*,\s*write\s*:\s*if\s+true/.test(rules));
  assert.ok(!/allow\s+read\s*:\s*if\s+true/.test(rules));
  assert.ok(!/allow\s+write\s*:\s*if\s+true/.test(rules));
  assert.ok(rules.indexOf("sign_in_provider == 'anonymous'") !== -1);
});

test('頁面可讀，密碼文件不可讀，編輯解鎖不能被列出', function () {
  assert.ok(rules.indexOf('match /pages/{pageId}') !== -1);
  assert.ok(rules.indexOf('allow get, list: if isAnonymous();') !== -1);
  assert.ok(rules.indexOf('match /private/{docId}') !== -1);
  assert.ok(rules.indexOf('allow read: if false;') !== -1);
  assert.ok(rules.indexOf('allow update: if false;') !== -1);
  assert.ok(rules.indexOf('allow delete: if docId == \'auth\' && isCurrentEditor(pageId);') !== -1);
  assert.ok(rules.indexOf('match /editors/{editorId}') !== -1);
  assert.ok(rules.indexOf('allow list: if isCurrentEditor(pageId);') !== -1);
  assert.ok(rules.indexOf('match /series/{symbolId}') !== -1);
  assert.ok(rules.indexOf('/private/auth') !== -1);
});

test('解鎖要雜湊相等，改頁面還要這份雜湊仍然有效', function () {
  assert.ok(rules.indexOf('request.resource.data.hash == get(authPath(pageId)).data.hash') !== -1);
  assert.ok(rules.indexOf('get(editorPath(pageId)).data.hash == get(authPath(pageId)).data.hash') !== -1);
  assert.ok(rules.indexOf('function isCurrentEditor(pageId)') !== -1);
  assert.ok(rules.indexOf('allow update: if isCurrentEditor(pageId)') !== -1);
  assert.ok(rules.indexOf('allow delete: if isCurrentEditor(pageId)') !== -1);
  assert.ok(rules.indexOf('request.auth.uid == editorId') !== -1);
  assert.ok(rules.indexOf("data.market == 'us' || data.market == 'tw'") !== -1 || rules.indexOf("market == 'us' || market == 'tw'") !== -1);
});

test('firebase.json 只指向規則，沒有 Hosting 或 Functions', function () {
  assert.deepStrictEqual(firebaseJson, {
    firestore: { rules: 'firestore.rules' },
  });
});

test('網頁設定是這個專案，而且沒有 Analytics', function () {
  assert.ok(config.indexOf("projectId: 'next-warren-buffett'") !== -1);
  assert.ok(config.indexOf("apiKey: 'AIzaSyDW5NSMp3Ubv50xy4_2j0qS2_MrHdkTIxc'") !== -1);
  assert.ok(config.indexOf('next-warren-buffett.firebaseapp.com') !== -1);
  assert.ok(!/measurementId/.test(config));
  assert.ok(!/analytics/i.test(config));
});

console.log('');
console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
if (failed > 0) process.exit(1);
