// 首頁與單一頁面。匿名登入只是為了讓 Firestore 規則看得到請求。
// 編輯密碼先在這台瀏覽器做成雜湊，再寫進 editors/{uid}。規則會拿它跟讀不到的
// private/auth 比較。頁面、密碼文件、解鎖紀錄要分三次寫：規則的 get()
// 看不到同一批裡面剛寫的文件。
import { firebaseConfig } from './firebase-config.js?v=20261205-3';
import { FIREBASE_SDK_VERSION } from './version.js?v=20261205-3';
import { hashPassword, randomSalt } from './password.js?v=20261205-3';
import {
  buildNewPage,
  holdingsWrite,
  keySectionLabel,
  keySectionOpen,
  marketLabel,
  normalizeName,
  readApiKey,
  renamePayload,
  validPageId,
  validateMarket,
  validateName,
  validateNewPassword,
  writeApiKey,
} from './page-model.js?v=20261205-3';
import { readGeminiKey, writeGeminiKey } from './screenshot.js?v=20261205-3';
import { mountPortfolio } from './portfolio-page.js?v=20261205-3';

const sdkBase = 'https://www.gstatic.com/firebasejs/' + FIREBASE_SDK_VERSION;

let db = null;
let uid = '';
let pageId = '';
let pageData = null;
let editing = false;
let seriesMap = {};
let acceptedHash = '';
let pendingHash = '';
let accessNote = '';
let apiKeyPage = '';
let geminiKeyPage = '';
let saving = false;
let stopPageWatch = function () {};

function byId(id) {
  return document.getElementById(id);
}

function setStatus(id, message, isError) {
  const el = byId(id);
  el.textContent = message || '';
  el.classList.toggle('trouble', Boolean(isError && message));
}

function explainAuth(error) {
  const code = error && error.code;
  if (code === 'auth/operation-not-allowed') {
    return '無法匿名登入。請主人到 Firebase 主控台啟用「匿名」登入。';
  }
  if (code === 'auth/unauthorized-domain') {
    return '這個網址還沒加入 Firebase 的授權網域。請主人把 shawshank1029.github.io 加進去。本機請用 localhost。';
  }
  return '無法連上登入服務。請檢查網路後重新整理。';
}

function explain(error, deniedMessage, fallback) {
  const code = error && error.code;
  if (code === 'permission-denied') return deniedMessage;
  if (code === 'unavailable' || code === 'deadline-exceeded') return '現在連不到資料庫，請稍後再試。';
  if (code === 'failed-precondition') return '資料庫索引還沒準備好。請稍後再試。';
  return fallback;
}

function closeOnBackdrop(dialog) {
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) dialog.close();
  });
}

function syncMarketHint() {
  byId('us-key-hint').hidden = !byId('market-us').checked;
}

function resetCreateForm() {
  byId('create-form').reset();
  byId('us-key-hint').hidden = true;
  setStatus('create-error', '', true);
  setStatus('create-status', '');
}

function showHome() {
  stopPageWatch();
  pageId = '';
  pageData = null;
  editing = false;
  acceptedHash = '';
  pendingHash = '';
  accessNote = '';
  apiKeyPage = '';
  geminiKeyPage = '';
  seriesMap = {};
  document.title = 'Next Warren Buffett';
  byId('home-view').hidden = false;
  byId('page-view').hidden = true;
  byId('boot-status').hidden = true;
}

function showInvalid(message) {
  stopPageWatch();
  byId('home-view').hidden = true;
  byId('page-view').hidden = false;
  byId('page-body').hidden = true;
  byId('missing-page').hidden = false;
  byId('missing-page').textContent = message;
  byId('boot-status').hidden = true;
  document.title = '找不到頁面 · Next Warren Buffett';
}

function route() {
  const params = new URLSearchParams(location.search);
  const id = params.get('page');
  if (!id) {
    showHome();
    return;
  }
  if (!validPageId(id)) {
    showInvalid('網址裡的頁面編號不正確。');
    return;
  }
  const askUnlock = params.get('notice') === 'unlock';
  if (askUnlock) {
    const url = new URL(location.href);
    url.searchParams.delete('notice');
    history.replaceState({}, '', url);
  }
  showPage(id, askUnlock);
}

