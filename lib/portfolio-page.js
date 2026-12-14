// 單一頁面的持股畫面。計算用原本的 portfolio.js / tw/holdings.js，
// 股價用 prices.js / tw/prices.js。編輯中的變更會寫回 Firestore；
// 唯讀時可以看已存的價格和圖，若這台瀏覽器查得到，也只更新畫面、不寫回。
import {
  addPosition,
  applyQuote,
  asEngineHolding,
  buyMore,
  carryQuote,
  cleanPoints,
  editPosition,
  priceOf,
  quoteRecord,
  sellSome,
  sliceSeries,
} from './portfolio-bridge.js?v=20261210-2';
import { recognizeScreenshot, SHOT_ERRORS, compareTrades, planCheckedTrades, resolveTwNames, isTwCode, appendTwCodeChooser, explainShotError } from './screenshot.js?v=20261210-2';

const US_INDEXES = [
  ['FOREXCOM:DJI', '道瓊'],
  ['PEPPERSTONE:NAS100', '那斯達克'],
  ['FOREXCOM:SPXUSD', '標普 500'],
  ['CAPITALCOM:VIX', 'VIX'],
];

function byId(id) {
  return document.getElementById(id);
}

function engineFor(market) {
  return market === 'tw' ? globalThis.TwHoldings : globalThis.Portfolio;
}

function money(value, market) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (market === 'tw' && globalThis.TwHoldings) return globalThis.TwHoldings.formatTwd(n);
  const sign = n < 0 ? '-' : '';
  const amount = Math.abs(n).toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sign + 'US$' + amount;
}

function signedMoney(value, market) {
  if (!Number.isFinite(Number(value))) return '—';
  const text = money(value, market);
  return Number(value) > 0 ? '+' + text.replace(/^-/, '') : text;
}

function pct(ratio) {
  if (!Number.isFinite(ratio)) return '—';
  return new Intl.NumberFormat('zh-TW', {
    style: 'percent',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: 'exceptZero',
  }).format(ratio);
}

function signClass(value) {
  if (value > 0) return 'gain';
  if (value < 0) return 'loss';
  return 'flat';
}

