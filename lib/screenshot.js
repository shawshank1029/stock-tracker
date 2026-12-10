// 對帳單截圖辨識。Gemini 金鑰只進這台瀏覽器的 localStorage。
// 辨識結果只給畫面預覽，不寫進 Firestore，也不改持股。

export const GEMINI_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'];
export const GEMINI_MODEL = GEMINI_FALLBACK_MODELS[0];
export const MODEL_CACHE_MS = 24 * 60 * 60 * 1000;
export const MODEL_CACHE_PREFIX = 'nwb.gemini.model.';
export const SHOT_MAX_EDGE = 1600;

export const SHOT_ERRORS = {
  missingKey: '請先把 Gemini 金鑰存在這台瀏覽器。',
  notImage: '請選擇一張圖片。',
  unreadable: '這張圖片讀不起來。',
  network: '連不到 Gemini，請檢查網路後再試。',
  api: 'Gemini 沒有完成辨識。請確認金鑰，或稍後再試。',
  parse: '看不懂這張截圖的辨識結果。',
};

export const SCREENSHOT_PROMPT = [
  '這是一張券商成交或對帳單的截圖。只回傳 JSON，不要說明、不要 markdown。',
  'JSON 是陣列，每一項是 {"symbol":字串,"name":字串,"side":"buy"或"sell","shares":正數,"price":數字或null}。',
  '看得到代號就填 symbol。只有公司名稱、沒有代號時，symbol 留空，name 填公司名稱，例如台積電。',
  '現股買進、買、Buy 是 buy。現股賣出、賣、Sell 是 sell。股數寫成負的也是 sell，但 shares 仍回正數。',
  '台股代號像 2330、00878、00631L。美股代號用大寫，像 AAPL、BRK.B。',
  'price 是這一筆的每股價格，不是總金額，也不含手續費和稅。沒有價格就用 null。',
  '略過現金、合計、表頭，以及讀不到的列。同一代號可以有很多列。',
].join('\n');

function validPageId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9]{1,128}$/.test(id);
}

export function geminiStorageKey(pageId) {
  if (!validPageId(pageId)) throw new Error('頁面編號不對');
  return 'nwb.gemini.' + pageId;
}

export function readGeminiKey(storage, pageId) {
  const value = storage.getItem(geminiStorageKey(pageId));
  return typeof value === 'string' ? value : '';
}

export function writeGeminiKey(storage, pageId, value) {
  const key = geminiStorageKey(pageId);
  const trimmed = String(value || '').trim();
  if (!trimmed) {
    storage.removeItem(key);
    return '';
  }
  storage.setItem(key, trimmed);
  return trimmed;
}

export function geminiEndpoint(apiKey, model) {
  const requested = String(model || '');
  const name = /^[a-z0-9.-]+$/i.test(requested) ? requested : GEMINI_MODEL;
  const url = new URL(
    'https://generativelanguage.googleapis.com/v1beta/models/' + name + ':generateContent'
  );
  url.searchParams.set('key', String(apiKey || ''));
  return url.toString();
}

export function modelsListEndpoint(apiKey) {
  const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
  url.searchParams.set('key', String(apiKey || ''));
  return url.toString();
}