function watchHome(onSnapshot, query, collection, orderBy) {
  const pages = query(collection(db, 'pages'), orderBy('createdAt', 'desc'));
  onSnapshot(pages, function (snap) {
    setStatus('list-status', '');
    renderPageList(snap.docs.map(function (item) {
      return { id: item.id, name: item.get('name'), market: item.get('market') };
    }));
  }, function (error) {
    console.error(error);
    byId('empty-pages').hidden = true;
    byId('page-list').replaceChildren();
    setStatus('list-status', explain(error, '資料庫拒絕讀取。請主人到 Firebase 主控台發布 firestore.rules。', '讀取頁面失敗。請稍後重新整理。'), true);
  });
}

function renderPageList(pages) {
  const list = byId('page-list');
  list.replaceChildren();
  byId('empty-pages').hidden = pages.length !== 0;
  pages.forEach(function (page) {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = '?page=' + encodeURIComponent(page.id);
    const name = document.createElement('span');
    name.className = 'page-link-name';
    name.textContent = page.name || '未命名';
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = marketLabel(page.market) || '未知';
    link.append(name, badge);
    li.append(link);
    list.append(li);
  });
}

function showPage(id, askUnlock) {
  stopPageWatch();
  pageId = id;
  pageData = null;
  editing = false;
  acceptedHash = '';
  pendingHash = '';
  accessNote = '';
  apiKeyPage = '';
  geminiKeyPage = '';
  byId('home-view').hidden = true;
  byId('page-view').hidden = false;
  byId('page-body').hidden = true;
  byId('missing-page').hidden = true;
  byId('boot-status').hidden = true;
  setStatus('page-status', '正在讀取這一頁…');
  document.title = 'Next Warren Buffett';

  const pageRef = docRef('pages', id);
  const editorRef = docRef('pages', id, 'editors', uid);
  const unsubPage = watchDoc(pageRef, function (snap) {
    if (!snap.exists()) {
      pageData = null;
      byId('page-body').hidden = true;
      byId('missing-page').hidden = false;
      byId('missing-page').textContent = '找不到這個頁面。';
      setStatus('page-status', '');
      document.title = '找不到頁面 · Next Warren Buffett';
      return;
    }
    pageData = snap.data();
    renderPage();
    if (askUnlock && !editing) {
      askUnlock = false;
      setStatus('unlock-status', '頁面已建立。請再輸入剛才的編輯密碼。');
      byId('unlock-dialog').showModal();
    }
  }, function (error) {
    console.error(error);
    setStatus('page-status', explain(error, '資料庫拒絕讀取。請主人到 Firebase 主控台發布 firestore.rules。', '讀取這一頁失敗。請稍後重新整理。'), true);
  });
  const unsubEditor = watchDoc(editorRef, function (snap) {
    onEditorSnap(snap);
  }, function (error) {
    console.error(error);
    editing = false;
    accessNote = '讀不到這台瀏覽器的編輯狀態。請稍後重新整理。';
    refreshEditorChrome();
  });
  const unsubSeries = watchDoc(queryFn(collectionRef(db, 'pages', id, 'series')), function (snap) {
    seriesMap = {};
    snap.forEach(function (item) {
      seriesMap[item.id] = item.data();
    });
    syncPortfolio();
  }, function (error) {
    console.error(error);
  });
  stopPageWatch = function () {
    unsubPage();
    unsubEditor();
    unsubSeries();
  };
}

function renderPage() {
  if (!pageData) return;
  const name = pageData.name || '未命名';
  document.title = name + ' · Next Warren Buffett';
  byId('opened-name').textContent = name;
  byId('page-market').textContent = marketLabel(pageData.market) || '未知';
  byId('missing-page').hidden = true;
  byId('page-body').hidden = false;
  if (byId('page-status').textContent === '正在讀取這一頁…') setStatus('page-status', '');
  renderApiKey();
  refreshEditorChrome();
}

