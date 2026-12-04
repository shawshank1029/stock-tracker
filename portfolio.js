/*
 * portfolio.js
 * 這一檔只處理「數字和清單」，不碰畫面、也不上網。
 * 加碼後的均價、減碼能不能賣、CSV 怎麼讀、怎麼寫回文字，都在這裡。
 * 同一個檔案可以給網頁用（window.Portfolio），也可以給 node 測試用。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.Portfolio = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 金額先留到小數第四位，避免平均成本太早被四捨五入而越算越歪。
  // 畫面上仍只顯示兩位小數。
  function roundMoney(value) {
    return Math.round(value * 10000) / 10000;
  }

  // 有的券商可以買零股，股數最多留到小數第六位。
  function roundShares(value) {
    return Math.round(value * 1000000) / 1000000;
  }

  function makeId() {
    return 'h_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  // 代號前後空白拿掉，並轉成大寫。Aapl 和 AAPL 視為同一檔。
  function normalizeTicker(raw) {
    return String(raw == null ? '' : raw).trim().toUpperCase();
  }

  function tickerError(ticker) {
    if (!ticker) return '代號不能空白。';
    // 允許 BRK.B 這種帶點的代號，也允許部分帶減號的寫法。
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(ticker)) {
      return '代號格式不正確，請用美股代號，例如 AAPL 或 BRK.B。';
    }
    return null;
  }

  function createHolding(ticker, shares, avgCost) {
    var symbol = normalizeTicker(ticker);
    var symbolError = tickerError(symbol);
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

  // 新增一檔。若清單裡已經有同一代號，請改走加碼，避免同一檔被拆成兩列。
  function addHolding(holdings, ticker, shares, avgCost) {
    var created = createHolding(ticker, shares, avgCost);
    var duplicated = holdings.some(function (item) {
      return item.ticker === created.ticker;
    });
    if (duplicated) {
      throw new Error('已經有 ' + created.ticker + ' 了，請改用「加碼」。');
    }
    return holdings.concat(created);
  }

  // 加碼：新均價 = (原股數 × 原均價 + 新股數 × 新價格) / 新的總股數。
  // 例如原本 10 股、均價 100，再買 10 股、價格 130，新均價是 115。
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

  // 減碼：股數減少，每股成本維持不變。
  // 賣出股數不可超過持有股數。賣到 0 時不留下 0 股的列，交由畫面詢問後移除。
  function applySell(holding, sellShares) {
    var shares = Number(sellShares);
    if (!Number.isFinite(shares) || shares <= 0) {
      throw new Error('賣出股數必須大於 0。');
    }

    var sold = roundShares(shares);
    var held = roundShares(holding.shares);
    if (sold <= 0) throw new Error('賣出股數必須大於 0。');
    if (sold > held) {
      throw new Error('不能賣超過持有股數（目前 ' + held + ' 股）。');
    }

    var left = roundShares(held - sold);
    if (left <= 0) {
      return { holding: null, removed: true };
    }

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

  // 直接改股數和每股成本，不幫使用者重算。代號維持原樣。
  function applyEdit(holding, shares, avgCost) {
    var created = createHolding(holding.ticker, shares, avgCost);
    return {
      id: holding.id,
      ticker: holding.ticker,
      shares: created.shares,
      avgCost: created.avgCost,
    };
  }

  // 單一一檔的成本、市值和損益。price 還沒抓到時，市值和損益是 null。
  function positionStats(holding, price) {
    var cost = holding.shares * holding.avgCost;
    if (price == null || !Number.isFinite(price)) {
      return { cost: cost, market: null, pl: null, plPct: null };
    }
    var market = holding.shares * price;
    var pl = market - cost;
    // 成本是 0（例如獲贈）時，報酬率沒有意義，用 null 表示畫面顯示「—」。
    var plPct = cost === 0 ? null : pl / cost;
    return { cost: cost, market: market, pl: pl, plPct: plPct };
  }

  // 上方合計。只要還有任何一檔沒有股價，就不計算總市值和總損益，
  // 免得用「完整成本」去減「只有一部分的市值」而得到錯的損益。
  function summarize(holdings, priceOf) {
    var totalCost = 0;
    var totalMarket = 0;
    var missing = 0;

    holdings.forEach(function (holding) {
      var stats = positionStats(holding, priceOf(holding.ticker));
      totalCost += stats.cost;
      if (stats.market == null) missing += 1;
      else totalMarket += stats.market;
    });

    var complete = missing === 0;
    var market = complete ? totalMarket : null;
    var pl = complete ? totalMarket - totalCost : null;
    var plPct = null;
    if (complete) {
      plPct = totalCost === 0 ? (totalMarket === 0 ? 0 : null) : pl / totalCost;
    }

    return {
      totalCost: totalCost,
      totalMarket: market,
      pl: pl,
      plPct: plPct,
      missing: missing,
      complete: complete,
      count: holdings.length,
    };
  }

  // Excel 在繁體中文環境要看到正確中文，CSV 需要 UTF-8 BOM，換行用 CRLF。
  function csvTemplate() {
    return '\uFEFF代號,股數,成本\r\n# 正數股數是買進，負數是賣出。同一代號會自動加權合併。成本是每股價格，不含手續費和稅。\r\n';
  }

  // 頁面上的文字框用一般換行、不加 BOM，方便在手機上閱讀和貼上。
  // 欄位與範本相同：代號、股數、成本。成本是每股平均成本。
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
    var list = holdings || [];
    list.forEach(function (holding) {
      if (!holding) return;
      lines.push([
        csvEscape(holding.ticker),
        csvEscape(formatCsvNumber(holding.shares, 6)),
        csvEscape(formatCsvNumber(holding.avgCost, 4)),
      ].join(','));
    });
    return lines.join('\n') + '\n';
  }

  // 讀檔時先試 UTF-8。若標題不是中文，再試 Big5，
  // 因為 Windows Excel 有時會把 CSV 存成系統用的 Big5。
  function decodeCsvBuffer(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    var utf8 = new TextDecoder('utf-8').decode(bytes);
    if (utf8.indexOf('代號') !== -1 || utf8.indexOf('股數') !== -1 || utf8.indexOf('成本') !== -1) {
      return utf8;
    }
    try {
      var big5 = new TextDecoder('big5').decode(bytes);
      if (big5.indexOf('代號') !== -1 || big5.indexOf('股數') !== -1 || big5.indexOf('成本') !== -1) {
        return big5;
      }
    } catch (error) {
      // 這個環境沒有 Big5 解碼時，就沿用 UTF-8 的結果。
    }
    return utf8;
  }

  // 範本是逗號。若使用者的 Excel 存成 TAB 或分號，第一列沒有逗號時幫他轉過來。
  function normalizeDelimiters(text) {
    var source = String(text);
    var firstLine = source.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
    var commas = (firstLine.match(/,/g) || []).length;
    if (commas > 0) return source;

    var semicolons = (firstLine.match(/;/g) || []).length;
    var tabs = (firstLine.match(/\t/g) || []).length;
    if (semicolons === 0 && tabs === 0) return source;
    if (semicolons >= tabs) return source.replace(/;/g, ',');
    return source.replace(/\t/g, ',');
  }

  // 簡易 CSV 解析，支援引號與引號內的逗號，例如 "1,000"。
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
      var hasContent = row.some(function (cell) {
        return String(cell).trim() !== '';
      });
      if (hasContent) {
        records.push({
          line: recordLine,
          cells: row.map(function (cell) {
            return String(cell).trim();
          }),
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
    if (raw == null || String(raw).trim() === '') {
      return { value: null, error: label + '不能空白。' };
    }
    var n = Number(String(raw).replace(/,/g, '').trim());
    if (!Number.isFinite(n)) return { value: null, error: label + '必須是數字。' };
    if (n <= 0) return { value: null, error: label + '必須大於 0。' };
    return { value: n, error: null };
  }

  function parseNonNegativeNumber(raw, label) {
    if (raw == null || String(raw).trim() === '') {
      return { value: null, error: label + '不能空白。' };
    }
    var n = Number(String(raw).replace(/,/g, '').trim());
    if (!Number.isFinite(n)) return { value: null, error: label + '必須是數字。' };
    if (n < 0) return { value: null, error: label + '不能是負數。' };
    return { value: n, error: null };
  }

  function parseShareCount(raw) {
    if (raw == null || String(raw).trim() === '') {
      return { value: null, side: null, error: '股數不能空白。' };
    }
    var n = Number(String(raw).replace(/[,，]/g, '').trim());
    if (!Number.isFinite(n)) return { value: null, side: null, error: '股數必須是數字。' };
    if (n === 0) return { value: null, side: null, error: '股數必須大於 0。' };
    return { value: Math.abs(n), side: n < 0 ? 'sell' : 'buy', error: null };
  }

  function validateImportRow(record, costMode) {
    var cells = record.cells;
    var errors = [];
    if (cells.length !== 3) errors.push('請剛好三欄：代號、股數、成本。');

    var ticker = normalizeTicker(cells[0] || '');
    var symbolError = tickerError(ticker);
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
      if (cells.length === 3 && !symbolError && shares != null && cost != null) {
        avgCost = costMode === 'total' ? roundMoney(cost / shares) : roundMoney(cost);
      }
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

  function prepareImport(text, costMode) {
    if (costMode !== 'unit' && costMode !== 'total') {
      throw new Error('成本模式必須是單位成本或總成本。');
    }

    var records = parseCsvRecords(normalizeDelimiters(text == null ? '' : String(text)));
    if (records.length === 0) {
      return { error: '內容是空的。請填入持股，或用「下載空白範本」填好再匯入。', rows: [] };
    }

    var body = records;
    if (isHeaderRow(records[0].cells)) body = records.slice(1);
    body = body.filter(function (record) {
      return String(record.cells[0] || '').trim().charAt(0) !== '#';
    });
    if (body.length === 0) {
      return { error: '只有標題列，還沒有持股資料。', rows: [] };
    }

    return {
      error: null,
      rows: body.map(function (record) {
        return validateImportRow(record, costMode);
      }),
    };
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

  // 同一代號的買進先加權平均，再處理賣出。賣出不改均價，也不把手續費算進去。
  // 賣超過持有時整份不匯入。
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

  // 市值占比小於這個比例的切片，會合併成「其他」。約 2%。
  var PIE_OTHER_THRESHOLD = 0.02;

  // 1 億 = 100,000,000，1 萬 = 10,000。例如 186,000,000 → 1.86億，22,683,900 → 2,268萬。
  function formatVolume(value) {
    var n = Number(value);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n >= 100000000) {
      var yi = (n / 100000000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
      return yi + '億';
    }
    if (n >= 10000) {
      var wan = Math.round(n / 10000);
      return new Intl.NumberFormat('zh-TW').format(wan) + '萬';
    }
    return new Intl.NumberFormat('zh-TW').format(Math.round(n));
  }

  function quotePrice(quotes, ticker) {
    var quote = quotes && quotes[ticker];
    if (!quote || quote.error || !Number.isFinite(quote.price)) return null;
    return quote.price;
  }

  function sortValue(holding, quotes, key) {
    var quote = quotes && quotes[holding.ticker];
    var price = quotePrice(quotes, holding.ticker);
    var stats = positionStats(holding, price);
    if (key === 'ticker') return holding.ticker;
    if (key === 'shares') return holding.shares;
    if (key === 'avgCost') return holding.avgCost;
    if (key === 'price') return price;
    if (key === 'volume') {
      return quote && Number.isFinite(quote.volume) ? quote.volume : null;
    }
    if (key === 'market') return stats.market;
    if (key === 'cost') return stats.cost;
    if (key === 'pl') return stats.pl;
    if (key === 'plPct') return stats.plPct;
    return null;
  }

  // 沒有數字的列一律排在最後，不管升冪或降冪，避免「尚未更新」插到中間。
  function sortHoldings(holdings, quotes, sort) {
    var key = sort && sort.key;
    var allowed = {
      ticker: true, shares: true, avgCost: true, price: true, volume: true,
      market: true, cost: true, pl: true, plPct: true,
    };
    if (!allowed[key]) return holdings.slice();
    var dir = sort.dir === 'desc' ? -1 : 1;
    var copy = holdings.slice();
    copy.sort(function (a, b) {
      var av = sortValue(a, quotes, key);
      var bv = sortValue(b, quotes, key);
      var aMissing = av == null || av === '';
      var bMissing = bv == null || bv === '';
      if (aMissing && bMissing) return 0;
      if (aMissing) return 1;
      if (bMissing) return -1;
      if (typeof av === 'string' || typeof bv === 'string') {
        return String(av).localeCompare(String(bv), 'en') * dir;
      }
      if (av === bv) return 0;
      return av < bv ? -dir : dir;
    });
    return copy;
  }

  // 依市值切圓餅。太小的切片合併成「其他」。
  function pieSlices(holdings, priceOf) {
    var rows = [];
    var total = 0;
    holdings.forEach(function (holding) {
      var price = priceOf(holding.ticker);
      if (price == null || !Number.isFinite(price)) return;
      var value = holding.shares * price;
      if (!(value > 0)) return;
      total += value;
      rows.push({ label: holding.ticker, value: value });
    });
    if (!(total > 0)) return [];

    var main = [];
    var otherValue = 0;
    rows.forEach(function (row) {
      var ratio = row.value / total;
      if (ratio < PIE_OTHER_THRESHOLD) otherValue += row.value;
      else main.push({ label: row.label, value: row.value, ratio: ratio });
    });
    main.sort(function (a, b) { return b.value - a.value; });
    if (otherValue > 0) {
      main.push({ label: '其他', value: otherValue, ratio: otherValue / total });
    }
    return main;
  }

  // 免費方案每分鐘約 8 個代號，所以把清單切成一批一批。
  function chunkSymbols(symbols, size) {
    var sizeN = size > 0 ? Math.floor(size) : 8;
    var chunks = [];
    var list = symbols || [];
    for (var i = 0; i < list.length; i += sizeN) {
      chunks.push(list.slice(i, i + sizeN));
    }
    return chunks;
  }

  function refreshProgressText(done, total) {
    return '更新中 ' + done + '/' + total + '…';
  }

  function todayKey(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, '0');
    var d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  // 歷史股價同一天只查一次。day 是今天才算命中。
  function historyCacheHit(entry, today) {
    return !!(entry && entry.day === today && Array.isArray(entry.points) && entry.points.length > 0);
  }

  return {
    csvTemplate: csvTemplate,
    holdingsToCsv: holdingsToCsv,
    decodeCsvBuffer: decodeCsvBuffer,
    prepareImport: prepareImport,
    importHoldings: importHoldings,
    planImport: planImport,
    createHolding: createHolding,
    addHolding: addHolding,
    applyBuy: applyBuy,
    applySell: applySell,
    applyEdit: applyEdit,
    positionStats: positionStats,
    summarize: summarize,
    normalizeTicker: normalizeTicker,
    PIE_OTHER_THRESHOLD: PIE_OTHER_THRESHOLD,
    formatVolume: formatVolume,
    sortHoldings: sortHoldings,
    pieSlices: pieSlices,
    chunkSymbols: chunkSymbols,
    refreshProgressText: refreshProgressText,
    todayKey: todayKey,
    historyCacheHit: historyCacheHit,
  };
});