function modelId(item) {
  const raw = String((item && (item.name || item.baseModelId)) || '');
  return raw.replace(/^models\//, '');
}

function modelVersion(name) {
  const match = String(name).match(/(\d+)(?:\.(\d+))?/);
  if (!match) return 0;
  return Number(match[1]) * 1000 + Number(match[2] || 0);
}

function usableModel(item) {
  const methods = item && (item.supportedGenerationMethods || item.supportedActions);
  if (!Array.isArray(methods) || methods.indexOf('generateContent') === -1) return '';
  const name = modelId(item);
  if (!/^gemini-[a-z0-9.-]+$/i.test(name)) return '';
  if (/(image|tts|live|embed|preview)/i.test(name)) return '';
  if (!/flash/i.test(name)) return '';
  return name;
}

export function rankGeminiModels(payload) {
  const rows = payload && Array.isArray(payload.models) ? payload.models : [];
  const ranked = [];
  const seen = new Set();
  rows.forEach((item) => {
    const name = usableModel(item);
    if (!name || seen.has(name)) return;
    seen.add(name);
    ranked.push({
      name: name,
      lite: /flash-lite/i.test(name),
      version: modelVersion(name),
    });
  });
  ranked.sort((a, b) => {
    if (a.lite !== b.lite) return a.lite ? -1 : 1;
    return b.version - a.version;
  });
  return ranked.map((item) => item.name);
}

export async function hashKey(secret) {
  const bytes = new TextEncoder().encode(String(secret || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

export function readModelCache(storage, hash, now) {
  if (!storage || !hash) return null;
  try {
    const data = JSON.parse(storage.getItem(MODEL_CACHE_PREFIX + hash) || 'null');
    if (!data || typeof data.savedAt !== 'number' || !Array.isArray(data.models)) return null;
    if (now - data.savedAt > MODEL_CACHE_MS || now < data.savedAt) return null;
    const models = data.models.filter((name) => /^[a-z0-9.-]+$/i.test(name));
    return models.length ? models : null;
  } catch (error) {
    return null;
  }
}

export function writeModelCache(storage, hash, models, now) {
  storage.setItem(MODEL_CACHE_PREFIX + hash, JSON.stringify({ savedAt: now, models: models }));
}

async function listGeminiModels(fetchImpl, apiKey) {
  const collected = [];
  let pageToken = '';
  for (let page = 0; page < 5; page += 1) {
    const url = new URL(modelsListEndpoint(apiKey));
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const response = await fetchImpl(url.toString(), { method: 'GET' });
    if (!response || !response.ok) return null;
    const payload = await response.json();
    if (payload && Array.isArray(payload.models)) collected.push.apply(collected, payload.models);
    pageToken = payload && typeof payload.nextPageToken === 'string' ? payload.nextPageToken : '';
    if (!pageToken) break;
  }
  return { models: collected };
}

export async function chooseGeminiModels(apiKey, options) {
  const settings = options || {};
  const fetchImpl = settings.fetch || globalThis.fetch;
  const storage = settings.storage || null;
  const now = typeof settings.now === 'number' ? settings.now : Date.now();
  let hash = '';
  try {
    hash = await hashKey(apiKey);
    const cached = readModelCache(storage, hash, now);
    if (cached) return cached;
  } catch (error) {
    hash = '';
  }
  try {
    const listed = await listGeminiModels(fetchImpl, apiKey);
    const ranked = rankGeminiModels(listed);
    if (ranked.length) {
      if (storage && hash) {
        try { writeModelCache(storage, hash, ranked, now); } catch (error) { /* 記不住就下次再查 */ }
      }
      return ranked;
    }
  } catch (error) {
    /* 清單失敗就用固定候選 */
  }
  return GEMINI_FALLBACK_MODELS.slice();
}

export function redactSecrets(text, secret) {
  let out = String(text == null ? '' : text);
  if (secret && String(secret).length >= 8) out = out.split(String(secret)).join('');
  out = out.replace(/https?:\/\/\S+/gi, '');
  out = out.replace(/[?&]key=[^&\s]+/gi, '');
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function copyWithoutSecrets(value, secret) {
  if (Array.isArray(value)) return value.map((item) => copyWithoutSecrets(item, secret));
  if (!value || typeof value !== 'object') return typeof value === 'string' ? redactSecrets(value, secret) : value;
  const copy = {};
  Object.keys(value).forEach((key) => {
    if (key === 'key' || key === 'apiKey' || key === 'url') return;
    copy[key] = copyWithoutSecrets(value[key], secret);
  });
  return copy;
}

export function geminiFailureHint(status, errorStatus, message) {
  const code = String(errorStatus || '');
  const detail = String(message || '');
  if (status === 400 || code === 'INVALID_ARGUMENT' || /API_KEY_INVALID|API key not valid/i.test(detail)) {
    return '金鑰不正確，請到 Google AI Studio 重新複製。';
  }
  if (status === 403 || code === 'PERMISSION_DENIED') {
    return '這把金鑰沒有權限，或 Generative Language API 還沒開啟。';
  }
  if (status === 404 || code === 'NOT_FOUND') return '這個模型目前找不到。';
  if (status === 429 || code === 'RESOURCE_EXHAUSTED') return '免費額度用完了，請稍後再試。';
  if (status === 503 || code === 'UNAVAILABLE') return 'Gemini 暫時忙碌，請稍後再試。';
  return '請稍後再試。';
}

export function describeGeminiHttpError(status, payload, secret) {
  const error = payload && payload.error && typeof payload.error === 'object' ? payload.error : {};
  const errorStatus = typeof error.status === 'string' ? error.status : '';
  const message = redactSecrets(typeof error.message === 'string' ? error.message : '', secret);
  const hint = geminiFailureHint(status, errorStatus, message);
  const bits = ['Gemini 沒有完成辨識。', 'HTTP ' + status];
  if (errorStatus) bits.push(errorStatus);
  if (message) bits.push(message);
  bits.push(hint);
  return bits.join(' ');
}

export function describeEmptyGemini(payload) {
  const block = payload && payload.promptFeedback && payload.promptFeedback.blockReason;
  const finish = payload && payload.candidates && payload.candidates[0] && payload.candidates[0].finishReason;
  const reason = (typeof block === 'string' && block) || (typeof finish === 'string' && finish) || '';
  let hint = '沒有辨識到內容。';
  if (reason === 'SAFETY' || reason === 'BLOCKLIST' || reason === 'PROHIBITED_CONTENT') {
    hint = '內容被安全篩選擋住，請裁掉個人資料再試。';
  } else if (reason === 'RECITATION') hint = '內容被擋下，請換一張截圖。';
  else if (reason === 'MAX_TOKENS') hint = '回覆被截斷，請裁小一點再試。';
  if (!reason) return 'Gemini 沒有回傳內容。' + hint;
  return 'Gemini 沒有回傳內容。（' + reason + '）' + hint;
}

function warnGemini(info, secret) {
  console.warn('Gemini', copyWithoutSecrets(info, secret));
}

export function geminiRequest(inline) {
  return {
    contents: [{
      parts: [
        { text: SCREENSHOT_PROMPT },
        {
          inlineData: {
            mimeType: inline.mimeType || 'image/jpeg',
            data: inline.data,
          },
        },
      ],
    }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
    },
  };
}

function symbolPattern(market) {
  if (market === 'us') return /^[A-Z][A-Z0-9.-]{0,11}$/;
  if (market === 'tw') return /^\d{4,6}[A-Z]?$/;
  return null;
}

export function explainShotError(error) {
  const raw = String(error || '');
  let message = raw || '沒有讀到任何交易，請確認截圖清楚、有包含股票和股數。';
  if (/API key not valid|API_KEY_INVALID|金鑰不正確|INVALID_ARGUMENT/i.test(raw)) {
    message = '金鑰無效，請到 AI Studio 重新產生。';
  } else if (/PERMISSION_DENIED|沒有權限|還沒開啟/.test(raw)) {
    message = '這把金鑰沒有權限，或 Generative Language API 還沒開啟。';
  } else if (/RESOURCE_EXHAUSTED|免費額度|429/.test(raw)) {
    message = '免費額度用完了，請稍後再試。';
  } else if (/UNAVAILABLE|暫時忙碌|503/.test(raw)) {
    message = 'Gemini 暫時忙碌，請稍後再試。';
  } else if (/連不到/.test(raw)) {
    message = '連不到 Gemini，請檢查網路後再試。';
  } else if (/看不懂|沒有回傳內容|沒有讀到/.test(raw)) {
    message = '沒有讀到任何交易，請確認截圖清楚、有包含股票和股數。';
  }
  return { message: message, raw: raw };
}

export function isTwCode(value) {
  return /^\d{4,6}[A-Z]?$/.test(String(value || '').trim().toUpperCase());
}

function parseAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/[,，]/g, '');
  if (!text || text === '-' || text === '—' || text.toLowerCase() === 'null') return null;
  const amount = Number(text);
  return Number.isFinite(amount) ? amount : null;
}

function asRowList(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value.holdings)) return value.holdings;
  if (Array.isArray(value.rows)) return value.rows;
  if (Array.isArray(value.data)) return value.data;
  return null;
}

function stripFences(text) {
  let trimmed = String(text || '').replace(/^\uFEFF/, '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) trimmed = fenced[1].trim();
  return trimmed;
}

function tradeSide(item, rawShares) {
  const label = String(item.side || item.action || item.type || item.bs || item.tradeType || '');
  if (/賣|sell/i.test(label)) return 'sell';
  if (/買|buy/i.test(label)) return 'buy';
  if (typeof rawShares === 'number' && rawShares < 0) return 'sell';
  if (typeof rawShares === 'string' && /^\s*-/.test(rawShares.trim())) return 'sell';
  return 'buy';
}

export function normalizeScreenshotRows(input, market) {
  const list = asRowList(input);
  if (!list) return { error: SHOT_ERRORS.parse };
  const pattern = symbolPattern(market);
  if (!pattern) return { error: SHOT_ERRORS.parse };
  const rows = [];
  list.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const rawCode = String(item.symbol || item.ticker || item.code || '').trim();
    const compact = rawCode.toUpperCase().replace(/\s+/g, '');
    const company = String(item.name || item.stock_name || item.company || '').trim();
    const codeOk = pattern.test(compact);
    const named = company || (!codeOk && /[\u4e00-\u9fff]/.test(rawCode) ? rawCode : '');
    if (!codeOk && (market !== 'tw' || !named)) return;
    const rawShares = item.shares != null ? item.shares : item.quantity;
    const amount = parseAmount(rawShares);
    if (amount == null || amount === 0) return;
    const shares = Math.abs(amount);
    if (!Number.isFinite(shares) || shares <= 0) return;
    const side = tradeSide(item, rawShares);
    const costSource = item.price != null
      ? item.price
      : (item.avgCost != null ? item.avgCost : (item.averageCost != null ? item.averageCost : item.cost));
    let price = null;
    if (costSource != null && costSource !== '') {
      price = parseAmount(costSource);
      if (price == null || price < 0) return;
    }
    const row = { symbol: codeOk ? compact : '', side: side, shares: shares, price: price };
    if (named) row.name = named;
    rows.push(row);
  });
  return { rows: rows };
}