function renderAccess() {
  const banner = byId('access-banner');
  if (pendingHash && !editing) {
    banner.className = 'banner read';
    banner.textContent = '正在確認這台瀏覽器的編輯權限…';
    byId('edit-open').hidden = true;
    byId('lock-btn').hidden = true;
    return;
  }
  if (editing) {
    banner.className = 'banner edit';
    banner.textContent = '編輯中。這台瀏覽器會記住，直到按「鎖定」。密碼沒有存在這台裝置。';
    byId('edit-open').hidden = true;
    byId('lock-btn').hidden = false;
    return;
  }
  banner.className = 'banner read';
  banner.textContent = accessNote || '目前是唯讀。知道這一頁密碼的人可以按「編輯」。';
  byId('edit-open').hidden = false;
  byId('lock-btn').hidden = true;
}

function syncPortfolio() {
  if (!pageData || !pageId) return;
  portfolio.update({
    pageId: pageId,
    market: pageData.market,
    name: pageData.name,
    editing: editing,
    holdings: Array.isArray(pageData.holdings) ? pageData.holdings : [],
    series: seriesMap,
  });
}

function refreshEditorChrome() {
  if (!pageData) return;
  renderAccess();
  renderApiKey();
  renderGeminiKey();
  syncPortfolio();
}

function bindKeyDisclosure(detailsId, wordId) {
  const details = byId(detailsId);
  const syncWord = function () {
    byId(wordId).textContent = details.open ? '收合' : '展開';
  };
  details.addEventListener('toggle', syncWord);
  details.querySelector('summary').addEventListener('click', function () {
    setTimeout(syncWord, 0);
  });
}

function applyKeyDisclosure(details, saved, summary, word, title) {
  summary.textContent = keySectionLabel(title, Boolean(saved));
  const token = pageId + ':' + (saved ? '1' : '0');
  if (details.dataset.applied !== token) {
    details.open = keySectionOpen(Boolean(saved));
    details.dataset.applied = token;
  }
  word.textContent = details.open ? '收合' : '展開';
}

function renderApiKey() {
  const box = byId('twelve-box');
  const show = Boolean(pageData && pageData.market === 'us' && editing);
  box.hidden = !show;
  const details = byId('twelve-details');
  if (!show || !pageId) {
    delete details.dataset.applied;
    return;
  }
  const saved = readApiKey(localStorage, pageId);
  if (apiKeyPage !== pageId) {
    apiKeyPage = pageId;
    byId('twelve-key').value = saved;
  }
  byId('twelve-state').textContent = saved
    ? '這台瀏覽器已存有金鑰，不會上傳。'
    : '這台瀏覽器還沒有存金鑰。';
  applyKeyDisclosure(details, saved, byId('twelve-summary'), byId('twelve-toggle-word'), 'Twelve Data 金鑰');
}

function renderGeminiKey() {
  const box = byId('gemini-box');
  const show = Boolean(pageData && editing);
  box.hidden = !show;
  const details = byId('gemini-details');
  if (!show || !pageId) {
    delete details.dataset.applied;
    return;
  }
  const saved = readGeminiKey(localStorage, pageId);
  if (geminiKeyPage !== pageId) {
    geminiKeyPage = pageId;
    byId('gemini-key').value = saved;
  }
  byId('gemini-state').textContent = saved
    ? '這台瀏覽器已存有金鑰。辨識時會把它送給 Google，不會寫進這一頁。'
    : '這台瀏覽器還沒有存金鑰。';
  applyKeyDisclosure(details, saved, byId('gemini-summary'), byId('gemini-toggle-word'), 'Gemini 金鑰');
}

async function onEditorSnap(snap) {
  if (!pageId) return;
  if (!snap.exists()) {
    acceptedHash = '';
    pendingHash = '';
    editing = false;
    refreshEditorChrome();
    return;
  }
  const hash = typeof snap.get('hash') === 'string' ? snap.get('hash') : '';
  if (hash && hash === acceptedHash) {
    editing = true;
    accessNote = '';
    refreshEditorChrome();
    return;
  }
  if (!hash || hash === pendingHash) return;
  pendingHash = hash;
  refreshEditorChrome();
  const verdict = await confirmEditor(hash);
  if (pendingHash !== hash) return;
  pendingHash = '';
  if (verdict === true) {
    acceptedHash = hash;
    editing = true;
    accessNote = '';
    refreshEditorChrome();
    return;
  }
  editing = false;
  acceptedHash = '';
  accessNote = verdict === null ? '暫時無法確認編輯權限，這次先以唯讀開啟。請稍後重新整理。' : '';
  refreshEditorChrome();
  if (verdict === false) {
    try {
      await deleteDoc(docRef('pages', pageId, 'editors', uid));
    } catch (error) {
      console.error(error);
    }
  }
}

