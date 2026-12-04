# Next Warren Buffett

這是一個靜態網站，用 GitHub Pages 打開，資料放在同一個 Firebase Firestore。沒有打包工具，也沒有 Cloud Functions。網站不使用 Google 登入。

知道網址的人都能讀所有頁面。每一頁有自己的編輯密碼。美股和台股要各開一頁，沒有合併在同一頁。

舊網站存在瀏覽器裡的持股沒有搬過來。打開之後是空的。

## 怎麼用

1. 打開首頁，按「建立新頁面」。
2. 選「美股」或「台股」，填頁面名稱和編輯密碼（至少 8 個字元，兩次要一樣）。
3. 首頁會列出所有頁面。點進去先是唯讀。
4. 按「編輯」，輸入這一頁的密碼，才可以新增、加碼、減碼、編輯、刪除、匯入 CSV，或刪除整頁。
5. 這台瀏覽器會記住已經解鎖，直到按「鎖定」，或換一台瀏覽器、用無痕視窗。密碼本身不會存下來。
6. 「更新股價」會向 Twelve Data（美股，用這台瀏覽器的金鑰）或證交所／FinMind（台股）查價格。解鎖時會把價格和日線存進這一頁；沒解鎖時只更新這台畫面。

同一個人如果美股、台股都要記，就建立兩次。

## 美股的 Twelve Data 金鑰

選美股時，建立頁面的視窗會提醒去申請金鑰：<https://twelvedata.com/>

進了美股頁面也可以貼上金鑰，按「存在這台瀏覽器」。它只寫進這個瀏覽器的 `localStorage`，鍵名是 `nwb.twelvedata.` 加上頁面編號。

不會寫進 Firestore，也不會寫進這個倉庫。換瀏覽器要再貼一次。請不要把金鑰貼到 GitHub、聊天室或截圖。

沒有金鑰的人仍看得到**編輯者上次更新時存下的股價和圖**。那些數字在持股列的 `price`、`dayChangeRatio`、`volume`、`pricedAt`，日線在 `pages/{頁面ID}/series/{代號}`。若編輯者還沒更新過，畫面會說明需要金鑰，或等編輯者按一次「更新股價」。

美股免費額度大約每分鐘 8 個代號。持股較多時，畫面會寫「更新中 8/22…」，每批之間會等。台股上市用證交所，上櫃用 FinMind，都不需要金鑰。

## 持股可以做什麼

解鎖之後：

- 新增持股。同一代號要再用「加碼」，加碼會重算每股平均成本。
- 「減碼」只減少股數，均價不變。不能賣超過持有股數。賣到 0 會從清單移除。
- 「編輯」直接改股數和成本，不重算。「刪除」拿掉這一檔。
- 「下載空白範本」、匯出 CSV、頁面上的持股 CSV。美股匯入可以選單位成本或總成本，先預覽，再選合併或取代。有問題的列不會寫入。台股成本一律是每股成本。
- 漲跌顏色可改成綠漲紅跌或紅漲綠跌，記在這台瀏覽器。
- 點欄位名稱可以排序。手機上改用「排序」選單。
- 點一列看折線或 K 線，可切 1 個月、6 個月、1 年，圖下有成交量。
- 有股價後畫市值圓餅，小於 2% 合併成「其他」。
- 美股頁有道瓊、那斯達克、標普 500、VIX 的 TradingView 圖，不扣 Twelve Data 次數。台股頁畫加權指數。

「刪除這個頁面」只在編輯中出現。要輸入完整頁面名稱才會刪。頁面、密碼雜湊、其他瀏覽器的解鎖紀錄和走勢會一起刪掉，不能復原。

## 規則要再發布一次

這一版的 `firestore.rules` 多了兩件事：已解鎖的編輯者可以刪整頁（含 `private/auth`、`editors`、`series`），以及所有人可以讀 `series` 裡的日線。請再貼上一次，否則刪除頁面和存圖會被拒絕。