export function codesForName(name, nameMap) {
  const target = String(name || '').replace(/\s+/g, '');
  if (!target) return { exact: [], partial: [] };
  const exact = [];
  const partial = [];
  Object.keys(nameMap || {}).forEach((code) => {
    const company = String(nameMap[code] || '').replace(/\s+/g, '');
    if (!company) return;
    if (company === target) exact.push(code);
    else if (company.indexOf(target) !== -1 || target.indexOf(company) !== -1) partial.push(code);
  });
  exact.sort();
  partial.sort();
  return { exact: exact, partial: partial };
}

export function appendTwCodeChooser(parent, row, nameMap, onChoose) {
  const mark = document.createElement('strong');
  mark.className = 'shot-warn';
  mark.textContent = '請選代號';
  parent.append(mark);
  if (row.name) {
    const pendingName = document.createElement('span');
    pendingName.className = 'ticker-name';
    pendingName.textContent = row.name;
    parent.append(pendingName);
  }
  const pick = document.createElement('div');
  pick.className = 'shot-code-pick';
  const select = document.createElement('select');
  select.setAttribute('aria-label', (row.name || '這一列') + ' 的代號');
  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = '請選代號';
  select.append(blank);
  (row.candidates || []).forEach((code) => {
    const option = document.createElement('option');
    option.value = code;
    const label = nameMap && nameMap[code];
    option.textContent = label ? code + ' ' + label : code;
    select.append(option);
  });
  const free = document.createElement('input');
  free.type = 'text';
  free.maxLength = 12;
  free.placeholder = '輸入代號';
  free.autocomplete = 'off';
  free.setAttribute('aria-label', '輸入代號');
  select.addEventListener('change', () => onChoose(select.value));
  free.addEventListener('change', () => onChoose(free.value));
  pick.append(select, free);
  parent.append(pick);
}

