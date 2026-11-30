/*
 * 用 Node 檢查加密：短密碼可以解開、錯密碼會失敗、
 * 存下來的內容沒有密碼也沒有明文，舊的明文可以收進同一份資料。
 * 在專案根目錄執行：node tests/vault.test.js
 */
'use strict';

var assert = require('assert');
var Vault = require('../vault.js');

var passed = 0;
var failed = 0;

function test(name, fn) {
  return Promise.resolve().then(fn).then(function () {
    passed += 1;
    console.log('通過  ' + name);
  }).catch(function (error) {
    failed += 1;
    console.error('失敗  ' + name);
    console.error(error);
  });
}

function codeOf(error) {
  return error && error.code;
}

test('瀏覽器加密功能在這個環境可用', function () {
  assert.strictEqual(Vault.supported(), true);
  assert.strictEqual(Vault.ITERATIONS >= 600000, true);
}).then(function () {
  return test('三個字的密碼也可以加密再解開', function () {
    var payload = {
      holdings: [{ id: 'h1', ticker: 'AAPL', shares: 2, avgCost: 150 }],
      settings: { apiKey: 'SENTINEL_API_9f3c2a7b', colorMode: 'tw', chartStyle: 'candle' },
      transactions: [{ id: 't1', ticker: 'AAPL', shares: 2 }],
    };
    return Vault.create('abc', payload).then(function (created) {
      var packed = JSON.stringify(created.envelope);
      assert.strictEqual(packed.indexOf('abc'), -1);
      assert.strictEqual(packed.indexOf('SENTINEL_API_9f3c2a7b'), -1);
      assert.strictEqual(packed.indexOf('AAPL'), -1);
      assert.strictEqual(created.envelope.password, undefined);
      assert.strictEqual(created.envelope.kdf, 'PBKDF2');
      assert.strictEqual(created.envelope.kdfHash, 'SHA-256');
      assert.strictEqual(created.envelope.iterations, Vault.ITERATIONS);
      assert.ok(created.envelope.salt);
      assert.ok(created.envelope.iv);
      assert.ok(created.envelope.ciphertext);
      assert.deepStrictEqual(created.payload, payload);
      return Vault.open('abc', packed).then(function (opened) {
        assert.deepStrictEqual(opened.payload, payload);
        assert.strictEqual(opened.iterations, Vault.ITERATIONS);
      });
    });
  });
}).then(function () {
  return test('密碼不對時失敗，而且不會交出資料', function () {
    return Vault.create('abc', { holdings: [], settings: { apiKey: 'secret-key' }, transactions: [] })
      .then(function (created) {
        return Vault.open('abd', created.envelope).then(function () {
          throw new Error('不該解開');
        }, function (error) {
          assert.strictEqual(codeOf(error), 'wrong-password');
        });
      });
  });
}).then(function () {
  return test('空密碼不能建立資料', function () {
    return Vault.create('', { holdings: [] }).then(function () {
      throw new Error('不該建立');
    }, function (error) {
      assert.strictEqual(codeOf(error), 'empty-password');
    });
  });
}).then(function () {
  return test('中文密碼可以原樣解開', function () {
    var payload = { holdings: [{ ticker: 'BRK.B', shares: 1, avgCost: 400 }], note: '備註' };
    return Vault.create('股票密碼', payload).then(function (created) {
      return Vault.open('股票密碼', created.envelope).then(function (opened) {
        assert.deepStrictEqual(opened.payload, payload);
      });
    });
  });
}).then(function () {
  return test('改過的密文解不開', function () {
    return Vault.create('abc', { holdings: [{ ticker: 'AAPL' }] }).then(function (created) {
      var tampered = JSON.parse(JSON.stringify(created.envelope));
      var chars = tampered.ciphertext.split('');
      chars[0] = chars[0] === 'A' ? 'B' : 'A';
      tampered.ciphertext = chars.join('');
      return Vault.open('abc', tampered).then(function () {
        throw new Error('不該解開');
      }, function (error) {
        assert.strictEqual(codeOf(error), 'wrong-password');
      });
    });
  });
}).then(function () {
  return test('再保存時鹽不變、IV 會換，舊密碼仍解得開', function () {
    return Vault.create('abc', { holdings: [{ ticker: 'AAPL', shares: 1 }] }).then(function (created) {
      var next = { holdings: [{ ticker: 'AAPL', shares: 3 }] };
      return Vault.seal(created.key, created.salt, created.iterations, next).then(function (envelope) {
        assert.strictEqual(envelope.salt, created.envelope.salt);
        assert.notStrictEqual(envelope.iv, created.envelope.iv);
        assert.notStrictEqual(envelope.ciphertext, created.envelope.ciphertext);
        return Vault.open('abc', envelope).then(function (opened) {
          assert.deepStrictEqual(opened.payload, next);
        });
      });
    });
  });
}).then(function () {
  return test('每次設定密碼都會用不同的鹽', function () {
    var payload = { holdings: [] };
    return Promise.all([Vault.create('abc', payload), Vault.create('abc', payload)]).then(function (pair) {
      assert.notStrictEqual(pair[0].envelope.salt, pair[1].envelope.salt);
      assert.notStrictEqual(pair[0].envelope.ciphertext, pair[1].envelope.ciphertext);
    });
  });
}).then(function () {
  return test('次數被改掉之後，原本的密碼也解不開', function () {
    return Vault.create('abc', { holdings: [] }).then(function (created) {
      var tweaked = JSON.parse(JSON.stringify(created.envelope));
      tweaked.iterations = created.envelope.iterations + 1;
      return Vault.open('abc', tweaked).then(function () {
        throw new Error('不該解開');
      }, function (error) {
        assert.strictEqual(codeOf(error), 'wrong-password');
      });
    });
  });
}).then(function () {
  return test('太短的密碼只提醒，不代表不能用', function () {
    assert.strictEqual(Vault.passwordWarning(''), '');
    assert.ok(Vault.passwordWarning('abc').length > 0);
    assert.ok(Vault.passwordWarning('1234567').indexOf('繼續用') !== -1);
    assert.strictEqual(Vault.passwordWarning('12345678'), '');
  });
}).then(function () {
  return test('舊的明文持股、設定和交易會原樣收進來', function () {
    var legacy = Vault.payloadFromLegacy({
      holdings: JSON.stringify([
        { id: 'h1', ticker: 'aapl', shares: 2, avgCost: 10, note: 'keep-me' },
      ]),
      settings: JSON.stringify({
        apiKey: 'SENTINEL_API_9f3c2a7b',
        colorMode: 'tw',
        chartStyle: 'line',
        extra: true,
      }),
      transactions: JSON.stringify([{ id: 't1', ticker: 'AAPL', side: 'buy', shares: 2 }]),
    });
    assert.strictEqual(legacy.ok, true);
    assert.strictEqual(legacy.payload.holdings[0].note, 'keep-me');
    assert.strictEqual(legacy.payload.settings.apiKey, 'SENTINEL_API_9f3c2a7b');
    assert.strictEqual(legacy.payload.settings.extra, true);
    assert.strictEqual(legacy.payload.transactions[0].side, 'buy');
    return Vault.create('abc', legacy.payload).then(function (created) {
      assert.strictEqual(JSON.stringify(created.envelope).indexOf('SENTINEL_API_9f3c2a7b'), -1);
      assert.strictEqual(JSON.stringify(created.envelope).indexOf('keep-me'), -1);
      return Vault.open('abc', created.envelope).then(function (opened) {
        assert.deepStrictEqual(opened.payload, legacy.payload);
      });
    });
  });
}).then(function () {
  return test('舊資料讀不起來時不要假裝是空的', function () {
    var broken = Vault.payloadFromLegacy({ holdings: '{', settings: null, transactions: null });
    assert.strictEqual(broken.ok, false);
    assert.ok(broken.error.indexOf('沒有改動') !== -1);
    var brokenSettings = Vault.payloadFromLegacy({
      holdings: null,
      settings: '[]',
      transactions: null,
    });
    assert.strictEqual(brokenSettings.ok, false);
  });
}).then(function () {
  return test('沒有舊資料時得到空的持股與設定', function () {
    var fresh = Vault.payloadFromLegacy({ holdings: null, settings: null, transactions: null });
    assert.strictEqual(fresh.ok, true);
    assert.deepStrictEqual(fresh.payload.holdings, []);
    assert.strictEqual(fresh.payload.settings.apiKey, '');
    assert.deepStrictEqual(fresh.payload.transactions, []);
  });
}).then(function () {
  return test('格式不對的信封會被拒絕', function () {
    assert.strictEqual(Vault.parseEnvelope(''), null);
    assert.strictEqual(Vault.parseEnvelope('{}'), null);
    assert.strictEqual(Vault.parseEnvelope('not-json'), null);
    return Vault.create('abc', { holdings: [] }).then(function (created) {
      var missing = JSON.parse(JSON.stringify(created.envelope));
      delete missing.ciphertext;
      assert.strictEqual(Vault.parseEnvelope(missing), null);
    });
  });
}).then(function () {
  return test('要清掉的舊鍵包含持股、設定和交易', function () {
    assert.deepStrictEqual(Vault.sensitiveStorageKeys(), [
      'stock-tracker.holdings',
      'stock-tracker.settings',
      'stock-tracker.transactions',
    ]);
  });
}).then(function () {
  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});
