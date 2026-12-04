/*
 * tw/holdings.js
 * 台股清單的數字與 CSV。不碰畫面，也不上網。
 * 算法和美股的 portfolio.js 相同（加碼重算均價、減碼不改均價），
 * 但代號是台股：2330、0050、00878、00631L 這種，也包含上櫃。
 * 成本一律是「每股」平均成本，單位是新台幣。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TwHoldings = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // zh-TW 的 Intl 會把 TWD 顯示成「$」，和美元分不開，所以金額一律自己加上 NT$。
  function formatTwd(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) return '—';
    var amount = new Intl.NumberFormat('zh-TW', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(n));
    return (n < 0 ? '-' : '') + 'NT$' + amount;
  }

  function roundMoney(value) {
    return Math.round(value * 10000) / 10000;
  }

  function roundShares(value) {
    return Math.round(value * 1000000) / 1000000;
  }

  function makeId() {
    return 'h_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function normalizeCode(raw) {
    var text = String(raw == null ? '' : raw).trim();
    text = text.replace(/[\uFF10-\uFF19]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFF10 + 0x30);
    });
    text = text.replace(/[\uFF21-\uFF3A]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFF21 + 0x41);
    });
    text = text.replace(/[\uFF41-\uFF5A]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFF41 + 0x61);
    });
    return text.toUpperCase();
  }

  function codeError(code) {
    if (!code) return '代號不能空白。';
    if (!/^\d{4,6}[A-Z]?$/.test(code)) {
      return '代號格式不正確。請用台股代號，例如 2330、0050、00878，上櫃也可以；ETF 若有英文字只留一個，例如 00631L。';
    }
    return null;
  }

  function createHolding(ticker, shares, avgCost) {
    var symbol = normalizeCode(ticker);
    var symbolError = codeError(symbol);
    if (symbolError) throw new Error(symbolError);

    var shareCount = Number(shares);
    var cost = Number(avgCost);
    if (!Number.isFinite(shareCount) || roundShares(shareCount) <= 0) {
      throw new Error('股數必須大於 0。');
    }
    if (!Number.isFinite(cost) || cost < 0) {
      throw new Error('成本不能是負數。');
    }

    return {
      id: makeId(),
      ticker: symbol,
      shares: roundShares(shareCount),
      avgCost: roundMoney(cost),
    };
  }

  function addHolding(holdings, ticker, shares, avgCost) {
    var created = createHolding(ticker, shares, avgCost);
    var duplicated = holdings.some(function (item) {
      return item.ticker === created.ticker;
    });
    if (duplicated) throw new Error('已經有 ' + created.ticker + ' 了，請改用「加碼」。');
    return holdings.concat(created);
  }

  function applyBuy(holding, buyShares, buyPrice) {
    var shares = Number(buyShares);
    var price = Number(buyPrice);
    if (!Number.isFinite(shares) || roundShares(shares) <= 0) {
      throw new Error('買進股數必須大於 0。');
    }
    if (!Number.isFinite(price) || price < 0) {
      throw new Error('買進價格不能是負數。');
    }
    var added = roundShares(shares);
    var newShares = roundShares(holding.shares + added);
    var newAvg = roundMoney(
      (holding.shares * holding.avgCost + added * price) / (holding.shares + added)
    );
    return {
      id: holding.id,
      ticker: holding.ticker,
      shares: newShares,
      avgCost: newAvg,
    };
  }

  function applySell(holding, sellShares) {
    var shares = Number(sellShares);
    if (!Number.isFinite(shares) || shares <= 0) {
      throw new Error('賣出股數必須大於 0。');
    }
    var sold = roundShares(shares);
    var held = roundShares(holding.shares);
    if (sold <= 0) throw new Error('賣出股數必須大於 0。');
    if (sold > held) throw new Error('不能賣超過持有股數（目前 ' + held + ' 股）。');
    var left = roundShares(held - sold);
    if (left <= 0) return { holding: null, removed: true };
    return {
      removed: false,
      holding: {
        id: holding.id,
        ticker: holding.ticker,
        shares: left,
        avgCost: holding.avgCost,
      },
    };
  }

  function applyEdit(holding, shares, avgCost) {
    var created = createHolding(holding.ticker, shares, avgCost);
    return {
      id: holding.id,
      ticker: holding.ticker,
      shares: created.shares,
      avgCost: created.avgCost,
    };
  }

  function csvTemplate() {
    return '\uFEFF代號,股數,成本\r\n# 正數股數是買進，負數是賣出。同一代號會自動加權合併。成本是每股價格，不含手續費和稅。\r\n';
  }

  function formatCsvNumber(value, digits) {
    var n = Number(value);
    if (!Number.isFinite(n)) return '';
    var text = n.toFixed(digits);
    if (text.indexOf('.') >= 0) text = text.replace(/0+$/, '').replace(/\.$/, '');
    if (text === '-0') return '0';
    return text;
  }

  function csvEscape(value) {
    var text = value == null ? '' : String(value);
    if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function holdingsToCsv(holdings) {
    var lines = ['代號,股數,成本'];
    (holdings || []).forEach(function (holding) {
      if (!holding) return;
      lines.push([
        csvEscape(holding.ticker),
        csvEscape(formatCsvNumber(holding.shares, 6)),
        csvEscape(formatCsvNumber(holding.avgCost, 4)),
      ].join(','));
    });
    return lines.join('\n') + '\n';
  }

  function normalizeDelimiters(text) {
    var source = String(text);
    var firstLine = source.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
    if ((firstLine.match(/,/g) || []).length > 0) return source;
    var semicolons = (firstLine.match(/;/g) || []).length;
    var tabs = (firstLine.match(/\t/g) || []).length;
    if (semicolons === 0 && tabs === 0) return source;
    if (semicolons >= tabs) return source.replace(/;/g, ',');
    return source.replace(/\t/g, ',');
  }

  function parseCsvRecords(text) {
    var src = String(text).replace(/^\uFEFF/, '');
    var records = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var line = 1;
    var recordLine = 1;

    function endField() {
      row.push(field);
      field = '';
    }

    function endRow() {
      var hasContent = row.some(function (cell) { return String(cell).trim() !== ''; });
      if (hasContent) {
        records.push({
          line: recordLine,
          cells: row.map(function (cell) { return String(cell).trim(); }),
        });
      }
      row = [];
      recordLine = line;
    }

    for (var i = 0; i < src.length; i += 1) {
      var ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          if (ch === '\n') line += 1;
          field += ch;
        }
        continue;
      }
      if (ch === '"') {
        inQuotes = true;
        continue;
      }
      if (ch === ',') {
        endField();
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i += 1;
        endField();
        line += 1;
        endRow();
        continue;
      }
      field += ch;
    }
    if (field.length > 0 || row.length > 0) {
      endField();
      endRow();
    }
    return records;
  }

  function isHeaderRow(cells) {
    var first = String(cells[0] || '').replace(/\s+/g, '');
    var lower = first.toLowerCase();
    return first === '代號' || lower === 'symbol' || lower === 'ticker';
  }

  function parsePositiveNumber(raw, label) {
    if (raw == null || String(raw).trim() === '') return { value: null, error: label + '不能空白。' };
    var n = Number(String(raw).replace(/,/g, '').trim());
    if (!Number.isFinite(n)) return { value: null, error: label + '必須是數字。' };
    if (n <= 0) return { value: null, error: label + '必須大於 0。' };
    return { value: n, error: null };
  }

  function parseNonNegativeNumber(raw, label) {
    if (raw == null || String(raw).trim() === '') return { value: null, error: label + '不能空白。' };
    var n = Number(String(raw).replace(/,/g, '').trim());
    if (!Number.isFinite(n)) return { value: null, error: label + '必須是數字。' };
    if (n < 0) return { value: null, error: label + '不能是負數。' };
    return { value: n, error: null };
  }

  function parseShareCount(raw) {
    if (raw == null || String(raw).trim() === '') return { value: null, side: null, error: '股數不能空白。' };
    var n = Number(String(raw).replace(/[,，]/g, '').trim());
    if (!Number.isFinite(n)) return { value: null, side: null, error: '股數必須是數字。' };
    if (n === 0) return { value: null, side: null, error: '股數必須大於 0。' };
    return { value: Math.abs(n), side: n < 0 ? 'sell' : 'buy', error: null };
  }

  function validateImportRow(record) {
    var cells = record.cells;
    var errors = [];
    if (cells.length !== 3) errors.push('請剛好三欄：代號、股數、成本。');
    var ticker = normalizeCode(cells[0] || '');
    var symbolError = codeError(ticker);
    if (symbolError) errors.push(symbolError);
    var sharesParsed = parseShareCount(cells[1]);
    if (sharesParsed.error) errors.push(sharesParsed.error);

    var shares = null;
    var side = sharesParsed.side;
    var cost = null;
    var avgCost = null;
    if (!sharesParsed.error) {
      shares = roundShares(sharesParsed.value);
      if (shares <= 0) {
        errors.push('股數必須大於 0。');
        shares = null;
        side = null;
      }
    }
    if (side === 'sell') {
      if (String(cells[2] || '').trim() !== '') {
        var sellCost = parseNonNegativeNumber(cells[2], '成本');
        if (sellCost.error) errors.push(sellCost.error);
      }
    } else {
      var costParsed = parseNonNegativeNumber(cells[2], '成本');
      if (costParsed.error) errors.push(costParsed.error);
      if (!costParsed.error) cost = costParsed.value;
      if (cells.length === 3 && !symbolError && shares != null && cost != null) avgCost = roundMoney(cost);
    }
    return {
      line: record.line,
      ticker: ticker,
      shares: shares,
      cost: cost,
      avgCost: avgCost,
      side: side || 'buy',
      errors: errors,
    };
  }

  function prepareImport(text) {
    var records = parseCsvRecords(normalizeDelimiters(text == null ? '' : String(text)));
    if (records.length === 0) {
      return { error: '內容是空的。請先貼上持股，或用「下載空白範本」填寫。', rows: [] };
    }
    var body = records;
    if (isHeaderRow(records[0].cells)) body = records.slice(1);
    body = body.filter(function (record) {
      return String(record.cells[0] || '').trim().charAt(0) !== '#';
    });
    if (body.length === 0) return { error: '只有標題列，還沒有持股資料。', rows: [] };
    return { error: null, rows: body.map(validateImportRow) };
  }

  function groupImportRows(rows) {
    var order = [];
    var map = {};
    (rows || []).forEach(function (row) {
      if (!row || !Array.isArray(row.errors) || row.errors.length > 0 || row.shares == null) return;
      if (row.side !== 'sell' && row.avgCost == null) return;
      if (!map[row.ticker]) {
        map[row.ticker] = { ticker: row.ticker, buyShares: 0, buyCost: 0, sell: 0 };
        order.push(map[row.ticker]);
      }
      var bucket = map[row.ticker];
      var shares = roundShares(Math.abs(row.shares));
      if (row.side === 'sell') bucket.sell = roundShares(bucket.sell + shares);
      else {
        bucket.buyShares = roundShares(bucket.buyShares + shares);
        bucket.buyCost += shares * Number(row.avgCost);
      }
    });
    return order;
  }

  function findHolding(list, ticker) {
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].ticker === ticker) return i;
    }
    return -1;
  }

  function mergeIncoming(existing, rows, mode) {
    if (mode !== 'merge' && mode !== 'replace') throw new Error('請選擇合併或取代。');
    var groups = groupImportRows(rows);
    if (mode === 'replace') {
      var replaced = [];
      var replaceNotes = [];
      groups.forEach(function (group) {
        if (group.sell > 0) {
          throw new Error(group.ticker + ' 在取代模式不能用負股數。負數代表賣出，請改用合併。這次沒有匯入。');
        }
        if (group.buyShares <= 0) return;
        var avg = roundMoney(group.buyCost / group.buyShares);
        var created = createHolding(group.ticker, group.buyShares, avg);
        replaced.push(created);
        replaceNotes.push({ ticker: group.ticker, shares: created.shares, avgCost: created.avgCost });
      });
      return { holdings: replaced, notes: replaceNotes };
    }
    var result = (existing || []).map(function (item) {
      return { id: item.id, ticker: item.ticker, shares: item.shares, avgCost: item.avgCost };
    });
    var notes = [];
    groups.forEach(function (group) {
      var index = findHolding(result, group.ticker);
      var holding = index === -1 ? null : result[index];
      if (group.buyShares > 0) {
        var avgBuy = roundMoney(group.buyCost / group.buyShares);
        if (!holding) {
          holding = createHolding(group.ticker, group.buyShares, avgBuy);
          result.push(holding);
          index = result.length - 1;
        } else {
          holding = applyBuy(holding, group.buyShares, avgBuy);
          result[index] = holding;
        }
      }
      if (group.sell > 0) {
        if (!holding) throw new Error(group.ticker + ' 沒有持股可以賣出。這次沒有匯入。');
        var held = roundShares(holding.shares);
        var sold = roundShares(group.sell);
        if (sold > held) {
          throw new Error(group.ticker + ' 要賣 ' + formatCsvNumber(sold, 6) + ' 股，但只有 ' + formatCsvNumber(held, 6) + ' 股。這次沒有匯入。');
        }
        var keptCost = holding.avgCost;
        var outcome = applySell(holding, sold);
        if (outcome.removed) {
          result.splice(index, 1);
          notes.push({ ticker: group.ticker, shares: 0, avgCost: keptCost });
          return;
        }
        holding = outcome.holding;
        result[index] = holding;
      }
      notes.push({ ticker: group.ticker, shares: holding.shares, avgCost: holding.avgCost });
    });
    return { holdings: result, notes: notes };
  }

  function importHoldings(existing, rows, mode) {
    return mergeIncoming(existing, rows, mode).holdings;
  }

  function planImport(existing, rows, mode) {
    try {
      var planned = mergeIncoming(existing, rows, mode);
      return {
        error: null,
        holdings: planned.holdings,
        summary: planned.notes.map(function (note) {
          return note.ticker + ' 將合併為 ' + formatCsvNumber(note.shares, 6) + ' 股、平均成本 ' + formatCsvNumber(note.avgCost, 4);
        }),
      };
    } catch (error) {
      return { error: error.message || '沒有匯入。', holdings: null, summary: [] };
    }
  }

  return {
    normalizeCode: normalizeCode,
    codeError: codeError,
    createHolding: createHolding,
    addHolding: addHolding,
    applyBuy: applyBuy,
    applySell: applySell,
    applyEdit: applyEdit,
    formatTwd: formatTwd,
    csvTemplate: csvTemplate,
    holdingsToCsv: holdingsToCsv,
    prepareImport: prepareImport,
    importHoldings: importHoldings,
    planImport: planImport,
  };
});