export function resolveTwNames(rows, nameMap) {
  return (rows || []).map((row) => {
    const symbol = String(row.symbol || '').trim().toUpperCase();
    if (isTwCode(symbol)) {
      const next = Object.assign({}, row, { symbol: symbol, unresolved: false });
      delete next.candidates;
      return next;
    }
    const found = codesForName(row.name || symbol, nameMap);
    if (found.exact.length === 1) {
      const next = Object.assign({}, row, {
        symbol: found.exact[0],
        name: row.name || String(nameMap[found.exact[0]] || ''),
        unresolved: false,
      });
      delete next.candidates;
      return next;
    }
    return Object.assign({}, row, {
      symbol: '',
      unresolved: true,
      candidates: found.exact.length > 1 ? found.exact : found.partial.slice(0, 20),
    });
  });
}

function trimNumber(value, digits) {
  if (!Number.isFinite(Number(value))) return '';
  let text = Number(value).toFixed(digits);
  if (text.indexOf('.') >= 0) text = text.replace(/0+$/, '').replace(/\.$/, '');
  if (text === '-0') return '0';
  return text;
}

export function tradesAsImportRows(rows) {
  const out = [];
  (rows || []).forEach((row) => {
    if (!row || row.unresolved || !row.symbol) return;
    const shares = Number(row.shares);
    if (!Number.isFinite(shares) || shares <= 0) return;
    const side = row.side === 'sell' ? 'sell' : 'buy';
    const price = row.price == null || row.price === '' ? null : Number(row.price);
    if (side === 'buy' && (!Number.isFinite(price) || price < 0)) return;
    out.push({
      ticker: row.symbol,
      shares: shares,
      avgCost: side === 'sell' ? null : price,
      side: side,
      errors: [],
    });
  });
  return out;
}

