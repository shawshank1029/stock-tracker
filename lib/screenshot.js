// 對帳單截圖辨識。Gemini 金鑰只進這台瀏覽器的 localStorage。
// 辨識結果只給畫面預覽，不寫進 Firestore，也不改持股。

export const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite'];
export const GEMINI_MODEL = GEMINI_MODELS[0];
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
  '這是一張券商持股或對帳單的截圖。只回傳 JSON，不要說明、不要 markdown。',
  'JSON 是陣列，每一項是 {"symbol":字串,"shares":數字,"avgCost":數字或null}。',
  '台股代號像 2330、00878、00631L。美股代號用大寫，像 AAPL、BRK.B。',
  'shares 是持有股數。avgCost 是每股平均成本，不是總成本；截圖沒有每股成本就用 null。',
  '略過現金、合計、表頭，以及讀不到的列。',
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
  const name = GEMINI_MODELS.indexOf(model) === -1 ? GEMINI_MODEL : model;
  const url = new URL(
    'https://generativelanguage.googleapis.com/v1beta/models/' + name + ':generateContent'
  );
  url.searchParams.set('key', String(apiKey || ''));
  return url.toString();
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

export function normalizeScreenshotRows(input, market) {
  const list = asRowList(input);
  if (!list) return { error: SHOT_ERRORS.parse };
  const pattern = symbolPattern(market);
  if (!pattern) return { error: SHOT_ERRORS.parse };
  const rows = [];
  const seen = new Set();
  list.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const symbol = String(item.symbol || item.ticker || item.code || '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, '');
    if (!symbol || symbol.length > 12 || !pattern.test(symbol) || seen.has(symbol)) return;
    const shares = parseAmount(item.shares != null ? item.shares : item.quantity);
    if (shares == null || shares <= 0) return;
    const costSource = item.avgCost != null
      ? item.avgCost
      : (item.averageCost != null ? item.averageCost : item.cost);
    let avgCost = null;
    if (costSource != null && costSource !== '') {
      avgCost = parseAmount(costSource);
      if (avgCost == null || avgCost < 0) return;
    }
    seen.add(symbol);
    rows.push({ symbol: symbol, shares: shares, avgCost: avgCost });
  });
  return { rows: rows };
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
  const models = Array.isArray(settings.models) && settings.models.length ? settings.models : GEMINI_MODELS;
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
