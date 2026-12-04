/*
 * 檢查編輯密碼的 PBKDF2 與 Node、Python 算出同一串。
 * 在專案根目錄執行：node tests/password.test.js
 */
'use strict';

var assert = require('assert');
var crypto = require('crypto');
var execFileSync = require('child_process').execFileSync;

var passed = 0;
var failed = 0;

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(function () {
      passed += 1;
      console.log('通過  ' + name);
    })
    .catch(function (error) {
      failed += 1;
      console.error('失敗  ' + name);
      console.error(error);
    });
}

function main() {
  return import('../lib/password.js').then(function (password) {
    var saltHex = '00112233445566778899aabbccddeeff';
    var sample = 'correct horse';

    return test('迭代次數是 10 萬次 SHA-256，輸出 64 個小寫十六進位', function () {
      assert.strictEqual(password.PBKDF2_ITERATIONS, 100000);
      return password.hashPassword(sample, saltHex).then(function (hash) {
        assert.ok(/^[0-9a-f]{64}$/.test(hash));
        var salt = Buffer.from(saltHex, 'hex');
        var expected = crypto.pbkdf2Sync(sample, salt, 100000, 32, 'sha256').toString('hex');
        assert.strictEqual(hash, expected);
      });
    }).then(function () {
      return test('salt 的大小寫指同一組 bytes，和把十六進位當文字雜湊不同', function () {
        return Promise.all([
          password.hashPassword(sample, saltHex),
          password.hashPassword(sample, saltHex.toUpperCase()),
          password.hashPassword(sample, 'ffeeddccbbaa99887766554433221100'),
        ]).then(function (hashes) {
          assert.strictEqual(hashes[0], hashes[1]);
          assert.notStrictEqual(hashes[0], hashes[2]);
        });
      });
    }).then(function () {
      return test('和 Python hashlib.pbkdf2_hmac 相同，重設密碼腳本才不會對不上', function () {
        return password.hashPassword(sample, saltHex).then(function (hash) {
          var script = [
            'import hashlib, binascii, sys',
            'salt = binascii.unhexlify(sys.argv[1])',
            'print(hashlib.pbkdf2_hmac("sha256", sys.argv[2].encode("utf-8"), salt, int(sys.argv[3])).hex())',
          ].join('\n');
          var fromPython = execFileSync('python3', ['-c', script, saltHex, sample, String(password.PBKDF2_ITERATIONS)], {
            encoding: 'utf8',
          }).trim();
          assert.strictEqual(fromPython, hash);
        });
      });
    }).then(function () {
      return test('空密碼和壞掉的 salt 會被拒絕', function () {
        return password.hashPassword('', saltHex).then(function () {
          throw new Error('空密碼不該成功');
        }).catch(function (error) {
          assert.strictEqual(error.message, '請輸入密碼');
        }).then(function () {
          assert.throws(function () {
            password.saltBytes('abc');
          }, /32 個十六進位/);
        });
      });
    }).then(function () {
      return test('隨機 salt 是 16 bytes', function () {
        var salt = password.randomSalt();
        assert.ok(/^[0-9a-f]{32}$/.test(salt));
        assert.notStrictEqual(salt, password.randomSalt());
      });
    });
  });
}

main().then(function () {
  console.log('');
  console.log('通過 ' + passed + ' 項，失敗 ' + failed + ' 項');
  if (failed > 0) process.exit(1);
}).catch(function (error) {
  console.error(error);
  process.exit(1);
});