export function compareTrades(existing, rows, planImport, formatCost) {
  const costText = formatCost || function (value) { return trimNumber(value, 4); };
  const held = {};
  (existing || []).forEach((item) => {
    if (item && item.ticker) held[item.ticker] = item;
  });
  const symbols = [];
  (rows || []).forEach((row) => {
    if (!row || row.unresolved || !row.symbol || symbols.indexOf(row.symbol) !== -1) return;
    symbols.push(row.symbol);
  });
  return symbols.map((symbol) => {
    const original = held[symbol];
    const plan = planImport(existing || [], tradesAsImportRows((rows || []).filter((row) => row.symbol === symbol)), 'merge');
    const view = {
      symbol: symbol,
      originalText: original ? (trimNumber(original.shares, 6) + ' 股 / ' + costText(original.avgCost)) : '—',
      mergedText: '—',
      warning: '',
    };
    if (plan.error) {
      view.warning = plan.error;
      return view;
    }
    const after = (plan.holdings || []).find((item) => item.ticker === symbol);
    if (!after && original) {
      view.mergedText = '將移除';
      return view;
    }
    if (after) view.mergedText = trimNumber(after.shares, 6) + ' 股 / ' + costText(after.avgCost);
    return view;
  });
}

export function planCheckedTrades(existing, rows, checked, planImport) {
  const allow = {};
  (checked || []).forEach((symbol) => { allow[symbol] = true; });
  const picked = (rows || []).filter((row) => row && !row.unresolved && row.symbol && allow[row.symbol]);
  if (!picked.length) return { error: '請勾選要寫入的代號。', holdings: null };
  const plan = planImport(existing || [], tradesAsImportRows(picked), 'merge');
  if (plan.error) return { error: plan.error, holdings: null };
  return { error: null, holdings: plan.holdings };
}

