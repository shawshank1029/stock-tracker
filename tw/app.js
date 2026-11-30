/*
 * tw/app.js
 * 台股頁的按鈕、表格和 localStorage。
 * 股數與均價在 holdings.js，查價在 prices.js。
 * 鍵名依 Google 帳號分開（accounts.js），舊的 stock-tracker.tw.* 只在第一次登入時搬過去。
 * 不會讀到或蓋掉美股那一頁。
 *
 * 分享連結的資料放在網址 #share= 後面，不會送給伺服器。
 * 打開分享連結時是唯讀：不讀也不寫 stock-tracker.tw. 與 stock-tracker.drive.，
 * 也不會掛上 Google 雲端硬碟。
 */
(function () {
  'use strict';

  var accountId = Accounts.LOCAL_ID;
  var activeKeys = Accounts.keysFor('tw', accountId);
  var pendingDisplayName = '';
  var logoutChoice = null;

  var state = {
    holdings: [],
    holder: '',
    savedUpdatedAt: '',
    quotes: {},
    quoteCheckedDay: '',
    quoteCheckedHour: -1,
    months: {},
    indexMonths: {},
    series: {},
    names: { savedDay: '', map: {} },
    sort: { key: '', dir: 'asc' },
    chartStyle: 'line',
    range: '1y',
    indexTab: 'taiex',
    indexRange: '1m',
    chartPoints: null,
    selectedId: null,
    loadingPrices: false,
    importText: '',
    importReplaceArmed: false,
    sellConfirmRemove: false,
    buyId: null,
    sellId: null,
    editId: null,
    csvBaseline: null,
    csvOpen: false,
  };

  var chartToken = 0;
  var indexToken = 0;
  var confirmResolver = null;
  var holderTimer = null;
  var savedHolder = '';
  var driveSession = null;
  var shareMode = false;
  var quoteEpoch = 0;
  var shareGeneratedAt = '';
  var shareError = '';
  var toastTimer = null;

  function byId(id) {
    var node = document.getElementById(id);
    if (!node) throw new Error('找不到頁面元素 #' + id);
    return node;
  }

  // 真正碰到 localStorage 的只有這裡。分享檢視會先把 shareMode 設成 true，
  // 閘門就不會讀寫 stock-tracker.tw.* 與 stock-tracker.drive.*。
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

  var guardedStorage = TwShare.guardStorage(browserStorage(), {
    shareMode: function () { return shareMode; },
  });

  function storageGet(key) {
    return guardedStorage.get(key);
  }

  function storageSet(key, value) {
    var wrote = guardedStorage.set(key, value);
    if (!wrote && shareMode && TwShare.isProtectedKey(key)) return true;
    return wrote;
  }

  function storageRemove(key) {
    if (!guardedStorage.remove) return false;
    return guardedStorage.remove(key);
  }

  function accountStore() {
    return { get: storageGet, set: storageSet, remove: storageRemove };
  }

  function activateAccount(id) {
    accountId = id || Accounts.LOCAL_ID;
    activeKeys = Accounts.keysFor('tw', accountId);
  }

  function readJson(key) {
    var raw = storageGet(key);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (error) { return null; }
  }

  function setStatus(message) {
    byId('status').textContent = message || '';
  }

  function formatMoney(value) {
    return TwHoldings.formatTwd(value);
  }

  function formatSignedMoney(value) {
    if (value > 0) return '+' + formatMoney(value);
    return formatMoney(value);
  }

  function formatPlain(value) {
    return new Intl.NumberFormat('zh-TW', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      signDisplay: 'exceptZero',
    }).format(value);
  }

  function formatIndex(value) {
    return new Intl.NumberFormat('zh-TW', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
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
    var data = readJson(activeKeys.holdings);
    if (!Array.isArray(data)) return [];
    var result = [];
    var seen = {};
    data.forEach(function (item) {
      if (!item) return;
      try {
        var created = TwHoldings.createHolding(item.ticker, item.shares, item.avgCost);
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
  }

  function touchUpdated() {
    state.savedUpdatedAt = new Date().toISOString();
    storageSet(activeKeys.updatedAt, state.savedUpdatedAt);
  }

  function persistHoldings() {
    if (shareMode) return;
    if (!storageSet(activeKeys.holdings, JSON.stringify(state.holdings))) {
      setStatus('瀏覽器沒有把清單存下來（可能是無痕模式）。重新整理後持股會消失。');
      return;
    }
    touchUpdated();
    if (driveSession) driveSession.onLocalChanged();
  }

  function renderHolder(options) {
    var title = DriveSync.portfolioTitle('tw', state.holder);
    byId('page-title').textContent = title;
    document.title = title;
    var input = byId('holder-name');
    if ((options && options.force) || document.activeElement !== input) {
      input.value = state.holder || '';
    }
  }

  function persistHolder() {
    if (shareMode) return;
    var next = DriveSync.cleanHolder(state.holder);
    var focused = document.activeElement === byId('holder-name');
    state.holder = next;
    renderHolder({ force: !focused });
    if (next === savedHolder) return;
    if (!storageSet(activeKeys.holder, state.holder)) {
      setStatus('瀏覽器沒有把持有人存下來（可能是無痕模式）。');
      return;
    }
    savedHolder = next;
    touchUpdated();
    if (driveSession) driveSession.onLocalChanged();
  }

  function scheduleHolderSave() {
    if (shareMode) return;
    if (holderTimer) clearTimeout(holderTimer);
    holderTimer = setTimeout(function () {
      holderTimer = null;
      persistHolder();
    }, 400);
  }

  function loadHolder() {
    var raw = storageGet(activeKeys.holder);
    state.holder = DriveSync.cleanHolder(typeof raw === 'string' ? raw : '');
    savedHolder = state.holder;
    var updated = storageGet(activeKeys.updatedAt);
    state.savedUpdatedAt = typeof updated === 'string' ? updated : '';
  }

  function twCloudBody() {
    return DriveSync.stringifyTw({
      updatedAt: state.savedUpdatedAt || '',
      holder: state.holder || '',
      holdings: state.holdings,
      transactions: [],
      settings: {},
    });
  }

  function inspectTwCloud(text) {
    var doc = DriveSync.parseTw(text);
    if (!doc) return { ok: false, error: 'corrupt' };
    return {
      ok: true,
      empty: DriveSync.portfolioEmpty(doc),
      updatedAt: doc.updatedAt || '',
    };
  }

  function applyTwCloud(text) {
    var doc = DriveSync.parseTw(text);
    if (!doc) return { ok: false, error: 'corrupt' };
    if (!storageSet(activeKeys.holdings, JSON.stringify(doc.holdings))) return { ok: false, error: 'storage' };
    state.holdings = loadHoldings();
    state.holder = doc.holder || '';
    savedHolder = state.holder;
    state.savedUpdatedAt = doc.updatedAt || '';
    storageSet(activeKeys.holder, state.holder);
    if (state.savedUpdatedAt) storageSet(activeKeys.updatedAt, state.savedUpdatedAt);
    renderHolder({ force: true });
    render();
    syncCsvEditor(true);
    maybeDefaultHolder();
    return { ok: true };
  }

  function showAccountLabel(profile) {
    var node = byId('drive-account');
    if (!profile || !profile.id || profile.id === Accounts.LOCAL_ID) {
      node.textContent = '尚未連結 Google。這台瀏覽器上的清單會在第一次連結時歸到那個帳號，之後換帳號就會分開。';
      return;
    }
    var who = profile.email || profile.name || '這個 Google 帳號';
    node.textContent = '目前這台瀏覽器顯示的是「' + who + '」的台股。換一個 Google 帳號登入會改看那個人的持股，不會混在一起。';
  }

  function maybeDefaultHolder() {
    if (shareMode || !pendingDisplayName) return false;
    var next = Accounts.holderOrDefault(state.holder, pendingDisplayName);
    if (!next || next === state.holder) return false;
    state.holder = next;
    savedHolder = next;
    persistHolder();
    return true;
  }

  function reloadTwView() {
    state.holdings = loadHoldings();
    loadHolder();
    loadQuotesBundle();
    state.months = loadMap(activeKeys.months);
    state.indexMonths = loadMap(activeKeys.indexMonths);
    state.series = loadMap(activeKeys.series);
    loadNames();
    state.sort = loadSort();
    loadChartPrefs();
    loadIndexView();
    maybeDefaultHolder();
    render();
    renderHolder({ force: true });
    syncCsvEditor(true);
    setCsvOpen(loadCsvOpen());
  }

  function switchAccount(profile) {
    if (!profile || !profile.id) return;
    pendingDisplayName = profile.name || '';
    Accounts.writeSession(accountStore(), 'tw', profile);
    showAccountLabel(profile);
    if (profile.id === accountId) {
      maybeDefaultHolder();
      renderHolder({ force: true });
      return;
    }
    if (holderTimer) {
      clearTimeout(holderTimer);
      holderTimer = null;
      persistHolder();
    }
    quoteEpoch += 1;
    state.loadingPrices = false;
    state.selectedId = null;
    activateAccount(profile.id);
    if (driveSession && driveSession.useStorageKey) driveSession.useStorageKey(activeKeys.drive);
    Accounts.adoptLegacyPlaintext(accountStore(), 'tw', accountId);
    Accounts.adoptLocalBucket(accountStore(), 'tw', accountId);
    reloadTwView();
    if (state.holdings.length) refreshQuotes(false);
  }

  function clearCurrentAccount() {
    Accounts.clearAccount(accountStore(), 'tw', accountId);
    Accounts.clearSession(accountStore(), 'tw');
    pendingDisplayName = '';
    quoteEpoch += 1;
    state.loadingPrices = false;
    activateAccount(Accounts.LOCAL_ID);
    state.holdings = [];
    state.holder = '';
    savedHolder = '';
    state.savedUpdatedAt = '';
    state.quotes = {};
    reloadTwView();
    showAccountLabel(null);
    setStatus('已清除這個帳號在這台瀏覽器的資料。雲端那一份還在。');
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

  function mountDrive() {
    if (shareMode) return;
    if (typeof DriveSync === 'undefined') return;
    var clientId = typeof GOOGLE_CLIENT_ID === 'string' ? GOOGLE_CLIENT_ID : '';
    driveSession = DriveSync.mount({
      market: 'tw',
      clientId: clientId,
      storage: accountStore(),
      storageKey: activeKeys.drive,
      canSync: function () { return !shareMode; },
      readLocal: twCloudBody,
      localSnapshot: function () {
        return {
          present: true,
          empty: state.holdings.length === 0,
          updatedAt: state.savedUpdatedAt || '',
        };
      },
      inspectRemote: inspectTwCloud,
      applyRemote: applyTwCloud,
      prepareUpload: function () {
        if (!state.savedUpdatedAt) touchUpdated();
        return twCloudBody();
      },
      onAccount: function (profile) { switchAccount(profile); },
      confirmDisconnect: confirmDisconnect,
      onClearLocal: clearCurrentAccount,
      onMirror: function (message) { setStatus(message); },
    });
  }

  function loadQuotesBundle() {
    var data = readJson(activeKeys.quotes);
    var quotes = {};
    if (!data || typeof data !== 'object') return;
    var source = data.quotes && typeof data.quotes === 'object' ? data.quotes : data;
    Object.keys(source).forEach(function (ticker) {
      if (ticker === 'savedDay' || ticker === 'checkedHour') return;
      var item = source[ticker];
      var price = item && Number(item.price);
      if (!Number.isFinite(price)) return;
      quotes[ticker] = {
        price: price,
        name: typeof item.name === 'string' ? item.name : '',
        datetime: typeof item.datetime === 'string' ? item.datetime : '',
        dayChange: Number.isFinite(Number(item.dayChange)) ? Number(item.dayChange) : null,
        dayChangeRatio: Number.isFinite(Number(item.dayChangeRatio)) ? Number(item.dayChangeRatio) : null,
        volume: Number.isFinite(Number(item.volume)) ? Number(item.volume) : null,
        market: typeof item.market === 'string' ? item.market : '',
        source: typeof item.source === 'string' ? item.source : '',
        error: null,
      };
    });
    state.quotes = quotes;
    state.quoteCheckedDay = typeof data.savedDay === 'string' ? data.savedDay : '';
    state.quoteCheckedHour = Number.isFinite(Number(data.checkedHour)) ? Number(data.checkedHour) : -1;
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
        dayChange: quote.dayChange,
        dayChangeRatio: quote.dayChangeRatio,
        volume: quote.volume,
        market: quote.market || '',
        source: quote.source || '',
      };
    });
    storageSet(activeKeys.quotes, JSON.stringify({
      savedDay: state.quoteCheckedDay,
      checkedHour: state.quoteCheckedHour,
      quotes: saved,
    }));
  }

  function forgetQuote(ticker) {
    delete state.quotes[ticker];
    persistQuotes();
  }

  function loadMap(key) {
    var data = readJson(key);
    return data && typeof data === 'object' ? data : {};
  }

  function loadNames() {
    var data = readJson(activeKeys.names);
    if (!data || typeof data !== 'object') return;
    state.names = {
      savedDay: typeof data.savedDay === 'string' ? data.savedDay : '',
      map: data.map && typeof data.map === 'object' ? data.map : {},
    };
  }

  function loadSort() {
    var data = readJson(activeKeys.sort);
    var allowed = {
      ticker: true, shares: true, avgCost: true, price: true, volume: true,
      market: true, cost: true, pl: true, plPct: true,
    };
    return {
      key: data && allowed[data.key] ? data.key : '',
      dir: data && data.dir === 'desc' ? 'desc' : 'asc',
    };
  }

  function loadChartPrefs() {
    var data = readJson(activeKeys.chart);
    if (!data) return;
    if (data.range === '1m' || data.range === '6m' || data.range === '1y') state.range = data.range;
    if (data.style === 'candle' || data.style === 'line') state.chartStyle = data.style;
  }

  function persistChartPrefs() {
    storageSet(activeKeys.chart, JSON.stringify({ range: state.range, style: state.chartStyle }));
  }

  function loadIndexView() {
    var data = readJson(activeKeys.indexView);
    if (!data) return;
    if (data.tab === 'vix' || data.tab === 'taiex') state.indexTab = data.tab;
    if (data.range === '1m' || data.range === '6m' || data.range === '1y') state.indexRange = data.range;
  }

  function persistIndexView() {
    storageSet(activeKeys.indexView, JSON.stringify({ tab: state.indexTab, range: state.indexRange }));
  }

  function priceOf(ticker) {
    var quote = state.quotes[ticker];
    if (!quote || quote.error || !Number.isFinite(quote.price)) return null;
    return quote.price;
  }

  function visibleHoldings() {
    return Portfolio.sortHoldings(state.holdings, state.quotes, state.sort);
  }

  function renderSummary() {
    if (shareMode && shareError) {
      setPlainFigure('sum-market', '—');
      setPlainFigure('sum-cost', '—');
      setPlainFigure('sum-pl', '—');
      setPlainFigure('sum-pct', '—');
      byId('sum-note').textContent = '';
      return;
    }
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
      notes.push('還有 ' + summary.missing + ' 檔沒有股價。總成本已包含每一檔；總市值與損益會等全部都有股價再計算。');
    }
    var dates = [];
    state.holdings.forEach(function (holding) {
      var quote = state.quotes[holding.ticker];
      if (quote && quote.datetime && Number.isFinite(quote.price)) dates.push(quote.datetime);
    });
    var unique = dates.filter(function (date, index) { return dates.indexOf(date) === index; });
    if (unique.length === 1) notes.push('報價日期 ' + unique[0] + '。');
    else if (unique.length > 1) notes.push('各檔報價日期不完全相同，上市與上櫃的更新時間不一樣。');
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
    var caption = quoteCaption(quote);
    if (caption) {
      var name = document.createElement('div');
      name.className = 'sub';
      name.textContent = caption;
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

  function quoteCaption(quote) {
    if (!quote || quote.error) return '';
    var bits = [];
    if (quote.name) bits.push(quote.name);
    var label = TwPrices.marketLabel(quote.market);
    if (label) bits.push(label);
    return bits.join(' · ');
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
    if (Number.isFinite(quote.dayChange) || Number.isFinite(quote.dayChangeRatio)) {
      var day = document.createElement('div');
      var direction = Number.isFinite(quote.dayChange) ? quote.dayChange : quote.dayChangeRatio;
      day.className = 'sub ' + signClass(direction);
      var changeText = Number.isFinite(quote.dayChange) ? formatSignedMoney(quote.dayChange) : '';
      var pctText = Number.isFinite(quote.dayChangeRatio) ? formatPct(quote.dayChangeRatio) : '';
      day.textContent = [changeText, pctText ? '（' + pctText + '）' : ''].filter(Boolean).join('');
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
    [['buy', '加碼'], ['sell', '減碼'], ['edit', '編輯'], ['delete', '刪除']].forEach(function (pair) {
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
    var empty = state.holdings.length === 0 || !!(shareMode && shareError);
    if (shareMode && !shareError) byId('empty-state').textContent = '這份分享沒有持股。';
    byId('holdings-table').hidden = state.holdings.length === 0;
    byId('empty-state').hidden = state.holdings.length !== 0 || !!(shareMode && shareError);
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
    document.querySelectorAll('#stock-ranges [data-range]').forEach(function (button) {
      var on = button.dataset.range === state.range;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function renderStyleButtons() {
    document.querySelectorAll('[data-style]').forEach(function (button) {
      var on = button.dataset.style === state.chartStyle;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function renderIndexTabs() {
    document.querySelectorAll('[data-index]').forEach(function (button) {
      var on = button.dataset.index === state.indexTab;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('[data-index-range]').forEach(function (button) {
      var on = button.dataset.indexRange === state.indexRange;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var showVix = state.indexTab === 'vix';
    byId('index-taiex').hidden = showVix;
    byId('index-vix').hidden = !showVix;
  }

  function renderSortIndicators() {
    var key = state.sort.key;
    var dir = state.sort.dir === 'desc' ? 'desc' : 'asc';
    document.querySelectorAll('.sort-btn').forEach(function (button) {
      var on = button.dataset.sort === key;
      var arrow = button.querySelector('.arrow');
      if (arrow) arrow.textContent = on ? (dir === 'asc' ? '▲' : '▼') : '';
      var cellHeader = button.closest('th');
      if (cellHeader) cellHeader.setAttribute('aria-sort', on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none');
    });
    byId('sort-key').value = key || '';
    byId('sort-flip').textContent = dir === 'desc' ? '由大到小' : '由小到大';
    byId('sort-flip').disabled = !key;
  }

  function themeColors() {
    var style = getComputedStyle(document.body);
    return {
      up: style.getPropertyValue('--up').trim() || '#c62828',
      down: style.getPropertyValue('--down').trim() || '#0b7a43',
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
    var ok = ChartView.renderPie(byId('pie-chart'), slices, { currency: 'TWD' });
    note.hidden = ok;
    if (!ok) note.textContent = '圓餅圖沒有載入。請檢查網路後重新整理。';
  }

  function render() {
    renderSummary();
    renderHoldings();
    renderRefreshButton();
    renderRangeButtons();
    renderStyleButtons();
    renderIndexTabs();
    renderPie();
    if (state.chartPoints && state.selectedId && !byId('chart-panel').hidden) drawChart(state.chartPoints);
  }

  function replaceHolding(next) {
    state.holdings = state.holdings.map(function (item) {
      return item.id === next.id ? next : item;
    });
  }

  function shouldAutoRefresh() {
    if (!state.holdings.length) return false;
    var today = TwPrices.taipeiToday();
    var hour = TwPrices.taipeiHour();
    if (state.quoteCheckedDay !== today) return true;
    if (hour >= 15 && state.quoteCheckedHour < 15) return true;
    return false;
  }

  function rememberNames(quote, code) {
    var info = state.names.map && state.names.map[code];
    if (!info) return quote;
    if (!quote.name && info.name) quote.name = info.name;
    if (!quote.market && info.market) quote.market = info.market;
    return quote;
  }

  async function refreshQuotes(manual) {
    var epoch = quoteEpoch;
    var list = state.holdings.map(function (item) { return item.ticker; });
    if (!list.length) {
      if (manual) setStatus('還沒有持股可以更新。');
      return;
    }
    if (!manual && !shouldAutoRefresh()) return;
    if (state.loadingPrices) return;

    state.loadingPrices = true;
    renderRefreshButton();
    setStatus('正在讀取上市行情…');
    var listedError = '';
    var listed = { byCode: {} };
    try {
      var snapshot = await TwPrices.fetchListedSnapshot();
      if (epoch !== quoteEpoch) return;
      if (snapshot.error && !Object.keys(snapshot.byCode).length) listedError = snapshot.error;
      else listed = snapshot;
    } catch (error) {
      listedError = error.message || '連不上證交所。';
    }

    var pending = [];
    list.forEach(function (code) {
      var row = listed.byCode[code];
      if (row) {
        state.quotes[code] = rememberNames(TwPrices.quoteFromDaily(row), code);
      } else {
        pending.push(code);
      }
    });
    persistQuotes();
    renderSummary();
    renderHoldings();
    renderPie();

    var limited = '';
    var today = TwPrices.taipeiToday();
    for (var i = 0; i < pending.length; i += 1) {
      var code = pending[i];
      var cached = state.series[code];
      if (!manual && cached && cached.savedDay === today && cached.points && cached.points.length) {
        state.quotes[code] = rememberNames(TwPrices.quoteFromPoints(cached.points, {
          name: cached.name,
          market: cached.market,
          source: 'finmind',
        }), code);
        continue;
      }
      setStatus('上市行情已讀取。正在查其餘 ' + (i + 1) + '/' + pending.length + '（' + code + '）…');
      var series = await TwPrices.fetchFinMindPrices(code, TwPrices.rangeStart('1y', today));
      if (epoch !== quoteEpoch) return;
      if (series.limited) {
        limited = series.error;
        if (!state.quotes[code]) state.quotes[code] = { error: series.error };
        break;
      }
      if (series.points && series.points.length) {
        var info = state.names.map[code] || {};
        state.series[code] = {
          savedDay: today,
          points: series.points,
          name: info.name || '',
          market: info.market || 'tpex',
        };
        state.quotes[code] = rememberNames(TwPrices.quoteFromPoints(series.points, {
          name: info.name || '',
          market: info.market || 'tpex',
          source: 'finmind',
        }), code);
      } else if (!state.quotes[code] || state.quotes[code].error) {
        state.quotes[code] = {
          error: listedError && pending.length === list.length
            ? listedError
            : '找不到 ' + code + '。請確認是上市或上櫃代號。',
        };
      }
      persistSeries();
      persistQuotes();
      renderSummary();
      renderHoldings();
      renderPie();
    }

    var gotPrice = list.some(function (code) {
      return state.quotes[code] && !state.quotes[code].error && Number.isFinite(state.quotes[code].price);
    });
    if (gotPrice || !listedError) {
      state.quoteCheckedDay = today;
      state.quoteCheckedHour = TwPrices.taipeiHour();
    }
    persistQuotes();
    persistSeries();
    state.loadingPrices = false;
    renderRefreshButton();
    render();
    setStatus(limited || summarizeRefresh(list, listedError));
    if (state.selectedId) showChart();
    var missed = state.holdings.some(function (holding) {
      return list.indexOf(holding.ticker) === -1;
    });
    if (missed) refreshQuotes(true);
  }

  function summarizeRefresh(list, listedError) {
    var errors = list.filter(function (code) { return state.quotes[code] && state.quotes[code].error; });
    var ok = list.length - errors.length;
    if (errors.length === 0) return '已更新 ' + ok + ' 檔股價。';
    if (ok === 0 && listedError) return listedError;
    return '已更新 ' + ok + ' 檔，另外 ' + errors.length + ' 檔沒有抓到。';
  }

  function persistSeries() {
    storageSet(activeKeys.series, JSON.stringify(state.series));
  }

  function persistMonths() {
    storageSet(activeKeys.months, JSON.stringify(state.months));
  }

  function persistIndexMonths() {
    storageSet(activeKeys.indexMonths, JSON.stringify(state.indexMonths));
  }

  function drawChart(points) {
    state.chartPoints = points;
    var colors = themeColors();
    var ok = ChartView.render(byId('price-chart'), points, {
      style: state.chartStyle,
      upColor: colors.up,
      downColor: colors.down,
      priceFormatter: function (price) {
        return TwHoldings.formatTwd(price);
      },
      slot: 'price',
    });
    if (!ok) {
      byId('chart-message').textContent = '圖表套件沒有載入。請檢查網路後重新整理。';
      return;
    }
    var kind = state.chartStyle === 'candle' ? 'K 線' : '收盤價';
    byId('chart-message').textContent = '共 ' + points.length + ' 個交易日的' + kind + '。下方長條是每日成交量（股）。';
  }

  async function showChart() {
    var token = ++chartToken;
    var holdingRange = state.range;
    var holding = findHolding(state.selectedId);
    var panel = byId('chart-panel');
    if (!holding) {
      panel.hidden = true;
      ChartView.clear('price');
      return;
    }
    panel.hidden = false;
    renderRangeButtons();
    var quote = state.quotes[holding.ticker];
    byId('chart-title').textContent = holding.ticker + ' 歷史股價';
    byId('chart-sub').textContent = quoteCaption(quote) || '每日收盤價';
    byId('price-chart').setAttribute('aria-label', holding.ticker + ' 的歷史收盤價');
    byId('chart-message').textContent = '正在載入走勢…';

    var result = await loadStockSeries(holding.ticker, state.range, function (message) {
      if (token === chartToken) byId('chart-message').textContent = message;
    });
    if (token !== chartToken || state.selectedId !== holding.id || state.range !== holdingRange) return;
    if (result.error) {
      byId('chart-message').textContent = result.error;
      ChartView.clear('price');
      state.chartPoints = null;
      return;
    }
    var today = TwPrices.taipeiToday();
    var points = TwPrices.slicePoints(result.points, state.range, today);
    if (!points.length) {
      byId('chart-message').textContent = '這段時間沒有歷史價格。';
      return;
    }
    if (result.name && (!quote || !quote.name)) {
      state.quotes[holding.ticker] = Object.assign({}, state.quotes[holding.ticker] || {}, { name: result.name });
      byId('chart-sub').textContent = result.name;
      renderHoldings();
    }
    drawChart(points);
  }

  async function loadStockSeries(code, range, onProgress) {
    var today = TwPrices.taipeiToday();
    var quote = state.quotes[code];
    var useTwse = quote && quote.source === 'twse';
    if (!quote || quote.error) {
      try {
        var snapshot = await TwPrices.fetchListedSnapshot();
        if (snapshot.byCode && snapshot.byCode[code]) useTwse = true;
      } catch (error) {
        useTwse = false;
      }
    }
    if (useTwse) {
      var months = TwPrices.monthsForRange(range, today);
      var parts = [];
      var name = quote && quote.name ? quote.name : '';
      for (var i = 0; i < months.length; i += 1) {
        var key = code + '|' + months[i].slice(0, 6);
        var cached = state.months[key];
        var fresh = cached && cached.points && cached.points.length &&
          (!TwPrices.isCurrentMonth(months[i], today) || cached.savedDay === today);
        if (fresh) {
          parts.push(cached.points);
          if (cached.name) name = cached.name;
          continue;
        }
        if (onProgress) onProgress('正在跟證交所要 ' + months[i].slice(0, 4) + '/' + months[i].slice(4, 6) + '（' + (i + 1) + '/' + months.length + '）…');
        try {
          var month = await TwPrices.fetchStockMonth(code, months[i]);
          if (month.error && i === months.length - 1 && !parts.length) {
            return loadFinmindSeries(code, onProgress);
          }
          if (!month.error) {
            state.months[key] = { savedDay: today, points: month.points, name: month.name || name };
            if (month.name) name = month.name;
            parts.push(month.points);
            persistMonths();
          }
        } catch (error) {
          if (!parts.length) return { error: error.message || '走勢暫時載入失敗。', points: [] };
        }
      }
      return { error: null, points: TwPrices.mergePoints(parts), name: name };
    }
    return loadFinmindSeries(code, onProgress);
  }

  async function loadFinmindSeries(code, onProgress) {
    var today = TwPrices.taipeiToday();
    var cached = state.series[code];
    if (cached && cached.savedDay === today && cached.points && cached.points.length) {
      return { error: null, points: cached.points, name: cached.name || '' };
    }
    if (onProgress) onProgress('正在讀取日成交…');
    var series = await TwPrices.fetchFinMindPrices(code, TwPrices.rangeStart('1y', today));
    if (series.error) return { error: series.error, points: [] };
    if (!series.points.length) return { error: '找不到 ' + code + ' 的歷史價格。', points: [] };
    var info = state.names.map[code] || {};
    state.series[code] = {
      savedDay: today,
      points: series.points,
      name: info.name || '',
      market: info.market || 'tpex',
    };
    persistSeries();
    return { error: null, points: series.points, name: info.name || '' };
  }

  function hideChart() {
    chartToken += 1;
    state.selectedId = null;
    state.chartPoints = null;
    byId('chart-panel').hidden = true;
    ChartView.clear('price');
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

  async function loadIndex() {
    var token = ++indexToken;
    var range = state.indexRange;
    if (state.indexTab !== 'taiex') return;
    var today = TwPrices.taipeiToday();
    var months = TwPrices.monthsForRange(range, today);
    var parts = [];
    byId('index-message').textContent = months.length > 2 ? '第一次看比較長的區間，要逐月跟證交所要資料。' : '正在載入加權指數…';
    for (var i = 0; i < months.length; i += 1) {
      if (token !== indexToken || state.indexTab !== 'taiex' || state.indexRange !== range) return;
      var id = months[i].slice(0, 6);
      var cached = state.indexMonths[id];
      var fresh = cached && cached.points && cached.points.length &&
        (!TwPrices.isCurrentMonth(months[i], today) || cached.savedDay === today);
      if (fresh) {
        parts.push(cached.points);
        continue;
      }
      byId('index-message').textContent = '加權指數載入中 ' + (i + 1) + '/' + months.length + '…';
      try {
        var month = await TwPrices.fetchIndexMonth(months[i]);
        if (token !== indexToken) return;
        if (month.error) {
          byId('index-message').textContent = month.error;
          if (!parts.length) return;
          continue;
        }
        state.indexMonths[id] = { savedDay: today, points: month.points };
        persistIndexMonths();
        parts.push(month.points);
      } catch (error) {
        if (token !== indexToken) return;
        byId('index-message').textContent = error.message || '加權指數暫時載入失敗。';
        if (!parts.length) return;
      }
    }
    if (token !== indexToken) return;
    var all = TwPrices.mergePoints(parts);
    var points = TwPrices.slicePoints(all, range, today);
    renderIndexChart(points, all);
  }

  function renderIndexChart(points, all) {
    var latest = all && all.length ? all[all.length - 1] : null;
    var prev = all && all.length > 1 ? all[all.length - 2] : null;
    var stats = byId('index-stats');
    stats.replaceChildren();
    if (latest) {
      var change = prev ? latest.close - prev.close : null;
      var ratio = prev && prev.close ? change / prev.close : null;
      stats.append(document.createTextNode('收盤 ' + formatIndex(latest.close) + '　'));
      if (change != null) {
        var span = document.createElement('span');
        span.className = signClass(change);
        span.textContent = formatPlain(change) + '（' + formatPct(ratio) + '）';
        stats.appendChild(span);
      }
      stats.append(document.createTextNode('　' + latest.date));
    }
    if (!points.length) {
      byId('index-message').textContent = '這段時間沒有加權指數。';
      ChartView.clear('index');
      return;
    }
    var colors = themeColors();
    var ok = ChartView.render(byId('index-chart'), points, {
      style: 'line',
      upColor: colors.up,
      downColor: colors.down,
      priceFormatter: function (price) {
        return Number(price).toLocaleString('zh-TW', { maximumFractionDigits: 2 });
      },
      hideVolume: true,
      slot: 'index',
    });
    byId('index-message').textContent = ok
      ? '共 ' + points.length + ' 個交易日。這是發行量加權股價指數本身，不是期貨。'
      : '圖表套件沒有載入。請檢查網路後重新整理。';
  }

  function namesAreStale() {
    if (!state.names.savedDay || !state.names.map || !Object.keys(state.names.map).length) return true;
    var today = Date.parse(TwPrices.taipeiToday() + 'T00:00:00Z');
    var saved = Date.parse(state.names.savedDay + 'T00:00:00Z');
    if (!Number.isFinite(today) || !Number.isFinite(saved)) return true;
    return (today - saved) / 86400000 >= 7;
  }

  async function ensureNames() {
    if (!namesAreStale()) {
      applyNames();
      return;
    }
    var result = await TwPrices.fetchFinMindNames();
    if (result.limited || result.error || !Object.keys(result.map).length) return;
    state.names = { savedDay: TwPrices.taipeiToday(), map: result.map };
    storageSet(activeKeys.names, JSON.stringify(state.names));
    applyNames();
  }

  function applyNames() {
    var changed = false;
    Object.keys(state.quotes).forEach(function (code) {
      var quote = state.quotes[code];
      var info = state.names.map[code];
      if (!quote || quote.error || !info) return;
      if (!quote.name && info.name) {
        quote.name = info.name;
        changed = true;
      }
      if (!quote.market && info.market) {
        quote.market = info.market;
        changed = true;
      }
    });
    if (changed) {
      persistQuotes();
      render();
    }
  }

  function openAdd() {
    if (shareMode) return;
    byId('add-error').textContent = '';
    byId('add-form').reset();
    byId('add-dialog').showModal();
    byId('add-ticker').focus();
  }

  function openBuy(id) {
    if (shareMode) return;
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
    if (shareMode) return;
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
    if (shareMode) return;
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
    if (shareMode) return;
    var holding = findHolding(id);
    if (!holding) return;
    var ok = await askConfirm('確定刪除 ' + holding.ticker + '？刪掉後只能再自己新增，這個網站沒有雲端備份。');
    if (!ok) return;
    state.holdings = state.holdings.filter(function (item) { return item.id !== id; });
    forgetQuote(holding.ticker);
    if (state.selectedId === id) hideChart();
    persistHoldings();
    syncCsvEditor(false);
    render();
    setStatus('已刪除 ' + holding.ticker + '。');
  }

  function downloadTemplate() {
    var blob = new Blob([TwHoldings.csvTemplate()], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = '台股持股範本.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function loadCsvOpen() {
    return storageGet(activeKeys.csvOpen) === '1';
  }

  // 收合時只留標題列。展開或收合都會記住，而且不會改到美股頁的同一項設定。
  function setCsvOpen(open) {
    if (shareMode) return;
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

  function syncCsvEditor(force) {
    var next = TwHoldings.holdingsToCsv(state.holdings);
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
      text = '文字已修改，尚未儲存。按「套用」會先顯示預覽；按「還原成目前持股」可放棄修改。';
    } else if (state.holdings.length === 0) {
      text = '目前沒有持股。請在標題下一列貼上資料，例如 2330,1000,580。成本欄是每股平均成本，單位是新台幣（NT$）。';
    } else {
      text = '這段文字與目前儲存的持股相同。成本欄是每股平均成本，單位是新台幣（NT$）。';
    }
    if (note.textContent !== text) note.textContent = text;
  }

  function copyCsvText() {
    var area = byId('csv-text');
    var text = area.value;
    var button = byId('csv-copy');
    var settled = false;

    function markCopied() {
      if (settled) return;
      settled = true;
      setStatus('已複製持股 CSV。');
      button.textContent = '已複製';
      byId('csv-editor-note').textContent = '已複製到剪貼簿。';
      window.setTimeout(function () {
        if (button.textContent === '已複製') button.textContent = '複製';
        renderCsvEditorNote();
      }, 2500);
    }

    function fallback() {
      if (settled) return;
      var start = area.selectionStart;
      var end = area.selectionEnd;
      area.focus();
      area.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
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

  function selectedImportMode() {
    var node = document.querySelector('input[name="import-mode"]:checked');
    return node && node.value === 'replace' ? 'replace' : 'merge';
  }

  function renderImportPreview() {
    var importMode = selectedImportMode();
    var prepared = TwHoldings.prepareImport(state.importText);
    var rows = prepared.rows || [];
    var valid = rows.filter(function (row) { return row.errors.length === 0; }).length;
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
    byId('import-summary').textContent = prepared.error
      ? prepared.error
      : '可匯入 ' + valid + ' 筆，略過 ' + (rows.length - valid) + ' 筆。有問題的列不會寫進清單。';

    var preview = byId('import-preview');
    preview.replaceChildren();
    var labels = ['列', '代號', '股數', '每股成本', '檢查'];
    rows.forEach(function (row) {
      var tr = document.createElement('tr');
      if (row.errors.length) tr.className = 'row-bad';
      [String(row.line), row.ticker || '—', row.shares == null ? '—' : formatShares(row.shares),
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
    document.querySelector('input[name="import-mode"][value="merge"]').checked = true;
    renderImportPreview();
    byId('import-dialog').showModal();
  }

  function bindEvents() {
    byId('holder-name').addEventListener('input', function () {
      if (shareMode) return;
      state.holder = byId('holder-name').value;
      renderHolder();
      scheduleHolderSave();
    });
    byId('holder-name').addEventListener('change', function () {
      if (shareMode) return;
      if (holderTimer) {
        clearTimeout(holderTimer);
        holderTimer = null;
      }
      state.holder = DriveSync.cleanHolder(byId('holder-name').value);
      renderHolder({ force: true });
      persistHolder();
    });
    byId('add-open').addEventListener('click', openAdd);
    byId('add-cancel').addEventListener('click', function () { byId('add-dialog').close(); });
    byId('add-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (shareMode) return;
      var ticker = byId('add-ticker').value;
      var shares = readNumber(byId('add-shares').value);
      var cost = readNumber(byId('add-cost').value);
      if (shares == null || cost == null) {
        byId('add-error').textContent = '請填寫股數和每股成本，而且要是數字。';
        return;
      }
      try {
        state.holdings = TwHoldings.addHolding(state.holdings, ticker, shares, cost);
      } catch (error) {
        byId('add-error').textContent = error.message;
        return;
      }
      persistHoldings();
      byId('add-dialog').close();
      syncCsvEditor(false);
      render();
      var symbol = TwHoldings.normalizeCode(ticker);
      setStatus('已加入 ' + symbol + '。');
      refreshQuotes(true);
    });

    byId('buy-cancel').addEventListener('click', function () { byId('buy-dialog').close(); });
    byId('buy-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (shareMode) return;
      var holding = findHolding(state.buyId);
      if (!holding) return;
      var shares = readNumber(byId('buy-shares').value);
      var price = readNumber(byId('buy-price').value);
      if (shares == null || price == null) {
        byId('buy-error').textContent = '請填寫買進股數和價格。';
        return;
      }
      try {
        replaceHolding(TwHoldings.applyBuy(holding, shares, price));
      } catch (error) {
        byId('buy-error').textContent = error.message;
        return;
      }
      persistHoldings();
      byId('buy-dialog').close();
      syncCsvEditor(false);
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
      if (shareMode) return;
      var holding = findHolding(state.sellId);
      if (!holding) return;
      var shares = readNumber(byId('sell-shares').value);
      if (shares == null) {
        byId('sell-error').textContent = '請填寫賣出股數。';
        return;
      }
      var preview;
      try {
        preview = TwHoldings.applySell(holding, shares);
      } catch (error) {
        byId('sell-error').textContent = error.message;
        state.sellConfirmRemove = false;
        byId('sell-warn').hidden = true;
        byId('sell-submit').textContent = '確認減碼';
        return;
      }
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
      syncCsvEditor(false);
      render();
    });

    byId('edit-cancel').addEventListener('click', function () { byId('edit-dialog').close(); });
    byId('edit-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (shareMode) return;
      var holding = findHolding(state.editId);
      if (!holding) return;
      var shares = readNumber(byId('edit-shares').value);
      var cost = readNumber(byId('edit-cost').value);
      if (shares == null || cost == null) {
        byId('edit-error').textContent = '請填寫股數和每股成本。';
        return;
      }
      try {
        replaceHolding(TwHoldings.applyEdit(holding, shares, cost));
      } catch (error) {
        byId('edit-error').textContent = error.message;
        return;
      }
      persistHoldings();
      byId('edit-dialog').close();
      syncCsvEditor(false);
      render();
      setStatus('已更新 ' + holding.ticker + ' 的股數與成本。');
    });

    byId('confirm-form').addEventListener('submit', function (event) {
      event.preventDefault();
      finishConfirm(true);
      byId('confirm-dialog').close();
    });
    byId('confirm-no').addEventListener('click', function () {
      finishConfirm(false);
      byId('confirm-dialog').close();
    });
    byId('confirm-dialog').addEventListener('close', function () { finishConfirm(false); });

    byId('holdings-body').addEventListener('click', function (event) {
      var row = event.target.closest('tr');
      if (!row || !row.dataset.id) return;
      var button = event.target.closest('button[data-action]');
      if (button) {
        var action = button.dataset.action;
        if (shareMode && action !== 'chart') return;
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

    byId('csv-toggle').addEventListener('click', function () {
      setCsvOpen(!state.csvOpen);
    });
    byId('refresh-btn').addEventListener('click', function () { refreshQuotes(true); });
    byId('share-btn').addEventListener('click', copyShareLink);
    byId('share-copy').addEventListener('click', copyShownShareLink);
    byId('logout-clear').addEventListener('click', function () { finishLogout('clear'); });
    byId('logout-keep').addEventListener('click', function () { finishLogout('keep'); });
    byId('logout-cancel').addEventListener('click', function () { finishLogout('cancel'); });
    byId('logout-dialog').addEventListener('close', function () {
      if (!logoutChoice) return;
      var done = logoutChoice;
      logoutChoice = null;
      done('cancel');
    });
    byId('template-btn').addEventListener('click', downloadTemplate);
    byId('import-btn').addEventListener('click', function () { byId('csv-file').click(); });
    byId('csv-file').addEventListener('change', async function (event) {
      if (shareMode) {
        event.target.value = '';
        return;
      }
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

    byId('csv-text').addEventListener('input', renderCsvEditorNote);
    byId('csv-copy').addEventListener('click', copyCsvText);
    byId('csv-reload').addEventListener('click', function () {
      syncCsvEditor(true);
      setStatus('已還原成目前儲存的持股。');
    });
    byId('csv-apply').addEventListener('click', function () {
      if (shareMode) return;
      var text = byId('csv-text').value;
      if (text.length > 1000000) {
        setStatus('文字太長了，請只保留持股清單。');
        return;
      }
      openImport(text);
    });

    document.querySelectorAll('input[name="import-mode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        state.importReplaceArmed = false;
        renderImportPreview();
      });
    });
    byId('import-cancel').addEventListener('click', function () { byId('import-dialog').close(); });
    byId('import-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (shareMode) return;
      var importMode = selectedImportMode();
      var prepared = TwHoldings.prepareImport(state.importText);
      var validRows = (prepared.rows || []).filter(function (row) { return row.errors.length === 0; });
      if (validRows.length === 0) return;
      if (importMode === 'replace' && !state.importReplaceArmed) {
        state.importReplaceArmed = true;
        renderImportPreview();
        return;
      }
      state.holdings = TwHoldings.importHoldings(state.holdings, prepared.rows, importMode);
      persistHoldings();
      byId('import-dialog').close();
      syncCsvEditor(true);
      render();
      setStatus('已套用 ' + validRows.length + ' 筆，正在更新股價…');
      refreshQuotes(true);
    });

    byId('holdings-table').querySelector('thead').addEventListener('click', function (event) {
      var button = event.target.closest('[data-sort]');
      if (!button) return;
      var key = button.dataset.sort;
      if (state.sort.key === key) state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      else state.sort = { key: key, dir: 'asc' };
      storageSet(activeKeys.sort, JSON.stringify(state.sort));
      renderHoldings();
    });
    byId('sort-key').addEventListener('change', function () {
      state.sort = { key: byId('sort-key').value, dir: 'asc' };
      storageSet(activeKeys.sort, JSON.stringify(state.sort));
      renderHoldings();
    });
    byId('sort-flip').addEventListener('click', function () {
      if (!state.sort.key) return;
      state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      storageSet(activeKeys.sort, JSON.stringify(state.sort));
      renderHoldings();
    });

    document.querySelector('.style-buttons').addEventListener('click', function (event) {
      var button = event.target.closest('[data-style]');
      if (!button) return;
      state.chartStyle = button.dataset.style === 'candle' ? 'candle' : 'line';
      persistChartPrefs();
      renderStyleButtons();
      if (state.chartPoints) drawChart(state.chartPoints);
    });
    byId('stock-ranges').addEventListener('click', function (event) {
      var button = event.target.closest('[data-range]');
      if (!button) return;
      state.range = button.dataset.range;
      persistChartPrefs();
      renderRangeButtons();
      showChart();
    });

    document.querySelector('.index-tabs').addEventListener('click', function (event) {
      var button = event.target.closest('[data-index]');
      if (!button) return;
      state.indexTab = button.dataset.index === 'vix' ? 'vix' : 'taiex';
      persistIndexView();
      renderIndexTabs();
      if (state.indexTab === 'taiex') loadIndex();
    });
    byId('index-ranges').addEventListener('click', function (event) {
      var button = event.target.closest('[data-index-range]');
      if (!button) return;
      state.indexRange = button.dataset.indexRange;
      persistIndexView();
      renderIndexTabs();
      loadIndex();
    });
  }

  function hideShareEditing() {
    ['holder-row', 'drive-panel', 'csv-panel', 'add-open', 'template-btn', 'import-btn'].forEach(function (id) {
      byId(id).hidden = true;
    });
    byId('holder-name').disabled = true;
    byId('csv-text').readOnly = true;
    var head = document.querySelector('#holdings-table thead .col-actions');
    if (head) head.hidden = true;
  }

  function showShareBanner() {
    byId('share-banner').hidden = false;
    var stamp = shareGeneratedAt ? TwShare.formatStamp(shareGeneratedAt) : '';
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
      lede.textContent = '這是一份唯讀分享。股價、總市值、損益和加權指數會用公開資料更新，不會改到你自己的台股清單。';
    }
    var notes = document.querySelectorAll('.site-footer p');
    if (notes.length) {
      notes[notes.length - 1].textContent = '分享檢視不會讀取或寫入這台瀏覽器的台股清單（鍵名 stock-tracker.tw.），也不會連結 Google 雲端硬碟。';
    }
    if (shareError) byId('share-btn').disabled = true;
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

  function copyShownShareLink() {
    var url = byId('share-url-box').value;
    if (!url) return;
    copyPlainText(url).then(function (ok) {
      if (ok) showToast('已複製分享連結');
      else byId('share-result-note').textContent = '無法自動複製。連結已選取，請長按後按「拷貝」。';
    });
  }

  function copyShareLink() {
    if (shareMode && shareError) return;
    var button = byId('share-btn');
    button.disabled = true;
    TwShare.encodeShare({
      holder: state.holder,
      holdings: state.holdings,
      generatedAt: new Date().toISOString(),
    }).then(function (token) {
      var url = TwShare.buildUrl(location.href, token);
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

  function decodeAndShow(token) {
    TwShare.decodeShare(token).then(function (decoded) {
      if (!decoded.ok) {
        shareError = decoded.error || TwShare.GENERIC_ERROR;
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
      if (shareError) {
        setStatus(shareError);
        if (state.indexTab === 'taiex') loadIndex();
        return;
      }
      var quoteJob = state.holdings.length && shouldAutoRefresh() ? refreshQuotes(false) : Promise.resolve();
      quoteJob.then(function () {
        if (state.indexTab === 'taiex') loadIndex();
      });
      ensureNames();
    }).catch(function () {
      shareError = TwShare.GENERIC_ERROR;
      state.holdings = [];
      state.holder = '';
      showShareBanner();
      render();
      renderHolder({ force: true });
      setStatus(shareError);
    });
  }

  function startNormal() {
    var session = Accounts.readSession(accountStore(), 'tw');
    activateAccount(session ? session.id : Accounts.LOCAL_ID);
    if (session && session.name) pendingDisplayName = session.name;
    showAccountLabel(session);
    Accounts.adoptLegacyPlaintext(accountStore(), 'tw', accountId);
    if (accountId !== Accounts.LOCAL_ID) Accounts.adoptLocalBucket(accountStore(), 'tw', accountId);
    state.holdings = loadHoldings();
    loadHolder();
    maybeDefaultHolder();
    loadQuotesBundle();
    state.months = loadMap(activeKeys.months);
    state.indexMonths = loadMap(activeKeys.indexMonths);
    state.series = loadMap(activeKeys.series);
    loadNames();
    state.sort = loadSort();
    loadChartPrefs();
    loadIndexView();
    bindEvents();
    setCsvOpen(loadCsvOpen());
    syncCsvEditor(true);
    render();
    renderHolder({ force: true });
    mountDrive();
    var quoteJob = state.holdings.length && shouldAutoRefresh() ? refreshQuotes(false) : Promise.resolve();
    if (state.holdings.length && !shouldAutoRefresh() && Object.keys(state.quotes).length) {
      setStatus('目前顯示上次存下的股價。');
    }
    quoteJob.then(function () {
      if (state.indexTab === 'taiex') loadIndex();
    });
    ensureNames();
  }

  function init() {
    var peeked = TwShare.peekHash(location.hash);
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
