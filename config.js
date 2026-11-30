/*
 * config.js
 * 公開設定。這裡只放可以出現在網頁原始碼裡的值。
 *
 * GOOGLE_CLIENT_ID 是 OAuth 用戶端 ID，不是密鑰，可以提交到這個公開倉庫。
 * 不要把用戶端密鑰（client secret）、API 金鑰或密碼寫進這個檔案。
 * 這組 ID 屬於 Google Cloud 專案 stock-tracker-516308，同意畫面在測試模式。
 * 建立與測試使用者的說明見 README「用 Google 雲端硬碟同步」。
 * 若把這行改回空字串，頁面不會連到 Google，只會顯示設定說明。
 */
var GOOGLE_CLIENT_ID = '922872283401-ia58rjpf0p9k7tn6l79l7lmmtn38an5p.apps.googleusercontent.com';

(function (root) {
  root.GOOGLE_CLIENT_ID = GOOGLE_CLIENT_ID;
  if (typeof module === 'object' && module.exports) {
    module.exports = { GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