export function parseScreenshotJson(text, market) {
  let parsed;
  try {
    parsed = JSON.parse(stripFences(text));
  } catch (error) {
    return { error: SHOT_ERRORS.parse };
  }
  return normalizeScreenshotRows(parsed, market);
}

export function textFromGemini(payload) {
  const parts = payload
    && payload.candidates
    && payload.candidates[0]
    && payload.candidates[0].content
    && payload.candidates[0].content.parts;
  const text = Array.isArray(parts) ? parts.map((part) => (part && part.text) || '').join('').trim() : '';
  if (!text) {
    warnGemini(payload || {}, '');
    return { error: describeEmptyGemini(payload) };
  }
  return { text: text };
}

export function interpretGemini(payload, market) {
  const extracted = textFromGemini(payload);
  if (extracted.error) return extracted;
  return parseScreenshotJson(extracted.text, market);
}

export function downscaleImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      const longest = Math.max(image.naturalWidth, image.naturalHeight) || 1;
      const scale = Math.min(1, SHOT_MAX_EDGE / longest);
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error(SHOT_ERRORS.unreadable));
        return;
      }
      context.drawImage(image, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      resolve({
        mimeType: 'image/jpeg',
        data: dataUrl.slice(dataUrl.indexOf(',') + 1),
        width: width,
        height: height,
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(SHOT_ERRORS.unreadable));
    };
    image.src = url;
  });
}

function safeLocalStorage() {
  try {
    return globalThis.localStorage || null;
  } catch (error) {
    return null;
  }
}

export async function recognizeScreenshot(file, options) {
  const settings = options || {};
  const apiKey = String(settings.apiKey || '').trim();
  if (!apiKey) return { error: SHOT_ERRORS.missingKey };
  const type = file && file.type ? String(file.type) : '';
  if (!type.startsWith('image/')) return { error: SHOT_ERRORS.notImage };
  const shrink = settings.downscale || downscaleImageFile;
  let inline;
  try {
    inline = await shrink(file);
  } catch (error) {
    return { error: SHOT_ERRORS.unreadable };
  }
  if (!inline || !inline.data) return { error: SHOT_ERRORS.unreadable };
  const fetchImpl = settings.fetch || globalThis.fetch;
  const models = Array.isArray(settings.models) && settings.models.length
    ? settings.models
    : await chooseGeminiModels(apiKey, {
      fetch: fetchImpl,
      storage: settings.storage || safeLocalStorage(),
      now: settings.now,
    });
  let lastError = SHOT_ERRORS.api;
  for (let index = 0; index < models.length; index += 1) {
    const model = models[index];
    let response;
    try {
      response = await fetchImpl(geminiEndpoint(apiKey, model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(geminiRequest(inline)),
      });
    } catch (error) {
      return { error: SHOT_ERRORS.network };
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }
    if (response && response.ok) return interpretGemini(payload, settings.market);
    const status = response && response.status ? response.status : 0;
    warnGemini({ status: status, model: model, error: payload && payload.error ? payload.error : payload }, apiKey);
    lastError = describeGeminiHttpError(status, payload, apiKey);
    const retry = (status === 404 || status === 429 || status === 503) && index < models.length - 1;
    if (!retry) return { error: lastError };
  }
  return { error: lastError };
}
