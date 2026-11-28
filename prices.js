/*
 * prices.js
 * 負責向 Twelve Data 查「最新報價」和「每日歷史收盤價」。
 *
 * 為什麼選 Twelve Data：
 * 這個網站沒有後端，瀏覽器必須直接跟股價公司要資料，對方要允許跨網域（CORS）。
 * Twelve Data 的免費方案同時有最新報價和每日歷史價格，而且瀏覽器可以直接呼叫。
 * Finnhub 免費方案不能拿歷史 K 線；Alpha Vantage 每天大約只能查 25 次，持股一多就用完。
 *
 * 金鑰由使用者自己申請，只放在瀏覽器的 localStorage，不會寫進這個檔案。
 * 查詢時金鑰會出現在送給 api.twelvedata.com 的網址裡，這是他們 API 的用法。
 * 不要把金鑰貼到 GitHub 或聊天室。
 */
(function () {
  'use strict';

  // 免費方案大約每分鐘 8 個代號（一個代號算 1 次）。超過就分成一批一批查。
  var CHUNK_SIZE = 8;
  var CHUNK_WAIT_MS = 62000;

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
    return {
      price: price,
      name: typeof data.name === 'string' ? data.name : '',
      datetime: typeof data.datetime === 'string' ? data.datetime : '',
      isMarketOpen: typeof data.is_market_open === 'boolean' ? data.is_market_open : null,
      dayChangeRatio: Number.isFinite(percent) ? percent / 100 : null,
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

  // hooks.onPartial：每查完一批就先更新畫面。
  // hooks.onWait：下一批要等滿一分鐘，避免超過免費額度。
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

    var chunks = [];
    for (var i = 0; i < unique.length; i += CHUNK_SIZE) {
      chunks.push(unique.slice(i, i + CHUNK_SIZE));
    }

    var merged = {};
    for (var c = 0; c < chunks.length; c += 1) {
      if (c > 0) {
        if (hooks && hooks.onWait) hooks.onWait();
        await sleep(CHUNK_WAIT_MS);
      }
      var part;
      try {
        part = await fetchQuoteChunk(chunks[c], cleanKey);
      } catch (error) {
        if (hooks && hooks.onPartial) hooks.onPartial(Object.assign({}, merged));
        throw error;
      }
      Object.assign(merged, part);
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

  async function fetchDailyHistory(ticker, apiKey, range) {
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
      var data = await requestJson(url);
      if (data && data.status === 'error') return { error: friendlyApiMessage(data) };

      var values = data && Array.isArray(data.values) ? data.values : [];
      var points = values.map(function (item) {
        return { date: item.datetime, close: Number(item.close) };
      }).filter(function (item) {
        return item.date && Number.isFinite(item.close);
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

  window.Prices = {
    fetchQuotes: fetchQuotes,
    fetchDailyHistory: fetchDailyHistory,
    summarizeQuoteResult: summarizeQuoteResult,
  };
})();
