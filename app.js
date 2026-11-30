/*
 * app.js
 * 把按鈕、表格、對話框和 localStorage 接起來。
 * 股數與均價的算法在 portfolio.js，上網查價格在 prices.js。
 * 美股不再用密碼上鎖。資料依 Google 帳號分開，鍵名在 accounts.js。
 * 舊的加密備份只在第一次解開時用到，解開後改存明文。
 */
(function () {
  'use strict';

  var shareMode = false;
  var shareError = '';
  var shareGeneratedAt = '';
  var toastTimer = null;
  var logoutChoice = null;
  var accountId = Accounts.LOCAL_ID;
  var activeKeys = Accounts.keysFor('us', accountId);
  var pendingDisplayName = '';
  var migrationPassword = '';
  var pendingCloudEnvelope = '';
  var migrationPrompted = false;

  var state = {
    holdings: [],
    transactions: [],
    settings: { apiKey: '', colorMode: 'us', chartStyle: 'line' },
    quotes: {},
    historyStore: {},
    sort: { key: '', dir: 'asc' },
    indexSymbol: 'FOREXCOM:DJI',
    chartPoints: null,
    selectedId: null,
    range: '1y',
    loadingPrices: false,
    importText: '',
    importReplaceArmed: false,
    csvBaseline: null,
    csvOpen: false,
    sellConfirmRemove: false,
    buyId: null,
    sellId: null,
    editId: null,
    savedUpdatedAt: '',
    holder: '',
    migrationBusy: false,
  };

  // 舊的圖表請求若比較慢回來，用這個號碼把它丟掉，避免畫錯股票。
  var chartToken = 0;
  var confirmResolver = null;
  // 鎖定或清除時加一，進行中的查價就不准再改畫面。
  var viewSession = 0;
  var driveSession = null;
  var suppressDriveNotify = false;
  var remoteVaultCache = null;
  var holderTimer = null;
  var savedHolder = '';

  function byId(id) {
    var node = document.getElementById(id);
    if (!node) throw new Error('找不到頁面元素 #' + id);
    return node;
  }

  function browserStorage() {
    return {
      getItem: function (key) {
        try { return localStorage.getItem(key); } catch (error) { return null; }
      },
      setItem: function (key, value) {
        localStorage.setItem(key, value);
      },
      removeItem: function (key) {
        localStorage.removeItem(key);
      },
    };
  }

  var guardedStorage = UsShare.guardStorage(browserStorage(), {
    shareMode: function () { return shareMode; },
  });

  function storageGet(key) {
    return guardedStorage.get(key);
  }

  function storageSet(key, value) {
    var wrote = guardedStorage.set(key, value);
    if (!wrote && shareMode && UsShare.isProtectedKey(key)) return true;
    return wrote;
  }

  function storageRemove(key) {
    if (shareMode && UsShare.isProtectedKey(key)) return false;
    return guardedStorage.remove(key);
  }

  function accountStore() {
    return { get: storageGet, set: storageSet, remove: storageRemove };
  }

  function activateAccount(id) {
    accountId = id || Accounts.LOCAL_ID;
    activeKeys = Accounts.keysFor('us', accountId);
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

  function defaultSettings() {
    return { apiKey: '', colorMode: 'us', chartStyle: 'line' };
  }

  // 只留下畫面用得上的持股。多出來的欄位照留，避免以後加的註記被清掉。
  function holdingsFromData(data) {
    if (!Array.isArray(data)) return [];
    var result = [];
    var seen = {};
    data.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      try {
        var created = Portfolio.createHolding(item.ticker, item.shares, item.avgCost);
        if (seen[created.ticker]) return;
        seen[created.ticker] = true;
        var kept = {};
        Object.keys(item).forEach(function (key) {
          kept[key] = item[key];
        });
        kept.id = typeof item.id === 'string' && item.id ? item.id : created.id;
        kept.ticker = created.ticker;
        kept.shares = created.shares;
        kept.avgCost = created.avgCost;
        result.push(kept);
      } catch (error) {
        // 壞掉的一筆略過，避免整個清單開不起來。
      }
    });
    return result;
  }

  function settingsFromData(data) {
    var settings = defaultSettings();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return settings;
    Object.keys(data).forEach(function (key) {
      settings[key] = data[key];
    });
    settings.apiKey = typeof data.apiKey === 'string' ? data.apiKey : '';
    settings.colorMode = data.colorMode === 'tw' ? 'tw' : 'us';
    settings.chartStyle = data.chartStyle === 'candle' ? 'candle' : 'line';
    return settings;
  }

  function readJson(key) {
    var raw = storageGet(key);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (error) { return null; }
  }

  function usCloudBody() {
    return DriveSync.stringifyUs({
      updatedAt: state.savedUpdatedAt || '',
      holder: state.holder || '',
      holdings: state.holdings,
      transactions: state.transactions == null ? [] : state.transactions,
      settings: state.settings,
    });
  }

  function persistPortfolio() {
    if (shareMode) return true;
    if (!state.savedUpdatedAt) state.savedUpdatedAt = new Date().toISOString();
    var ok = storageSet(activeKeys.holdings, JSON.stringify(state.holdings))
      && storageSet(activeKeys.settings, JSON.stringify(state.settings))
      && storageSet(activeKeys.transactions, JSON.stringify(state.transactions == null ? [] : state.transactions))
      && storageSet(activeKeys.holder, state.holder || '')
      && storageSet(activeKeys.updatedAt, state.savedUpdatedAt);
    if (!ok) {
      setStatus('瀏覽器沒有把資料存下來（可能是無痕模式）。重新整理後這次的修改會消失。');
      return false;
    }
    if (!suppressDriveNotify && driveSession) driveSession.onLocalChanged();
    return true;
  }

  function touchAndPersist() {
    if (shareMode) return true;
    state.savedUpdatedAt = new Date().toISOString();
    return persistPortfolio();
  }

  function loadPortfolioFromStorage() {
    var holdings = readJson(activeKeys.holdings);
    state.holdings = holdingsFromData(holdings);
    state.settings = settingsFromData(readJson(activeKeys.settings));
    var transactions = readJson(activeKeys.transactions);
    state.transactions = Array.isArray(transactions) ? transactions : [];
    state.holder = DriveSync.cleanHolder(storageGet(activeKeys.holder) || '');
    savedHolder = state.holder;
    state.savedUpdatedAt = storageGet(activeKeys.updatedAt) || '';
    state.quotes = loadQuotes();
    state.historyStore = loadHistoryStore();
    state.sort = loadSort();
    var savedIndex = storageGet(activeKeys.index);
    state.indexSymbol = savedIndex || 'FOREXCOM:DJI';
    state.csvOpen = storageGet(activeKeys.csvOpen) === '1';
    if (state.selectedId && !findHolding(state.selectedId)) {
      state.selectedId = null;
      state.chartPoints = null;
    }
  }

  function maybeDefaultHolder() {
    if (shareMode || !pendingDisplayName) return false;
    var next = Accounts.holderOrDefault(state.holder, pendingDisplayName);
    if (!next || next === state.holder) return false;
    state.holder = next;
    savedHolder = next;
    if (!state.savedUpdatedAt) state.savedUpdatedAt = new Date().toISOString();
    persistPortfolio();
    return true;
  }

  function showAccountLabel(profile) {
    var node = byId('drive-account');
    if (!profile || !profile.id || profile.id === Accounts.LOCAL_ID) {
      node.textContent = '尚未連結 Google。這台瀏覽器上的清單會在第一次連結時歸到那個帳號，之後換帳號就會分開。';
      return;
    }
    var who = profile.email || profile.name || '這個 Google 帳號';
    node.textContent = '目前這台瀏覽器顯示的是「' + who + '」的美股。換一個 Google 帳號登入會改看那個人的持股，不會混在一起。';
  }

  function portfolioSnapshot() {
    return {
      holdings: state.holdings,
      transactions: state.transactions,
      settings: state.settings,
    };
  }

  function usSnapshot() {
    return {
      present: true,
      empty: DriveSync.portfolioEmpty(portfolioSnapshot()),
      updatedAt: state.savedUpdatedAt || '',
    };
  }

  function inspectRemoteUs(text) {
    if (DriveSync.isUsEnvelope(text)) {
      if (!migrationPassword) {
        pendingCloudEnvelope = text;
        showMigration(false);
        return { ok: false, error: 'encrypted' };
      }
      return Vault.open(migrationPassword, text).then(function (opened) {
        return {
          ok: true,
          empty: DriveSync.portfolioEmpty(opened.payload),
          updatedAt: typeof opened.payload.updatedAt === 'string' ? opened.payload.updatedAt : '',
          wasEnvelope: true,
          rewrittenBody: DriveSync.stringifyUs(opened.payload),
        };
      }, function () {
        pendingCloudEnvelope = text;
        showMigration(false);
        return { ok: false, error: 'encrypted' };
      });
    }
    var doc = DriveSync.parseUs(text);
    if (!doc) return { ok: false };
    return {
      ok: true,
      empty: DriveSync.portfolioEmpty(doc),
      updatedAt: doc.updatedAt || '',
    };
  }

  function applyRemoteUs(text) {
    var doc = DriveSync.parseUs(text);
    if (!doc) return { ok: false, error: 'corrupt' };
    state.holdings = holdingsFromData(doc.holdings);
    state.settings = settingsFromData(doc.settings);
    state.transactions = Array.isArray(doc.transactions) ? doc.transactions : [];
    state.holder = doc.holder || '';
    savedHolder = state.holder;
    state.savedUpdatedAt = doc.updatedAt || '';
    suppressDriveNotify = true;
    var saved = persistPortfolio();
    maybeDefaultHolder();
    suppressDriveNotify = false;
    if (!saved) return { ok: false, error: 'storage' };
    if (state.selectedId && !findHolding(state.selectedId)) {
      state.selectedId = null;
      state.chartPoints = null;
      byId('chart-panel').hidden = true;
    }
    applyTheme();
    render();
    renderHolder({ force: true });
    syncCsvEditor(true);
    if (!shareMode && state.holdings.length > 0 && state.settings.apiKey) refreshPrices();
    return { ok: true };
  }

  function renderHolder(options) {
    var title = DriveSync.portfolioTitle('us', state.holder);
    byId('page-title').textContent = title;
    document.title = title;
    var input = byId('holder-name');
    if (shareMode) {
      input.value = state.holder || '';
      input.disabled = true;
      return;
    }
    input.disabled = false;
    if ((options && options.force) || document.activeElement !== input) {
      input.value = state.holder || '';
    }
  }

  function saveHolderIfChanged() {
    var next = DriveSync.cleanHolder(state.holder);
    if (next === savedHolder) return;
    savedHolder = next;
    state.holder = next;
    touchAndPersist();
  }

  function flushHolderSave() {
    if (!holderTimer) return;
    clearTimeout(holderTimer);
    holderTimer = null;
    saveHolderIfChanged();
  }

  function scheduleHolderSave() {
    if (shareMode) return;
    if (holderTimer) clearTimeout(holderTimer);
    holderTimer = setTimeout(function () {
      holderTimer = null;
      saveHolderIfChanged();
    }, 400);
  }

  function switchAccount(profile) {
    if (!profile || !profile.id) return;
    pendingDisplayName = profile.name || '';
    Accounts.writeSession(accountStore(), 'us', profile);
    showAccountLabel(profile);
    if (profile.id === accountId) {
      maybeDefaultHolder();
      renderHolder({ force: true });
      return;
    }
    flushHolderSave();
    if (!shareMode) touchAndPersist();
    viewSession += 1;
    chartToken += 1;
    state.loadingPrices = false;
    state.selectedId = null;
    state.chartPoints = null;
    activateAccount(profile.id);
    if (driveSession && driveSession.useStorageKey) driveSession.useStorageKey(activeKeys.drive);
    var vaultText = storageGet(Accounts.LEGACY.us.vault);
    if (!vaultText) {
      Accounts.adoptLegacyPlaintext(accountStore(), 'us', accountId);
      Accounts.adoptLocalBucket(accountStore(), 'us', accountId);
    }
    loadPortfolioFromStorage();
    maybeDefaultHolder();
    applyTheme();
    render();
    renderHolder({ force: true });
    syncCsvEditor(true);
    setCsvOpen(state.csvOpen);
    setIndex(state.indexSymbol);
    if (vaultText && !Accounts.portfolioPresent(accountStore(), 'us', accountId)) showMigration(true);
    else if (vaultText) showMigrateBanner();
    if (state.holdings.length > 0 && state.settings.apiKey) refreshPrices();
    else if (state.holdings.length > 0 && Object.keys(state.quotes).length > 0) {
      setStatus('目前顯示上次存下的股價。');
    }
  }

  function mountDrive() {
    if (shareMode) return;
    if (typeof DriveSync === 'undefined') return;
    var clientId = typeof GOOGLE_CLIENT_ID === 'string' ? GOOGLE_CLIENT_ID : '';
    driveSession = DriveSync.mount({
      market: 'us',
      clientId: clientId,
      storage: accountStore(),
      storageKey: activeKeys.drive,
      canSync: function () { return !shareMode; },
      readLocal: function () { return usCloudBody(); },
      localSnapshot: usSnapshot,
      inspectRemote: inspectRemoteUs,
      applyRemote: applyRemoteUs,
      prepareUpload: function () {
        if (!state.savedUpdatedAt) state.savedUpdatedAt = new Date().toISOString();
        storageSet(activeKeys.updatedAt, state.savedUpdatedAt);
        return usCloudBody();
      },
      onAccount: function (profile) { switchAccount(profile); },
      confirmDisconnect: confirmDisconnect,
      onClearLocal: clearCurrentAccount,
      onMirror: function (message) { setStatus(message); },
    });
  }

  function persistHoldings() {
    touchAndPersist();
  }

  function persistSettings() {
    touchAndPersist();
  }

  function loadQuotes() {
    var raw = storageGet(activeKeys.quotes);
    if (!raw) return {};
    try {
      var data = JSON.parse(raw);
      var quotes = {};
      if (!data || typeof data !== 'object') return quotes;
      Object.keys(data).forEach(function (ticker) {
        var item = data[ticker];
        var price = item && Number(item.price);
        if (!Number.isFinite(price)) return;
        quotes[ticker] = {
          price: price,
          name: typeof item.name === 'string' ? item.name : '',
          datetime: typeof item.datetime === 'string' ? item.datetime : '',
          isMarketOpen: typeof item.isMarketOpen === 'boolean' ? item.isMarketOpen : null,
          dayChangeRatio: Number.isFinite(Number(item.dayChangeRatio)) ? Number(item.dayChangeRatio) : null,
          volume: Number.isFinite(Number(item.volume)) ? Number(item.volume) : null,
          error: null,
        };
      });
      return quotes;
    } catch (error) {
      return {};
    }
  }

  function persistQuotes() {
    var saved = {};
    Object.keys(state.quotes).forEach(function (ticker) {
      var quote = state.quotes[ticker];
      if (!quote || quote.error || !Number.isFinite(quote.price)) return;
      saved[ticker] = {
        price: quote.price,
        name: quote.name || '',
        datetime: quote.datetime || '',
        isMarketOpen: quote.isMarketOpen,
        dayChangeRatio: quote.dayChangeRatio,
        volume: quote.volume,
      };
    });
    storageSet(activeKeys.quotes, JSON.stringify(saved));
  }

  function forgetQuote(ticker) {
    delete state.quotes[ticker];
    persistQuotes();
  }

  function loadHistoryStore() {
    var raw = storageGet(activeKeys.history);
    if (!raw) return {};
    try {
      var data = JSON.parse(raw);
      return data && typeof data === 'object' ? data : {};
    } catch (error) {
      return {};
    }
  }

  function historyKey(ticker, range) {
    return ticker + '|' + range;
  }

  function readHistory(ticker, range) {
    var today = Portfolio.todayKey(new Date());
    var entry = state.historyStore[historyKey(ticker, range)];
    if (!Portfolio.historyCacheHit(entry, today)) return null;
    return entry.points;
  }

  function writeHistory(ticker, range, points) {
    var today = Portfolio.todayKey(new Date());
    state.historyStore[historyKey(ticker, range)] = { day: today, points: points };
    Object.keys(state.historyStore).forEach(function (key) {
      if (!Portfolio.historyCacheHit(state.historyStore[key], today)) delete state.historyStore[key];
    });
    storageSet(activeKeys.history, JSON.stringify(state.historyStore));
  }

  function loadSort() {
    var raw = storageGet(activeKeys.sort);
    if (!raw) return { key: '', dir: 'asc' };
    try {
      var data = JSON.parse(raw);
      var allowed = {
        ticker: true, shares: true, avgCost: true, price: true, volume: true,
        market: true, cost: true, pl: true, plPct: true,
      };
      return {
        key: data && allowed[data.key] ? data.key : '',
        dir: data && data.dir === 'desc' ? 'desc' : 'asc',
      };
    } catch (error) {
      return { key: '', dir: 'asc' };
    }
  }

  function persistSort() {
    storageSet(activeKeys.sort, JSON.stringify(state.sort));
  }

  function visibleHoldings() {
    return Portfolio.sortHoldings(state.holdings, state.quotes, state.sort);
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
    tr.appendChild(cell('當日成交量', quote && Number.isFinite(quote.volume) ? Portfolio.formatVolume(quote.volume) : '—'));
    tr.appendChild(moneyCell('市值', stats.market));
    tr.appendChild(cell('總成本', formatMoney(stats.cost)));
    tr.appendChild(plCell('損益', stats.pl, false));
    tr.appendChild(plCell('損益%', stats.plPct, true));
    if (!shareMode) tr.appendChild(actionsCell());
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
    visibleHoldings().forEach(function (holding) {
      body.appendChild(renderHoldingRow(holding));
    });
    renderSortIndicators();

    var empty = state.holdings.length === 0;
    if (shareMode) {
      byId('empty-state').textContent = shareError
        ? shareError
        : '這份分享沒有持股。';
    }
    byId('holdings-table').hidden = empty;
    byId('empty-state').hidden = !empty || !!(shareMode && shareError);
    byId('holdings-hint').hidden = empty;
    byId('sort-bar').hidden = empty;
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

  function renderStyleButtons() {
    document.querySelectorAll('[data-style]').forEach(function (button) {
      var on = button.dataset.style === state.settings.chartStyle;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function renderSortIndicators() {
    var key = state.sort.key;
    var dir = state.sort.dir === 'desc' ? 'desc' : 'asc';
    document.querySelectorAll('.sort-btn').forEach(function (button) {
      var on = button.dataset.sort === key;
      var arrow = button.querySelector('.arrow');
      if (arrow) arrow.textContent = on ? (dir === 'asc' ? '▲' : '▼') : '';
      var cellHeader = button.closest('th');
      if (cellHeader) {
        cellHeader.setAttribute('aria-sort', on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none');
      }
    });
    var select = byId('sort-key');
    select.value = key || '';
    byId('sort-flip').textContent = dir === 'desc' ? '由大到小' : '由小到大';
    byId('sort-flip').disabled = !key;
  }

  function applySort(key) {
    if (!key) {
      state.sort = { key: '', dir: 'asc' };
    } else if (state.sort.key === key) {
      state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
    } else {
      state.sort = { key: key, dir: 'asc' };
    }
    persistSort();
    renderHoldings();
  }

  function themeColors() {
    var style = getComputedStyle(document.body);
    return {
      up: style.getPropertyValue('--up').trim() || '#0b7a43',
      down: style.getPropertyValue('--down').trim() || '#c62828',
    };
  }

  function renderPie() {
    var slices = Portfolio.pieSlices(state.holdings, priceOf);
    var note = byId('pie-note');
    if (!slices.length) {
      ChartView.clearPie();
      note.hidden = false;
      note.textContent = state.holdings.length
        ? '有股價之後，這裡會顯示每一檔佔總市值的比例。'
        : '加入持股並更新股價後，這裡會顯示市值占比。';
      return;
    }
    var ok = ChartView.renderPie(byId('pie-chart'), slices);
    note.hidden = ok;
    if (!ok) note.textContent = '圓餅圖沒有載入。請檢查網路後重新整理。';
  }

  function render() {
    applyTheme();
    renderSummary();
    renderHoldings();
    renderRefreshButton();
    renderRangeButtons();
    renderStyleButtons();
    renderPie();
    syncCsvEditor(false);
    if (state.chartPoints && state.selectedId && !byId('chart-panel').hidden) {
      drawChart(state.chartPoints);
    }
  }

  function replaceHolding(next) {
    state.holdings = state.holdings.map(function (item) {
      return item.id === next.id ? next : item;
    });
  }

  async function refreshKeyless(list, session) {
    if (state.loadingPrices) return;
    state.loadingPrices = true;
    renderRefreshButton();
    setStatus('正在用公開報價更新…');
    try {
      var quotes = await Prices.fetchKeylessQuotes(list);
      if (session !== viewSession) return;
      state.quotes = Object.assign({}, state.quotes, quotes);
      renderSummary();
      renderHoldings();
      renderPie();
      var failed = list.every(function (ticker) {
        return !state.quotes[ticker] || state.quotes[ticker].error;
      });
      if (failed) {
        setStatus('目前只顯示股數和成本。即時股價需要金鑰，這份分享沒有附上金鑰，公開報價也暫時查不到。');
      } else {
        setStatus(Prices.summarizeQuoteResult(state.quotes, list) + ' 股價來自 TradingView 公開報價，沒有使用分享者的金鑰。');
      }
      if (state.selectedId) showChart();
    } catch (error) {
      if (session !== viewSession) return;
      setStatus('目前只顯示股數和成本。即時股價需要金鑰，這份分享沒有附上金鑰，公開報價也暫時查不到。');
    } finally {
      if (session !== viewSession) return;
      state.loadingPrices = false;
      renderRefreshButton();
    }
  }

  async function refreshPrices(tickers) {
    var session = viewSession;
    var list = tickers && tickers.length ? tickers : state.holdings.map(function (item) {
      return item.ticker;
    });
    if (list.length === 0) {
      setStatus('還沒有持股可以更新。');
      return;
    }
    if (shareMode) return refreshKeyless(list, session);
    if (!state.settings.apiKey) {
      setStatus('請先按「設定」，貼上 Twelve Data 的免費 API 金鑰。');
      return;
    }
    if (state.loadingPrices) return;

    state.loadingPrices = true;
    renderRefreshButton();
    setStatus(Portfolio.refreshProgressText(0, list.length));
    try {
      // async：這一段會等待網路，等待時頁面仍然可以操作其他按鈕。
      var quotes = await Prices.fetchQuotes(list, state.settings.apiKey, {
        onProgress: function (done, total) {
          if (session !== viewSession) return;
          setStatus(Portfolio.refreshProgressText(done, total));
        },
        onWait: function (done, total) {
          if (session !== viewSession) return;
          setStatus(Portfolio.refreshProgressText(done, total) + '免費方案每分鐘約 8 檔，稍候再繼續。');
        },
        onPartial: function (partial) {
          if (session !== viewSession) return;
          state.quotes = Object.assign({}, state.quotes, partial);
          persistQuotes();
          renderSummary();
          renderHoldings();
          renderPie();
        },
      });
      if (session !== viewSession) return;
      state.quotes = Object.assign({}, state.quotes, quotes);
      persistQuotes();
      setStatus(Prices.summarizeQuoteResult(state.quotes, list));
      if (state.selectedId) showChart();
    } catch (error) {
      if (session !== viewSession) return;
      setStatus(error.message || '更新股價時發生問題。');
    } finally {
      if (session !== viewSession) return;
      state.loadingPrices = false;
      renderRefreshButton();
      renderSummary();
      renderHoldings();
      renderPie();
    }
  }

  function drawChart(points) {
    state.chartPoints = points;
    var colors = themeColors();
    var ok = ChartView.render(byId('price-chart'), points, {
      style: state.settings.chartStyle,
      upColor: colors.up,
      downColor: colors.down,
    });
    if (!ok) {
      byId('chart-message').textContent = '圖表套件沒有載入。請檢查網路後重新整理。';
      return;
    }
    var kind = state.settings.chartStyle === 'candle' ? 'K 線' : '收盤價';
    byId('chart-message').textContent = '共 ' + points.length + ' 個交易日的' + kind + '。下方長條是每日成交量。';
  }

  async function showChart() {
    var token = ++chartToken;
    var holdingRange = state.range;
    var holding = findHolding(state.selectedId);
    var panel = byId('chart-panel');
    if (!holding) {
      panel.hidden = true;
      ChartView.clear();
      return;
    }

    panel.hidden = false;
    if (shareMode) {
      showShareChart(holding);
      return;
    }
    byId('price-chart').hidden = false;
    byId('share-chart').hidden = true;
    renderRangeButtons();
    var quote = state.quotes[holding.ticker];
    byId('chart-title').textContent = holding.ticker + ' 歷史股價';
    byId('chart-sub').textContent = quote && quote.name ? quote.name : '每日收盤價';
    byId('price-chart').setAttribute('aria-label', holding.ticker + ' 的歷史收盤價');

    renderStyleButtons();
    var cached = readHistory(holding.ticker, state.range);
    if (cached) {
      drawChart(cached);
      return;
    }

    byId('chart-message').textContent = '正在載入走勢…';
    ChartView.clear();
    state.chartPoints = null;
    if (!state.settings.apiKey) {
      byId('chart-message').textContent = '要看走勢，請先到「設定」貼上 API 金鑰。';
      return;
    }

    var result = await Prices.fetchDailyHistory(holding.ticker, state.settings.apiKey, state.range, {
      onWait: function () {
        if (token !== chartToken) return;
        byId('chart-message').textContent = '這分鐘的免費查詢次數用完了，走勢會稍候再載入。';
      },
    });
    if (token !== chartToken || state.selectedId !== holding.id || state.range !== holdingRange) return;
    if (result.error) {
      byId('chart-message').textContent = result.error;
      return;
    }
    writeHistory(holding.ticker, state.range, result.points);
    drawChart(result.points);
  }

  function hideChart() {
    chartToken += 1;
    state.selectedId = null;
    state.chartPoints = null;
    byId('chart-panel').hidden = true;
    byId('price-chart').hidden = false;
    var shareHost = byId('share-chart');
    shareHost.hidden = true;
    shareHost.replaceChildren();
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
    var ok = await askConfirm('確定刪除 ' + holding.ticker + '？刪掉後只能再自己新增。若已連結 Google 雲端硬碟，刪除也會稍後同步。');
    if (!ok) return;
    state.holdings = state.holdings.filter(function (item) { return item.id !== id; });
    forgetQuote(holding.ticker);
    if (state.selectedId === id) hideChart();
    persistHoldings();
    render();
    setStatus('已刪除 ' + holding.ticker + '。');
  }

  function loadCsvOpen() {
    return storageGet(activeKeys.csvOpen) === '1';
  }

  // 收合時只留標題列。展開或收合都會記住，下次打開同一台瀏覽器還在。
  function setCsvOpen(open) {
    state.csvOpen = !!open;
    var panel = byId('csv-panel');
    var body = byId('csv-body');
    var button = byId('csv-toggle');
    panel.classList.toggle('is-open', state.csvOpen);
    body.hidden = !state.csvOpen;
    button.setAttribute('aria-expanded', state.csvOpen ? 'true' : 'false');
    button.querySelector('.csv-toggle-word').textContent = state.csvOpen ? '收合' : '展開';
    storageSet(activeKeys.csvOpen, state.csvOpen ? '1' : '0');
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

  // 文字框若和上次寫入的內容一樣，代表使用者還沒改，可以跟著清單更新。
  // 已經改過的文字不要被蓋掉，除非 force（套用成功或按還原）。
  function syncCsvEditor(force) {
    if (shareMode) return;
    var next = Portfolio.holdingsToCsv(state.holdings);
    var area = byId('csv-text');
    var untouched = state.csvBaseline == null || area.value === state.csvBaseline;
    if (force || untouched) {
      if (area.value !== next) area.value = next;
      state.csvBaseline = next;
    }
    renderCsvEditorNote();
  }

  function csvEditorIsDirty() {
    return state.csvBaseline != null && byId('csv-text').value !== state.csvBaseline;
  }

  function renderCsvEditorNote() {
    var note = byId('csv-editor-note');
    var text;
    if (csvEditorIsDirty()) {
      text = '文字已修改，尚未儲存。按「套用」會先顯示預覽，確認後才寫入；按「還原成目前持股」可放棄修改。';
    } else if (state.holdings.length === 0) {
      text = '目前沒有持股。請在標題下一列貼上資料，例如 AAPL,10,150。';
    } else {
      text = '這段文字與目前儲存的持股相同。成本是每股成本。';
    }
    if (note.textContent !== text) note.textContent = text;
  }

  function copyCsvText() {
    if (shareMode) return;
    var area = byId('csv-text');
    var text = area.value;
    var button = byId('csv-copy');
    var settled = false;

    function markCopied() {
      if (settled) return;
      settled = true;
      setStatus('已複製持股 CSV，可以貼到備忘錄或其他地方。');
      button.textContent = '已複製';
      byId('csv-editor-note').textContent = '已複製到剪貼簿。';
      window.setTimeout(function () {
        if (button.textContent === '已複製') button.textContent = '複製';
        renderCsvEditorNote();
      }, 2500);
    }

    // 剪貼簿 API 在部分手機上會沒有回應。選取文字再複製是備用做法。
    function fallback() {
      if (settled) return;
      var start = area.selectionStart;
      var end = area.selectionEnd;
      area.focus();
      area.select();
      var ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (error) {
        ok = false;
      }
      if (ok) {
        if (typeof start === 'number' && typeof end === 'number') area.setSelectionRange(start, end);
        markCopied();
        return;
      }
      settled = true;
      setStatus('無法自動複製。文字已選取，請用手機的「拷貝」。');
      byId('csv-editor-note').textContent = '無法自動複製。文字已選取，請長按後按「拷貝」。';
    }

    if (navigator.clipboard && window.isSecureContext) {
      var timer = window.setTimeout(fallback, 800);
      navigator.clipboard.writeText(text).then(function () {
        window.clearTimeout(timer);
        markCopied();
      }, function () {
        window.clearTimeout(timer);
        fallback();
      });
      return;
    }
    fallback();
  }

  function applyCsvText() {
    if (shareMode) return;
    var text = byId('csv-text').value;
    if (text.length > 1000000) {
      setStatus('文字太長了，請只保留持股清單。');
      return;
    }
    openImport(text);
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
      ? '取代：清掉目前所有持股，只留下這次檢查通過的列。'
      : '合併：相同代號會把股數加進去，並重算加權平均成本；新代號會新增。沒有出現的持股會保留。';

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
    var labels = ['列', '代號', '股數', '檔案成本', '每股成本', '檢查'];
    rows.forEach(function (row) {
      var tr = document.createElement('tr');
      if (row.errors.length) tr.className = 'row-bad';
      [String(row.line), row.ticker || '—', row.shares == null ? '—' : formatShares(row.shares),
        row.cost == null ? '—' : formatMoney(row.cost),
        row.avgCost == null ? '—' : formatMoney(row.avgCost),
        row.errors.length ? row.errors.join(' ') : '可匯入'].forEach(function (text, index) {
        var td = document.createElement('td');
        td.dataset.label = labels[index];
        if (index === labels.length - 1) td.className = 'check';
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
    if (shareMode) return;
    var input = byId('api-key');
    input.value = state.settings.apiKey;
    input.type = 'password';
    byId('show-key').checked = false;
    byId('settings-wipe-hint').hidden = true;
    byId('settings-wipe-hint').textContent = '';
    resetWipeButton('settings-wipe');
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
        forgetQuote(holding.ticker);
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
        if (shareMode && action !== 'chart') return;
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
    byId('csv-toggle').addEventListener('click', function () {
      setCsvOpen(!state.csvOpen);
    });
    byId('csv-text').addEventListener('input', renderCsvEditorNote);
    byId('csv-copy').addEventListener('click', copyCsvText);
    byId('csv-reload').addEventListener('click', function () {
      if (shareMode) return;
      syncCsvEditor(true);
      setStatus('已還原成目前儲存的持股。');
    });
    byId('csv-apply').addEventListener('click', applyCsvText);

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
      syncCsvEditor(true);
      render();
      if (state.settings.apiKey) {
        setStatus('已匯入 ' + validRows.length + ' 筆，正在更新股價…');
        refreshPrices();
      } else {
        setStatus('已匯入 ' + validRows.length + ' 筆。要看股價，請先到設定貼上 API 金鑰。');
      }
    });

    byId('holdings-table').querySelector('thead').addEventListener('click', function (event) {
      var button = event.target.closest('[data-sort]');
      if (!button) return;
      applySort(button.dataset.sort);
    });
    byId('sort-key').addEventListener('change', function () {
      var key = byId('sort-key').value;
      state.sort = { key: key, dir: 'asc' };
      persistSort();
      renderHoldings();
    });
    byId('sort-flip').addEventListener('click', function () {
      if (!state.sort.key) return;
      state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      persistSort();
      renderHoldings();
    });

    document.querySelector('.style-buttons').addEventListener('click', function (event) {
      var button = event.target.closest('[data-style]');
      if (!button) return;
      state.settings.chartStyle = button.dataset.style === 'candle' ? 'candle' : 'line';
      persistSettings();
      renderStyleButtons();
      if (state.chartPoints) drawChart(state.chartPoints);
    });

    document.querySelector('.range-buttons').addEventListener('click', function (event) {
      var button = event.target.closest('[data-range]');
      if (!button) return;
      state.range = button.dataset.range;
      renderRangeButtons();
      showChart();
    });

    document.querySelector('.index-tabs').addEventListener('click', function (event) {
      var button = event.target.closest('[data-index]');
      if (!button) return;
      setIndex(button.dataset.index);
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
    // 若人正在打新密碼，Enter 改走更換密碼。
    byId('settings-form').addEventListener('submit', function (event) {
      event.preventDefault();
      byId('save-key').click();
    });
    byId('settings-wipe').addEventListener('click', function () {
      var button = byId('settings-wipe');
      if (button.dataset.armed !== '1') {
        button.dataset.armed = '1';
        button.textContent = '再按一次就會永久清除';
        byId('settings-wipe-hint').hidden = false;
        byId('settings-wipe-hint').textContent = '再按一次就會刪掉這台瀏覽器裡目前這個帳號的持股、設定、金鑰，以及尚未解開的舊加密備份。其他 Google 帳號的資料，和雲端硬碟裡的副本，不會在這裡刪掉。';
        return;
      }
      wipeStorage();
    });
    byId('share-btn').addEventListener('click', copyShareLink);
    byId('share-copy').addEventListener('click', function () {
      copyShownShareLink(true);
    });
    byId('migrate-form').addEventListener('submit', submitMigration);
    byId('migrate-later').addEventListener('click', function () {
      var dialog = byId('migrate-dialog');
      if (dialog.open) dialog.close();
    });
    byId('migrate-open').addEventListener('click', function () {
      migrationPrompted = false;
      showMigration(true);
    });
    byId('logout-clear').addEventListener('click', function () { finishLogout('clear'); });
    byId('logout-keep').addEventListener('click', function () { finishLogout('keep'); });
    byId('logout-cancel').addEventListener('click', function () { finishLogout('cancel'); });
    byId('logout-dialog').addEventListener('close', function () {
      if (!logoutChoice) return;
      var done = logoutChoice;
      logoutChoice = null;
      done('cancel');
    });
    byId('migrate-password').addEventListener('focus', keepFieldVisible);
    byId('holder-name').addEventListener('input', function () {
      state.holder = byId('holder-name').value;
      renderHolder();
      scheduleHolderSave();
    });
    byId('holder-name').addEventListener('change', function () {
      if (holderTimer) {
        clearTimeout(holderTimer);
        holderTimer = null;
      }
      state.holder = DriveSync.cleanHolder(byId('holder-name').value);
      renderHolder({ force: true });
      saveHolderIfChanged();
    });
  }

  // TradingView 的嵌入圖不走 Twelve Data，所以不會扣 API 次數。
  // 換頁籤時整個小工具要重做，因為它的 script 只在插入時讀一次設定。
  function mountTradingView(host, symbol, extra) {
    host.replaceChildren();
    var container = document.createElement('div');
    container.className = 'tradingview-widget-container';
    container.style.width = '100%';
    container.style.height = '100%';
    var widget = document.createElement('div');
    widget.className = 'tradingview-widget-container__widget';
    widget.style.width = '100%';
    widget.style.height = '100%';
    container.appendChild(widget);
    var script = document.createElement('script');
    script.type = 'text/javascript';
    script.async = true;
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.textContent = JSON.stringify(Object.assign({
      autosize: true,
      symbol: symbol,
      interval: 'D',
      timezone: 'America/New_York',
      theme: 'light',
      style: '1',
      locale: 'zh_TW',
      allow_symbol_change: false,
      hide_top_toolbar: false,
      hide_legend: false,
      save_image: false,
      calendar: false,
      hide_volume: true,
      support_host: 'https://www.tradingview.com',
    }, extra || {}));
    container.appendChild(script);
    host.appendChild(container);
  }

  function mountIndex(symbol) {
    mountTradingView(byId('index-widget'), symbol, null);
  }

  function showShareChart(holding) {
    var quote = state.quotes[holding.ticker];
    byId('chart-title').textContent = holding.ticker + ' 歷史股價';
    byId('chart-sub').textContent = quote && quote.name ? quote.name : 'TradingView';
    byId('price-chart').hidden = true;
    var host = byId('share-chart');
    host.hidden = false;
    var symbol = quote && quote.tvSymbol ? quote.tvSymbol : holding.ticker;
    mountTradingView(host, symbol, { hide_volume: false });
    byId('chart-message').textContent = '這張圖由 TradingView 提供，不使用 Twelve Data，也不使用分享者的金鑰。';
  }

  function setIndex(symbol) {
    // 這些是免費嵌入圖實際畫得出來的 CFD。交易所原代號會顯示「僅在 TradingView 上可用」。
    var allowed = {
      'FOREXCOM:DJI': true,
      'PEPPERSTONE:NAS100': true,
      'FOREXCOM:SPXUSD': true,
      'CAPITALCOM:VIX': true,
    };
    if (!allowed[symbol]) symbol = 'FOREXCOM:DJI';
    state.indexSymbol = symbol;
    storageSet(activeKeys.index, symbol);
    document.querySelectorAll('[data-index]').forEach(function (item) {
      var on = item.dataset.index === symbol;
      item.classList.toggle('is-active', on);
      item.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    mountIndex(symbol);
  }

  function resetWipeButton(id) {
    var button = byId(id);
    button.dataset.armed = '';
    button.textContent = '清除所有資料';
  }

  function keepFieldVisible(event) {
    var target = event.target;
    setTimeout(function () {
      if (document.activeElement === target && target.scrollIntoView) {
        target.scrollIntoView({ block: 'center' });
      }
    }, 300);
  }

  function encryptedStillPending() {
    return !!storageGet(Accounts.LEGACY.us.vault) || !!pendingCloudEnvelope;
  }

  function showMigrateBanner() {
    if (shareMode) return;
    byId('migrate-banner').hidden = !encryptedStillPending();
  }

  function showMigration(auto) {
    showMigrateBanner();
    if (shareMode || !encryptedStillPending()) return;
    if (migrationPrompted && !auto) return;
    migrationPrompted = true;
    var dialog = byId('migrate-dialog');
    if (!dialog.open) dialog.showModal();
    byId('migrate-password').focus();
  }

  function hideMigration() {
    var dialog = byId('migrate-dialog');
    if (dialog.open) dialog.close();
    showMigrateBanner();
  }

  function openIfEnvelope(password, text) {
    if (!text) return Promise.resolve(null);
    if (!Vault.parseEnvelope(text)) return Promise.resolve({ error: 'corrupt' });
    return Vault.open(password, text).then(function (opened) {
      return { payload: opened.payload };
    }, function (error) {
      return { error: error && error.code ? error.code : 'wrong-password' };
    });
  }

  function applyMigratedPayload(payload) {
    state.holdings = holdingsFromData(payload.holdings);
    state.settings = settingsFromData(payload.settings);
    state.transactions = Array.isArray(payload.transactions) ? payload.transactions : [];
    var holder = DriveSync.cleanHolder(typeof payload.holder === 'string' ? payload.holder : '');
    if (!holder) holder = Accounts.holderOrDefault('', pendingDisplayName);
    state.holder = holder;
    savedHolder = holder;
    state.savedUpdatedAt = typeof payload.updatedAt === 'string' && payload.updatedAt
      ? payload.updatedAt
      : new Date().toISOString();
    var ok = persistPortfolio();
    applyTheme();
    render();
    renderHolder({ force: true });
    syncCsvEditor(true);
    if (ok && state.holdings.length && state.settings.apiKey) refreshPrices();
    return ok;
  }

  function submitMigration(event) {
    event.preventDefault();
    if (state.migrationBusy) return;
    var password = byId('migrate-password').value;
    var error = byId('migrate-error');
    var status = byId('migrate-status');
    error.textContent = '';
    if (!password) {
      error.textContent = '請輸入舊密碼。';
      return;
    }
    var localText = storageGet(Accounts.LEGACY.us.vault) || '';
    var cloudText = pendingCloudEnvelope || '';
    if (!localText && !cloudText) {
      hideMigration();
      return;
    }
    if (Accounts.portfolioPresent(accountStore(), 'us', accountId)) {
      error.textContent = '這個帳號已經有持股，所以沒有用舊資料覆蓋。加密備份仍留著。';
      return;
    }
    state.migrationBusy = true;
    byId('migrate-submit').disabled = true;
    status.textContent = '正在解開，請稍候…';
    Promise.all([
      openIfEnvelope(password, localText),
      openIfEnvelope(password, cloudText),
    ]).then(function (results) {
      var localPayload = results[0] && results[0].payload;
      var cloudPayload = results[1] && results[1].payload;
      var localFailed = results[0] && results[0].error;
      var cloudFailed = results[1] && results[1].error;
      if (!localPayload && !cloudPayload) {
        error.textContent = '密碼不正確，請再試一次。加密的資料還在，沒有刪掉。';
        status.textContent = '';
        return;
      }
      var chosen = Accounts.pickNewerPayload(localPayload, cloudPayload);
      migrationPassword = password;
      if (!applyMigratedPayload(chosen)) {
        error.textContent = '解開了，但瀏覽器沒有把明文存下來。加密的那一份還在。';
        status.textContent = '';
        return;
      }
      if (localPayload) Accounts.clearLegacy(accountStore(), 'us');
      byId('migrate-password').value = '';
      if (cloudPayload) {
        pendingCloudEnvelope = '';
        if (driveSession && driveSession.isLinked()) driveSession.syncNow();
      } else if (driveSession && driveSession.isLinked()) {
        migrationPassword = '';
        driveSession.onLocalChanged();
      } else {
        migrationPassword = '';
      }
      if ((localText && localFailed) || (cloudText && cloudFailed)) {
        setStatus('有一份加密資料用這組密碼打不開，已保留，沒有覆蓋。');
      } else {
        setStatus('已解開舊的加密資料，並改成不加密保存。之後不用再輸入密碼。');
      }
      hideMigration();
    }).catch(function () {
      error.textContent = '解開時發生問題。加密的資料還在。';
      status.textContent = '';
    }).then(function () {
      state.migrationBusy = false;
      var button = byId('migrate-submit');
      if (button) button.disabled = false;
    });
  }

  function clearCurrentAccount() {
    Accounts.clearAccount(accountStore(), 'us', accountId);
    Accounts.clearSession(accountStore(), 'us');
    pendingDisplayName = '';
    viewSession += 1;
    chartToken += 1;
    state.loadingPrices = false;
    activateAccount(Accounts.LOCAL_ID);
    state.holdings = [];
    state.transactions = [];
    state.settings = defaultSettings();
    state.holder = '';
    savedHolder = '';
    state.savedUpdatedAt = '';
    state.quotes = {};
    state.historyStore = {};
    state.sort = { key: '', dir: 'asc' };
    state.selectedId = null;
    state.chartPoints = null;
    applyTheme();
    render();
    renderHolder({ force: true });
    syncCsvEditor(true);
    showAccountLabel(null);
    showMigrateBanner();
    setStatus('已清除這個帳號在這台瀏覽器的資料。雲端那一份還在。');
  }

  function wipeStorage() {
    viewSession += 1;
    chartToken += 1;
    if (holderTimer) {
      clearTimeout(holderTimer);
      holderTimer = null;
    }
    migrationPassword = '';
    pendingCloudEnvelope = '';
    if (driveSession) driveSession.onLocalWiped();
    Accounts.clearAccount(accountStore(), 'us', accountId);
    Accounts.clearLegacy(accountStore(), 'us');
    state.loadingPrices = false;
    state.holdings = [];
    state.transactions = [];
    state.settings = defaultSettings();
    state.holder = '';
    savedHolder = '';
    state.savedUpdatedAt = '';
    state.quotes = {};
    state.historyStore = {};
    state.sort = { key: '', dir: 'asc' };
    state.indexSymbol = 'FOREXCOM:DJI';
    state.selectedId = null;
    state.chartPoints = null;
    closeDialogs();
    applyTheme();
    clearSensitiveDom();
    render();
    renderHolder({ force: true });
    showMigrateBanner();
    setStatus('已清除這個帳號在這台瀏覽器的資料。');
    resetWipeButton('settings-wipe');
  }

  function confirmDisconnect(done) {
    logoutChoice = done;
    byId('logout-account').textContent = pendingDisplayName
      ? '要清除這台瀏覽器裡「' + pendingDisplayName + '」的本機資料嗎？雲端硬碟裡的那一份不會刪除。'
      : '要清除這台瀏覽器裡這個 Google 帳號的本機資料嗎？雲端硬碟裡的那一份不會刪除。';
    byId('logout-dialog').showModal();
  }

  function finishLogout(choice) {
    var done = logoutChoice;
    logoutChoice = null;
    var dialog = byId('logout-dialog');
    if (dialog.open) dialog.close();
    if (done) done(choice || 'cancel');
  }

  function showToast(message) {
    var toast = byId('toast');
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.hidden = true;
    }, 2600);
  }

  function showShareResult(url) {
    var box = byId('share-url-box');
    box.value = url;
    byId('share-result').hidden = false;
    byId('share-result-note').textContent = '分享連結已產生。下面這段可以轉貼；按「複製」會再複製一次。';
  }

  function copyPlainText(text) {
    var clipboard = navigator.clipboard;
    if (clipboard && window.isSecureContext && clipboard.writeText) {
      return clipboard.writeText(text).then(function () { return true; }, function () {
        return copyWithSelection(text);
      });
    }
    return Promise.resolve(copyWithSelection(text));
  }

  function copyWithSelection(text) {
    var box = byId('share-url-box');
    box.value = text;
    box.focus();
    box.select();
    try { box.setSelectionRange(0, box.value.length); } catch (error) { /* 舊版 Safari */ }
    try { return document.execCommand('copy'); } catch (error) { return false; }
  }

  function copyShownShareLink(fromButton) {
    var url = byId('share-url-box').value;
    if (!url) return;
    copyPlainText(url).then(function (ok) {
      if (ok) showToast('已複製分享連結');
      else if (fromButton) {
        byId('share-result-note').textContent = '無法自動複製。連結已選取，請長按後按「拷貝」。';
      }
    });
  }

  function copyShareLink() {
    if (shareMode && shareError) return;
    var button = byId('share-btn');
    button.disabled = true;
    UsShare.encodeShare({
      holder: state.holder,
      holdings: state.holdings,
      generatedAt: new Date().toISOString(),
    }).then(function (token) {
      var url = UsShare.buildUrl(location.href, token);
      showShareResult(url);
      return copyPlainText(url).then(function (ok) {
        if (ok) showToast('已複製分享連結');
        else byId('share-result-note').textContent = '無法自動複製。請按「複製」，或直接選取下面的連結。';
      });
    }).catch(function (error) {
      setStatus(error && error.message ? error.message : '無法產生分享連結。');
    }).then(function () {
      if (!(shareMode && shareError)) button.disabled = false;
    });
  }

  function hideShareEditing() {
    ['holder-row', 'drive-panel', 'csv-panel', 'add-open', 'template-btn', 'import-btn', 'settings-open', 'migrate-banner'].forEach(function (id) {
      var node = document.getElementById(id);
      if (node) node.hidden = true;
    });
    byId('holder-name').disabled = true;
    var head = document.querySelector('#holdings-table thead .col-actions');
    if (head) head.hidden = true;
  }

  function showShareBanner() {
    byId('share-banner').hidden = false;
    var stamp = shareGeneratedAt ? UsShare.formatStamp(shareGeneratedAt) : '';
    byId('share-banner-text').textContent = stamp ? '分享檢視・資料時間 ' + stamp : '分享檢視';
    var err = byId('share-error');
    if (shareError) {
      err.hidden = false;
      err.textContent = shareError;
    } else {
      err.hidden = true;
      err.textContent = '';
    }
    var lede = document.querySelector('header .lede');
    if (lede) {
      lede.textContent = '這是一份唯讀的美股分享。股價用 TradingView 公開報價更新，不會讀寫你自己的清單，也不會用到分享者的 API 金鑰。';
    }
    var notes = document.querySelectorAll('.site-footer p');
    if (notes.length) {
      notes[notes.length - 1].textContent = '分享檢視不會讀取或寫入這台瀏覽器的資料，也不會連結 Google 雲端硬碟。';
    }
  }

  function decodeAndShow(token) {
    UsShare.decodeShare(token).then(function (decoded) {
      if (!decoded.ok) {
        shareError = decoded.error || UsShare.GENERIC_ERROR;
        state.holdings = [];
        state.holder = '';
        shareGeneratedAt = '';
      } else {
        shareError = '';
        state.holdings = decoded.holdings;
        state.holder = decoded.holder;
        shareGeneratedAt = decoded.generatedAt;
      }
      showShareBanner();
      render();
      renderHolder({ force: true });
      setIndex(state.indexSymbol || 'FOREXCOM:DJI');
      if (shareError) {
        setStatus(shareError);
        return;
      }
      if (state.holdings.length) refreshPrices();
    }).catch(function () {
      shareError = UsShare.GENERIC_ERROR;
      state.holdings = [];
      state.holder = '';
      showShareBanner();
      render();
      renderHolder({ force: true });
      setStatus(shareError);
    });
  }

  function startNormal() {
    var session = Accounts.readSession(accountStore(), 'us');
    activateAccount(session ? session.id : Accounts.LOCAL_ID);
    if (session && session.name) pendingDisplayName = session.name;
    showAccountLabel(session);
    var vaultText = storageGet(Accounts.LEGACY.us.vault);
    if (!vaultText) {
      Accounts.adoptLegacyPlaintext(accountStore(), 'us', accountId);
      if (accountId !== Accounts.LOCAL_ID) Accounts.adoptLocalBucket(accountStore(), 'us', accountId);
    }
    loadPortfolioFromStorage();
    bindEvents();
    applyTheme();
    byId('app').hidden = false;
    setCsvOpen(state.csvOpen);
    render();
    renderHolder({ force: true });
    syncCsvEditor(true);
    setIndex(state.indexSymbol);
    mountDrive();
    if (vaultText) showMigration(true);
    if (state.holdings.length > 0 && state.settings.apiKey) refreshPrices();
    else if (state.holdings.length > 0 && Object.keys(state.quotes).length > 0) {
      setStatus('目前顯示上次存下的股價。');
    }
  }

  function init() {
    var peeked = UsShare.peekHash(location.hash);
    if (peeked.shareMode) {
      shareMode = true;
      document.body.classList.add('share-view');
      hideShareEditing();
      bindEvents();
      showShareBanner();
      setStatus('正在讀取分享連結…');
      decodeAndShow(peeked.token);
      return;
    }
    startNormal();
  }


  init();
})();