async function confirmEditor(hash) {
  if (!/^[0-9a-f]{64}$/.test(hash)) return false;
  try {
    await setDoc(docRef('pages', pageId, 'editors', uid), {
      hash: hash,
      unlockedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    console.error(error);
    if (error && error.code === 'permission-denied') return false;
    return null;
  }
}

async function createPage(input) {
  const nameError = validateName(input.name);
  const marketError = validateMarket(input.market);
  const passwordError = validateNewPassword(input.password, input.again);
  const problem = nameError || marketError || passwordError;
  if (problem) {
    setStatus('create-error', problem, true);
    return;
  }
  const submit = byId('create-submit');
  submit.disabled = true;
  setStatus('create-error', '', true);
  setStatus('create-status', '正在計算密碼…');
  const salt = randomSalt();
  let id = '';
  try {
    const hash = await hashPassword(input.password, salt);
    const ref = newPageRef();
    id = ref.id;
    setStatus('create-status', '正在建立頁面…');
    await setDoc(ref, Object.assign(buildNewPage({
      name: input.name,
      market: input.market,
      salt: salt,
      ownerUid: uid,
    }), {
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }));
    try {
      await setDoc(docRef('pages', id, 'private', 'auth'), { hash: hash });
    } catch (authError) {
      await deleteDoc(ref).catch(function (error) { console.error(error); });
      throw authError;
    }
    let needUnlock = false;
    try {
      await setDoc(docRef('pages', id, 'editors', uid), {
        hash: hash,
        unlockedAt: serverTimestamp(),
      });
    } catch (editorError) {
      console.error(editorError);
      needUnlock = true;
    }
    byId('create-dialog').close();
    location.assign('?page=' + encodeURIComponent(id) + (needUnlock ? '&notice=unlock' : ''));
  } catch (error) {
    console.error(error);
    setStatus('create-error', explain(error, '資料庫拒絕建立。請主人確認已經發布 Firestore 規則。', '建立失敗。請稍後再試。'), true);
    setStatus('create-status', '');
    submit.disabled = false;
  }
}

async function saveHoldings(list) {
  if (saving) return false;
  if (!editing || !pageData) {
    setStatus('page-status', '目前是唯讀。請先按「編輯」並輸入密碼。', true);
    return false;
  }
  saving = true;
  setStatus('page-status', '正在儲存…');
  try {
    await updateDoc(docRef('pages', pageId), Object.assign(holdingsWrite(list), {
      updatedAt: serverTimestamp(),
    }));
    setStatus('page-status', '已儲存到資料庫。');
    return true;
  } catch (error) {
    console.error(error);
    if (error && error.code === 'permission-denied') {
      editing = false;
      acceptedHash = '';
      refreshEditorChrome();
      setStatus('page-status', '沒有寫入權限。請再按「編輯」輸入密碼。', true);
      try {
        await deleteDoc(docRef('pages', pageId, 'editors', uid));
      } catch (deleteError) {
        console.error(deleteError);
      }
    } else {
      setStatus('page-status', explain(error, '沒有寫入權限。', '沒有儲存。請稍後再試。'), true);
    }
    return false;
  } finally {
    saving = false;
  }
}

async function renamePage(name) {
  const payload = renamePayload(name);
  if (payload.error) return payload;
  if (!editing || !pageData || !pageId) {
    return { error: '目前是唯讀。請先按「編輯」並輸入密碼。' };
  }
  await updateDoc(docRef('pages', pageId), {
    name: payload.name,
    updatedAt: serverTimestamp(),
  });
  pageData.name = payload.name;
  renderPage();
  return { name: payload.name };
}

async function saveSeries(symbol, points, day) {
  if (!editing || !pageId || !/^[A-Za-z0-9._-]{1,40}$/.test(symbol)) return false;
  await setDoc(docRef('pages', pageId, 'series', symbol), {
    points: points,
    day: day,
  });
  return true;
}

async function deleteSeries(symbol) {
  if (!editing || !pageId || !symbol) return;
  try {
    await deleteDoc(docRef('pages', pageId, 'series', symbol));
  } catch (error) {
    console.error(error);
  }
}

async function deleteWholePage() {
  if (!editing || !pageId) throw new Error('唯讀');
  const seriesSnap = await getDocsFn(collectionRef(db, 'pages', pageId, 'series'));
  const editorsSnap = await getDocsFn(collectionRef(db, 'pages', pageId, 'editors'));
  const batch = writeBatchFn(db);
  seriesSnap.forEach(function (item) { batch.delete(item.ref); });
  editorsSnap.forEach(function (item) { batch.delete(item.ref); });
  batch.delete(docRef('pages', pageId, 'private', 'auth'));
  batch.delete(docRef('pages', pageId));
  await batch.commit();
  location.assign('./');
}

function wire() {
  const createDialog = byId('create-dialog');
  const unlockDialog = byId('unlock-dialog');
  closeOnBackdrop(createDialog);
  closeOnBackdrop(unlockDialog);
  createDialog.addEventListener('close', resetCreateForm);
  unlockDialog.addEventListener('close', function () {
    byId('unlock-form').reset();
    setStatus('unlock-error', '', true);
    setStatus('unlock-status', '');
  });
  byId('create-open').addEventListener('click', function () {
    syncMarketHint();
    createDialog.showModal();
  });
  byId('create-cancel').addEventListener('click', function () {
    createDialog.close();
  });
  byId('market-us').addEventListener('change', syncMarketHint);
  byId('market-tw').addEventListener('change', syncMarketHint);
  byId('create-form').addEventListener('submit', function (event) {
    event.preventDefault();
    const market = byId('market-us').checked ? 'us' : (byId('market-tw').checked ? 'tw' : '');
    createPage({
      name: normalizeName(byId('page-name').value),
      market: market,
      password: byId('edit-password').value,
      again: byId('edit-password-2').value,
    });
  });
  byId('edit-open').addEventListener('click', function () {
    setStatus('unlock-error', '', true);
    setStatus('unlock-status', '');
    unlockDialog.showModal();
    byId('unlock-password').focus();
  });
  byId('unlock-cancel').addEventListener('click', function () {
    unlockDialog.close();
  });
  byId('unlock-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!pageData) return;
    const password = byId('unlock-password').value;
    if (!password) {
      setStatus('unlock-error', '請輸入密碼', true);
      return;
    }
    if (!pageData.salt) {
      setStatus('unlock-error', '這一頁缺少 salt，請主人到主控台檢查。', true);
      return;
    }
    const submit = byId('unlock-submit');
    submit.disabled = true;
    setStatus('unlock-error', '', true);
    setStatus('unlock-status', '正在確認密碼…');
    try {
      const hash = await hashPassword(password, pageData.salt);
      await setDoc(docRef('pages', pageId, 'editors', uid), {
        hash: hash,
        unlockedAt: serverTimestamp(),
      });
      acceptedHash = hash;
      editing = true;
      accessNote = '';
      unlockDialog.close();
      refreshEditorChrome();
    } catch (error) {
      console.error(error);
      setStatus('unlock-error', explain(
        error,
        '密碼不正確。若確定沒打錯，請網站主人到 Firebase 主控台檢查這一頁的 private/auth。',
        '無法解鎖。請稍後再試。'
      ), true);
      setStatus('unlock-status', '');
    } finally {
      submit.disabled = false;
      byId('unlock-password').value = '';
    }
  });
  byId('lock-btn').addEventListener('click', async function () {
    try {
      await deleteDoc(docRef('pages', pageId, 'editors', uid));
      setStatus('page-status', '已鎖定。要再改請按「編輯」。');
    } catch (error) {
      console.error(error);
      setStatus('page-status', '沒有鎖上，請再試一次。', true);
    }
  });
  bindKeyDisclosure('twelve-details', 'twelve-toggle-word');
  bindKeyDisclosure('gemini-details', 'gemini-toggle-word');
  byId('twelve-save').addEventListener('click', function () {
    if (!pageId) return;
    const saved = writeApiKey(localStorage, pageId, byId('twelve-key').value);
    apiKeyPage = '';
    renderApiKey();
    setStatus('page-status', saved ? '金鑰只存在這台瀏覽器。' : '已從這台瀏覽器移除金鑰。');
    portfolio.noteKeySaved();
  });
  byId('twelve-clear').addEventListener('click', function () {
    if (!pageId) return;
    writeApiKey(localStorage, pageId, '');
    byId('twelve-key').value = '';
    apiKeyPage = '';
    renderApiKey();
    setStatus('page-status', '已從這台瀏覽器移除金鑰。');
  });
  byId('gemini-save').addEventListener('click', function () {
    if (!pageId || !editing) return;
    const saved = writeGeminiKey(localStorage, pageId, byId('gemini-key').value);
    geminiKeyPage = '';
    renderGeminiKey();
    setStatus('page-status', saved ? 'Gemini 金鑰只存在這台瀏覽器。' : '已從這台瀏覽器移除 Gemini 金鑰。');
  });
  byId('gemini-clear').addEventListener('click', function () {
    if (!pageId || !editing) return;
    writeGeminiKey(localStorage, pageId, '');
    byId('gemini-key').value = '';
    geminiKeyPage = '';
    renderGeminiKey();
    setStatus('page-status', '已從這台瀏覽器移除 Gemini 金鑰。');
  });
}

let docRef = function () { throw new Error('尚未連線'); };
let newPageRef = docRef;
let setDoc = docRef;
let updateDoc = docRef;
let deleteDoc = docRef;
let serverTimestamp = docRef;
let watchDoc = docRef;
let collectionRef = docRef;
let queryFn = docRef;
let getDocsFn = docRef;
let writeBatchFn = docRef;

const portfolio = mountPortfolio({
  saveHoldings: saveHoldings,
  saveSeries: saveSeries,
  deleteSeries: deleteSeries,
  deletePage: deleteWholePage,
  renamePage: renamePage,
  getApiKey: function () {
    return pageId ? readApiKey(localStorage, pageId) : '';
  },
  getGeminiKey: function () {
    return pageId ? readGeminiKey(localStorage, pageId) : '';
  },
});

async function boot() {
  wire();
  let appMod;
  let authMod;
  let storeMod;
  try {
    [appMod, authMod, storeMod] = await Promise.all([
      import(sdkBase + '/firebase-app.js'),
      import(sdkBase + '/firebase-auth.js'),
      import(sdkBase + '/firebase-firestore.js'),
    ]);
  } catch (error) {
    console.error(error);
    setStatus('boot-status', '載入 Firebase 失敗。請檢查網路後重新整理。', true);
    return;
  }
  const app = appMod.initializeApp(firebaseConfig);
  const auth = authMod.getAuth(app);
  auth.languageCode = 'zh-TW';
  db = storeMod.getFirestore(app);
  docRef = function (collectionName, id, sub, subId) {
    if (sub) return storeMod.doc(db, collectionName, id, sub, subId);
    return storeMod.doc(db, collectionName, id);
  };
  newPageRef = function () {
    return storeMod.doc(storeMod.collection(db, 'pages'));
  };
  setDoc = storeMod.setDoc;
  updateDoc = storeMod.updateDoc;
  deleteDoc = storeMod.deleteDoc;
  serverTimestamp = storeMod.serverTimestamp;
  watchDoc = storeMod.onSnapshot;
  collectionRef = storeMod.collection;
  queryFn = storeMod.query;
  getDocsFn = storeMod.getDocs;
  writeBatchFn = storeMod.writeBatch;
  try {
    await authMod.setPersistence(auth, authMod.browserLocalPersistence);
  } catch (error) {
    console.error(error);
  }
  let signingIn = false;
  let started = false;
  authMod.onAuthStateChanged(auth, function (user) {
    if (!user) {
      if (signingIn) return;
      signingIn = true;
      authMod.signInAnonymously(auth).catch(function (error) {
        console.error(error);
        setStatus('boot-status', explainAuth(error), true);
      }).finally(function () {
        signingIn = false;
      });
      return;
    }
    if (started) return;
    started = true;
    uid = user.uid;
    watchHome(storeMod.onSnapshot, storeMod.query, storeMod.collection, storeMod.orderBy);
    route();
  });
}

boot().catch(function (error) {
  console.error(error);
  setStatus('boot-status', '網站沒有啟動。請重新整理。', true);
});
