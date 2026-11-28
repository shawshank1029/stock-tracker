/*
 * app.js
 * 把按鈕、表格、對話框和 localStorage 接起來。
 * 股數與均價的算法在 portfolio.js，上網查價格在 prices.js。
 *
 * 存在瀏覽器裡的只有兩樣東西：
 *   stock-tracker.holdings  持股清單
 *   stock-tracker.settings  金鑰與漲跌顏色
 * 股價不另外存，每次打開頁面會重新查。
 */
(function () {
  'use strict';

  var HOLDINGS_KEY = 'stock-tracker.holdings';
  var SETTINGS_KEY = 'stock-tracker.settings';

  var state = {
    holdings: [],
    settings: { apiKey: '', colorMode: 'us' },
    quotes: {},
    historyCache: {},
    selectedId: null,
    range: '1y',
    loadingPrices: false,
    importText: '',
    importReplaceArmed: false,
    sellConfirmRemove: false,
    buyId: null,
    sellId: null,
    editId: null,
  };

  // 舊的圖表請求若比較慢回來，用這個號碼把它丟掉，避免畫錯股票。
  var chartToken = 0;
  var confirmResolver = null;

  function byId(id) {
    var node = document.getElementById(id);
    if (!node) throw new Error('找不到頁面元素 #' + id);
    return node;
  }

  function storageGet(key) {
    try {
      return localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (error) {
      return false;
    }
  }

  function setStatus(message) {
    byId('status').textContent = message || '';
  }

  function formatMoney(value) {
    return new Intl.NumberFormat('zh-TW', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  }

  function formatSignedMoney(value) {
    if (value > 0) return '+' + formatMoney(value);
    return formatMoney(value);
  }

  function formatPct(ratio) {
    if (ratio == null) return '—';
    return new Intl.NumberFormat('zh-TW', {
      style: 'percent',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      signDisplay: 'exceptZero',
    }).format(ratio);
  }

  function formatShares(value) {
    return new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 6 }).format(value);
  }

  function signClass(value) {
    if (value > 0) return 'gain';
    if (value < 0) return 'loss';
    return 'flat';
  }

  function readNumber(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (text === '') return null;
    var n = Number(text.replace(/,/g, ''));
    if (!Number.isFinite(n)) return null;
    return n;
  }

  function findHolding(id) {
    for (var i = 0; i < state.holdings.length; i += 1) {
      if (state.holdings[i].id === id) return state.holdings[i];
    }
    return null;
  }

  function loadHoldings() {
    var raw = storageGet(HOLDINGS_KEY);
    if (!raw) return [];
    try {
      var data = JSON.parse(raw);
      if (!Array.isArray(data)) return [];
      var result = [];
      var seen = {};
      data.forEach(function (item) {
        if (!item) return;
        try {
          var created = Portfolio.createHolding(item.ticker, item.shares, item.avgCost);
          if (seen[created.ticker]) return;
          seen[created.ticker] = true;
          result.push({
            id: typeof item.id === 'string' && item.id ? item.id : created.id,
            ticker: created.ticker,
            shares: created.shares,
            avgCost: created.avgCost,
          });
        } catch (error) {
          // 壞掉的一筆略過，避免整個清單開不起來。
        }
      });
      return result;
    } catch (error) {
      return [];
    }
  }

  function loadSettings() {
    var defaults = { apiKey: '', colorMode: 'us' };
    var raw = storageGet(SETTINGS_KEY);
    if (!raw) return defaults;
    try {
      var data = JSON.parse(raw);
      return {
        apiKey: typeof data.apiKey === 'string' ? data.apiKey : '',
        colorMode: data.colorMode === 'tw' ? 'tw' : 'us',
      };
    } catch (error) {
      return defaults;
    }
  }

  function persistHoldings() {
    var ok = storageSet(HOLDINGS_KEY, JSON.stringify(state.holdings, null, 2));
    if (!ok) setStatus('瀏覽器沒有把清單存下來（可能是無痕模式）。重新整理後持股會消失。');
  }

  function persistSettings() {
    var ok = storageSet(SETTINGS_KEY, JSON.stringify(state.settings, null, 2));
    if (!ok) setStatus('瀏覽器沒有把設定存下來（可能是無痕模式）。');
  }

  function applyTheme() {
    var taiwan = state.settings.colorMode === 'tw';
    document.body.classList.toggle('theme-tw', taiwan);
    document.body.classList.toggle('theme-us', !taiwan);
  }

  function priceOf(ticker) {
    var quote = state.quotes[ticker];
    if (!quote || quote.error || !Number.isFinite(quote.price)) return null;
    return quote.price;
  }

  function renderSummary() {
    var summary = Portfolio.summarize(state.holdings, priceOf);
    byId('sum-cost').textContent = formatMoney(summary.totalCost);
    byId('sum-cost').className = 'figure';

    if (!summary.complete) {
      setPlainFigure('sum-market', '待更新');
      setPlainFigure('sum-pl', '待更新');
      setPlainFigure('sum-pct', '待更新');
    } else {
      setPlainFigure('sum-market', formatMoney(summary.totalMarket));
      setSignedFigure('sum-pl', summary.pl, false);
      setSignedFigure('sum-pct', summary.plPct, true);
    }

    var notes = [];
    if (state.holdings.length === 0) {
      notes.push('加入持股後，這裡會顯示整組的市值與損益。');
    } else if (!summary.complete) {
      notes.push('還有 ' + summary.missing + ' 檔沒有股價。總成本已包含每一檔；總市值與損益會等全部都有股價再計算，避免算錯。');
    }

    var priced = [];
    state.holdings.forEach(function (holding) {
      var quote = state.quotes[holding.ticker];
      if (quote && Number.isFinite(quote.price)) priced.push(quote);
    });
    if (priced.length > 0 && priced.every(function (quote) { return quote.isMarketOpen === false; })) {
      notes.push('美股目前休市，現價是最近一次成交價。');
    }
    var dates = priced.map(function (quote) { return quote.datetime; }).filter(Boolean);
    var uniqueDates = dates.filter(function (date, index) { return dates.indexOf(date) === index; });
    if (uniqueDates.length === 1) notes.push('報價日期 ' + uniqueDates[0] + '。');

    byId('sum-note').textContent = notes.join('');
  }

  function setPlainFigure(id, text) {
    var node = byId(id);
    node.className = 'figure';
    node.textContent = text;
  }

  function setSignedFigure(id, value, isRatio) {
    var node = byId(id);
    if (value == null) {
      node.className = 'figure';
      node.textContent = '—';
      return;
    }
    node.className = 'figure ' + signClass(value);
    node.textContent = isRatio ? formatPct(value) : formatSignedMoney(value);
  }

  function cell(label, text, className) {
    var td = document.createElement('td');
    td.dataset.label = label;
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function renderHoldingRow(holding) {
    var quote = state.quotes[holding.ticker];
    var stats = Portfolio.positionStats(holding, priceOf(holding.ticker));
    var tr = document.createElement('tr');
    tr.dataset.id = holding.id;
    if (holding.id === state.selectedId) tr.classList.add('is-selected');

    var tickerTd = document.createElement('td');
    tickerTd.className = 'ticker';
    tickerTd.dataset.label = '代號';
    var symbolBtn = document.createElement('button');
    symbolBtn.type = 'button';
    symbolBtn.className = 'linkish';
    symbolBtn.dataset.action = 'chart';
    symbolBtn.textContent = holding.ticker;
    symbolBtn.setAttribute('aria-label', '查看 ' + holding.ticker + ' 走勢');
    tickerTd.appendChild(symbolBtn);
    if (quote && quote.name) {
      var name = document.createElement('div');
      name.className = 'sub';
      name.textContent = quote.name;
      tickerTd.appendChild(name);
    }

    tr.appendChild(tickerTd);
    tr.appendChild(cell('股數', formatShares(holding.shares)));
    tr.appendChild(cell('每股成本', formatMoney(holding.avgCost)));
    tr.appendChild(priceCell(quote));
    tr.appendChild(moneyCell('市值', stats.market));
    tr.appendChild(cell('總成本', formatMoney(stats.cost)));
    tr.appendChild(plCell('損益', stats.pl, false));
    tr.appendChild(plCell('損益%', stats.plPct, true));
    tr.appendChild(actionsCell());
    return tr;
  }

  function priceCell(quote) {
    var td = document.createElement('td');
    td.dataset.label = '現價';
    if (!quote) {
      td.textContent = '尚未更新';
      return td;
    }
    if (quote.error) {
      var trouble = document.createElement('span');
      trouble.className = 'trouble';
      trouble.textContent = quote.error;
      td.appendChild(trouble);
      return td;
    }
    var wrap = document.createElement('div');
    wrap.className = 'stack';
    var price = document.createElement('div');
    price.textContent = formatMoney(quote.price);
    wrap.appendChild(price);
    if (Number.isFinite(quote.dayChangeRatio)) {
      var day = document.createElement('div');
      day.className = 'sub ' + signClass(quote.dayChangeRatio);
      day.textContent = '今日 ' + formatPct(quote.dayChangeRatio);
      wrap.appendChild(day);
    }
    td.appendChild(wrap);
    return td;
  }

  function moneyCell(label, value) {
    return cell(label, value == null ? '—' : formatMoney(value));
  }

  function plCell(label, value, isRatio) {
    var td = document.createElement('td');
    td.dataset.label = label;
    if (value == null) {
      td.textContent = '—';
      return td;
    }
    var span = document.createElement('span');
    span.className = signClass(value);
    span.textContent = isRatio ? formatPct(value) : formatSignedMoney(value);
    td.appendChild(span);
    return td;
  }

  function actionsCell() {
    var td = document.createElement('td');
    td.className = 'actions';
    td.dataset.label = '操作';
    [
      ['buy', '加碼'],
      ['sell', '減碼'],
      ['edit', '編輯'],
      ['delete', '刪除'],
    ].forEach(function (pair) {
      var button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = pair[0];
      button.className = 'btn small' + (pair[0] === 'delete' ? ' danger' : '');
      button.textContent = pair[1];
      td.appendChild(button);
    });
    return td;
  }

  function renderHoldings() {
    var body = byId('holdings-body');
    body.replaceChildren();
    state.holdings.forEach(function (holding) {
      body.appendChild(renderHoldingRow(holding));
    });

    var empty = state.holdings.length === 0;
    byId('holdings-table').hidden = empty;
    byId('empty-state').hidden = !empty;
    byId('holdings-hint').hidden = empty;
    byId('holdings-count').textContent = empty ? '' : '（' + state.holdings.length + '）';
    byId('holdings-table').setAttribute('aria-busy', state.loadingPrices ? 'true' : 'false');
  }

  function renderRefreshButton() {
    var button = byId('refresh-btn');
    button.disabled = state.loadingPrices;
    button.textContent = state.loadingPrices ? '更新中…' : '更新股價';
  }

  function renderRangeButtons() {
    document.querySelectorAll('[data-range]').forEach(function (button) {
      var on = button.dataset.range === state.range;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function render() {
    applyTheme();
    renderSummary();
    renderHoldings();
    renderRefreshButton();
    renderRangeButtons();
  }

  function replaceHolding(next) {
    state.holdings = state.holdings.map(function (item) {
      return item.id === next.id ? next : item;
    });
  }

  async function refreshPrices(tickers) {
    var list = tickers && tickers.length ? tickers : state.holdings.map(function (item) {
      return item.ticker;
    });
    if (list.length === 0) {
      setStatus('還沒有持股可以更新。');
      return;
    }
    if (!state.settings.apiKey) {
      setStatus('請先按「設定」，貼上 Twelve Data 的免費 API 金鑰。');
      return;
    }
    if (state.loadingPrices) return;

    state.loadingPrices = true;
    renderRefreshButton();
    setStatus('正在更新股價…');
    try {
      // async：這一段會等待網路，等待時頁面仍然可以操作其他按鈕。
      var quotes = await Prices.fetchQuotes(list, state.settings.apiKey, {
        onWait: function () {
          setStatus('免費方案每分鐘大約只能查 8 檔。請再等約一分鐘，剩下的會自動更新。');
        },
        onPartial: function (partial) {
          state.quotes = Object.assign({}, state.quotes, partial);
          renderSummary();
          renderHoldings();
        },
      });
      state.quotes = Object.assign({}, state.quotes, quotes);
      state.historyCache = {};
      setStatus(Prices.summarizeQuoteResult(state.quotes, list));
      if (state.selectedId) showChart();
    } catch (error) {
      setStatus(error.message || '更新股價時發生問題。');
    } finally {
      state.loadingPrices = false;
      renderRefreshButton();
      renderSummary();
      renderHoldings();
    }
  }

  function drawChart(points) {
    var ok = ChartView.render(byId('price-chart'), points);
    if (!ok) {
      byId('chart-message').textContent = '圖表套件沒有載入。請檢查網路後重新整理。';
      return;
    }
    byId('chart-message').textContent = '共 ' + points.length + ' 個交易日的收盤價。';
  }

  async function showChart() {
    var token = ++chartToken;
    var holding = findHolding(state.selectedId);
    var panel = byId('chart-panel');
    if (!holding) {
      panel.hidden = true;
      ChartView.clear();
      return;
    }

    panel.hidden = false;
    renderRangeButtons();
    var quote = state.quotes[holding.ticker];
    byId('chart-title').textContent = holding.ticker + ' 歷史股價';
    byId('chart-sub').textContent = quote && quote.name ? quote.name : '每日收盤價';
    byId('price-chart').setAttribute('aria-label', holding.ticker + ' 的歷史收盤價');

    var cacheKey = holding.ticker + '|' + state.range;
    if (state.historyCache[cacheKey]) {
      drawChart(state.historyCache[cacheKey]);
      return;
    }

    byId('chart-message').textContent = '正在載入走勢…';
    ChartView.clear();
    if (!state.settings.apiKey) {
      byId('chart-message').textContent = '要看走勢，請先到「設定」貼上 API 金鑰。';
      return;
    }

    var result = await Prices.fetchDailyHistory(holding.ticker, state.settings.apiKey, state.range);
    if (token !== chartToken || state.selectedId !== holding.id) return;
    if (result.error) {
      byId('chart-message').textContent = result.error;
      return;
    }
    state.historyCache[cacheKey] = result.points;
    drawChart(result.points);
  }

  function hideChart() {
    chartToken += 1;
    state.selectedId = null;
    byId('chart-panel').hidden = true;
    ChartView.clear();
    byId('chart-message').textContent = '';
  }

  function selectHolding(id) {
    state.selectedId = id;
    renderHoldings();
    var panel = byId('chart-panel');
    panel.hidden = false;
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showChart();
  }

  function openAdd() {
    byId('add-error').textContent = '';
    byId('add-form').reset();
    byId('add-dialog').showModal();
    byId('add-ticker').focus();
  }

  function openBuy(id) {
    var holding = findHolding(id);
    if (!holding) return;
    state.buyId = id;
    byId('buy-title').textContent = '加碼 ' + holding.ticker;
    byId('buy-current').textContent = '目前 ' + formatShares(holding.shares) + ' 股，每股成本 ' + formatMoney(holding.avgCost) + '。';
    byId('buy-error').textContent = '';
    byId('buy-form').reset();
    byId('buy-dialog').showModal();
    byId('buy-shares').focus();
  }

  function openSell(id) {
    var holding = findHolding(id);
    if (!holding) return;
    state.sellId = id;
    state.sellConfirmRemove = false;
    byId('sell-title').textContent = '減碼 ' + holding.ticker;
    byId('sell-current').textContent = '目前 ' + formatShares(holding.shares) + ' 股。賣出後每股成本仍是 ' + formatMoney(holding.avgCost) + '。';
    byId('sell-error').textContent = '';
    byId('sell-warn').hidden = true;
    byId('sell-submit').textContent = '確認減碼';
    byId('sell-form').reset();
    byId('sell-dialog').showModal();
    byId('sell-shares').focus();
  }

  function openEdit(id) {
    var holding = findHolding(id);
    if (!holding) return;
    state.editId = id;
    byId('edit-title').textContent = '編輯 ' + holding.ticker;
    byId('edit-error').textContent = '';
    byId('edit-form').reset();
    byId('edit-shares').value = String(holding.shares);
    byId('edit-cost').value = String(holding.avgCost);
    byId('edit-dialog').showModal();
    byId('edit-shares').focus();
  }

  function askConfirm(message) {
    byId('confirm-message').textContent = message;
    return new Promise(function (resolve) {
      confirmResolver = resolve;
      byId('confirm-dialog').showModal();
    });
  }

  function finishConfirm(value) {
    if (!confirmResolver) return;
    var resolve = confirmResolver;
    confirmResolver = null;
    resolve(value);
  }

  async function deleteHolding(id) {
    var holding = findHolding(id);
    if (!holding) return;
    var ok = await askConfirm('確定刪除 ' + holding.ticker + '？刪掉後只能再自己新增，這個網站沒有雲端備份。');
    if (!ok) return;
    state.holdings = state.holdings.filter(function (item) { return item.id !== id; });
    delete state.quotes[holding.ticker];
    if (state.selectedId === id) hideChart();
    persistHoldings();
    render();
    setStatus('已刪除 ' + holding.ticker + '。');
  }

  function downloadTemplate() {
    var blob = new Blob([Portfolio.csvTemplate()], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = '持股範本.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function selectedValue(name) {
    var node = document.querySelector('input[name="' + name + '"]:checked');
    return node ? node.value : '';
  }

  function renderImportPreview() {
    var costMode = selectedValue('cost-mode') === 'total' ? 'total' : 'unit';
    var importMode = selectedValue('import-mode') === 'replace' ? 'replace' : 'merge';
    var prepared = Portfolio.prepareImport(state.importText, costMode);
    var rows = prepared.rows || [];
    var valid = rows.filter(function (row) { return row.errors.length === 0; }).length;

    byId('cost-hint').textContent = costMode === 'total'
      ? '目前把「成本」當成總成本：每股成本 = 成本 ÷ 股數。例如 10 股、成本 1500，每股就是 150。'
      : '目前把「成本」當成單位成本：成本欄就是每股價格。例如每股 150 就填 150。';

    byId('import-mode-hint').textContent = importMode === 'replace'
      ? '取代：清掉目前所有持股，只留下這份檔案裡檢查通過的列。'
      : '合併：相同代號會把股數加進去，並重算加權平均成本；新代號會新增。檔案裡沒有的持股會保留。';

    var warning = byId('import-warning');
    if (importMode === 'replace') {
      warning.hidden = false;
      warning.textContent = '取代會刪掉目前清單裡的全部持股，只留下這次可匯入的 ' + valid + ' 筆。';
    } else {
      warning.hidden = true;
    }

    if (prepared.error) byId('import-summary').textContent = prepared.error;
    else byId('import-summary').textContent = '可匯入 ' + valid + ' 筆，略過 ' + (rows.length - valid) + ' 筆。有問題的列不會寫進清單。';

    var preview = byId('import-preview');
    preview.replaceChildren();
    rows.forEach(function (row) {
      var tr = document.createElement('tr');
      if (row.errors.length) tr.className = 'row-bad';
      [String(row.line), row.ticker || '—', row.shares == null ? '—' : formatShares(row.shares),
        row.cost == null ? '—' : formatMoney(row.cost),
        row.avgCost == null ? '—' : formatMoney(row.avgCost),
        row.errors.length ? row.errors.join(' ') : '可匯入'].forEach(function (text) {
        var td = document.createElement('td');
        td.textContent = text;
        tr.appendChild(td);
      });
      preview.appendChild(tr);
    });

    var button = byId('import-confirm');
    button.disabled = valid === 0;
    if (importMode === 'replace' && state.importReplaceArmed) button.textContent = '再按一次就會取代現有持股';
    else if (importMode === 'replace') button.textContent = '確認取代';
    else button.textContent = '確認合併';
  }

  function openImport(text) {
    state.importText = text;
    state.importReplaceArmed = false;
    document.querySelector('input[name="cost-mode"][value="unit"]').checked = true;
    document.querySelector('input[name="import-mode"][value="merge"]').checked = true;
    renderImportPreview();
    byId('import-dialog').showModal();
  }

  function openSettings() {
    var input = byId('api-key');
    input.value = state.settings.apiKey;
    input.type = 'password';
    byId('show-key').checked = false;
    var mode = state.settings.colorMode === 'tw' ? 'tw' : 'us';
    document.querySelectorAll('input[name="color-mode"]').forEach(function (radio) {
      radio.checked = radio.value === mode;
    });
    byId('settings-dialog').showModal();
    input.focus();
  }

  function bindEvents() {
    byId('add-open').addEventListener('click', openAdd);
    byId('add-cancel').addEventListener('click', function () { byId('add-dialog').close(); });
    byId('add-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var ticker = byId('add-ticker').value;
      var shares = readNumber(byId('add-shares').value);
      var cost = readNumber(byId('add-cost').value);
      if (shares == null || cost == null) {
        byId('add-error').textContent = '請填寫股數和每股成本，而且要是數字。';
        return;
      }
      try {
        state.holdings = Portfolio.addHolding(state.holdings, ticker, shares, cost);
      } catch (error) {
        byId('add-error').textContent = error.message;
        return;
      }
      persistHoldings();
      byId('add-dialog').close();
      render();
      var symbol = Portfolio.normalizeTicker(ticker);
      setStatus('已加入 ' + symbol + '。');
      if (state.settings.apiKey) refreshPrices([symbol]);
    });

    byId('buy-cancel').addEventListener('click', function () { byId('buy-dialog').close(); });
    byId('buy-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var holding = findHolding(state.buyId);
      if (!holding) return;
      var shares = readNumber(byId('buy-shares').value);
      var price = readNumber(byId('buy-price').value);
      if (shares == null || price == null) {
        byId('buy-error').textContent = '請填寫買進股數和價格。';
        return;
      }
      try {
        replaceHolding(Portfolio.applyBuy(holding, shares, price));
      } catch (error) {
        byId('buy-error').textContent = error.message;
        return;
      }
      persistHoldings();
      byId('buy-dialog').close();
      render();
      setStatus('已加碼 ' + holding.ticker + '。每股成本已重算。');
    });

    byId('sell-shares').addEventListener('input', function () {
      state.sellConfirmRemove = false;
      byId('sell-warn').hidden = true;
      byId('sell-submit').textContent = '確認減碼';
    });
    byId('sell-cancel').addEventListener('click', function () { byId('sell-dialog').close(); });
    byId('sell-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var holding = findHolding(state.sellId);
      if (!holding) return;
      var shares = readNumber(byId('sell-shares').value);
      if (shares == null) {
        byId('sell-error').textContent = '請填寫賣出股數。';
        return;
      }
      var preview;
      try {
        preview = Portfolio.applySell(holding, shares);
      } catch (error) {
        byId('sell-error').textContent = error.message;
        state.sellConfirmRemove = false;
        byId('sell-warn').hidden = true;
        byId('sell-submit').textContent = '確認減碼';
        return;
      }
      // 賣到 0 時先停下來，讓使用者再按一次，避免不小心把整檔刪掉。
      if (preview.removed && !state.sellConfirmRemove) {
        state.sellConfirmRemove = true;
        byId('sell-error').textContent = '';
        byId('sell-warn').hidden = false;
        byId('sell-submit').textContent = '確定賣出並移除';
        return;
      }
      if (preview.removed) {
        state.holdings = state.holdings.filter(function (item) { return item.id !== holding.id; });
        delete state.quotes[holding.ticker];
        if (state.selectedId === holding.id) hideChart();
        setStatus('已賣出全部 ' + holding.ticker + '，並從清單移除。');
      } else {
        replaceHolding(preview.holding);
        setStatus('已減碼 ' + holding.ticker + '，每股成本維持不變。');
      }
      persistHoldings();
      byId('sell-dialog').close();
      render();
    });

    byId('edit-cancel').addEventListener('click', function () { byId('edit-dialog').close(); });
    byId('edit-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var holding = findHolding(state.editId);
      if (!holding) return;
      var shares = readNumber(byId('edit-shares').value);
      var cost = readNumber(byId('edit-cost').value);
      if (shares == null || cost == null) {
        byId('edit-error').textContent = '請填寫股數和每股成本。';
        return;
      }
      try {
        replaceHolding(Portfolio.applyEdit(holding, shares, cost));
      } catch (error) {
        byId('edit-error').textContent = error.message;
        return;
      }
      persistHoldings();
      byId('edit-dialog').close();
      render();
      setStatus('已更新 ' + holding.ticker + ' 的股數與成本。');
    });

    // 要先告訴「確定刪除」的結果，再關閉視窗。
    // 關閉時也會觸發 close；若已經回答過，finishConfirm 不會再覆寫。
    byId('confirm-form').addEventListener('submit', function (event) {
      event.preventDefault();
      finishConfirm(true);
      byId('confirm-dialog').close();
    });
    byId('confirm-no').addEventListener('click', function () {
      finishConfirm(false);
      byId('confirm-dialog').close();
    });
    byId('confirm-dialog').addEventListener('close', function () {
      finishConfirm(false);
    });

    byId('holdings-body').addEventListener('click', function (event) {
      var row = event.target.closest('tr');
      if (!row || !row.dataset.id) return;
      var button = event.target.closest('button[data-action]');
      if (button) {
        var action = button.dataset.action;
        var id = row.dataset.id;
        if (action === 'buy') openBuy(id);
        else if (action === 'sell') openSell(id);
        else if (action === 'edit') openEdit(id);
        else if (action === 'delete') deleteHolding(id);
        else if (action === 'chart') selectHolding(id);
        return;
      }
      selectHolding(row.dataset.id);
    });

    byId('refresh-btn').addEventListener('click', function () { refreshPrices(); });
    byId('template-btn').addEventListener('click', downloadTemplate);

    byId('import-btn').addEventListener('click', function () { byId('csv-file').click(); });
    byId('csv-file').addEventListener('change', async function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      if (file.size > 1000000) {
        setStatus('檔案太大了，請只保留持股清單。');
        return;
      }
      try {
        var buffer = await file.arrayBuffer();
        openImport(Portfolio.decodeCsvBuffer(buffer));
      } catch (error) {
        setStatus('這個檔案讀取失敗，請確認它是 CSV。');
      }
    });

    document.querySelectorAll('input[name="cost-mode"], input[name="import-mode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        state.importReplaceArmed = false;
        renderImportPreview();
      });
    });
    byId('import-cancel').addEventListener('click', function () { byId('import-dialog').close(); });
    byId('import-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var costMode = selectedValue('cost-mode') === 'total' ? 'total' : 'unit';
      var importMode = selectedValue('import-mode') === 'replace' ? 'replace' : 'merge';
      var prepared = Portfolio.prepareImport(state.importText, costMode);
      var validRows = (prepared.rows || []).filter(function (row) { return row.errors.length === 0; });
      if (validRows.length === 0) return;
      if (importMode === 'replace' && !state.importReplaceArmed) {
        state.importReplaceArmed = true;
        renderImportPreview();
        return;
      }
      state.holdings = Portfolio.importHoldings(state.holdings, prepared.rows, importMode);
      persistHoldings();
      byId('import-dialog').close();
      render();
      if (state.settings.apiKey) {
        setStatus('已匯入 ' + validRows.length + ' 筆，正在更新股價…');
        refreshPrices();
      } else {
        setStatus('已匯入 ' + validRows.length + ' 筆。要看股價，請先到設定貼上 API 金鑰。');
      }
    });

    document.querySelector('.range-buttons').addEventListener('click', function (event) {
      var button = event.target.closest('[data-range]');
      if (!button) return;
      state.range = button.dataset.range;
      renderRangeButtons();
      showChart();
    });

    byId('settings-open').addEventListener('click', openSettings);
    byId('settings-close').addEventListener('click', function () { byId('settings-dialog').close(); });
    byId('show-key').addEventListener('change', function (event) {
      byId('api-key').type = event.target.checked ? 'text' : 'password';
    });
    byId('save-key').addEventListener('click', function () {
      var key = byId('api-key').value.replace(/\s+/g, '');
      state.settings.apiKey = key;
      byId('api-key').value = key;
      persistSettings();
      setStatus(key ? '已儲存 API 金鑰。可以按「更新股價」。' : '已清除 API 金鑰。');
    });
    document.querySelectorAll('input[name="color-mode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.settings.colorMode = radio.value === 'tw' ? 'tw' : 'us';
        persistSettings();
        render();
      });
    });

    // 按 Enter 儲存金鑰時，不要真的送出表單而重整頁面。
    byId('settings-form').addEventListener('submit', function (event) {
      event.preventDefault();
      byId('save-key').click();
    });
  }

  function init() {
    state.holdings = loadHoldings();
    state.settings = loadSettings();
    applyTheme();
    bindEvents();
    render();
    if (state.holdings.length > 0) refreshPrices();
  }

  init();
})();