function cell(label, text, className) {
  const td = document.createElement('td');
  td.dataset.label = label;
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

function todayKey(market) {
  if (market === 'tw' && globalThis.TwPrices) return globalThis.TwPrices.taipeiToday();
  return globalThis.Portfolio.todayKey(new Date());
}

function prefsKey(pageId, name) {
  return 'nwb.' + name + '.' + pageId;
}

export function mountPortfolio(actions) {
  const state = {
    pageId: '',
    market: 'us',
    name: '',
    editing: false,
    holdings: [],
    live: null,
    series: {},
    liveSeries: {},
    selected: '',
    range: '1y',
    style: 'line',
    sort: { key: 'ticker', dir: 'asc' },
    busy: false,
    importRows: null,
    importMode: 'merge',
    trade: null,
    intradayTimer: null,
    flowPage: '',
    names: {},
    namesLoaded: false,
    shotRows: null,
    shotChecked: {},
  };

  function shown() {
    return state.live || state.holdings;
  }

  function seriesOf(symbol) {
    return state.liveSeries[symbol] || state.series[symbol] || null;
  }

  function setNote(message, isError) {
    const el = byId('price-note');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('trouble', Boolean(isError && message));
  }

  function colors() {
    const style = getComputedStyle(document.body);
    return {
      up: style.getPropertyValue('--up').trim() || '#0b7a43',
      down: style.getPropertyValue('--down').trim() || '#c62828',
    };
  }

  function applyColor() {
    const saved = localStorage.getItem('nwb.color');
    const mode = saved === 'red-up' || saved === 'green-up'
      ? saved
      : (state.market === 'tw' ? 'red-up' : 'green-up');
    document.body.classList.toggle('theme-tw', mode === 'red-up');
    document.body.classList.toggle('theme-us', mode !== 'red-up');
    const select = byId('color-mode');
    if (select) select.value = mode;
    return colors();
  }

  function loadSort() {
    try {
      const saved = JSON.parse(localStorage.getItem(prefsKey(state.pageId, 'sort')) || 'null');
      if (saved && saved.key) state.sort = { key: saved.key, dir: saved.dir === 'desc' ? 'desc' : 'asc' };
    } catch (error) {
      state.sort = { key: 'ticker', dir: 'asc' };
    }
  }

  function persistSort() {
    localStorage.setItem(prefsKey(state.pageId, 'sort'), JSON.stringify(state.sort));
    const select = byId('sort-key');
    if (select) select.value = state.sort.key + ':' + state.sort.dir;
  }

  async function commit(list, removedSymbol) {
    if (!state.editing) {
      state.live = list;
      render();
      setNote('這次的變動只在這台瀏覽器。要寫進頁面請先按「編輯」。', true);
      return false;
    }
    const ok = await actions.saveHoldings(list);
    if (!ok) return false;
    state.live = null;
    if (removedSymbol) await actions.deleteSeries(removedSymbol);
    return true;
  }

  function renderSummary() {
    const rows = shown().map(asEngineHolding);
    const summary = globalThis.Portfolio.summarize(rows, priceOf(shown()));
    byId('sum-cost').textContent = money(summary.totalCost, state.market);
    if (summary.missing > 0) {
      byId('sum-market').textContent = '待更新';
      byId('sum-pl').textContent = '待更新';
      byId('sum-pct').textContent = '待更新';
      byId('sum-note').textContent = '還有 ' + summary.missing + ' 檔沒有股價，總市值和總損益先不計算，避免用少掉的市值去減全部成本。';
      return;
    }
    byId('sum-market').textContent = money(summary.totalMarket, state.market);
    byId('sum-pl').textContent = signedMoney(summary.pl, state.market);
    byId('sum-pl').className = 'figure ' + signClass(summary.pl);
    byId('sum-pct').textContent = pct(summary.plPct);
    byId('sum-pct').className = 'figure ' + signClass(summary.plPct);
    byId('sum-note').textContent = '';
  }

  function renderTable() {
    const rows = shown();
    const quotes = quoteRecord(rows);
    const sorted = globalThis.Portfolio.sortHoldings(rows.map(asEngineHolding), quotes, state.sort);
    const body = byId('holdings-body');
    body.replaceChildren();
    byId('holdings-empty').hidden = sorted.length !== 0;
    byId('holdings-table').hidden = sorted.length === 0;
    sorted.forEach((engineRow) => {
      const holding = rows.find((item) => item.symbol === engineRow.ticker) || {
        symbol: engineRow.ticker,
        shares: engineRow.shares,
        cost: engineRow.avgCost,
      };
      const stats = globalThis.Portfolio.positionStats(engineRow, priceOf([holding])(holding.symbol));
      const tr = document.createElement('tr');
      if (state.selected === holding.symbol) tr.className = 'is-selected';
      tr.addEventListener('click', (event) => {
        if (event.target.closest('button')) return;
        state.selected = holding.symbol;
        renderTable();
        showChart(holding.symbol);
      });
      const ticker = document.createElement('td');
      ticker.className = 'ticker';
      ticker.dataset.label = '代號';
      const strong = document.createElement('strong');
      strong.className = 'symbol';
      strong.textContent = holding.symbol;
      ticker.append(strong);
      const company = companyName(holding.symbol);
      if (company) {
        const name = document.createElement('span');
        name.className = 'ticker-name';
        name.textContent = company;
        ticker.append(name);
      }
      tr.append(ticker);
      tr.append(cell('股數', String(holding.shares), ''));
      tr.append(cell('每股成本', money(holding.cost, state.market), ''));
      tr.append(cell('股價', Number.isFinite(holding.price) ? money(holding.price, state.market) : '—', ''));
      tr.append(cell('當日成交量', globalThis.Portfolio.formatVolume(holding.volume), ''));
      tr.append(cell('市值', stats.market == null ? '—' : money(stats.market, state.market), ''));
      tr.append(cell('成本', money(stats.cost, state.market), ''));
      tr.append(cell('損益', stats.pl == null ? '—' : signedMoney(stats.pl, state.market), stats.pl == null ? '' : signClass(stats.pl)));
      tr.append(cell('報酬率', stats.plPct == null ? '—' : pct(stats.plPct), stats.plPct == null ? '' : signClass(stats.plPct)));
      const actions = document.createElement('td');
      actions.className = 'actions';
      actions.dataset.label = '操作';
      if (state.editing) {
        [['加碼', 'buy'], ['減碼', 'sell'], ['編輯', 'edit'], ['刪除', 'delete']].forEach(([label, kind]) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = kind === 'delete' ? 'btn small danger' : 'btn small';
          button.textContent = label;
          button.addEventListener('click', () => openTrade(kind, holding));
          actions.append(button);
        });
      }
      tr.append(actions);
      body.append(tr);
    });
    byId('holdings-table').querySelectorAll('th[data-sort]').forEach((th) => {
      const key = th.dataset.sort;
      const mark = state.sort.key === key ? (state.sort.dir === 'asc' ? ' ▲' : ' ▼') : '';
      th.textContent = th.dataset.label + mark;
    });
  }

  function renderPie() {
    const slices = globalThis.Portfolio.pieSlices(shown().map(asEngineHolding), priceOf(shown()));
    const note = byId('pie-note');
    if (!slices.length) {
      note.textContent = '有股價之後，這裡會顯示每一檔佔總市值的比例。小於 2% 會合併成其他。';
      globalThis.ChartView.clearPie();
      return;
    }
    note.textContent = '小於 2% 的切片合併成其他。';
    globalThis.ChartView.renderPie(byId('pie-chart'), slices, {
      currency: state.market === 'tw' ? 'TWD' : 'USD',
    });
  }

  function renderChrome() {
    const editing = state.editing;
    byId('add-open').hidden = !editing;
    byId('import-btn').hidden = !editing;
    byId('csv-panel').hidden = !editing;
    byId('delete-page-open').hidden = !editing;
    byId('rename-open').hidden = !editing;
    byId('shot-open').hidden = !editing;
    byId('shot-save').hidden = !editing;
    byId('cost-mode-field').hidden = state.market !== 'us';
    const hasKey = state.market === 'tw' || Boolean(actions.getApiKey());
    const hasPrice = shown().some((item) => Number.isFinite(item.price));
    byId('refresh-btn').disabled = state.busy || !hasKey;
    if (!hasKey && !hasPrice) {
      setNote('美股股價需要這台瀏覽器的 Twelve Data 金鑰。編輯者更新之後，上次的價格會留在這一頁，沒有金鑰也能看。');
    } else if (!hasKey && hasPrice) {
      setNote('現在顯示的是編輯者上次更新時存下的股價和圖。這台瀏覽器沒有金鑰，不能自己重查。');
    } else if (editing) {
      setNote('按「更新股價」會把價格存進這一頁。點一列看圖時，圖也會存下來，沒有金鑰的人看得到。');
    } else {
      setNote('可以按「更新股價」在這台瀏覽器重查。沒有解鎖時不會寫回頁面。');
    }
    renderSummary();
    renderTable();
    renderPie();
    renderIndexes();
    if (state.editing) fillCsv();
  }

  function fillCsv() {
    const box = byId('csv-text');
    if (!box || document.activeElement === box) return;
    box.value = engineFor(state.market).holdingsToCsv(shown().map(asEngineHolding));
  }

  function renderIndexes() {
    const tabs = byId('index-tabs');
    tabs.replaceChildren();
    if (state.market === 'us') {
      byId('index-heading').textContent = '大盤指數';
      byId('index-widget').hidden = false;
      byId('index-chart').hidden = true;
      const saved = localStorage.getItem(prefsKey(state.pageId, 'index')) || 'FOREXCOM:DJI';
      US_INDEXES.forEach(([symbol, label]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn small' + (symbol === saved ? ' is-active' : '');
        button.textContent = label;
        button.addEventListener('click', () => {
          localStorage.setItem(prefsKey(state.pageId, 'index'), symbol);
          mountTradingView(symbol);
          renderIndexes();
        });
        tabs.append(button);
      });
      if (!byId('index-widget').childElementCount) mountTradingView(saved);
      return;
    }
    byId('index-heading').textContent = '加權指數';
    byId('index-widget').hidden = true;
    byId('index-chart').hidden = false;
    ['today', '1m', '6m', '1y'].forEach((range) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn small' + (state.range === range ? ' is-active' : '');
      button.textContent = range === 'today' ? '今日' : range === '1m' ? '1個月' : range === '6m' ? '6個月' : '1年';
      button.addEventListener('click', () => {
        state.range = range;
        tabs.querySelectorAll('button').forEach((item) => {
          item.classList.toggle('is-active', item === button);
        });
        showTaiex();
      });
      tabs.append(button);
    });
  }

  function mountTradingView(symbol) {
    const host = byId('index-widget');
    host.replaceChildren();
    const container = document.createElement('div');
    container.className = 'tradingview-widget-container';
    const widget = document.createElement('div');
    widget.className = 'tradingview-widget-container__widget';
    container.append(widget);
    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.async = true;
    script.textContent = JSON.stringify({
      autosize: true,
      symbol: symbol,
      interval: 'D',
      timezone: 'America/New_York',
      theme: 'light',
      style: '1',
      locale: 'zh_TW',
      allow_symbol_change: false,
      hide_volume: true,
      support_host: 'https://www.tradingview.com',
    });
    container.append(script);
    const shield = document.createElement('div');
    shield.className = 'wheel-shield';
    shield.title = '滾輪用來捲動頁面';
    shield.addEventListener('wheel', (event) => {
      window.scrollBy({ top: event.deltaY, left: event.deltaX });
      event.preventDefault();
    }, { passive: false });
    host.append(container, shield);
  }

  async function showTaiex() {
    syncIntradayTimer();
    if (state.range === 'today') {
      await showTaiexIntraday();
      return;
    }
    const today = todayKey('tw');
    const cached = seriesOf('TAIEX');
    if (cached && cached.day === today && cached.points && cached.points.length) {
      drawIndex(sliceSeries(cached.points, state.range, today));
      return;
    }
    byId('index-message').textContent = '正在讀取加權指數…';
    const months = globalThis.TwPrices.monthsForRange(state.range, today);
    const lists = [];
    try {
      for (let i = 0; i < months.length; i += 1) {
        byId('index-message').textContent = '加權指數載入中 ' + (i + 1) + '/' + months.length + '…';
        const month = await globalThis.TwPrices.fetchIndexMonth(months[i]);
        if (month.points) lists.push(month.points);
      }
    } catch (error) {
      console.error(error);
      byId('index-message').textContent = error.message || '加權指數暫時載入失敗。';
      return;
    }
    const points = cleanPoints(globalThis.TwPrices.mergePoints(lists));
    if (state.editing && points.length) await actions.saveSeries('TAIEX', points, today);
    else state.liveSeries = Object.assign({}, state.liveSeries, { TAIEX: { day: today, points: points } });
    drawIndex(sliceSeries(points, state.range, today));
  }

  function drawIndex(points, extra) {
    const paint = colors();
    const ok = globalThis.ChartView.render(byId('index-chart'), points, {
      style: 'line',
      slot: 'index',
      hideVolume: true,
      wheelZoom: false,
      visibleRange: extra && extra.visibleRange,
      upColor: paint.up,
      downColor: paint.down,
      pricePrefix: '',
    });
    byId('index-message').textContent = ok
      ? (extra && extra.message) || '發行量加權股價指數，不是期貨。滾輪會捲動頁面，不會把圖放大。'
      : '這段時間沒有加權指數。';
  }

  async function showTaiexIntraday() {
    const clock = globalThis.TwPrices.taipeiClock();
    byId('index-message').textContent = '正在讀取今日加權指數…';
    try {
      const parsed = await globalThis.TwPrices.fetchLatestIntraday(clock.yyyymmdd);
      if (!parsed.points || !parsed.points.length) {
        byId('index-message').textContent = parsed.error || '最近沒有盤中加權指數。';
        return;
      }
      const when = parsed.date.slice(0, 4) + '/' + parsed.date.slice(4, 6) + '/' + parsed.date.slice(6, 8);
      drawIndex(parsed.points, {
        visibleRange: parsed.bounds,
        message: '今日盤中，' + when + '，每分鐘一點，橫軸 09:00–13:30。交易時間內大約每分鐘更新。滾輪捲動頁面。',
      });
    } catch (error) {
      console.error(error);
      byId('index-message').textContent = error.message || '今日加權指數暫時載入失敗。';
    }
  }

  function syncIntradayTimer() {
    if (state.intradayTimer) {
      clearInterval(state.intradayTimer);
      state.intradayTimer = null;
    }
    if (state.market !== 'tw' || state.range !== 'today') return;
    if (!globalThis.TwPrices.inTaiexSession()) return;
    state.intradayTimer = setInterval(() => {
      if (state.market === 'tw' && state.range === 'today' && globalThis.TwPrices.inTaiexSession()) {
        showTaiexIntraday();
      }
    }, 60000);
  }

  async function showChart(symbol) {
    byId('chart-panel').hidden = false;
    byId('chart-title').textContent = symbol;
    const today = todayKey(state.market);
    const cached = seriesOf(symbol);
    if (cached && cached.points && cached.points.length && (cached.day === today || !canFetch())) {
      drawChart(sliceSeries(cached.points, state.range, today));
      if (cached.day !== today && !canFetch()) {
        byId('chart-message').textContent = '這是 ' + cached.day + ' 存下的圖。要看最新的，需要金鑰或由編輯者更新。';
      }
      if (cached.day === today || !canFetch()) return;
    }
    if (!canFetch()) {
      byId('chart-message').textContent = '還沒有存下這張圖。美股需要 Twelve Data 金鑰，或等編輯者點開後存下來。';
      return;
    }
    byId('chart-message').textContent = '正在讀取 ' + symbol + ' 的日線…';
    let points = [];
    if (state.market === 'us') {
      const history = await globalThis.Prices.fetchDailyHistory(symbol, actions.getApiKey(), '1y');
      if (history.error) {
        byId('chart-message').textContent = history.error;
        return;
      }
      points = cleanPoints(history.points);
    } else {
      points = await loadTwSeries(symbol, today);
    }
    if (!points.length) {
      byId('chart-message').textContent = '這段時間沒有歷史價格。';
      return;
    }
    if (state.editing) await actions.saveSeries(symbol, points, today);
    else state.liveSeries = Object.assign({}, state.liveSeries, { [symbol]: { day: today, points: points } });
    drawChart(sliceSeries(points, state.range, today));
  }

  async function loadTwSeries(symbol, today) {
    const months = globalThis.TwPrices.monthsForRange('1y', today);
    const first = await globalThis.TwPrices.fetchStockMonth(symbol, months[months.length - 1]);
    if (first.points && first.points.length) {
      const lists = [first.points];
      for (let i = 0; i < months.length - 1; i += 1) {
        const month = await globalThis.TwPrices.fetchStockMonth(symbol, months[i]);
        if (month.points) lists.push(month.points);
      }
      return cleanPoints(globalThis.TwPrices.mergePoints(lists));
    }
    const fin = await globalThis.TwPrices.fetchFinMindPrices(symbol, globalThis.TwPrices.rangeStart('1y', today));
    return cleanPoints(fin.points || []);
  }

  function canFetch() {
    return state.market === 'tw' || Boolean(actions.getApiKey());
  }

  function drawChart(points) {
    const paint = colors();
    const ok = globalThis.ChartView.render(byId('price-chart'), points, {
      style: state.style,
      upColor: paint.up,
      downColor: paint.down,
      pricePrefix: state.market === 'tw' ? 'NT$' : 'US$',
      slot: 'price',
    });
    const kind = state.style === 'candle' ? 'K 線' : '收盤價';
    byId('chart-message').textContent = ok ? kind + '，下方是成交量。' : '圖表套件沒有載入。請檢查網路後重新整理。';
  }

  async function refreshPrices() {
    if (state.busy) return;
    const list = shown();
    if (!list.length) {
      setNote('還沒有持股可以更新。', true);
      return;
    }
    if (!canFetch()) {
      setNote('請先把 Twelve Data 金鑰存在這台瀏覽器。', true);
      return;
    }
    state.busy = true;
    renderChrome();
    let next = list.slice();
    try {
      if (state.market === 'us') {
        const quotes = await globalThis.Prices.fetchQuotes(list.map((item) => item.symbol), actions.getApiKey(), {
          onProgress: (done, total) => setNote(globalThis.Portfolio.refreshProgressText(done, total)),
        });
        list.forEach((item) => {
          const quote = quotes[item.symbol];
          if (quote && !quote.error) next = applyQuote(next, item.symbol, quote);
        });
        setNote(globalThis.Prices.summarizeQuoteResult(quotes, list.map((item) => item.symbol)));
      } else {
        setNote('正在讀取上市行情…');
        const snapshot = await globalThis.TwPrices.fetchListedSnapshot();
        const pending = [];
        list.forEach((item) => {
          const row = snapshot.byCode && snapshot.byCode[item.symbol];
          if (row) next = applyQuote(next, item.symbol, globalThis.TwPrices.quoteFromDaily(row));
          else pending.push(item.symbol);
        });
        const today = todayKey('tw');
        for (let i = 0; i < pending.length; i += 1) {
          const symbol = pending[i];
          setNote('正在查其餘 ' + (i + 1) + '/' + pending.length + '（' + symbol + '）…');
          const series = await globalThis.TwPrices.fetchFinMindPrices(symbol, globalThis.TwPrices.rangeStart('1y', today));
          if (series.points && series.points.length) {
            const points = cleanPoints(series.points);
            const quote = globalThis.TwPrices.quoteFromPoints(points, {});
            if (quote) next = applyQuote(next, symbol, quote);
            if (state.editing) await actions.saveSeries(symbol, points, today);
          }
        }
        setNote('已更新台股股價。');
      }
    } catch (error) {
      console.error(error);
      setNote(error.message || '更新股價失敗。', true);
    }
    state.busy = false;
    if (state.editing) {
      const ok = await actions.saveHoldings(next);
      if (ok) state.live = null;
    } else {
      state.live = next;
    }
    render();
  }

  function companyName(symbol) {
    if (state.market !== 'tw' || !symbol) return '';
    return state.names[symbol] || '';
  }

  function showCompanyHint(symbol) {
    const hint = byId('trade-company');
    if (!hint) return;
    const company = companyName(symbol);
    hint.textContent = company;
    hint.hidden = !company;
  }

  function openTrade(kind, holding) {
    state.trade = { kind: kind, symbol: holding ? holding.symbol : '' };
    const dialog = byId('trade-dialog');
    const title = { add: '新增持股', buy: '加碼', sell: '減碼', edit: '編輯', delete: '刪除' }[kind];
    const label = holding ? holding.symbol + (companyName(holding.symbol) ? ' ' + companyName(holding.symbol) : '') : '';
    byId('trade-title').textContent = label ? title + ' ' + label : title;
    byId('trade-symbol-row').hidden = kind !== 'add';
    byId('trade-shares-row').hidden = kind === 'delete';
    byId('trade-cost-row').hidden = kind === 'delete' || kind === 'sell';
    byId('trade-cost-label').textContent = kind === 'buy' ? '這次買進價格' : '每股成本';
    byId('trade-symbol').value = '';
    showCompanyHint(holding ? holding.symbol : '');
    byId('trade-shares').value = holding && kind === 'edit' ? String(holding.shares) : '';
    byId('trade-cost').value = holding && kind === 'edit' ? String(holding.cost) : '';
    byId('trade-error').textContent = '';
    byId('trade-submit').textContent = kind === 'delete' ? '刪除' : '確定';
    dialog.showModal();
  }

  async function submitTrade(event) {
    event.preventDefault();
    const trade = state.trade;
    if (!trade) return;
    const engine = engineFor(state.market);
    const list = shown();
    let result;
    if (trade.kind === 'add') {
      result = addPosition(list, byId('trade-symbol').value, byId('trade-shares').value, byId('trade-cost').value, engine);
    } else if (trade.kind === 'buy') {
      result = buyMore(list, trade.symbol, byId('trade-shares').value, byId('trade-cost').value, engine);
    } else if (trade.kind === 'sell') {
      result = sellSome(list, trade.symbol, byId('trade-shares').value, engine);
    } else if (trade.kind === 'edit') {
      result = editPosition(list, trade.symbol, byId('trade-shares').value, byId('trade-cost').value, engine);
    } else {
      result = { list: list.filter((item) => item.symbol !== trade.symbol), removedSymbol: trade.symbol };
    }
    if (result.error) {
      byId('trade-error').textContent = result.error;
      return;
    }
    const removed = result.removed || trade.kind === 'delete' ? (result.removedSymbol || trade.symbol) : '';
    const ok = await commit(result.list, removed);
    if (ok || !state.editing) byId('trade-dialog').close();
  }

  function openImport() {
    byId('import-error').textContent = '';
    byId('import-preview').replaceChildren();
    byId('import-apply').disabled = true;
    state.importRows = null;
    byId('import-dialog').showModal();
  }

  function previewImport(text) {
    const engine = engineFor(state.market);
    const mode = state.market === 'us' && byId('cost-total').checked ? 'total' : 'unit';
    const prepared = state.market === 'us' ? engine.prepareImport(text, mode) : engine.prepareImport(text);
    const host = byId('import-preview');
    host.replaceChildren();
    if (prepared.error) {
      byId('import-error').textContent = prepared.error;
      byId('import-apply').disabled = true;
      return;
    }
    state.importRows = prepared.rows;
    const bad = prepared.rows.filter((row) => row.errors && row.errors.length).length;
    const plan = engine.planImport(shown().map(asEngineHolding), prepared.rows, state.importMode);
    if (plan.error) {
      byId('import-error').textContent = plan.error;
      byId('import-apply').disabled = true;
    } else {
      byId('import-error').textContent = bad ? '有 ' + bad + ' 列不會匯入。' : '';
      byId('import-apply').disabled = prepared.rows.every((row) => row.errors && row.errors.length);
    }
    if (!plan.error && plan.summary.length && state.importMode === 'merge') {
      const list = document.createElement('ul');
      list.className = 'import-summary';
      plan.summary.forEach((line) => {
        const item = document.createElement('li');
        item.textContent = line;
        list.append(item);
      });
      host.append(list);
    }
    const table = document.createElement('table');
    table.className = 'preview-table';
    prepared.rows.forEach((row) => {
      const tr = document.createElement('tr');
      if (row.errors && row.errors.length) tr.className = 'row-bad';
      const name = document.createElement('td');
      name.textContent = row.ticker || '（空白）';
      const detail = document.createElement('td');
      detail.textContent = row.errors && row.errors.length
        ? row.errors.join(' ')
        : (row.side === 'sell' ? ('賣出 ' + row.shares + ' 股') : (row.shares + ' 股，每股 ' + row.avgCost));
      tr.append(name, detail);
      table.append(tr);
    });
    host.append(table);
    byId('import-apply').disabled = byId('import-apply').disabled || prepared.rows.every((row) => row.errors && row.errors.length);
  }

  async function applyImport() {
    if (!state.importRows) return;
    const engine = engineFor(state.market);
    try {
      const nextEngine = engine.importHoldings(shown().map(asEngineHolding), state.importRows, state.importMode);
      if (nextEngine.length > 30) {
        byId('import-error').textContent = '最多 30 檔。';
        return;
      }
      const next = nextEngine.map((item) => carryQuote(shown().find((row) => row.symbol === item.ticker), item));
      const ok = await commit(next);
      if (ok) byId('import-dialog').close();
    } catch (error) {
      byId('import-error').textContent = error.message || '沒有匯入。';
    }
  }

  function download(filename, text) {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  function render() {
    applyColor();
    renderChrome();
    if (state.selected) showChart(state.selected);
    else byId('chart-panel').hidden = true;
  }

  async function ensureTwNames() {
    if (state.market !== 'tw' || state.namesLoaded) return;
    let cached = null;
    try {
      cached = globalThis.TwPrices.unpackNameCache(
        localStorage.getItem(globalThis.TwPrices.TW_NAME_CACHE_KEY),
        Date.now()
      );
    } catch (error) {
      cached = null;
    }
    if (cached) {
      state.names = cached;
      state.namesLoaded = true;
      renderTable();
      if (state.shotRows && byId('shot-dialog').open) reapplyShotNames();
      return;
    }
    try {
      const result = await globalThis.TwPrices.fetchFinMindNames();
      if (!result || result.error || !result.map) return;
      const names = globalThis.TwPrices.namesOnly(result.map);
      if (!Object.keys(names).length) return;
      state.names = names;
      state.namesLoaded = true;
      try {
        localStorage.setItem(
          globalThis.TwPrices.TW_NAME_CACHE_KEY,
          globalThis.TwPrices.packNameCache(names, Date.now())
        );
      } catch (error) {
        console.error(error);
      }
      if (state.market === 'tw') {
        renderTable();
        if (state.shotRows && byId('shot-dialog').open) reapplyShotNames();
      }
    } catch (error) {
      console.error(error);
    }
  }

  function update(next) {
    const switched = next.pageId !== state.pageId;
    state.pageId = next.pageId;
    state.market = next.market;
    state.name = next.name || '';
    state.editing = Boolean(next.editing);
    state.holdings = Array.isArray(next.holdings) ? next.holdings : [];
    if (next.series) state.series = next.series;
    if (switched) {
      state.live = null;
      state.liveSeries = {};
      state.selected = '';
      state.range = '6m';
      state.flowPage = '';
      state.shotRows = null;
      state.shotChecked = {};
      const shotDialog = byId('shot-dialog');
      if (shotDialog.open) shotDialog.close();
      loadSort();
      byId('index-widget').replaceChildren();
    }
    render();
    if (switched && state.market === 'tw') showTaiex();
    else syncIntradayTimer();
    loadTwFlow();
    ensureTwNames();
  }

  function formatFlowAmount(value) {
    if (!Number.isFinite(value)) return '—';
    const sign = value > 0 ? '+' : value < 0 ? '−' : '';
    const abs = Math.abs(value);
    if (abs >= 100000000) {
      return sign + (abs / 100000000).toLocaleString('zh-TW', { maximumFractionDigits: 2 }) + ' 億元';
    }
    return sign + abs.toLocaleString('zh-TW') + ' 元';
  }

  function formatCompactDate(yyyymmdd) {
    const text = String(yyyymmdd || '');
    if (text.length !== 8) return '';
    return text.slice(0, 4) + '/' + text.slice(4, 6) + '/' + text.slice(6, 8);
  }

  function fillFlow(inst, margin) {
    const list = byId('flow-list');
    list.replaceChildren();
    [['外資', inst.foreign], ['投信', inst.trust], ['自營商', inst.dealer]].forEach(([label, value]) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = label;
      const amount = document.createElement('strong');
      amount.textContent = formatFlowAmount(value);
      amount.className = signClass(value);
      li.append(name, amount);
      list.append(li);
    });
    byId('flow-date').textContent = inst.date ? '買賣超日期 ' + formatCompactDate(inst.date) + '。金額是買賣差額。' : '';
    if (margin && margin.error) {
      byId('margin-line').textContent = margin.error;
      byId('margin-line').className = 'figure';
      byId('margin-date').textContent = '';
    } else if (margin) {
      const change = margin.change;
      const sign = change > 0 ? '+' : change < 0 ? '−' : '';
      byId('margin-line').textContent = sign + Math.abs(change).toLocaleString('zh-TW') + ' 張';
      byId('margin-line').className = 'figure ' + signClass(change);
      byId('margin-date').textContent = '融資餘額增減（今日餘額減前日餘額），日期 ' + formatCompactDate(margin.date) + '。';
    }
    const trouble = (inst && inst.error) || '';
    byId('flow-status').textContent = trouble;
  }

  async function loadTwFlow() {
    const box = byId('tw-flow');
    if (!box) return;
    if (state.market !== 'tw') {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (state.flowPage === state.pageId) return;
    state.flowPage = state.pageId;
    byId('flow-status').textContent = '正在讀取三大法人和融資…';
    try {
      const inst = await globalThis.TwPrices.fetchInstitutional();
      const margin = await globalThis.TwPrices.fetchMarginChange();
      if (state.market !== 'tw') return;
      fillFlow(inst, margin);
      if (!inst.error && !margin.error) byId('flow-status').textContent = '';
    } catch (error) {
      console.error(error);
      byId('flow-status').textContent = error.message || '暫時讀不到證交所資料。';
    }
  }

  function reapplyShotNames() {
    if (!state.shotRows || !byId('shot-dialog').open) return;
    if (state.market === 'tw') state.shotRows = resolveTwNames(state.shotRows, state.names || {});
    paintShot(state.shotRows);
  }

  function paintShot(rows) {
    const body = byId('shot-body');
    body.replaceChildren();
    rows.forEach((row, index) => {
      const tr = document.createElement('tr');
      const ticker = document.createElement('td');
      ticker.className = 'ticker';
      if (row.unresolved) {
        appendTwCodeChooser(ticker, row, state.names, (code) => {
          const next = String(code || '').trim().toUpperCase();
          if (!isTwCode(next)) return;
          state.shotRows[index].symbol = next;
          state.shotRows[index].unresolved = false;
          delete state.shotRows[index].candidates;
          paintShot(state.shotRows);
        });
      } else {
        const strong = document.createElement('strong');
        strong.className = 'symbol';
        strong.textContent = row.symbol;
        ticker.append(strong);
        const company = companyName(row.symbol) || row.name;
        if (company) {
          const name = document.createElement('span');
          name.className = 'ticker-name';
          name.textContent = company;
          ticker.append(name);
        }
      }
      const sideCell = document.createElement('td');
      sideCell.dataset.label = '買/賣';
      const select = document.createElement('select');
      select.className = 'shot-side';
      [['buy', '買'], ['sell', '賣']].forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        select.append(option);
      });
      select.value = row.side === 'sell' ? 'sell' : 'buy';
      select.classList.toggle('loss', select.value === 'sell');
      select.addEventListener('change', () => {
        state.shotRows[index].side = select.value;
        select.classList.toggle('loss', select.value === 'sell');
        refreshShotCompare();
      });
      sideCell.append(select);
      const sharesCell = document.createElement('td');
      sharesCell.dataset.label = '股數';
      const sharesInput = document.createElement('input');
      sharesInput.type = 'number';
      sharesInput.min = '0';
      sharesInput.step = 'any';
      sharesInput.inputMode = 'decimal';
      sharesInput.value = String(row.shares);
      sharesInput.setAttribute('aria-label', row.symbol + ' 股數');
      sharesInput.addEventListener('input', () => {
        const next = Number(sharesInput.value);
        if (Number.isFinite(next) && next > 0) state.shotRows[index].shares = next;
        refreshShotCompare();
      });
      sharesCell.append(sharesInput);
      const priceCell = document.createElement('td');
      priceCell.dataset.label = '價格';
      const priceInput = document.createElement('input');
      priceInput.type = 'number';
      priceInput.min = '0';
      priceInput.step = 'any';
      priceInput.inputMode = 'decimal';
      priceInput.value = row.price == null ? '' : String(row.price);
      priceInput.setAttribute('aria-label', row.symbol + ' 價格');
      priceInput.addEventListener('input', () => {
        const text = priceInput.value.trim();
        state.shotRows[index].price = text === '' ? null : Number(text);
        refreshShotCompare();
      });
      priceCell.append(priceInput);
      const removeCell = document.createElement('td');
      removeCell.dataset.label = '操作';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn small';
      remove.textContent = '移除';
      remove.addEventListener('click', () => {
        state.shotRows.splice(index, 1);
        paintShot(state.shotRows);
        byId('shot-table').hidden = state.shotRows.length === 0;
        byId('shot-status').textContent = state.shotRows.length
          ? '這是預覽，還沒有改這一頁的持股。'
          : '這張截圖裡沒有讀到持股。';
      });
      removeCell.append(remove);
      tr.append(ticker, sideCell, sharesCell, priceCell, removeCell);
      body.append(tr);
    });
    byId('shot-table').hidden = rows.length === 0;
    refreshShotCompare();
  }

  function refreshShotCompare() {
    const box = byId('shot-compare');
    const items = compareTrades(
      shown().map(asEngineHolding),
      state.shotRows || [],
      engineFor(state.market).planImport,
      (value) => money(value, state.market)
    );
    box.replaceChildren();
    box.hidden = items.length === 0;
    const checked = state.shotChecked;
    items.forEach((item) => {
      if (checked[item.symbol] == null) checked[item.symbol] = true;
      const article = document.createElement('article');
      const label = document.createElement('label');
      label.className = 'shot-check';
      const boxInput = document.createElement('input');
      boxInput.type = 'checkbox';
      boxInput.checked = checked[item.symbol] !== false;
      boxInput.addEventListener('change', () => {
        checked[item.symbol] = boxInput.checked;
        syncShotSave(items);
      });
      const title = document.createElement('span');
      const company = companyName(item.symbol);
      title.textContent = company ? item.symbol + ' ' + company : item.symbol;
      label.append(boxInput, title);
      const original = document.createElement('p');
      original.textContent = '原本 ' + item.originalText;
      const merged = document.createElement('p');
      merged.textContent = item.warning ? item.warning : ('合併後 ' + item.mergedText);
      if (item.warning) merged.className = 'shot-warn';
      article.append(label, original, merged);
      box.append(article);
    });
    Object.keys(checked).forEach((symbol) => {
      if (!items.some((item) => item.symbol === symbol)) delete checked[symbol];
    });
    syncShotSave(items);
    byId('shot-body').querySelectorAll('tr').forEach((tr, index) => {
      const row = (state.shotRows || [])[index];
      const match = row && items.find((item) => item.symbol === row.symbol);
      let warn = tr.querySelector('.shot-warn');
      if (match && match.warning) {
        if (!warn) {
          warn = document.createElement('p');
          warn.className = 'shot-warn';
          tr.querySelector('td.ticker').append(warn);
        }
        warn.textContent = match.warning;
      } else if (warn) {
        warn.remove();
      }
    });
  }

  function syncShotSave(items) {
    const button = byId('shot-save');
    const chosen = (items || []).filter((item) => state.shotChecked[item.symbol] !== false);
    const blocked = chosen.some((item) => item.warning);
    button.disabled = !state.editing || chosen.length === 0 || blocked;
  }

  async function applyShot() {
    if (!state.editing) return;
      const existing = shown().map(asEngineHolding);
      const items = compareTrades(existing, state.shotRows || [], engineFor(state.market).planImport, (value) => money(value, state.market));
    const checked = items.filter((item) => state.shotChecked[item.symbol] !== false).map((item) => item.symbol);
    const blocked = items.find((item) => checked.indexOf(item.symbol) !== -1 && item.warning);
    if (blocked) {
      byId('shot-error').textContent = explainShotError(blocked.warning).message;
      byId('shot-save').disabled = true;
      return;
    }
    const plan = planCheckedTrades(existing, state.shotRows || [], checked, engineFor(state.market).planImport);
    if (plan.error) {
      byId('shot-error').textContent = explainShotError(plan.error).message;
      byId('shot-save').disabled = true;
      return;
    }
    if (plan.holdings.length > 30) {
      byId('shot-error').textContent = '最多 30 檔。';
      return;
    }
    const confirmed = window.confirm('要把勾選的成交寫進這一頁的持股嗎？買進會加權平均，賣出只減股數。');
    if (!confirmed) return;
    const previous = shown();
    const next = plan.holdings.map((item) => carryQuote(previous.find((row) => row.symbol === item.ticker), item));
    const removed = previous.filter((row) => !next.some((item) => item.symbol === row.symbol));
    const ok = await commit(next);
    if (!ok) return;
    for (const row of removed) await actions.deleteSeries(row.symbol);
    state.shotRows = null;
    state.shotChecked = {};
    byId('shot-dialog').close();
    state.holdings = next;
    state.live = null;
    render();
  }

  function showShotProblem(message, raw) {
    byId('shot-error').textContent = message || '';
    const detail = byId('shot-error-detail');
    const rawBox = byId('shot-error-raw');
    const extra = raw && raw !== message ? raw : '';
    rawBox.textContent = extra;
    detail.hidden = !extra;
    if (!extra) detail.open = false;
  }

  async function readShot(files) {
    if (!state.editing) return;
    const list = Array.from(files || []).filter(Boolean);
    const dialog = byId('shot-dialog');
    state.shotRows = null;
    state.shotChecked = {};
    byId('shot-body').replaceChildren();
    byId('shot-table').hidden = true;
    byId('shot-compare').replaceChildren();
    byId('shot-compare').hidden = true;
    byId('shot-save').disabled = true;
    showShotProblem('', '');
    if (!dialog.open) dialog.showModal();
    const button = byId('shot-open');
    button.disabled = true;
    const rows = [];
    const notes = [];
    const raws = [];
    try {
      for (let index = 0; index < list.length; index += 1) {
        const file = list[index];
        byId('shot-status').textContent = '正在辨識第 ' + (index + 1) + ' / ' + list.length + ' 張…';
        const result = await recognizeScreenshot(file, {
          apiKey: actions.getGeminiKey(),
          market: state.market,
        });
        if (!dialog.open) return;
        if (result.error) {
          const explained = explainShotError(result.error);
          notes.push((file.name || '截圖') + '：' + explained.message);
          if (explained.raw) raws.push(explained.raw);
          continue;
        }
        if (!result.rows.length) {
          notes.push((file.name || '截圖') + '：沒有讀到任何交易，請確認截圖清楚、有包含股票和股數。');
          continue;
        }
        rows.push(...result.rows);
      }
      if (!dialog.open) return;
      const ready = state.market === 'tw' ? resolveTwNames(rows, state.names || {}) : rows;
      state.shotRows = ready;
      paintShot(ready);
      showShotProblem(notes.join('\n'), raws.join('\n\n'));
      byId('shot-status').textContent = ready.length
        ? '這是預覽，按「確認寫入」才會改持股。'
        : '沒有讀到任何交易，請確認截圖清楚、有包含股票和股數。';
    } catch (error) {
      console.error(error);
      if (dialog.open) {
        const explained = explainShotError(error && error.message);
        showShotProblem(explained.message, explained.raw);
        byId('shot-status').textContent = '';
      }
    } finally {
      button.disabled = false;
    }
  }

  byId('add-open').addEventListener('click', () => openTrade('add', null));
  byId('refresh-btn').addEventListener('click', refreshPrices);
  byId('template-btn').addEventListener('click', () => {
    const name = state.market === 'tw' ? '台股持股範本.csv' : '持股範本.csv';
    download(name, engineFor(state.market).csvTemplate());
  });
  byId('export-btn').addEventListener('click', () => {
    download((state.name || '持股') + '.csv', engineFor(state.market).holdingsToCsv(shown().map(asEngineHolding)));
  });
  byId('import-btn').addEventListener('click', openImport);
  byId('shot-open').addEventListener('click', () => {
    if (!state.editing) return;
    if (!actions.getGeminiKey()) {
      state.shotRows = null;
      byId('shot-body').replaceChildren();
      byId('shot-table').hidden = true;
      byId('shot-save').disabled = true;
      byId('shot-status').textContent = '';
      showShotProblem(explainShotError(SHOT_ERRORS.missingKey).message, '');
      byId('shot-dialog').showModal();
      return;
    }
    byId('shot-file').click();
  });
  byId('shot-file').addEventListener('change', () => {
    const files = Array.from(byId('shot-file').files || []);
    byId('shot-file').value = '';
    if (files.length) readShot(files);
  });
  byId('shot-close').addEventListener('click', () => byId('shot-dialog').close());
  byId('shot-save').addEventListener('click', () => { applyShot(); });
  byId('shot-form').addEventListener('submit', (event) => {
    event.preventDefault();
    byId('shot-dialog').close();
  });
  byId('csv-file').addEventListener('change', () => {
    const file = byId('csv-file').files && byId('csv-file').files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      openImport();
      const buffer = reader.result;
      const text = engineFor(state.market).decodeCsvBuffer
        ? engineFor(state.market).decodeCsvBuffer(buffer)
        : new TextDecoder('utf-8').decode(buffer);
      byId('csv-text').value = text;
      previewImport(text);
    };
    reader.readAsArrayBuffer(file);
    byId('csv-file').value = '';
  });
  byId('import-file').addEventListener('click', () => byId('csv-file').click());
  byId('trade-form').addEventListener('submit', submitTrade);
  byId('trade-cancel').addEventListener('click', () => byId('trade-dialog').close());
  byId('import-preview-btn').addEventListener('click', () => previewImport(byId('csv-text').value));
  byId('import-apply').addEventListener('click', applyImport);
  byId('import-cancel').addEventListener('click', () => byId('import-dialog').close());
  byId('import-merge').addEventListener('click', () => {
    state.importMode = 'merge';
    if (state.importRows) previewImport(byId('csv-text').value);
  });
  byId('import-replace').addEventListener('click', () => {
    state.importMode = 'replace';
    if (state.importRows) previewImport(byId('csv-text').value);
  });
  byId('csv-apply').addEventListener('click', () => {
    openImport();
    previewImport(byId('csv-text').value);
  });
  byId('csv-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(byId('csv-text').value);
      setNote('已複製持股 CSV。');
    } catch (error) {
      byId('csv-text').focus();
      byId('csv-text').select();
      setNote('這個瀏覽器不能自動複製，請自己選取文字。');
    }
  });
  byId('csv-reload').addEventListener('click', () => {
    byId('csv-text').value = engineFor(state.market).holdingsToCsv(shown().map(asEngineHolding));
  });
  byId('csv-toggle').addEventListener('click', () => {
    const open = byId('csv-body').hidden;
    byId('csv-body').hidden = !open;
    byId('csv-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    byId('csv-toggle-word').textContent = open ? '收合' : '展開';
    localStorage.setItem(prefsKey(state.pageId, 'csvOpen'), open ? '1' : '0');
  });
  byId('color-mode').addEventListener('change', () => {
    localStorage.setItem('nwb.color', byId('color-mode').value);
    applyColor();
    if (state.selected) showChart(state.selected);
    renderPie();
  });
  byId('sort-key').addEventListener('change', () => {
    const [key, dir] = byId('sort-key').value.split(':');
    state.sort = { key: key, dir: dir };
    persistSort();
    renderTable();
  });
  byId('holdings-table').querySelectorAll('th[data-sort]').forEach((th) => {
    th.dataset.label = th.textContent;
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      const dir = state.sort.key === key && state.sort.dir === 'asc' ? 'desc' : 'asc';
      state.sort = { key: key, dir: dir };
      persistSort();
      renderTable();
    });
  });
  document.querySelectorAll('[data-style]').forEach((button) => {
    button.addEventListener('click', () => {
      state.style = button.dataset.style;
      document.querySelectorAll('[data-style]').forEach((item) => {
        item.classList.toggle('is-active', item === button);
      });
      if (state.selected) showChart(state.selected);
    });
  });
  document.querySelectorAll('[data-range]').forEach((button) => {
    button.addEventListener('click', () => {
      state.range = button.dataset.range;
      document.querySelectorAll('[data-range]').forEach((item) => {
        item.classList.toggle('is-active', item === button);
      });
      if (state.selected) showChart(state.selected);
    });
  });
  byId('trade-symbol').addEventListener('input', () => {
    showCompanyHint(byId('trade-symbol').value.trim().toUpperCase());
  });
  byId('rename-open').addEventListener('click', () => {
    byId('rename-input').value = state.name;
    byId('rename-error').textContent = '';
    byId('rename-dialog').showModal();
    byId('rename-input').focus();
  });
  byId('rename-cancel').addEventListener('click', () => byId('rename-dialog').close());
  byId('rename-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = byId('rename-submit');
    submit.disabled = true;
    try {
      const result = await actions.renamePage(byId('rename-input').value);
      if (result.error) {
        byId('rename-error').textContent = result.error;
        return;
      }
      state.name = result.name;
      byId('rename-dialog').close();
    } catch (error) {
      console.error(error);
      byId('rename-error').textContent = '沒有改名。請確認你正在編輯。';
    } finally {
      submit.disabled = false;
    }
  });
  byId('delete-page-open').addEventListener('click', () => {
    byId('delete-page-expect').textContent = state.name;
    byId('delete-page-input').value = '';
    byId('delete-page-submit').disabled = true;
    byId('delete-page-error').textContent = '';
    byId('delete-page-dialog').showModal();
  });
  byId('delete-page-input').addEventListener('input', () => {
    byId('delete-page-submit').disabled = byId('delete-page-input').value.trim() !== state.name;
  });
  byId('delete-page-cancel').addEventListener('click', () => byId('delete-page-dialog').close());
  byId('delete-page-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (byId('delete-page-input').value.trim() !== state.name) return;
    byId('delete-page-submit').disabled = true;
    try {
      await actions.deletePage();
    } catch (error) {
      console.error(error);
      byId('delete-page-error').textContent = '沒有刪除。請確認你正在編輯，而且規則已更新。';
      byId('delete-page-submit').disabled = false;
    }
  });

  return {
    update: update,
    noteKeySaved: function () {
      if (state.pageId) renderChrome();
    },
  };
}
