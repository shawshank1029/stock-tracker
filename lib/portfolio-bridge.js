// 把頁面上的持股（symbol、shares、cost，外加上次股價）
// 轉成 portfolio.js / tw/holdings.js 用的 ticker、avgCost，算完再轉回來。
// 股價欄位會留在同一列，這樣唯讀的人看得到編輯者存下的價格。

export function asEngineHolding(item) {
  return {
    id: item.symbol,
    ticker: item.symbol,
    shares: Number(item.shares),
    avgCost: Number(item.cost),
  };
}

export function carryQuote(previous, engineHolding) {
  const row = {
    symbol: engineHolding.ticker,
    shares: engineHolding.shares,
    cost: engineHolding.avgCost,
  };
  if (!previous) return row;
  if (Number.isFinite(previous.price)) row.price = previous.price;
  if (Number.isFinite(previous.dayChangeRatio)) row.dayChangeRatio = previous.dayChangeRatio;
  if (Number.isFinite(previous.volume) && previous.volume >= 0) row.volume = previous.volume;
  if (typeof previous.pricedAt === 'string' && previous.pricedAt) row.pricedAt = previous.pricedAt;
  return row;
}

function findSymbol(list, symbol) {
  return (list || []).find((item) => item.symbol === symbol) || null;
}

export function addPosition(list, symbol, shares, cost, engine) {
  try {
    const next = engine.addHolding((list || []).map(asEngineHolding), symbol, shares, cost);
    return {
      list: next.map((item) => carryQuote(findSymbol(list, item.ticker), item)),
    };
  } catch (error) {
    return { error: error.message || '沒有新增。' };
  }
}

export function buyMore(list, symbol, shares, price, engine) {
  const current = findSymbol(list, symbol);
  if (!current) return { error: '找不到這一檔。' };
  try {
    const next = engine.applyBuy(asEngineHolding(current), shares, price);
    return {
      list: list.map((item) => (item.symbol === symbol ? carryQuote(item, next) : item)),
    };
  } catch (error) {
    return { error: error.message || '沒有加碼。' };
  }
}

export function sellSome(list, symbol, shares, engine) {
  const current = findSymbol(list, symbol);
  if (!current) return { error: '找不到這一檔。' };
  try {
    const result = engine.applySell(asEngineHolding(current), shares);
    if (result.removed) {
      return { list: list.filter((item) => item.symbol !== symbol), removed: true };
    }
    return {
      removed: false,
      list: list.map((item) => (item.symbol === symbol ? carryQuote(item, result.holding) : item)),
    };
  } catch (error) {
    return { error: error.message || '沒有減碼。' };
  }
}

export function editPosition(list, symbol, shares, cost, engine) {
  const current = findSymbol(list, symbol);
  if (!current) return { error: '找不到這一檔。' };
  try {
    const next = engine.applyEdit(asEngineHolding(current), shares, cost);
    return {
      list: list.map((item) => (item.symbol === symbol ? carryQuote(item, next) : item)),
    };
  } catch (error) {
    return { error: error.message || '沒有改到。' };
  }
}

export function applyQuote(list, symbol, quote) {
  return (list || []).map((item) => {
    if (item.symbol !== symbol) return item;
    const next = {
      symbol: item.symbol,
      shares: item.shares,
      cost: item.cost,
    };
    if (Number.isFinite(quote && quote.price)) next.price = quote.price;
    else if (Number.isFinite(item.price)) next.price = item.price;
    const ratio = quote && quote.dayChangeRatio;
    if (Number.isFinite(ratio)) next.dayChangeRatio = ratio;
    else if (Number.isFinite(item.dayChangeRatio)) next.dayChangeRatio = item.dayChangeRatio;
    const volume = quote && quote.volume;
    if (Number.isFinite(volume) && volume >= 0) next.volume = volume;
    else if (Number.isFinite(item.volume)) next.volume = item.volume;
    const at = (quote && (quote.datetime || quote.pricedAt)) || item.pricedAt;
    if (typeof at === 'string' && at) next.pricedAt = at.slice(0, 40);
    return next;
  });
}

export function priceOf(list) {
  const map = {};
  (list || []).forEach((item) => {
    if (Number.isFinite(item.price)) map[item.symbol] = item.price;
  });
  return function (ticker) {
    return Object.prototype.hasOwnProperty.call(map, ticker) ? map[ticker] : null;
  };
}

export function quoteRecord(list) {
  const map = {};
  (list || []).forEach((item) => {
    if (!Number.isFinite(item.price)) return;
    map[item.symbol] = {
      price: item.price,
      dayChangeRatio: Number.isFinite(item.dayChangeRatio) ? item.dayChangeRatio : null,
      volume: Number.isFinite(item.volume) ? item.volume : null,
      datetime: item.pricedAt || '',
    };
  });
  return map;
}

export function sliceSeries(points, range, today) {
  const start = shiftIso(today, range);
  return (points || []).filter((point) => point && point.date >= start && point.date <= today);
}

function shiftIso(today, range) {
  const y = Number(String(today).slice(0, 4));
  const m = Number(String(today).slice(5, 7));
  const d = Number(String(today).slice(8, 10));
  const delta = range === '1m' ? 1 : range === '6m' ? 6 : 12;
  const index = y * 12 + (m - 1) - delta;
  let ny = Math.floor(index / 12);
  let nm = index % 12;
  if (nm < 0) {
    nm += 12;
    ny -= 1;
  }
  const dim = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const nd = Math.min(d, dim);
  return String(ny) + '-' + String(nm + 1).padStart(2, '0') + '-' + String(nd).padStart(2, '0');
}

export function cleanPoints(points) {
  const map = {};
  (points || []).forEach((point) => {
    if (!point || typeof point.date !== 'string' || point.date.length < 10) return;
    const row = {
      date: point.date.slice(0, 10),
      open: Number(point.open),
      high: Number(point.high),
      low: Number(point.low),
      close: Number(point.close),
      volume: Number(point.volume),
    };
    if (![row.open, row.high, row.low, row.close].every(Number.isFinite)) return;
    if (row.high < row.low) return;
    if (!Number.isFinite(row.volume) || row.volume < 0) row.volume = 0;
    map[row.date] = row;
  });
  return Object.keys(map).sort().map((date) => map[date]).slice(-400);
}
