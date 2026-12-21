// === 1. 引入 Firebase SDK ===
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.1.0/firebase-app.js";
import { getFirestore, collection, getDocs, getDoc, doc, setDoc, deleteDoc, query, where, orderBy, Timestamp, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.1.0/firebase-firestore.js";

// === 2. 你的 Firebase 專案金鑰配置 ===
const firebaseConfig = {
    apiKey: "AIzaSyA1DkzpRd12yNx7beXALPRa6UtgA2AS10k",
    authDomain: "anime-tracker-1ecb9.firebaseapp.com",
    projectId: "anime-tracker-1ecb9",
    storageBucket: "anime-tracker-1ecb9.firebasestorage.app",
    messagingSenderId: "951060497354",
    appId: "1:951060497354:web:68f52626b13cc051870533"
};

// 👇 ⚠️請在這裡貼上你從 Apps Script 部署拿到的「網頁應用程式網址」⚠️ 👇
const gasApiUrl = "https://script.google.com/macros/s/AKfycbxAfbSRgD7KgFQG-mcETEbXJcgCLp7qXPmDLztzITOImCvs3opA8ZwaemR9N07PAf9a1g/exec"; 

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const defaultImg = "https://placehold.co/200x300/e0e0e0/333333?text=待更新&font=roboto";

let allAnimeData = [];
let currentFilteredData = [];

// DOM 元素
const gridContainer = document.getElementById('anime-grid');
const filterSelect = document.getElementById('category-filter');
const typeSelect = document.getElementById('type-filter');
const finishedSelect = document.getElementById('finished-filter');
const sortSelect = document.getElementById('sort-select');
const searchInput = document.getElementById('search-input');
const btnAdd = document.getElementById('btn-add');
const detailModal = document.getElementById('detail-modal');
const formModal = document.getElementById('form-modal');
const animeForm = document.getElementById('anime-form');

// --- 3. 本機快取（減少 Firestore 全量讀取） ---
const INCREMENTAL_MIN_INTERVAL_MS = 30 * 60 * 1000; // 增量檢查最短間隔 30 分鐘，避免每次開站都查
let cacheSavedAt = 0;
let lastSyncAt = 0; // 已同步到的 updatedAt（ms），只讀這之後的變更
let lastCheckAt = 0; // 上次增量檢查時間，30 分鐘節流用
let syncError = '';
let cleanupMsg = ''; // 整理刪除結果（試算表沒有的 ID 從資料庫刪除）
try { const st = JSON.parse(localStorage.getItem('anime-sync-state') || '{}'); if (st.error) syncError = st.error; if (st.lastSuccess) lastCheckAt = st.lastSuccess; } catch (e) {}
function fmtSyncTime(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    const p2 = n => String(n).padStart(2, '0');
    return `${d.getMonth()+1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
function describeSyncError(e) {
    const msg = String(e?.code || e?.message || e || '');
    if (/resource-exhausted|quota|RESOURCE_EXHAUSTED/i.test(msg)) return '額度不足';
    if (/unavailable|network|offline|failed to fetch/i.test(msg)) return '網路連不上';
    if (/permission-denied/i.test(msg)) return '權限不足';
    return msg || '未知錯誤';
}
function updateSyncUI() {
    const btn = document.getElementById('btn-sync');
    const statusEl = document.getElementById('sync-status');
    const errEl = document.getElementById('sync-error');
    const lastEl = document.getElementById('sync-last');
    const cleanupEl = document.getElementById('sync-cleanup');
    if (!btn) return;
    btn.textContent = syncError ? '⚠️ 同步' : '✓ 同步';
    btn.classList.toggle('sync-error-btn', !!syncError);
    if (statusEl) statusEl.textContent = syncError ? '⚠️ 無法同步' : '✓ 已同步';
    if (errEl) { errEl.style.display = syncError ? '' : 'none'; errEl.textContent = syncError ? '錯誤：' + syncError : ''; }
    if (lastEl) lastEl.textContent = '上次同步：' + fmtSyncTime(lastCheckAt);
    if (cleanupEl) { cleanupEl.style.display = cleanupMsg ? '' : 'none'; cleanupEl.textContent = cleanupMsg; }
    try { localStorage.setItem('anime-sync-state', JSON.stringify({ error: syncError, lastSuccess: lastCheckAt })); } catch (e) {}
}
function setSyncOk() { syncError = ''; updateSyncUI(); }
function setSyncFail(e) { syncError = describeSyncError(e); updateSyncUI(); }

// 完結狀態：讀 finished 欄位；true=已完結、false=未完結、沒資料=null（不顯示標籤）
function normalizeFinished(v) {
    if (v === true || v === 1) return true;
    if (v === false || v === 0) return false;
    const s = String(v ?? '').trim().toLowerCase();
    if (['true','1','已完結','完結','finished','completed','complete','done'].includes(s)) return true;
    if (['false','0','未完結','播出中','airing','ongoing','not_finished','unfinished'].includes(s)) return false;
    return null;
}
function finishedBadgeHtml(item, inline = false) {
    if (item.finished === null || item.finished === undefined) return '';
    const cls = item.finished ? 'finished' : 'unfinished';
    const label = item.finished ? '已完結' : '未完結';
    return `<span class="finished-badge${inline ? ' inline' : ''} ${cls}">${label}</span>`;
}

function normalizeAnime(id, d) {
    const rawStatus = String(d.watchStatus ?? d.status ?? d.watched ?? "").trim().toUpperCase();
    let status = 'unwatched';
    let statusText = '未觀看';
    if (['TRUE','WATCHED','已觀看','已看完','全看完','看完'].includes(rawStatus)) {
        status = 'watched'; statusText = '已觀看';
    } else if (rawStatus === 'DROPPED' || rawStatus === 'UNINTERESTED' || rawStatus === '沒興趣') {
        status = 'dropped'; statusText = '沒興趣';
    }
    return {
        id: id,
        title: d.title || "",
        date: d.date || "",
        episodes: d.episodes || "",
        rating: d.rating || "",
        image: d.imageUrl || d.image || "",
        note: d.notes || "",
        status: status,
        statusText: statusText,
        type: d.animeType || 'single',
        webScore: (d.webScore === undefined || d.webScore === null || d.webScore === '') ? null : Number(d.webScore),
        finished: normalizeFinished(d.finished),
        updatedAt: d.updatedAt?.toMillis ? d.updatedAt.toMillis() : (Number(d.updatedAt) || 0),
    };
}

function idbOpen() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('anime-cache', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
async function cacheGet() {
    try {
        const dbCache = await idbOpen();
        return await new Promise((resolve, reject) => {
            const req = dbCache.transaction('kv').objectStore('kv').get('animes-v2');
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch (e) { console.log("快取讀取失敗", e); return null; }
}
async function cacheSet(data, savedAt) {
    cacheSavedAt = savedAt;
    try {
        const dbCache = await idbOpen();
        await new Promise((resolve, reject) => {
            const tx = dbCache.transaction('kv', 'readwrite');
            tx.objectStore('kv').put({ savedAt: savedAt, lastSyncAt: lastSyncAt, lastCheckAt: lastCheckAt, syncError: syncError, data: data }, 'animes-v2');
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
    } catch (e) { console.log("快取寫入失敗", e); }
}

// --- 3b. 抓取資料（快取優先；有快取只增量讀 updatedAt 之後的變更，無快取才全量一次） ---
async function fetchAnimeData(forceRefresh = false) {
    const cached = await cacheGet();
    const hasCache = cached && Array.isArray(cached.data) && cached.data.length > 0;
    if (hasCache) {
        cacheSavedAt = cached.savedAt || 0;
        lastSyncAt = cached.lastSyncAt || cached.savedAt || 0;
        lastCheckAt = cached.lastCheckAt || cached.savedAt || lastCheckAt || 0;
        if (cached.syncError !== undefined) syncError = cached.syncError || '';
        updateSyncUI();
        allAnimeData = cached.data;
        applyFilterAndSort();
        // 30 分鐘內已同步過就不查 Firestore（0 讀取）；按 ↻ 強制增量檢查
        if (!forceRefresh && (Date.now() - lastCheckAt) < INCREMENTAL_MIN_INTERVAL_MS) { updateSyncUI(); return; }
        try {
            const q = query(collection(db, "animes"),
                where("updatedAt", ">", Timestamp.fromMillis(lastSyncAt)),
                orderBy("updatedAt"));
            const snap = await getDocs(q); // 只回傳變更文件；無變更約 1 次讀取
            const byId = new Map(allAnimeData.map(x => [x.id, x]));
            snap.forEach(d => {
                const data = d.data();
                if (data.deleted === true) byId.delete(d.id);
                else byId.set(d.id, normalizeAnime(d.id, data));
            });
            allAnimeData = [...byId.values()];
            snap.forEach(d => { const t = d.data().updatedAt?.toMillis?.() || 0; if (t > lastSyncAt) lastSyncAt = t; });
            lastCheckAt = Date.now();
            setSyncOk();
            await cacheSet(allAnimeData, Date.now());
            if (!snap.empty) applyFilterAndSort();
        } catch (e) { console.error("增量同步失敗，沿用快取", e); setSyncFail(e); }
        return;
    }
    try {
        gridContainer.innerHTML = '<p class="loading-text">資料載入中，請稍候...</p>';
        const querySnapshot = await getDocs(collection(db, "animes"));
        allAnimeData = [];
        querySnapshot.forEach(d => { if (d.data().deleted !== true) allAnimeData.push(normalizeAnime(d.id, d.data())); });
        lastSyncAt = Date.now(); lastCheckAt = Date.now();
        setSyncOk();
        await cacheSet(allAnimeData, Date.now());
        applyFilterAndSort();
    } catch (error) {
        console.error("Firebase 讀取錯誤:", error);
        setSyncFail(error);
        gridContainer.innerHTML = "<p>讀取失敗，請檢查網路或金鑰設定。</p>";
    }
}


// --- 3c. 整理刪除：試算表刪掉的，網頁/資料庫也刪 ---
// 按「重新同步」時跟試算表 ID 清單比對；試算表沒有的 ID 直接從 Firestore 刪除並移除本機快取。
// 省讀取：用本機快取清單比對，不讀 Firestore；只有多出的 ID 才送刪除。
async function cleanupExtraIds() {
    if (!gasApiUrl || !allAnimeData.length) return;
    let sheetIds;
    try {
        const res = await fetch(gasApiUrl + '?action=listIds');
        const data = await res.json();
        if (!data || data.ok !== true || !Array.isArray(data.ids)) throw new Error('試算表清單格式錯誤');
        sheetIds = new Set(data.ids.map(x => String(x).trim()).filter(x => /^\d{4}-\d{2}$/.test(x)));
    } catch (e) {
        console.error("整理刪除失敗，讀不到試算表清單", e);
        cleanupMsg = '整理刪除失敗：讀不到試算表清單';
        updateSyncUI();
        return;
    }
    // 防呆：清單太少視為讀取不完整，不刪任何資料
    if (sheetIds.size < 1000 || sheetIds.size < allAnimeData.length * 0.5) {
        cleanupMsg = '整理刪除取消：試算表清單不完整';
        updateSyncUI();
        return;
    }
    const now = Date.now();
    // 剛新增（10 分鐘內）的先不刪，避免網站新增還沒同步到試算表就被誤刪；
    // updatedAt 不明的是舊快取殘留（例如改編號前的舊 ID），要刪，否則永遠清不掉
    const extras = allAnimeData.filter(item =>
        !sheetIds.has(String(item.id)) && (!item.updatedAt || (now - item.updatedAt > 10 * 60 * 1000)));
    // 上限放寬：一次刪很多筆後快取殘留可能超過 50 筆，原本 >50 全取消會永遠刪不掉；
    // 清單完整性已由上面的筆數防呆把關，這裡只擋異常大量
    if (extras.length > 500) {
        cleanupMsg = `整理刪除取消：多出 ${extras.length} 筆太多，請先確認試算表`;
        updateSyncUI();
        return;
    }
    const deletedIds = [];
    for (const item of extras) {
        try {
            await deleteDoc(doc(db, "animes", item.id));
            deletedIds.push(item.id);
        } catch (e) { console.error("整理刪除失敗", item.id, e); }
    }
    if (deletedIds.length) {
        const delSet = new Set(deletedIds);
        allAnimeData = allAnimeData.filter(item => !delSet.has(item.id));
    }
    // 補回快取缺少的 ID：增量同步只抓 updatedAt 之後的變更，
    // 快取若缺舊文件（例如改編號後舊時間戳）永遠補不回，重新同步時逐筆抓回
    const cacheIds = new Set(allAnimeData.map(item => String(item.id)));
    const missingIds = [...sheetIds].filter(id => !cacheIds.has(id));
    const addedIds = [];
    if (missingIds.length && missingIds.length <= 300) {
        for (const id of missingIds) {
            try {
                const snap = await getDoc(doc(db, "animes", id));
                if (snap.exists() && snap.data().deleted !== true) {
                    allAnimeData.push(normalizeAnime(snap.id, snap.data()));
                    addedIds.push(id);
                }
            } catch (e) { console.error("補回缺少資料失敗", id, e); }
        }
    }
    if (deletedIds.length || addedIds.length) {
        await cacheSet(allAnimeData, Date.now());
        applyFilterAndSort();
    }
    const parts = [];
    parts.push(deletedIds.length ? `整理刪除：已刪 ${deletedIds.length} 筆（${deletedIds.join('、')}）` : '整理刪除：沒有多餘資料');
    if (addedIds.length) parts.push(`補回缺少 ${addedIds.length} 筆（${addedIds.join('、')}）`);
    else if (missingIds.length > 300) parts.push(`缺少 ${missingIds.length} 筆太多，未自動補回`);
    cleanupMsg = parts.join('；');
    updateSyncUI();
}

// --- 4. 篩選、排序與系列分組 ---
const expandedSeries = new Set();

function seriesKey(item) {
    const id = String(item.id || '');
    return id.includes('-') ? id.split('-')[0] : id;
}
function seasonNum(item) {
    const parts = String(item.id || '').split('-');
    const n = parseInt(parts[1], 10);
    return isNaN(n) ? 999 : n;
}
function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
// 已觀看顯示自己的評分；未觀看/沒興趣顯示網評
function scoreDisplay(item, full = false) {
    if (item.status === 'watched') {
        const r = Number(item.rating);
        const icon = r >= 4 ? '🩷' : r === 3 ? '🧡' : r >= 1 ? '❌' : '';
        return r ? `${icon}${r}` : '';
    }
    const has = item.webScore !== null && item.webScore !== undefined && item.webScore !== '' && !isNaN(item.webScore);
    if (!has) return '';
    return full ? `⭐網評 ${Number(item.webScore).toFixed(1)}` : `⭐${Number(item.webScore).toFixed(1)}`;
}

// 詳細頁分數：沒分數就空白並隱藏疊圖，不顯示—
function updateModalScore(anime) {
    const txt = scoreDisplay(anime);
    const el = document.getElementById('modal-score-overlay');
    if (!el) return;
    el.textContent = txt;
    el.style.display = txt ? '' : 'none';
}
// 詳細頁我的評分：只有已觀看才顯示，星星直接按（再按同一顆取消）
function renderModalStars(anime) {
    const wrap = document.getElementById('modal-my-rating');
    const stars = document.getElementById('modal-stars');
    if (!wrap || !stars) return;
    if (anime.status !== 'watched') { wrap.style.display = 'none'; stars.innerHTML = ''; return; }
    wrap.style.display = '';
    const val = parseInt(anime.rating) || 0;
    stars.innerHTML = '';
    for (let i = 1; i <= 5; i++) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = '⭐';
        b.className = i <= val ? 'star-on' : 'star-off';
        b.setAttribute('aria-label', '評分 ' + i + ' 星');
        b.onclick = async () => {
            anime.rating = (parseInt(anime.rating) === i) ? '' : i;
            renderModalStars(anime);
            updateModalScore(anime);
            await saveAnimeFields(anime, { rating: anime.rating });
        };
        stars.appendChild(b);
    }
}
function applyFilterAndSort() {
    const keyword = searchInput.value.toLowerCase().trim();
    const category = filterSelect.value;
    const type = typeSelect.value;
    const finishedFilter = finishedSelect ? finishedSelect.value : 'all';
    const sortType = sortSelect.value;
    const filtering = !!(keyword || category !== 'all' || type !== 'all' || finishedFilter !== 'all');

    const passes = (item) => {
        if (keyword && !String(item.title).toLowerCase().includes(keyword)) return false;
        if (category !== 'all' && category !== 'partial_watched' && item.status !== category) return false;
        if (type !== 'all' && item.type !== type) return false;
        // 已完結/部分完結是系列層級判定（見下方整組判定），不在這裡逐季擋，
        // 否則同系列不同季會被拆開、展開時缺季；只顯示第一季代表卡＋共N季展開
        if (finishedFilter === 'unfinished' && item.finished !== false) return false;
        if (finishedFilter === 'unknown' && item.finished !== null && item.finished !== undefined) return false;
        return true;
    };

    // 代表卡去重：快取若殘留改編號前的舊 ID（同名同日期、不同系列編號，
    // 例如天降之物第2期 0031-02 與舊 0032-02），未看完等篩選會多出一張獨立卡。
    // 同 ID 只留一筆；同名同日期只留系列筆數較多那組的（正式系列），
    // 整理刪除同步後快取本身也會清掉，這裡先確保畫面不重複。
    const seriesSizes = new Map();
    for (const item of allAnimeData) {
        const k = seriesKey(item);
        seriesSizes.set(k, (seriesSizes.get(k) || 0) + 1);
    }
    const byId = new Map();
    for (const item of allAnimeData) {
        const prev = byId.get(String(item.id));
        if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) byId.set(String(item.id), item);
    }
    const byTitleDate = new Map();
    for (const item of byId.values()) {
        const title = String(item.title || '').trim();
        if (!title || !item.date) { byTitleDate.set('id:' + item.id, item); continue; }
        const k = title + '|' + item.date;
        const prev = byTitleDate.get(k);
        if (!prev) { byTitleDate.set(k, item); continue; }
        const sizeDiff = (seriesSizes.get(seriesKey(item)) || 0) - (seriesSizes.get(seriesKey(prev)) || 0);
        if (sizeDiff > 0 || (sizeDiff === 0 && String(item.id) < String(prev.id))) byTitleDate.set(k, item);
    }
    const dedupedData = [...byTitleDate.values()];

    // 依系列編號分組；任一季符合篩選，整組出現（不會被第一季藏起來）
    const groups = new Map();
    for (const item of dedupedData) {
        const key = seriesKey(item);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    // 同系列一律依日期排序：第一季最舊、最後一季最新，劇場版依日期插入TV之間；沒日期排最後，同日再比編號
    const seriesDateSort = (a, b) => {
        const ta = a.date ? new Date(a.date).getTime() : NaN;
        const tb = b.date ? new Date(b.date).getTime() : NaN;
        const va = isNaN(ta) ? null : ta, vb = isNaN(tb) ? null : tb;
        if (va === null && vb === null) return seasonNum(a) - seasonNum(b) || String(a.id).localeCompare(String(b.id));
        if (va === null) return 1;
        if (vb === null) return -1;
        return va - vb || seasonNum(a) - seasonNum(b) || String(a.id).localeCompare(String(b.id));
    };
    let groupList = [];
    for (const [key, members] of groups) {
        members.sort(seriesDateSort);
        let matched = members.filter(passes);
        if (category === 'partial_watched') {
            // 部分看完：多季中至少一季已觀看、至少一季未觀看
            const partial = members.length > 1 && members.some(m => m.status === 'watched') && members.some(m => m.status === 'unwatched');
            if (!partial || matched.length === 0) continue;
            // 篩未完結時只直接顯示符合的季，不把整組都攤開
            if (finishedFilter !== 'unfinished') matched = members;
        }
        if (matched.length === 0) continue;
        // 篩已完結是系列層級：多季只要其中一季未完結，整個系列就不算已完結；
        // 至少一季已完結才算（全未知不算）。符合的系列不同季放一起：
        // 只顯示第一季代表卡，點共N季展開全部季，不逐季散開成獨立卡
        if (finishedFilter === 'finished') {
            if (!members.some(m => m.finished === true) || members.some(m => m.finished === false)) continue;
            matched = members;
        }
        // 篩部分完結也是系列層級：系列裡同時有已完結的季和未完結的季才算
        // （passes 不逐筆擋 partial_finished，這裡整組判定；顯示照常第一季代表卡＋共N季展開）
        if (finishedFilter === 'partial_finished' &&
            !(members.some(m => m.finished === true) && members.some(m => m.finished === false))) continue;
        const rep = members.reduce((a, b) => seasonNum(b) < seasonNum(a) ? b : a, members[0]);
        groupList.push({ key, members, matched, rep });
    }

    const dateVal = (item) => { const t = item.date ? new Date(item.date).getTime() : NaN; return isNaN(t) ? null : t; };
    // 日期排序一律取第一季（rep）日期，與卡片顯示日期一致，不受篩選到哪一季影響；沒日期排最後
    groupList.sort((ga, gb) => {
        const A = ga.matched, B = gb.matched;
        if (sortType === 'newest' || sortType === 'oldest') {
            const da = dateVal(ga.rep), db = dateVal(gb.rep);
            if (da === null && db === null) return 0;
            if (da === null) return 1;
            if (db === null) return -1;
            return sortType === 'newest' ? db - da : da - db;
        }
        if (sortType === 'id_asc') return String(ga.rep.id).localeCompare(String(gb.rep.id));
        if (sortType === 'id_desc') return String(gb.rep.id).localeCompare(String(ga.rep.id));
        if (sortType === 'rating_desc') return Math.max(...B.map(i => Number(i.rating) || 0)) - Math.max(...A.map(i => Number(i.rating) || 0));
        if (sortType === 'rating_asc') return Math.max(...A.map(i => Number(i.rating) || 0)) - Math.max(...B.map(i => Number(i.rating) || 0));
        if (sortType === 'web_desc') {
            // 網評排序：以畫面顯示的代表列（第一季）網評為準高→低，
            // 與列表上看到的分數一致（已觀看不顯示網評但仍用其網評排序），沒分數排最後
            const wa = (ga.rep.webScore === null || ga.rep.webScore === undefined || isNaN(ga.rep.webScore)) ? -1 : ga.rep.webScore;
            const wb = (gb.rep.webScore === null || gb.rep.webScore === undefined || isNaN(gb.rep.webScore)) ? -1 : gb.rep.webScore;
            return wb - wa;
        }
        if (sortType === 'seasons_desc' || sortType === 'seasons_asc') {
            // 季數排序：以系列總筆數（含劇場版/外傳/特別篇，與卡片「共N季」一致）為準，
            // 不受篩選到哪一季影響；同季數再比編號小→大，順序固定
            const diff = sortType === 'seasons_desc'
                ? gb.members.length - ga.members.length
                : ga.members.length - gb.members.length;
            return diff || String(ga.rep.id).localeCompare(String(gb.rep.id));
        }
        return 0;
    });

    currentFilteredData = groupList;
    renderAnime(groupList, filtering, finishedFilter);
}

// --- 5. 渲染橫排明細 ---
function rowHtml(anime, group, isRep, filtering, hideExpand = false) {
    const displayImg = anime.image ? anime.image : defaultImg;
    // 排序選「我的評分」時：有評分顯示自己的，沒評分右下空白（不顯示網評，避免搞混）
    const ratingSort = sortSelect.value === 'rating_desc' || sortSelect.value === 'rating_asc';
    const cardScore = ratingSort
        ? (Number(anime.rating) ? scoreDisplay({ ...anime, status: 'watched' }) : '')
        : scoreDisplay(anime);
    const showExpand = isRep && !hideExpand && group.members.length > 1;
    // 預設收起：篩選/搜尋/選多季都不自動展開，只有使用者點「共N季」才展開
    const expanded = expandedSeries.has(group.key);
    return `
        <div class="card-img-wrap">
            <img class="row-img" src="${escapeHtml(displayImg)}" onerror="this.src='${defaultImg}'" alt="${escapeHtml(anime.title)}" loading="lazy" referrerpolicy="no-referrer">
            ${finishedBadgeHtml(anime)}
            ${cardScore ? `<div class="score-overlay">${escapeHtml(cardScore)}</div>` : ''}
        </div>
        <div class="row-info">
            <h3>${escapeHtml(anime.title)}</h3>
            <p class="row-meta">${escapeHtml(anime.date || '')}</p>
            <div class="row-bottom">
                ${(isRep && group.members.length > 1 && group.members.every(m => m.status === 'watched')) ? '<span class="status-badge all-watched">全看完</span>' : `<span class="status-badge ${anime.status}">${anime.statusText}</span>`}
                ${showExpand ? `<button type="button" class="expand-btn" data-series="${escapeHtml(group.key)}" aria-expanded="${expanded}">共${group.members.length}季 ${expanded ? '∧' : '∨'}</button>` : ''}
            </div>
        </div>`;
}

// 目前畫面上的系列資料（供展開/收起時局部增刪卡片，不整頁重繪）
let renderedGroups = new Map();
let renderedFiltering = false;

function seasonCards(group) {
    // 展開：其他季由上到下少到多；篩選中只顯示符合的季（外加第一季代表列）
    const others = group.members.filter(m => m !== group.rep && (!renderedFiltering || group.matched.includes(m)));
    return others.map(m => {
        const sub = document.createElement('div');
        sub.className = 'anime-row season-row';
        sub.dataset.seasonOf = group.key;
        sub.dataset.animeId = m.id;
        sub.innerHTML = rowHtml(m, group, false, renderedFiltering);
        return sub;
    });
}

function renderAnime(groupList, filtering, finishedFilter = 'all') {
    gridContainer.innerHTML = '';
    renderedGroups = new Map(groupList.map(g => [g.key, g]));
    renderedFiltering = filtering;
    if (groupList.length === 0) {
        gridContainer.innerHTML = "<p style='text-align:center;'>沒有符合條件的動畫。</p>";
        return;
    }
    const frag = document.createDocumentFragment();
    for (const group of groupList) {
        if (finishedFilter === 'unfinished') {
            // 篩未完結：符合的其他季直接顯示，不藏在展開裡，也不顯示第一季代表列
            for (const member of group.matched) {
                const card = document.createElement('div');
                card.className = 'anime-row';
                card.dataset.series = group.key;
                card.dataset.animeId = member.id;
                card.innerHTML = rowHtml(member, group, false, filtering, true);
                frag.appendChild(card);
            }
            continue;
        }
        // 篩已完結（及其他情況）：正常只顯示第一季，點共N季才展開
        const card = document.createElement('div');
        card.className = 'anime-row';
        card.dataset.series = group.key;
        card.dataset.animeId = group.rep.id;
        card.innerHTML = rowHtml(group.rep, group, true, filtering);
        frag.appendChild(card);
        if (expandedSeries.has(group.key) && group.members.length > 1) {
            for (const sub of seasonCards(group)) frag.appendChild(sub);
        }
    }
    gridContainer.appendChild(frag);
}

// 展開/收起與卡片點擊：統一用事件委派綁在容器上，
// 重繪後不用重新綁定，也不會被卡片點擊攔截；
// 展開/收起只局部增刪該系列的季卡片，不整頁重繪、不跳捲動位置。
gridContainer.addEventListener('click', (e) => {
    const btn = e.target.closest('.expand-btn');
    if (btn) {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.dataset.series;
        const group = renderedGroups.get(key);
        if (!group) return;
        const repCard = btn.closest('.anime-row');
        if (expandedSeries.has(key)) {
            expandedSeries.delete(key);
            gridContainer.querySelectorAll(`.season-row[data-season-of="${CSS.escape(key)}"]`).forEach(el => el.remove());
            btn.textContent = `共${group.members.length}季 ∨`;
            btn.setAttribute('aria-expanded', 'false');
        } else {
            expandedSeries.add(key);
            let anchor = repCard;
            for (const sub of seasonCards(group)) { anchor.after(sub); anchor = sub; }
            btn.textContent = `共${group.members.length}季 ∧`;
            btn.setAttribute('aria-expanded', 'true');
        }
        return;
    }
    const card = e.target.closest('.anime-row');
    if (!card) return;
    const group = renderedGroups.get(card.dataset.series || card.dataset.seasonOf);
    if (!group) return;
    const anime = group.members.find(m => String(m.id) === card.dataset.animeId) || group.rep;
    openDetailModal(anime);
});

// --- 6. 詳細彈窗 ---
function setText(id, v) { const el = document.getElementById(id); if (el) el.innerText = v; }
function openDetailModal(anime) {
    // 先顯示彈窗，避免任一欄位出錯時整頁打不開（新舊版快取混載防護）
    if (detailModal) { detailModal.style.display = 'block'; document.body.style.overflow = 'hidden'; }
    try { openDetailModalInner(anime); } catch (e) { console.error('詳細頁開啟錯誤', e); }
}
function openDetailModalInner(anime) {
    setText('modal-title', anime.title);
    const imgEl = document.getElementById('modal-img');
    imgEl.src = anime.image ? anime.image : defaultImg;
    imgEl.onerror = function() { this.src = defaultImg; };
    const statusSelect = document.getElementById('modal-status');
    if (statusSelect) { statusSelect.value = anime.status;
    statusSelect.onchange = async () => {
        const map = { watched:['已觀看','TRUE'], unwatched:['未觀看','FALSE'], dropped:['沒興趣','沒興趣'] };
        anime.status = statusSelect.value;
        anime.statusText = map[anime.status][0];
        updateModalScore(anime);
        renderModalStars(anime);
        await saveAnimeFields(anime, { watchStatus: map[anime.status][1] });
    }; }
    setText('modal-eps', anime.episodes ? anime.episodes + '集' : '--集');
    updateModalScore(anime);
    renderModalStars(anime);
    { const fb = document.getElementById('modal-finished');
      if (fb) {
          if (anime.finished === null || anime.finished === undefined) { fb.style.display = 'none'; fb.textContent = ''; }
          else {
              fb.style.display = '';
              fb.className = 'finished-badge ' + (anime.finished ? 'finished' : 'unfinished');
              fb.textContent = anime.finished ? '已完結' : '未完結';
          }
      } }
    setText('modal-date', anime.date);
    setText('modal-note', anime.note || "");

    let searchTitle = anime.title.replace(/[\(（].*$/, '').trim();
    const encoded = encodeURIComponent(searchTitle);
    { const _l=document.getElementById('link-bahamut'); if(_l) _l.href = `https://ani.gamer.com.tw/search.php?keyword=${encoded}`; }
    { const _l=document.getElementById('link-bilibili'); if(_l) _l.href = `https://search.bilibili.com/all?keyword=${encoded}`; }
    { const _l=document.getElementById('link-google'); if(_l) _l.href = `https://www.google.com/search?q=${encoded}`; }

    const titleEl = document.getElementById('modal-title');
    if (titleEl) titleEl.onblur = async () => {
        const v = titleEl.innerText.trim();
        if (!v || v === anime.title) { titleEl.innerText = anime.title; return; }
        anime.title = v;
        await saveAnimeFields(anime, { title: v });
        openDetailModal(anime);
    };
    if (titleEl) titleEl.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); titleEl.blur(); } };
    const noteEl = document.getElementById('modal-note');
    if (noteEl) noteEl.onblur = async () => {
        const v = noteEl.innerText.trim();
        if (v === (anime.note || "")) return;
        anime.note = v;
        await saveAnimeFields(anime, { notes: v });
    };
    if (noteEl) noteEl.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); noteEl.blur(); } };

    { const _b=document.getElementById('btn-edit'); if(_b) _b.onclick = () => openEditForm(anime); }

    const relatedArea = document.getElementById('related-series-area');
    const relatedList = document.getElementById('related-list');
    if (!relatedArea || !relatedList) return;
    relatedList.innerHTML = '';
    if (anime.id && String(anime.id).includes('-')) {
        const currentSeriesId = String(anime.id).split('-')[0];
        const siblings = allAnimeData.filter(item => {
            if (!item.id || !String(item.id).includes('-')) return false;
            return String(item.id).split('-')[0] === currentSeriesId;
        });
        if (siblings.length > 1) {
            siblings.sort((a, b) => { const ta=a.date?new Date(a.date).getTime():NaN, tb=b.date?new Date(b.date).getTime():NaN; if(isNaN(ta)&&isNaN(tb)) return String(a.id).localeCompare(String(b.id)); if(isNaN(ta)) return 1; if(isNaN(tb)) return -1; return ta-tb || String(a.id).localeCompare(String(b.id)); }); // 同系列依日期，劇場版依日期插入
            siblings.forEach(item => {
                const btn = document.createElement('div');
                const isCurrent = (item.id === anime.id);
                btn.className = isCurrent ? 'related-item current' : 'related-item';
                btn.innerHTML = `<span class="related-title">${escapeHtml(item.title)}</span><span class="related-right">${finishedBadgeHtml(item, true)}${scoreDisplay(item) ? `<span class="related-score">${escapeHtml(scoreDisplay(item))}</span>` : ''}<span class="status-badge ${item.status}">${escapeHtml(item.statusText)}</span></span>`;
                if (!isCurrent) btn.onclick = () => openDetailModal(item);
                relatedList.appendChild(btn);
            });
            relatedArea.style.display = 'block';
        } else { relatedArea.style.display = 'none'; }
    } else { relatedArea.style.display = 'none'; }

    detailModal.style.display = "block";
    document.body.style.overflow = "hidden";
}


