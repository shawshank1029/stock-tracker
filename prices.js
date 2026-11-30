/*
 * prices.js
 * 負責向 Twelve Data 查「最新報價」和「每日歷史收盤價」。
 *
 * 為什麼選 Twelve Data：
 * 這個網站沒有後端，瀏覽器必須直接跟股價公司要資料，對方要允許跨網域（CORS）。
 * Twelve Data 的免費方案同時有最新報價和每日歷史價格，而且瀏覽器可以直接呼叫。
 * Finnhub 免費方案不能拿歷史 K 線；Alpha Vantage 每天大約只能查 25 次，持股一多就用完。
 *
 * 金鑰由使用者自己申請，放在加密後的設定裡，不會寫進這個檔案。
 * 查詢時金鑰會出現在送給 api.twelvedata.com 的網址裡，這是他們 API 的用法。
 * 不要把金鑰貼到 GitHub 或聊天室。
 */
(function () {
  'use strict';

  // 免費方案大約每分鐘 8 個代號（一個代號算 1 次）。
  // 報價和走勢共用同一個計數，避免更新 8 檔後立刻開圖又被拒絕。
  var CHUNK_SIZE = 8;
  var creditTimes = [];

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  // 把 API 的英文錯誤改成使用者看得懂的句子。不要把網址或金鑰塞進訊息裡。
  function friendlyApiMessage(data) {
    var code = Number(data && data.code);
    var message = String((data && data.message) || '');

    if (code === 401 && /initial familiarity/i.test(message)) {
      return 'demo 金鑰只能用來試 AAPL。其他股票請到 Twelve Data 申請自己的免費金鑰，再貼到「設定」。';
    }
    if (code === 401) {
      return 'API 金鑰不正確。請打開「設定」，貼上 Twelve Data 給你的免費金鑰。';
    }
    if (code === 429 || /credit|per minute|rate limit|too many/i.test(message)) {
      return '查詢太頻繁了。免費方案大約每分鐘 8 檔、每天 800 次，請稍等再按「更新股價」。';
    }
    if (code === 400 || code === 404 || /symbol/i.test(message)) {
      return '找不到這個代號。請確認是美股代號，例如 AAPL 或 BRK.B。';
    }
    return '暫時查不到股價，請稍後再試。';
  }

  function errorForAll(tickers, message) {
    var out = {};
    tickers.forEach(function (ticker) {
      out[ticker] = { error: message };
    });
    return out;
  }

  // Twelve Data 的 percent_change 是「已經乘上 100 的百分數」。
  // 0.83 代表漲 0.83%，這裡除以 100，改成和損益率一樣的比例。
  function quoteFrom(data) {
    var price = Number(data.close);
    if (!Number.isFinite(price)) {
      return { error: '這筆報價沒有可用的價格。' };
    }
    var percent = Number(data.percent_change);
    var volume = Number(data.volume);
    return {
      price: price,
      name: typeof data.name === 'string' ? data.name : '',
      datetime: typeof data.datetime === 'string' ? data.datetime : '',
      isMarketOpen: typeof data.is_market_open === 'boolean' ? data.is_market_open : null,
      dayChangeRatio: Number.isFinite(percent) ? percent / 100 : null,
      volume: Number.isFinite(volume) ? volume : null,
      error: null,
    };
  }

  function mapQuoteResponse(data, tickers) {
    if (!data || typeof data !== 'object') {
      return errorForAll(tickers, '股價服務的回應無法讀取。請稍後再試。');
    }
    if (data.status === 'error') {
      return errorForAll(tickers, friendlyApiMessage(data));
    }

    // 只查一檔時，回傳是單一物件（裡面有 symbol），不是用代號當鍵。
    if (tickers.length === 1 && (data.symbol || data.close)) {
      return { [tickers[0]]: quoteFrom(data) };
    }

    var out = {};
    tickers.forEach(function (ticker) {
      var item = data[ticker];
      if (!item) out[ticker] = { error: '沒有回傳 ' + ticker + ' 的股價。' };
      else if (item.status === 'error') out[ticker] = { error: friendlyApiMessage(item) };
      else out[ticker] = quoteFrom(item);
    });
    return out;
  }

  async function requestJson(url) {
    var response;
    var timer;
    try {
      var controller = new AbortController();
      timer = setTimeout(function () { controller.abort(); }, 20000);
      response = await fetch(url.toString(), { signal: controller.signal });
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new Error('等太久了，股價服務沒有回應。請稍後再試。');
      }
      throw new Error('連不上股價服務。請檢查網路後再試。');
    } finally {
      clearTimeout(timer);
    }

    try {
      return await response.json();
    } catch (error) {
      throw new Error('股價服務的回應無法讀取。請稍後再試。');
    }
  }

  // 一次查多檔時，只要其中一檔不被接受，整批可能一起失敗。
  // 例如 demo 金鑰只能查 AAPL，和別的代號一起查會整批失敗。
  // 這種情況改成一檔一檔查，查得到的仍顯示價格。429（太頻繁）不拆開，避免把額度用得更快。
  function shouldSplitBatch(data) {
    if (!data || data.status !== 'error') return false;
    var code = Number(data.code);
    if (code === 429) return false;
    var message = String(data.message || '');
    if (/initial familiarity/i.test(message)) return true;
    if (code === 400 || code === 404 || /symbol|figi/i.test(message)) return true;
    return false;
  }

  async function fetchOneQuote(ticker, apiKey) {
    // 整批失敗後改一檔一檔查，每一檔也要算進每分鐘 8 次。
    await waitForRoom(1);
    var url = new URL('https://api.twelvedata.com/quote');
    url.searchParams.set('symbol', ticker);
    url.searchParams.set('apikey', apiKey);
    var data = await requestJson(url);
    return mapQuoteResponse(data, [ticker]);
  }

  async function fetchQuoteChunk(tickers, apiKey) {
    var url = new URL('https://api.twelvedata.com/quote');
    url.searchParams.set('symbol', tickers.join(','));
    url.searchParams.set('apikey', apiKey);
    var data = await requestJson(url);
    if (tickers.length > 1 && shouldSplitBatch(data)) {
      var out = {};
      for (var i = 0; i < tickers.length; i += 1) {
        var part = await fetchOneQuote(tickers[i], apiKey);
        Object.assign(out, part);
      }
      return out;
    }
    return mapQuoteResponse(data, tickers);
  }

  // 這一分鐘已經用掉的次數。滿 8 次就等到最早那次超過約 61 秒。
  async function waitForRoom(count, onWait) {
    while (true) {
      var now = Date.now();
      creditTimes = creditTimes.filter(function (stamp) { return now - stamp < 60000; });
      if (creditTimes.length + count <= CHUNK_SIZE) {
        var stamp = Date.now();
        for (var i = 0; i < count; i += 1) creditTimes.push(stamp);
        return;
      }
      var waitMs = 61000 - (now - creditTimes[0]);
      if (waitMs < 250) waitMs = 250;
      if (onWait) onWait();
      await sleep(waitMs);
    }
  }

  // hooks.onPartial：每查完一批就先更新畫面。
  // hooks.onProgress(done, total)：例如「更新中 8/22…」。
  // hooks.onWait：這分鐘的 8 次用完，要再等約一分鐘。
  async function fetchQuotes(tickers, apiKey, hooks) {
    var cleanKey = String(apiKey || '').replace(/\s+/g, '');
    if (!cleanKey) {
      throw new Error('請先按「設定」，貼上 Twelve Data 的免費 API 金鑰。');
    }

    var unique = [];
    (tickers || []).forEach(function (ticker) {
      var symbol = String(ticker || '').trim().toUpperCase();
      if (symbol && unique.indexOf(symbol) === -1) unique.push(symbol);
    });
    if (unique.length === 0) return {};

    var chunks = (typeof Portfolio !== 'undefined' && Portfolio.chunkSymbols)
      ? Portfolio.chunkSymbols(unique, CHUNK_SIZE)
      : [unique];

    var merged = {};
    var done = 0;
    if (hooks && hooks.onProgress) hooks.onProgress(0, unique.length);

    for (var c = 0; c < chunks.length; c += 1) {
      var chunk = chunks[c];
      try {
        await waitForRoom(chunk.length, function () {
          if (hooks && hooks.onWait) hooks.onWait(done, unique.length);
        });
        var part = await fetchQuoteChunk(chunk, cleanKey);
        Object.assign(merged, part);
      } catch (error) {
        if (hooks && hooks.onPartial) hooks.onPartial(Object.assign({}, merged));
        throw error;
      }
      done += chunk.length;
      if (hooks && hooks.onProgress) hooks.onProgress(done, unique.length);
      if (hooks && hooks.onPartial) hooks.onPartial(Object.assign({}, merged));
    }
    return merged;
  }

  // 1個月 / 6個月 / 1年 用日曆往回推，再請 API 給這段期間的每日收盤價。
  function startDateForRange(range) {
    var date = new Date();
    if (range === '1m') date.setMonth(date.getMonth() - 1);
    else if (range === '6m') date.setMonth(date.getMonth() - 6);
    else date.setFullYear(date.getFullYear() - 1);

    var month = String(date.getMonth() + 1).padStart(2, '0');
    var day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
  }

  async function fetchDailyHistory(ticker, apiKey, range, hooks) {
    var cleanKey = String(apiKey || '').replace(/\s+/g, '');
    if (!cleanKey) {
      return { error: '請先按「設定」，貼上 Twelve Data 的免費 API 金鑰。' };
    }

    var url = new URL('https://api.twelvedata.com/time_series');
    url.searchParams.set('symbol', String(ticker || '').trim().toUpperCase());
    url.searchParams.set('interval', '1day');
    url.searchParams.set('start_date', startDateForRange(range));
    url.searchParams.set('apikey', cleanKey);

    try {
      // 走勢也算 1 次。若這一分鐘的 8 次已經用完，就等到有空位。
      await waitForRoom(1, function () {
        if (hooks && hooks.onWait) hooks.onWait();
      });
      var data = await requestJson(url);
      if (data && data.status === 'error') return { error: friendlyApiMessage(data) };

      var values = data && Array.isArray(data.values) ? data.values : [];
      var points = values.map(function (item) {
        var date = String(item.datetime || '').slice(0, 10);
        return {
          date: date,
          open: Number(item.open),
          high: Number(item.high),
          low: Number(item.low),
          close: Number(item.close),
          volume: Number(item.volume),
        };
      }).filter(function (item) {
        return item.date &&
          Number.isFinite(item.open) &&
          Number.isFinite(item.high) &&
          Number.isFinite(item.low) &&
          Number.isFinite(item.close) &&
          item.high >= item.low;
      });

      // API 預設由新到舊，圖要由左（較早）畫到右（較近）。
      points.sort(function (a, b) {
        if (a.date < b.date) return -1;
        if (a.date > b.date) return 1;
        return 0;
      });
      if (points.length === 0) return { error: '這段時間沒有歷史價格。' };
      return { points: points };
    } catch (error) {
      return { error: error.message || '走勢暫時載入失敗。' };
    }
  }

  // 分享檢視不帶 Twelve Data 金鑰。改向 TradingView 的公開掃描要報價。
  // 用 text/plain 送 JSON：對方的 CORS 不允許 content-type 預檢，text/plain 是簡單請求。
  // change 是百分數（0.83 代表漲 0.83%），這裡除以 100，跟損益率同一種比例。
  var SCANNER_URL = 'https://scanner.tradingview.com/america/scan';
  var SCANNER_COLUMNS = ['name', 'close', 'change', 'volume', 'description', 'type'];

  function mapScannerQuotes(data, tickers) {
    var wanted = {};
    (tickers || []).forEach(function (ticker) {
      var symbol = String(ticker || '').trim().toUpperCase();
      if (symbol) wanted[symbol] = true;
    });
    var best = {};
    var rows = data && Array.isArray(data.data) ? data.data : [];
    rows.forEach(function (row) {
      if (!row || !Array.isArray(row.d)) return;
      var name = String(row.d[0] == null ? '' : row.d[0]).trim().toUpperCase();
      if (!wanted[name]) return;
      var price = Number(row.d[1]);
      if (!Number.isFinite(price)) return;
      var type = String(row.d[5] == null ? '' : row.d[5]);
      var rank = type === 'stock' ? 0 : 1;
      if (best[name] && best[name].rank <= rank) return;
      var change = Number(row.d[2]);
      var volume = Number(row.d[3]);
      best[name] = {
        rank: rank,
        quote: {
          price: price,
          name: typeof row.d[4] === 'string' ? row.d[4] : '',
          datetime: '',
          isMarketOpen: null,
          dayChangeRatio: Number.isFinite(change) ? change / 100 : null,
          volume: Number.isFinite(volume) ? volume : null,
          tvSymbol: typeof row.s === 'string' ? row.s : '',
          source: 'tradingview',
          error: null,
        },
      };
    });
    var out = {};
    Object.keys(wanted).forEach(function (ticker) {
      if (best[ticker]) out[ticker] = best[ticker].quote;
      else out[ticker] = { error: '公開報價沒有 ' + ticker + '。' };
    });
    return out;
  }

  async function fetchKeylessQuotes(tickers) {
    var unique = [];
    (tickers || []).forEach(function (ticker) {
      var symbol = String(ticker || '').trim().toUpperCase();
      if (symbol && unique.indexOf(symbol) === -1) unique.push(symbol);
    });
    if (!unique.length) return {};
    var payload = {
      filter: [{ left: 'name', operation: 'in_range', right: unique }],
      columns: SCANNER_COLUMNS,
      range: [0, Math.max(unique.length * 4, 8)],
    };
    var response;
    var timer;
    try {
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      timer = setTimeout(function () { if (controller) controller.abort(); }, 20000);
      response = await fetch(SCANNER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined,
      });
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new Error('等太久了，公開報價沒有回應。');
      }
      throw new Error('連不上公開報價。這份分享沒有附上 API 金鑰。');
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new Error('公開報價暫時沒有回應。這份分享沒有附上 API 金鑰。');
    }
    var data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error('公開報價的回應無法讀取。');
    }
    return mapScannerQuotes(data, unique);
  }

  function summarizeQuoteResult(quotes, tickers) {
    var symbols = (tickers || []).map(function (ticker) {
      return String(ticker).trim().toUpperCase();
    });
    var errors = symbols.map(function (ticker) {
      return quotes[ticker] && quotes[ticker].error;
    }).filter(Boolean);
    var ok = symbols.length - errors.length;
    if (errors.length === 0) return '已更新 ' + ok + ' 檔股價。';
    if (ok === 0 && errors.every(function (item) { return item === errors[0]; })) return errors[0];
    return '已更新 ' + ok + ' 檔，另外 ' + errors.length + ' 檔沒有抓到。';
  }

  var api = {
    fetchQuotes: fetchQuotes,
    fetchDailyHistory: fetchDailyHistory,
    fetchKeylessQuotes: fetchKeylessQuotes,
    mapScannerQuotes: mapScannerQuotes,
    summarizeQuoteResult: summarizeQuoteResult,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Prices = api;
})();
