/*
 * tw/prices.js
 * 向瀏覽器讀得到的公開來源要台股價格。沒有金鑰。
 *
 * 上市（含 0050、00878、00631L 這類 ETF）：
 *   臺灣證券交易所 www.twse.com.tw 的 exchangeReport。
 *   實測回應帶 Access-Control-Allow-Origin: *，GitHub Pages 上的網頁讀得到。
 *   STOCK_DAY_ALL 是當天全部上市證券的收盤；STOCK_DAY 是一檔、一個月的日線。
 *   加權指數用 /rwd/zh/TAIEX/MI_5MINS_HIST，同樣允許跨網域。
 *
 * 上櫃：
 *   櫃買中心的每日行情沒有 Access-Control-Allow-Origin，瀏覽器會擋下來。
 *   這裡改用 FinMind 免費的 TaiwanStockPrice（不帶 token，CORS 是 *）。
 *   未登入大約每小時 300 次。上市若證交所暫時連不上，也用同一條當備用。
 *
 * 臺指選擇權波動率指數沒有免金鑰又允許瀏覽器讀取的來源，這個檔案不查它。
 * 查詢會排隊：證交所每次至少隔 2 秒，FinMind 至少隔 0.4 秒。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TwPrices = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TWSE_GAP_MS = 2000;
  var FINMIND_GAP_MS = 400;
  var twseChain = Promise.resolve();
  var finmindChain = Promise.resolve();
  var twseLast = 0;
  var finmindLast = 0;

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function schedule(getChain, setChain, getLast, setLast, gap, job) {
    var run = getChain().then(async function () {
      var wait = gap - (Date.now() - getLast());
      if (wait > 0) await sleep(wait);
      try {
        return await job();
      } finally {
        setLast(Date.now());
      }
    });
    setChain(run.then(function () { return null; }, function () { return null; }));
    return run;
  }

  function scheduleTwse(job) {
    return schedule(
      function () { return twseChain; },
      function (next) { twseChain = next; },
      function () { return twseLast; },
      function (value) { twseLast = value; },
      TWSE_GAP_MS,
      job
    );
  }

  function scheduleFinmind(job) {
    return schedule(
      function () { return finmindChain; },
      function (next) { finmindChain = next; },
      function () { return finmindLast; },
      function (value) { finmindLast = value; },
      FINMIND_GAP_MS,
      job
    );
  }

  function taipeiToday(date) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date || new Date());
  }

  function taipeiHour(date) {
    var parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Taipei',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date || new Date());
    for (var i = 0; i < parts.length; i += 1) {
      if (parts[i].type === 'hour') return Number(parts[i].value);
    }
    return 0;
  }

  function parseNumber(raw) {
    if (raw == null) return null;
    var text = String(raw).trim().replace(/,/g, '');
    if (!text || text === '--' || text === '---' || text === 'null') return null;
    if (text.slice(0, 2) === 'X+' || text.slice(0, 2) === 'X-') text = text.slice(1);
    else if (text.charAt(0) === 'X') text = text.slice(1);
    if (text.charAt(0) === '+') text = text.slice(1);
    if (!text || text === '--') return null;
    var n = Number(text);
    return Number.isFinite(n) ? n : null;
  }

  function rocToIso(raw) {
    var text = String(raw == null ? '' : raw).trim();
    var parts = text.split('/');
    if (parts.length === 3) {
      var year = Number(parts[0]);
      if (!Number.isFinite(year)) return '';
      return String(year + 1911) + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0');
    }
    var digits = text.replace(/\D/g, '');
    if (digits.length < 5) return '';
    var yearN = Number(digits.slice(0, -4));
    if (!Number.isFinite(yearN)) return '';
    return String(yearN + 1911) + '-' + digits.slice(-4, -2) + '-' + digits.slice(-2);
  }

  function parseCsvRecords(text) {
    var src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    var records = [];
    var row = [];
    var field = '';
    var inQuotes = false;

    function endField() {
      row.push(field);
      field = '';
    }

    function endRow() {
      if (row.some(function (cell) { return String(cell).trim() !== ''; })) {
        records.push(row.map(function (cell) { return String(cell).trim(); }));
      }
      row = [];
    }

    for (var i = 0; i < src.length; i += 1) {
      var ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') {
            field += '"';
            i += 1;
          } else inQuotes = false;
        } else field += ch;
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

  function nameFromTitle(title) {
    var matched = String(title || '').match(/\d{4,6}[A-Z]?\s+(\S+)/);
    return matched ? matched[1] : '';
  }

  function marketLabel(market) {
    if (market === 'twse') return '上市';
    if (market === 'tpex') return '上櫃';
    if (market === 'emerging') return '興櫃';
    return '';
  }

  function changeRatio(price, change) {
    if (change == null || price == null) return null;
    var base = price - change;
    if (base === 0) return change === 0 ? 0 : null;
    return change / base;
  }

  function parseListedSnapshot(text) {
    var records = parseCsvRecords(text);
    if (!records.length) return { error: '證交所沒有回傳上市行情。', tradeDate: '', byCode: {} };
    var start = 0;
    if (String(records[0][0] || '').indexOf('日期') !== -1) start = 1;
    var byCode = {};
    var tradeDate = '';
    for (var i = start; i < records.length; i += 1) {
      var cells = records[i];
      if (cells.length < 9) continue;
      var code = String(cells[1] || '').trim().toUpperCase();
      var price = parseNumber(cells[8]);
      if (!code || !(price > 0)) continue;
      var date = rocToIso(cells[0]);
      if (date && date > tradeDate) tradeDate = date;
      byCode[code] = {
        code: code,
        name: String(cells[2] || '').trim(),
        date: date,
        open: parseNumber(cells[5]),
        high: parseNumber(cells[6]),
        low: parseNumber(cells[7]),
        price: price,
        change: parseNumber(cells[9]),
        volume: parseNumber(cells[3]),
        market: 'twse',
        source: 'twse',
      };
    }
    if (!Object.keys(byCode).length) return { error: '證交所的上市行情是空的。', tradeDate: '', byCode: {} };
    return { error: null, tradeDate: tradeDate, byCode: byCode };
  }

  function quoteFromDaily(row, meta) {
    var change = row.change;
    return {
      price: row.price,
      name: row.name || (meta && meta.name) || '',
      datetime: row.date || '',
      dayChange: change,
      dayChangeRatio: changeRatio(row.price, change),
      volume: row.volume,
      market: row.market || (meta && meta.market) || '',
      source: row.source || (meta && meta.source) || '',
      error: null,
    };
  }

  function parseStockMonth(payload) {
    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (!data || data.stat !== 'OK' || !Array.isArray(data.data)) {
      var stat = data && data.stat ? String(data.stat) : '';
      var message = stat.indexOf('沒有符合') !== -1 ? '證交所沒有這檔這個月的成交。' : (stat || '沒有這個月的日成交。');
      return { error: message, points: [], name: nameFromTitle(data && data.title) };
    }
    var points = data.data.map(function (row) {
      return {
        date: rocToIso(row[0]),
        volume: parseNumber(row[1]),
        open: parseNumber(row[3]),
        high: parseNumber(row[4]),
        low: parseNumber(row[5]),
        close: parseNumber(row[6]),
        change: parseNumber(row[7]),
      };
    }).filter(validBar);
    return { error: null, name: nameFromTitle(data.title), points: points };
  }

  function parseIndexMonth(payload) {
    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (!data || data.stat !== 'OK' || !Array.isArray(data.data)) {
      var stat = data && data.stat ? String(data.stat) : '沒有這個月的加權指數。';
      return { error: stat, points: [] };
    }
    var points = data.data.map(function (row) {
      return {
        date: rocToIso(row[0]),
        open: parseNumber(row[1]),
        high: parseNumber(row[2]),
        low: parseNumber(row[3]),
        close: parseNumber(row[4]),
        volume: null,
        change: null,
      };
    }).filter(validBar);
    return { error: null, points: points };
  }

  function validBar(point) {
    return !!(point && point.date && point.close > 0 &&
      Number.isFinite(point.open) && Number.isFinite(point.high) && Number.isFinite(point.low) &&
      point.high >= point.low &&
      point.open <= point.high && point.open >= point.low &&
      point.close <= point.high && point.close >= point.low);
  }

  function parseFinMindPrices(payload) {
    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (!data || Number(data.status) !== 200 || !Array.isArray(data.data)) {
      if (data && Number(data.status) === 402) {
        return { error: '免費的上櫃查詢次數用完了。請稍後再更新，已存的價格仍會顯示。', points: [], limited: true };
      }
      return { error: (data && data.msg) || '上櫃股價沒有回傳。', points: [] };
    }
    var points = data.data.map(function (row) {
      return {
        date: String(row.date || ''),
        open: Number(row.open),
        high: Number(row.max),
        low: Number(row.min),
        close: Number(row.close),
        volume: Number(row.Trading_Volume),
        change: Number(row.spread),
      };
    }).filter(function (point) {
      return /^\d{4}-\d{2}-\d{2}$/.test(point.date) && validBar(point);
    });
    points.sort(function (a, b) {
      if (a.date < b.date) return -1;
      if (a.date > b.date) return 1;
      return 0;
    });
    return { error: null, points: points };
  }

  function parseFinMindNames(payload) {
    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    var map = {};
    var rows = data && Array.isArray(data.data) ? data.data : [];
    rows.forEach(function (row) {
      var code = String(row.stock_id || '').trim().toUpperCase();
      if (!code) return;
      var date = String(row.date || '');
      var prev = map[code];
      if (prev && prev.date > date) return;
      map[code] = {
        name: String(row.stock_name || '').trim(),
        market: String(row.type || '').trim(),
        date: date,
      };
    });
    return map;
  }

  function quoteFromPoints(points, meta) {
    if (!points || !points.length) return null;
    var last = points[points.length - 1];
    var prev = points.length > 1 ? points[points.length - 2] : null;
    var change = Number.isFinite(last.change) ? last.change : (prev ? last.close - prev.close : null);
    return {
      price: last.close,
      name: (meta && meta.name) || '',
      datetime: last.date,
      dayChange: change,
      dayChangeRatio: changeRatio(last.close, change),
      volume: Number.isFinite(last.volume) ? last.volume : null,
      market: (meta && meta.market) || '',
      source: (meta && meta.source) || '',
      error: null,
    };
  }

  function shiftMonth(todayIso, delta) {
    var y = Number(todayIso.slice(0, 4));
    var m = Number(todayIso.slice(5, 7));
    var index = y * 12 + (m - 1) + delta;
    var ny = Math.floor(index / 12);
    var nm = index % 12;
    if (nm < 0) {
      nm += 12;
      ny -= 1;
    }
    return String(ny) + String(nm + 1).padStart(2, '0') + '01';
  }

  function monthsForRange(range, todayIso) {
    var count = range === '1m' ? 2 : range === '6m' ? 7 : 13;
    var keys = [];
    for (var i = count - 1; i >= 0; i -= 1) keys.push(shiftMonth(todayIso, -i));
    return keys;
  }

  function rangeStart(range, todayIso) {
    var y = Number(todayIso.slice(0, 4));
    var m = Number(todayIso.slice(5, 7));
    var d = Number(todayIso.slice(8, 10));
    var delta = range === '1m' ? 1 : range === '6m' ? 6 : 12;
    var index = y * 12 + (m - 1) - delta;
    var ny = Math.floor(index / 12);
    var nm = index % 12;
    if (nm < 0) {
      nm += 12;
      ny -= 1;
    }
    var dim = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
    var nd = Math.min(d, dim);
    return String(ny) + '-' + String(nm + 1).padStart(2, '0') + '-' + String(nd).padStart(2, '0');
  }

  function slicePoints(points, range, todayIso) {
    var start = rangeStart(range, todayIso);
    return (points || []).filter(function (point) {
      return point.date >= start && point.date <= todayIso;
    });
  }

  function mergePoints(lists) {
    var map = {};
    (lists || []).forEach(function (points) {
      (points || []).forEach(function (point) {
        if (point && point.date) map[point.date] = point;
      });
    });
    return Object.keys(map).sort().map(function (date) { return map[date]; });
  }

  function isCurrentMonth(yyyymmdd, todayIso) {
    return String(yyyymmdd).slice(0, 6) === String(todayIso).replace(/-/g, '').slice(0, 6);
  }

  async function fetchText(url) {
    if (typeof fetch !== 'function') throw new Error('這個環境不能上網查股價。');
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;
    try {
      var response = await fetch(url, {
        credentials: 'omit',
        signal: controller ? controller.signal : undefined,
      });
      var text = await response.text();
      if (!response.ok) {
        var error = new Error('HTTP ' + response.status);
        error.status = response.status;
        error.body = text;
        throw error;
      }
      return text;
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('等太久了，資料來源沒有回應。請稍後再試。');
      if (error && error.status) throw error;
      if (error && error.message && error.message.indexOf('HTTP ') === 0) throw error;
      throw new Error('連不上資料來源。請檢查網路後再試。');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function looksBusy(text) {
    return text.indexOf('過於頻繁') !== -1 || text.indexOf('<html') === 0;
  }

  async function fetchListedSnapshot() {
    return scheduleTwse(async function () {
      var url = 'https://www.twse.com.tw/exchangeReport/STOCK_DAY_ALL?response=json';
      var text = await fetchText(url);
      if (looksBusy(text)) {
        await sleep(8000);
        text = await fetchText(url);
      }
      return parseListedSnapshot(text);
    });
  }

  async function fetchStockMonth(code, yyyymmdd) {
    return scheduleTwse(async function () {
      var url = 'https://www.twse.com.tw/exchangeReport/STOCK_DAY?response=json&date=' +
        yyyymmdd + '&stockNo=' + encodeURIComponent(code);
      var text = await fetchText(url);
      if (looksBusy(text)) {
        await sleep(8000);
        text = await fetchText(url);
      }
      return parseStockMonth(text);
    });
  }

  async function fetchIndexMonth(yyyymmdd) {
    return scheduleTwse(async function () {
      var url = 'https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?response=json&date=' + yyyymmdd;
      var text = await fetchText(url);
      if (looksBusy(text)) {
        await sleep(8000);
        text = await fetchText(url);
      }
      return parseIndexMonth(text);
    });
  }

  function finmindLimitMessage(body) {
    var text = String(body || '');
    if (text.indexOf('upper limit') !== -1 || text.indexOf('402') !== -1) {
      return '免費的上櫃查詢次數用完了（大約每小時 300 次）。請稍後再更新，已存的價格仍會顯示。';
    }
    return '';
  }

  async function fetchFinMindPrices(code, startDate) {
    return scheduleFinmind(async function () {
      var url = 'https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&data_id=' +
        encodeURIComponent(code) + '&start_date=' + encodeURIComponent(startDate);
      try {
        var text = await fetchText(url);
        return parseFinMindPrices(text);
      } catch (error) {
        var limited = finmindLimitMessage(error.body) || (error.status === 402 ? finmindLimitMessage('402') : '');
        if (limited) return { error: limited, points: [], limited: true };
        return { error: error.message || '連不上上櫃股價。', points: [] };
      }
    });
  }

  async function fetchFinMindNames() {
    return scheduleFinmind(async function () {
      try {
        var text = await fetchText('https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockInfo');
        return { error: null, map: parseFinMindNames(text) };
      } catch (error) {
        var limited = finmindLimitMessage(error.body);
        return { error: limited || error.message || '連不上股票名稱。', map: {}, limited: !!limited };
      }
    });
  }

  function shiftYyyymmdd(yyyymmdd, days) {
    var text = String(yyyymmdd || '');
    var dt = new Date(Date.UTC(Number(text.slice(0, 4)), Number(text.slice(4, 6)) - 1, Number(text.slice(6, 8))));
    dt.setUTCDate(dt.getUTCDate() + days);
    var month = String(dt.getUTCMonth() + 1).padStart(2, '0');
    var day = String(dt.getUTCDate()).padStart(2, '0');
    return String(dt.getUTCFullYear()) + month + day;
  }

  // 圖表套件把數字時間當成 UTC 顯示。把台北時鐘寫進時間戳，橫軸才會是 09:00。
  function taipeiAxisTime(yyyymmdd, hhmmss) {
    var text = String(yyyymmdd || '');
    var clock = String(hhmmss || '00:00:00');
    var iso = text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6, 8) + 'T' + clock + 'Z';
    var ms = Date.parse(iso);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  function parseIntradayIndex(payload) {
    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (!data || data.stat !== 'OK' || !Array.isArray(data.data)) {
      return { error: (data && data.stat) || '沒有盤中加權指數。', date: data && data.date || '', points: [] };
    }
    var fields = data.fields || [];
    var timeIndex = fields.indexOf('時間');
    var valueIndex = fields.indexOf('發行量加權股價指數');
    if (timeIndex < 0 || valueIndex < 0) {
      return { error: '盤中指數的欄位對不上。', date: data.date || '', points: [] };
    }
    var points = [];
    data.data.forEach(function (row) {
      var clock = row && row[timeIndex];
      var value = parseNumber(row && row[valueIndex]);
      if (!clock || !Number.isFinite(value)) return;
      points.push({ time: String(clock), value: value });
    });
    return { error: null, date: String(data.date || ''), points: points };
  }

  // 每 5 秒一筆。留下 09:00 到 13:30 每一分鐘的最後一筆。
  function downsampleIntraday(points, yyyymmdd) {
    var byMinute = {};
    (points || []).forEach(function (point) {
      var clock = String(point.time || '');
      if (clock < '09:00:00' || clock > '13:30:00') return;
      if (!Number.isFinite(point.value)) return;
      byMinute[clock.slice(0, 5)] = point.value;
    });
    return Object.keys(byMinute).sort().map(function (minute) {
      return {
        time: taipeiAxisTime(yyyymmdd, minute + ':00'),
        date: minute,
        open: byMinute[minute],
        high: byMinute[minute],
        low: byMinute[minute],
        close: byMinute[minute],
        volume: 0,
      };
    }).filter(function (point) { return Number.isFinite(point.time); });
  }

  function intradayBounds(yyyymmdd) {
    return {
      from: taipeiAxisTime(yyyymmdd, '09:00:00'),
      to: taipeiAxisTime(yyyymmdd, '13:30:00'),
    };
  }

  function taipeiClock(date) {
    var parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Taipei',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date || new Date());
    var out = { weekday: '', hour: 0, minute: 0 };
    var year = '';
    var month = '';
    var day = '';
    parts.forEach(function (part) {
      if (part.type === 'weekday') out.weekday = part.value;
      if (part.type === 'hour') out.hour = Number(part.value);
      if (part.type === 'minute') out.minute = Number(part.value);
      if (part.type === 'year') year = part.value;
      if (part.type === 'month') month = part.value;
      if (part.type === 'day') day = part.value;
    });
    out.yyyymmdd = year + month + day;
    return out;
  }

  function inTaiexSession(date) {
    var clock = taipeiClock(date);
    if (clock.weekday === 'Sat' || clock.weekday === 'Sun') return false;
    var minutes = clock.hour * 60 + clock.minute;
    return minutes >= 9 * 60 && minutes <= 13 * 60 + 30;
  }

  function parseInstitutional(payload) {
    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (!data || data.stat !== 'OK' || !Array.isArray(data.data)) {
      return { error: (data && data.stat) || '沒有三大法人資料。', date: '', foreign: null, trust: null, dealer: null };
    }
    function total(match) {
      var sum = 0;
      var found = false;
      data.data.forEach(function (row) {
        var name = String(row && row[0] || '');
        if (!match(name)) return;
        var value = parseNumber(row[3]);
        if (!Number.isFinite(value)) return;
        sum += value;
        found = true;
      });
      return found ? sum : null;
    }
    return {
      error: null,
      date: String(data.date || ''),
      foreign: total(function (name) { return name.indexOf('外資') === 0; }),
      trust: total(function (name) { return name === '投信'; }),
      dealer: total(function (name) { return name.indexOf('自營商') === 0; }),
    };
  }

  function parseMarginChange(payload) {
    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    var tables = data && Array.isArray(data.tables) ? data.tables : [];
    var table = null;
    tables.forEach(function (item) {
      if (table) return;
      if (item && Array.isArray(item.fields) && item.fields.indexOf('今日餘額') !== -1) table = item;
    });
    if (!data || data.stat !== 'OK' || !table) {
      return { error: '沒有融資餘額資料。', date: data && data.date || '', change: null, balance: null };
    }
    var row = null;
    (table.data || []).forEach(function (item) {
      if (row) return;
      var name = String(item && item[0] || '');
      if (name.indexOf('融資') === 0 && name.indexOf('金額') === -1) row = item;
    });
    if (!row) return { error: '找不到融資餘額。', date: String(data.date || ''), change: null, balance: null };
    var previous = parseNumber(row[4]);
    var current = parseNumber(row[5]);
    if (!Number.isFinite(previous) || !Number.isFinite(current)) {
      return { error: '融資餘額無法讀取。', date: String(data.date || ''), change: null, balance: null };
    }
    return { error: null, date: String(data.date || ''), change: current - previous, balance: current };
  }

  async function fetchInstitutional() {
    return scheduleTwse(async function () {
      var text = await fetchText('https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json');
      return parseInstitutional(text);
    });
  }

  async function fetchMarginChange() {
    return scheduleTwse(async function () {
      var text = await fetchText('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?selectType=MS&response=json');
      return parseMarginChange(text);
    });
  }

  async function fetchIntradayIndex(yyyymmdd) {
    return scheduleTwse(async function () {
      var text = await fetchText('https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_INDEX?date=' + yyyymmdd + '&response=json');
      var parsed = parseIntradayIndex(text);
      var date = parsed.date || yyyymmdd;
      return {
        error: parsed.error,
        date: date,
        points: downsampleIntraday(parsed.points, date),
        bounds: intradayBounds(date),
      };
    });
  }

  async function fetchLatestIntraday(startYyyymmdd) {
    var date = String(startYyyymmdd || '');
    var lastError = '最近沒有盤中加權指數。';
    for (var i = 0; i < 14; i += 1) {
      var parsed = await fetchIntradayIndex(date);
      if (parsed.points && parsed.points.length) return parsed;
      if (parsed.error) lastError = parsed.error;
      date = shiftYyyymmdd(date, -1);
    }
    return { error: lastError, date: date, points: [], bounds: null };
  }

  var TW_NAME_CACHE_KEY = 'nwb.tw.names';
  var TW_NAME_CACHE_MS = 7 * 24 * 60 * 60 * 1000;

  function namesOnly(infoMap) {
    var out = {};
    Object.keys(infoMap || {}).forEach(function (code) {
      var name = infoMap[code] && infoMap[code].name;
      if (typeof name === 'string' && name.trim()) out[code] = name.trim();
    });
    return out;
  }

  function packNameCache(map, now) {
    return JSON.stringify({ savedAt: now, map: map });
  }

  function unpackNameCache(text, now) {
    if (!text) return null;
    try {
      var data = JSON.parse(text);
      if (!data || typeof data.savedAt !== 'number' || !data.map || typeof data.map !== 'object') return null;
      if (now - data.savedAt > TW_NAME_CACHE_MS || now < data.savedAt) return null;
      return data.map;
    } catch (error) {
      return null;
    }
  }

  return {
    TWSE_GAP_MS: TWSE_GAP_MS,
    taipeiToday: taipeiToday,
    taipeiHour: taipeiHour,
    parseNumber: parseNumber,
    rocToIso: rocToIso,
    marketLabel: marketLabel,
    parseListedSnapshot: parseListedSnapshot,
    quoteFromDaily: quoteFromDaily,
    parseStockMonth: parseStockMonth,
    parseIndexMonth: parseIndexMonth,
    parseFinMindPrices: parseFinMindPrices,
    parseFinMindNames: parseFinMindNames,
    quoteFromPoints: quoteFromPoints,
    monthsForRange: monthsForRange,
    rangeStart: rangeStart,
    slicePoints: slicePoints,
    mergePoints: mergePoints,
    isCurrentMonth: isCurrentMonth,
    fetchListedSnapshot: fetchListedSnapshot,
    fetchStockMonth: fetchStockMonth,
    fetchIndexMonth: fetchIndexMonth,
    fetchFinMindPrices: fetchFinMindPrices,
    fetchFinMindNames: fetchFinMindNames,
    shiftYyyymmdd: shiftYyyymmdd,
    taipeiAxisTime: taipeiAxisTime,
    parseIntradayIndex: parseIntradayIndex,
    downsampleIntraday: downsampleIntraday,
    intradayBounds: intradayBounds,
    taipeiClock: taipeiClock,
    inTaiexSession: inTaiexSession,
    parseInstitutional: parseInstitutional,
    parseMarginChange: parseMarginChange,
    fetchInstitutional: fetchInstitutional,
    fetchMarginChange: fetchMarginChange,
    fetchIntradayIndex: fetchIntradayIndex,
    fetchLatestIntraday: fetchLatestIntraday,
    TW_NAME_CACHE_KEY: TW_NAME_CACHE_KEY,
    TW_NAME_CACHE_MS: TW_NAME_CACHE_MS,
    namesOnly: namesOnly,
    packNameCache: packNameCache,
    unpackNameCache: unpackNameCache,
  };
});
