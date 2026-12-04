// 頁面文件上允許出現的欄位。Twelve Data 和 Gemini 金鑰不在這裡，只進 localStorage。
export const MAX_NAME = 40;
export const MAX_HOLDINGS = 30;
export const MIN_PASSWORD = 8;

const PAGE_FIELDS = ['name', 'market', 'salt', 'ownerUid', 'holdings'];

export function normalizeName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

export function marketLabel(market) {
  if (market === 'us') return '美股';
  if (market === 'tw') return '台股';
  return '';
}

export function validateName(name) {
  if (!name) return '請填頁面名稱';
  if (name.length > MAX_NAME) return '頁面名稱最多 40 個字';
  return '';
}

// 改名只改名稱。頁面編號、市場和 salt 都留在原文件上。
export function renamePayload(name) {
  const cleaned = normalizeName(name);
  const error = validateName(cleaned);
  if (error) return { error };
  return { name: cleaned };
}

export function validateMarket(market) {
  if (market !== 'us' && market !== 'tw') return '請選擇美股或台股';
  return '';
}

export function validateNewPassword(password, again) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    return '編輯密碼至少要 8 個字元';
  }
  if (password !== again) return '兩次輸入的密碼不一樣';
  return '';
}

export function validPageId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9]{1,128}$/.test(id);
}

export function validUid(uid) {
  return typeof uid === 'string' && uid.length > 0 && uid.length <= 128 && !/[\s/]/.test(uid);
}

export function buildNewPage(input) {
  const name = normalizeName(input.name);
  const nameError = validateName(name);
  if (nameError) throw new Error(nameError);
  const marketError = validateMarket(input.market);
  if (marketError) throw new Error(marketError);
  if (!/^[0-9a-f]{32}$/.test(input.salt || '')) throw new Error('salt 格式不對');
  if (!validUid(input.ownerUid)) throw new Error('還沒有登入');
  return {
    name,
    market: input.market,
    salt: input.salt,
    ownerUid: input.ownerUid,
    holdings: [],
  };
}

export function pageFieldNames() {
  return PAGE_FIELDS.slice();
}

export function validateHolding(input, market) {
  const symbol = String(input.symbol || '').trim().toUpperCase();
  const shares = typeof input.shares === 'number' ? input.shares : Number(String(input.shares || '').trim());
  const cost = typeof input.cost === 'number' ? input.cost : Number(String(input.cost || '').trim());
  if (!symbol) return { error: '請填代號' };
  if (symbol.length > 12) return { error: '代號太長' };
  if (market === 'us' && !/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)) {
    return { error: '美股代號請用英文字，例如 AAPL' };
  }
  if (market === 'tw' && !/^\d{4,6}[A-Z]?$/.test(symbol)) {
    return { error: '台股代號請用數字，例如 2330 或 00631L' };
  }
  if (market !== 'us' && market !== 'tw') return { error: '這個頁面的市場不正確' };
  if (!Number.isFinite(shares) || shares <= 0) return { error: '股數要大於 0' };
  if (!Number.isFinite(cost) || cost < 0) return { error: '每股成本不能是負數' };
  return { value: { symbol, shares, cost } };
}

export function addHolding(list, input, market) {
  const current = Array.isArray(list) ? list : [];
  const checked = validateHolding(input, market);
  if (checked.error) return { error: checked.error };
  if (current.some((item) => item.symbol === checked.value.symbol)) {
    return { error: '這一檔已經在清單裡' };
  }
  if (current.length >= MAX_HOLDINGS) return { error: '最多 30 檔' };
  return { list: current.concat([checked.value]) };
}

export function removeHolding(list, symbol) {
  return (Array.isArray(list) ? list : []).filter((item) => item.symbol !== symbol);
}

// 送給 Firestore 的持股。股數和成本一定要有。
// 編輯者更新股價後，價格、漲跌和成交量跟著存在同一列，唯讀的人不用金鑰也看得到上次的價格。
// 金鑰仍然不會出現在這裡。
export function holdingsWrite(list) {
  const source = Array.isArray(list) ? list : [];
  if (source.length > MAX_HOLDINGS) throw new Error('最多 30 檔');
  const holdings = source.map((item) => {
    if (!item || typeof item.symbol !== 'string' || item.symbol.length < 1 || item.symbol.length > 12) {
      throw new Error('持股資料不完整');
    }
    if (!Number.isFinite(item.shares) || item.shares <= 0 || !Number.isFinite(item.cost) || item.cost < 0) {
      throw new Error('持股資料不完整');
    }
    const row = {
      symbol: item.symbol,
      shares: item.shares,
      cost: item.cost,
    };
    if (Number.isFinite(item.price)) row.price = item.price;
    if (Number.isFinite(item.dayChangeRatio)) row.dayChangeRatio = item.dayChangeRatio;
    if (Number.isFinite(item.volume) && item.volume >= 0) row.volume = item.volume;
    if (typeof item.pricedAt === 'string' && item.pricedAt.length > 0 && item.pricedAt.length <= 40) {
      row.pricedAt = item.pricedAt;
    }
    return row;
  });
  return { holdings };
}

export function formatNumber(value) {
  return Number(value).toLocaleString('zh-Hant-TW', { maximumFractionDigits: 4 });
}

export function formatHoldingLine(holding, market) {
  const unit = market === 'tw' ? '元' : '美元';
  return formatNumber(holding.shares) + ' 股，每股 ' + formatNumber(holding.cost) + ' ' + unit;
}

export function keySectionOpen(hasKey) {
  return !hasKey;
}

export function keySectionLabel(title, hasKey) {
  return title + (hasKey ? '（已存）' : '（尚未設定）');
}

export function apiKeyStorageKey(pageId) {
  if (!validPageId(pageId)) throw new Error('頁面編號不對');
  return 'nwb.twelvedata.' + pageId;
}

export function readApiKey(storage, pageId) {
  const value = storage.getItem(apiKeyStorageKey(pageId));
  return typeof value === 'string' ? value : '';
}

export function writeApiKey(storage, pageId, value) {
  const key = apiKeyStorageKey(pageId);
  const trimmed = String(value || '').trim();
  if (!trimmed) {
    storage.removeItem(key);
    return '';
  }
  storage.setItem(key, trimmed);
  return trimmed;
}
