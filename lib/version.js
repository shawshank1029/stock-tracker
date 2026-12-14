// 靜態檔的快取版號。改了 JS 或 CSS，就把 ASSET_VERSION 加一，
// 並同步 index.html、tools/new-password-hash.html、lib/site.js 裡的 ?v=。
// FIREBASE_SDK_VERSION 是 gstatic 上的 Firebase JS SDK，不要改去載入 Analytics。
export const ASSET_VERSION = '20261210-1';
export const FIREBASE_SDK_VERSION = '11.10.0';
