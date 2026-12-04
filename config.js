/*
 * config.js
 * 舊的 Google 雲端硬碟同步用的公開用戶端 ID。不是密鑰。
 * 現在的首頁不會載入這個檔案，也不使用 Google 登入。
 * 這組 ID 屬於 Google Cloud 專案 stock-tracker-516308。
 * 同意畫面在測試模式，只有被加為測試使用者的帳號能通過。
 * 不要把用戶端密鑰（client secret）、API 金鑰或密碼寫進這個檔案。
 */
var GOOGLE_CLIENT_ID = '922872283401-ia58rjpf0p9k7tn6l79l7lmmtn38an5p.apps.googleusercontent.com';

(function (root) {
  root.GOOGLE_CLIENT_ID = GOOGLE_CLIENT_ID;
  if (typeof module === 'object' && module.exports) {
    module.exports = { GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
