// 編輯密碼的慢速雜湊。Spark 方案沒有 Cloud Functions，規則沒辦法自己跑 PBKDF2，
// 所以瀏覽器先算好，規則只比較結果是否等於 private/auth 裡的 hash。
// salt 是 16 bytes，以 32 個十六進位字元放在公開的頁面文件上。雜湊用的是 salt 的 bytes，
// 不是把那 32 個字元當文字再雜湊一次。
// 迭代次數改了的話，README 的 Python 範例和已經寫進資料庫的舊雜湊會對不上。
export const PBKDF2_ITERATIONS = 100000;

export function randomSalt() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function saltBytes(saltHex) {
  const cleaned = String(saltHex || '').trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(cleaned)) {
    throw new Error('salt 必須是 32 個十六進位字元');
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function hashPassword(password, saltHex) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('請輸入密碼');
  }
  if (!crypto.subtle) {
    throw new Error('這個瀏覽器不能計算密碼');
  }
  const salt = saltBytes(saltHex);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function bytesToHex(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}