1. 打開 [Firestore 規則](https://console.firebase.google.com/project/next-warren-buffett/firestore/rules)。
2. 確認是 Firestore Database 的 `(default)`，不是 Realtime Database。
3. 上方選「規則」（Rules）。
4. 全選刪掉畫面上的規則。
5. 打開合併後的 `firestore.rules`，從第一行 `rules_version = '2';` 複製到最後一個 `}`，貼上。
6. 按「發布」（Publish）。看到新的發布時間即可。

匿名登入和授權網域如果第一階段已經設好，不用再改。

## 資料和密碼怎麼擋

Spark 方案不能用 Cloud Functions，所以沒有自己的伺服器可以幫你檢查密碼。檢查做在 Firestore 安全規則裡。瀏覽器裡的按鈕藏起來不算數，直接呼叫 API 也要過規則。

匿名登入不是帳號。頁面一打開就悄悄登入一次，規則才看得到「這是這個網站發出的請求」。換瀏覽器就是另一個編號，要再輸入該頁密碼。API 金鑰是公開的，任何人都能匿名登入，所以讀取本來就是公開的。擋住亂改的是編輯密碼。

每一頁有三份資料：

| 位置 | 誰讀得到 | 裡面有什麼 |
| --- | --- | --- |
| `pages/{頁面ID}` | 匿名登入後，所有人 | 名稱、市場（`us` 或 `tw`）、公開的 `salt`、持股和上次股價。沒有密碼，也沒有 API 金鑰。 |
| `pages/{頁面ID}/series/{代號}` | 匿名登入後，所有人 | 編輯者存下的日線，給沒有金鑰的人看圖。 |
| `pages/{頁面ID}/private/auth` | 瀏覽器讀不到。只有規則和主控台看得到 | `hash`：編輯密碼的雜湊 |
| `pages/{頁面ID}/editors/{這台瀏覽器的 uid}` | 只有這台瀏覽器讀得到自己的那一筆。刪整頁時，編輯者可以列出並刪掉全部 | 同一串 `hash`。寫入時規則會拿它跟 `private/auth` 比較，不一樣就拒絕 |

改頁面（例如存持股）要同時成立：

- 已經有 `editors/{自己的 uid}`
- 那份文件裡的 `hash` 仍等於現在的 `private/auth`

所以主人在主控台換了雜湊之後，舊的解鎖紀錄就算忘了刪，也寫不進頁面。

`salt` 是 16 bytes 的隨機值，用 32 個十六進位字元放在頁面上，給瀏覽器計算用。它不是密碼。雜湊用的是這 16 bytes，不是把那 32 個字元當文字再雜湊一次。

演算法是 PBKDF2-HMAC-SHA256、100000 次、輸出 32 bytes（64 個小寫十六進位）。規則沒有迴圈，沒辦法自己跑這麼多次，所以慢的那一段在瀏覽器算完，規則只比較結果相不相等。請不要用生日或純數字。規則沒有辦法限制猜密碼的次數。

建立頁面要分三次寫，不能包成同一批：規則讀其他文件時，看不到這一批裡面還沒存好的資料。順序是頁面、`private/auth`、然後 `editors/{uid}`。密碼文件只有建立那一頁的那個匿名使用者能寫一次，之後客戶端不能改、不能刪。換密碼只能走主控台。

市場和 `salt` 建立之後不能改。持股最多 30 檔。

## 主人要先在 Firebase 主控台做的事

請用擁有 `next-warren-buffett` 這個專案的 Google 帳號登入。資料庫已經在 asia-east1，不用再建一個。不要啟用 Firebase Hosting，網站繼續放在 GitHub Pages。

做完下面三件事再看網站。沒發布規則時，頁面會寫「資料庫拒絕讀取」。

### 1. 確認匿名登入已經打開

1. 打開 [Authentication 的登入方式](https://console.firebase.google.com/project/next-warren-buffett/authentication/providers)。
2. 在清單裡找到「匿名」（Anonymous）。
3. 點進去。若開關是啟用，就不要改。若是停用，打開後按儲存。
4. 不要啟用 Google。這個網站不使用 Google 登入。

### 2. 把 GitHub Pages 的網域加進去

1. 打開 [Authentication 的設定](https://console.firebase.google.com/project/next-warren-buffett/authentication/settings)。
2. 往下找到「授權網域」（Authorized domains）。
3. `localhost` 和 `next-warren-buffett.firebaseapp.com` 如果已經在清單裡，留著，本機測試靠 `localhost`。
4. 如果沒有 `shawshank1029.github.io`，按「新增網域」（Add domain）。
5. 只輸入 `shawshank1029.github.io`。不要加 `https://`，也不要加 `/stock-tracker`。
6. 按新增。

### 3. 貼上並發布 Firestore 規則

1. 打開 [Firestore 規則](https://console.firebase.google.com/project/next-warren-buffett/firestore/rules)。
2. 確認左上角是 **Firestore Database**，不是 Realtime Database。若專案有一個以上的資料庫，選 `(default)`，位置應是 asia-east1。
3. 上方分頁選「規則」（Rules），不要選「資料」。
4. 用編輯器把裡面原有的文字全部選取、刪掉。
5. 打開這個倉庫的 `firestore.rules`，從第一行複製到最後一行，貼上。
   - 第一行必須是 `rules_version = '2';`
   - 最後一個不是空白的字是 `}`
6. 按「發布」（Publish）。若再問一次是否發布，按發布。
7. 畫面上出現新的發布時間就好了。不用玩規則模擬器。

不要為了這一步去裝 Firebase CLI。倉庫裡的 `firebase.json` 只寫了規則檔的位置，沒有 Hosting，也沒有 Functions。請用上面的主控台貼上。

## 忘記某一頁的編輯密碼

網站寄不出重設信。主人用 Firebase 主控台換成新密碼。客戶端改不到 `private/auth`。

先算出新的雜湊，再貼進主控台。不要把密碼貼到會把內容送出去的網站。

### 用網頁計算（比較簡單）

1. 網站合併進 `main` 之後，打開 <https://shawshank1029.github.io/stock-tracker/tools/new-password-hash.html>。
2. 還沒合併的話，在專案資料夾執行 `python3 -m http.server`，打開 <http://localhost:8000/tools/new-password-hash.html>。不要直接雙擊檔案。
3. 把頁面文件上的 `salt` 貼進第一格，輸入新密碼，按「計算雜湊」。
4. 按「複製雜湊」。那一串是 64 個小寫英數。

這個頁面用的是倉庫裡的 `lib/password.js`，和網站同一套演算法。

### 用 Python（網頁打不開時）

在自己的電腦執行。把兩行引號裡的字換成那一頁的 `salt` 和新密碼：

```bash
python3 - <<'PY'
import hashlib, binascii
salt_hex = "貼上頁面的 salt"
password = "新密碼"
salt = binascii.unhexlify(salt_hex.strip())
print(hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100000).hex())
PY
```

終端機印出的那一行就是雜湊。算完可以關掉視窗。不要把這段連同真密碼一起貼到聊天室。

### 貼進 Firestore

1. 打開 [Firestore 資料](https://console.firebase.google.com/project/next-warren-buffett/firestore/databases/-default-/data)。若打不開，從左側選 Firestore Database，再選「資料」（Data），資料庫選 `(default)`。
2. 點集合 `pages`，再點要重設的那一頁。文件 ID 就是網址 `?page=` 後面那一串。
3. 右側欄位裡找到 `salt`。等一下計算時要用它。不要改 `salt`、`market`、`ownerUid`。
4. 點這份文件的子集合 `private`（在文件這一列附近，或麵包屑 `pages > 文件 ID > private`）。
5. 點文件 `auth`。
6. 點欄位 `hash` 的值，整段換成剛算出的 64 字元。不要加引號。類型維持 string。儲存。
7. 回到該頁，點子集合 `editors`。裡面每一筆都刪掉（點開文件，按刪除，再確認），刪到沒有為止。這樣那些瀏覽器會立刻變回唯讀。
8. 就算漏刪，舊雜湊也寫不進頁面。對方重新整理後要改，必須按「編輯」輸入新密碼。

如果 `private` 裡面沒有 `auth`：在該頁文件下新增子集合，集合 ID 填 `private`，文件 ID 填 `auth`（不要用自動編號），新增欄位 `hash`、類型 string，把雜湊貼上去，儲存。然後一樣清空 `editors`。

## 怎麼確認唯讀和編輯

規則發布之後：

1. 用電腦建立一個美股頁面，設一組密碼，新增一檔 `AAPL`。畫面應出現「已儲存到資料庫。」
2. 用手機的無痕視窗打開同一個網址。看得到頁面和 `AAPL`，沒有新增欄。按「編輯」後密碼打錯，仍然不能改。
3. 密碼打對之後可以再新增一檔。回到電腦重新整理，看得到這檔。
4. 按「鎖定」之後又變成唯讀。不按鎖定就關掉分頁，再用同一台瀏覽器打開，仍可以編輯。
5. 在電腦的開發者工具裡看 Application → Local Storage，美股頁有 `nwb.twelvedata.` 開頭的鍵。Firestore 那份頁面文件裡沒有這把金鑰。
6. 用上面的步驟把 `hash` 換成新密碼，並刪掉 `editors`。舊瀏覽器重新整理後不能再改；新密碼可以。

## GitHub Pages

繼續用 GitHub Pages，從 `main` 分支的根目錄發布。不要改成 Firebase Hosting。

1. 把變更合併進 `main`。
2. 設定頁：<https://github.com/shawshank1029/stock-tracker/settings/pages>
3. Source 維持 **Deploy from a branch**，Branch 選 **main**，資料夾選 **/ (root)**。
4. 網站網址：<https://shawshank1029.github.io/stock-tracker/>

JS 和 CSS 的網址帶有 `?v=`。改了 `lib/site.js`、`lib/password.js`、`lib/page-model.js`、`style.css` 這類檔案，要把 `lib/version.js` 的 `ASSET_VERSION` 加一，並把 `index.html`、`lib/site.js`、`tw/index.html`、`tools/new-password-hash.html` 裡的 `?v=` 改成同一個字，不然瀏覽器可能繼續用舊檔。

本機預覽請在專案資料夾執行：

```bash
python3 -m http.server
```

然後打開 <http://localhost:8000>。不要用檔案總管雙擊 `index.html`。

## 檔案

| 檔案 | 做什麼 |
| --- | --- |
| `index.html` | 首頁和單一頁面的標記。文案是繁體中文。 |
| `style.css` | 外觀。手機上輸入字級是 16px，按鈕夠大。 |
| `lib/site.js` | 匿名登入、建立頁面、唯讀／編輯、刪除整頁。 |
| `lib/portfolio-page.js` | 持股表、CSV、股價、圖、圓餅、大盤。 |
| `lib/portfolio-bridge.js` | 把頁面持股接上原本的加碼減碼算法，並留下股價欄位。 |
| `lib/password.js` | PBKDF2 雜湊。網站和主人的計算頁共用。 |
| `lib/page-model.js` | 頁面欄位、代號檢查。金鑰只透過這裡進 `localStorage`。 |
| `lib/firebase-config.js` | 公開的 Firebase 網頁設定。沒有 Analytics。 |
| `lib/version.js` | `?v=` 和 Firebase SDK 版號。 |
| `firestore.rules` | 要貼進主控台的安全規則。 |
| `firebase.json` | 只指向規則檔，沒有 Hosting。 |
| `tools/new-password-hash.html` | 主人在瀏覽器裡計算新雜湊。 |
| `portfolio.js`、`prices.js`、`chart-view.js`、`tw/holdings.js`、`tw/prices.js` | 加碼減碼、CSV、美股報價、台股報價和圖表。首頁會載入。 |

`tw/index.html` 只會回到首頁。

## 測試

不需要安裝套件。在專案資料夾執行：

```bash
node tests/password.test.js
node tests/page-model.test.js
node tests/rules.test.js
node tests/pages.test.js
node tests/portfolio-bridge.test.js
node tests/portfolio.test.js
node tests/tw-portfolio.test.js
```

看到「失敗 0 項」就代表那些例子都算對。`tests/rules.test.js` 只檢查規則檔有沒有寫上該有的限制，不會連上 Firebase，也沒有代替主控台按發布。