// 詳細頁直接編輯儲存（Firestore merge + 同步試算表，不跳警告框）
async function saveAnimeFields(anime, changes) {
    const watchStatusValue = anime.status === 'watched' ? 'TRUE' : (anime.status === 'dropped' ? '沒興趣' : 'FALSE');
    const data = {
        id: anime.id, title: anime.title, date: anime.date || '', episodes: anime.episodes || '',
        rating: anime.rating || '', imageUrl: anime.image || '', notes: anime.note || '',
        watchStatus: watchStatusValue, animeType: anime.type || 'single', ...changes
    };
    try {
        await setDoc(doc(db, "animes", anime.id), { ...data, updatedAt: serverTimestamp() }, { merge: true });
        if (gasApiUrl) fetch(gasApiUrl, { method:'POST', body: JSON.stringify({ ...data, action:'edit' }), mode:'no-cors' }).catch(()=>{});
        const idx = allAnimeData.findIndex(i => i.id === anime.id);
        if (idx >= 0) allAnimeData[idx] = anime;
        await cacheSet(allAnimeData, cacheSavedAt || Date.now());
        applyFilterAndSort();
    } catch (e) { console.error("直接編輯儲存失敗", e); }
}

// --- 7. 新增/修改表單 ---
function openEditForm(anime = null) {
    detailModal.style.display = "none";
    formModal.style.display = "block";
    const sheetSelect = document.getElementById('form-sheet-select');
    const statusSelect = document.getElementById('form-status-select');

    if (anime) {
        document.getElementById('form-header-title').innerText = "🎀 編輯動畫";
        const delBtn = document.getElementById('btn-delete'); delBtn.style.display = ''; delBtn.onclick = () => deleteAnime(anime);
        document.getElementById('form-action').value = "edit";
        document.getElementById('form-id').value = anime.id;
        document.getElementById('form-id').readOnly = true; 
        document.getElementById('form-id').style.backgroundColor = "#e9ecef";
        sheetSelect.value = (anime.type === 'multi') ? "多季" : "單季";
        
        statusSelect.value = anime.status;
        
        document.getElementById('form-title-input').value = anime.title;
        if (anime.date) {
            let d = new Date(anime.date.replace(/\//g, '-')); 
            if (!isNaN(d.getTime())) {
                let year = d.getFullYear();
                let month = ('0' + (d.getMonth() + 1)).slice(-2);
                let day = ('0' + d.getDate()).slice(-2);
                document.getElementById('form-date').value = `${year}-${month}-${day}`;
            } else { document.getElementById('form-date').value = ""; }
        } else { document.getElementById('form-date').value = ""; }
        document.getElementById('form-eps').value = anime.episodes;
        document.getElementById('form-rating').value = anime.rating || ''; renderFormStars();
        document.getElementById('form-img').value = anime.image;
        document.getElementById('form-note').value = anime.note;
    } else {
        document.getElementById('form-header-title').innerText = "🎀 新增動畫";
        document.getElementById('btn-delete').style.display = 'none';
        document.getElementById('form-action').value = "add";
        document.getElementById('anime-form').reset();
        document.getElementById('form-id').readOnly = false;
        document.getElementById('form-id').style.backgroundColor = "white";
        sheetSelect.value = "單季";
        statusSelect.value = "unwatched";
        document.getElementById('form-rating').value = ''; renderFormStars();
    }
}

// --- 8. 提交寫入 Firebase 與 同步試算表 ---
animeForm.onsubmit = async (e) => {
    e.preventDefault();

    const btn = document.querySelector('.submit-btn');
    const originalText = btn.innerText;
    btn.innerText = "處理中..."; btn.disabled = true;

    const newId = document.getElementById('form-id').value;
    
    // 轉換要存入 Firebase 與試算表的狀態值
    const selectedStatus = document.getElementById('form-status-select').value;
    let watchStatusValue = 'FALSE';
    if (selectedStatus === 'watched') {
        watchStatusValue = 'TRUE';
    } else if (selectedStatus === 'dropped') {
        watchStatusValue = '沒興趣';
    }

    const firestoreData = {
        id: newId,
        title: document.getElementById('form-title-input').value,
        date: document.getElementById('form-date').value,
        episodes: document.getElementById('form-eps').value,
        rating: document.getElementById('form-rating').value,
        imageUrl: document.getElementById('form-img').value,
        notes: document.getElementById('form-note').value,
        watchStatus: watchStatusValue,
        animeType: document.getElementById('form-sheet-select').value === '多季' ? 'multi' : 'single'
    };

    try {
        await setDoc(doc(db, "animes", newId), { ...firestoreData, updatedAt: serverTimestamp() }, { merge: true });
        
        if (gasApiUrl && gasApiUrl !== "你的_GAS_網頁應用程式_網址") {
            const syncData = { ...firestoreData, action: document.getElementById('form-action').value };
            fetch(gasApiUrl, {
                method: 'POST',
                body: JSON.stringify(syncData),
                mode: 'no-cors' 
            }).catch(err => console.log("備份至試算表失敗", err));
        }

        closeModal('form-modal');
        const savedAnime = normalizeAnime(newId, firestoreData);
        const prevAnime = allAnimeData.find(item => item.id === newId);
        if (prevAnime) { savedAnime.webScore = prevAnime.webScore; savedAnime.finished = prevAnime.finished; }
        const existIdx = allAnimeData.findIndex(item => item.id === newId);
        if (existIdx >= 0) allAnimeData[existIdx] = savedAnime; else allAnimeData.push(savedAnime);
        await cacheSet(allAnimeData, cacheSavedAt || Date.now());
        applyFilterAndSort();
    } catch (error) { 
        alert("錯誤：" + error.message); 
    } 
    finally { btn.innerText = originalText; btn.disabled = false; }
};

// --- 9. 刪除資料與同步試算表 ---
async function deleteAnime(anime) {
    if (!confirm(`確定要刪除「${anime.title}」嗎？`)) return;
    try {
        
        await setDoc(doc(db, "animes", anime.id), { deleted: true, updatedAt: serverTimestamp() }, { merge: true }); // tombstone，讓其他裝置增量同步到刪除
        
        if (gasApiUrl && gasApiUrl !== "你的_GAS_網頁應用程式_網址") {
            fetch(gasApiUrl, {
                method: 'POST',
                body: JSON.stringify({ action: 'delete', id: anime.id }),
                mode: 'no-cors'
            }).catch(err => console.log("試算表刪除失敗", err));
        }

        alert("已刪除！");
        closeModal('form-modal'); closeModal('detail-modal');
        allAnimeData = allAnimeData.filter(item => item.id !== anime.id);
        await cacheSet(allAnimeData, cacheSavedAt || Date.now());
        applyFilterAndSort();
    } catch (error) { 
        alert("刪除失敗：" + error.message); 
    }
}

function getStarString(rating) {
    if (!rating) return "";
    const s = Math.max(0, Math.min(5, parseInt(rating)));
    return "★".repeat(s) + "☆".repeat(5 - s);
}
function closeModal(id) {
    document.getElementById(id).style.display = "none";
    document.body.style.overflow = "auto";
}
window.closeModal = closeModal; 

// 🌟 修改點擊視窗外圍的行為
window.onclick = (e) => {
    // 只允許點擊背景關閉「詳細資訊」彈窗 (detailModal)
    // 移除了 formModal，這樣點表單外面的黑色背景就不會把表單關掉
    if (e.target == detailModal) {
        closeModal('detail-modal');
    }
}

// 搜尋/篩選/類型改變時，系列回到預設收起
const resetExpandAndApply = () => { expandedSeries.clear(); applyFilterAndSort(); };
searchInput.addEventListener('input', resetExpandAndApply);
filterSelect.addEventListener('change', resetExpandAndApply);
typeSelect.addEventListener('change', resetExpandAndApply);
if (finishedSelect) finishedSelect.addEventListener('change', resetExpandAndApply);
sortSelect.addEventListener('change', resetExpandAndApply);
btnAdd.addEventListener('click', () => openEditForm(null));

// 同步小按鈕：點開顯示狀態/錯誤/上次同步，重新同步只增量查
const btnSync = document.getElementById('btn-sync');
const syncPanel = document.getElementById('sync-panel');
const btnResync = document.getElementById('btn-resync');
if (btnSync && syncPanel) {
    btnSync.addEventListener('click', () => {
        const open = syncPanel.style.display !== 'none';
        syncPanel.style.display = open ? 'none' : '';
        btnSync.setAttribute('aria-expanded', String(!open));
        updateSyncUI();
    });
}
if (btnResync) {
    btnResync.addEventListener('click', async () => {
        btnResync.disabled = true;
        btnResync.textContent = '同步中…';
        await fetchAnimeData(true);
        await cleanupExtraIds();
        btnResync.disabled = false;
        btnResync.textContent = '重新同步';
        updateSyncUI();
    });
}
// 卡片放大左右+-：100/150/200%，只首頁卡片(grid)，資料頁不放大；記住選擇
const ZOOM_LEVELS = [100, 150, 200];
let zoomIdx = Math.max(0, ZOOM_LEVELS.indexOf(parseInt(localStorage.getItem('animeCardZoom')) || 100));
function applyCardZoom() {
    const grid = document.getElementById('anime-grid');
    const label = document.getElementById('zoom-label');
    const outBtn = document.getElementById('btn-zoom-out');
    const inBtn = document.getElementById('btn-zoom-in');
    const level = ZOOM_LEVELS[zoomIdx];
    if (grid) {
        grid.classList.remove('zoom-100', 'zoom-150', 'zoom-200');
        grid.classList.add('zoom-' + level);
    }
    if (label) label.textContent = level + '%';
    if (outBtn) outBtn.disabled = zoomIdx === 0;
    if (inBtn) inBtn.disabled = zoomIdx === ZOOM_LEVELS.length - 1;
    try { localStorage.setItem('animeCardZoom', String(level)); } catch (e) {}
}
const btnZoomOut = document.getElementById('btn-zoom-out');
const btnZoomIn = document.getElementById('btn-zoom-in');
if (btnZoomOut) btnZoomOut.addEventListener('click', () => { if (zoomIdx > 0) { zoomIdx--; applyCardZoom(); } });
if (btnZoomIn) btnZoomIn.addEventListener('click', () => { if (zoomIdx < ZOOM_LEVELS.length - 1) { zoomIdx++; applyCardZoom(); } });
applyCardZoom();
updateSyncUI();

// 編輯頁點星星評分
function renderFormStars() {
    const wrap = document.getElementById('form-stars');
    const val = parseInt(document.getElementById('form-rating').value) || 0;
    wrap.innerHTML = '';
    for (let i = 1; i <= 5; i++) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = '⭐';
        b.className = i <= val ? 'star-on' : 'star-off';
        b.onclick = () => {
            const cur = parseInt(document.getElementById('form-rating').value) || 0;
            document.getElementById('form-rating').value = (cur === i) ? '' : i;
            renderFormStars();
        };
        wrap.appendChild(b);
    }
}
renderFormStars();

fetchAnimeData();