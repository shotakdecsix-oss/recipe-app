/* ==========================================================================
   冷蔵庫レシピ — フロントエンド
   提案結果(scope 'r')と保存レシピ(scope 'k')を同じカード描画で扱う。
   カード内の状態（チャット・代替食材・タイマー・開閉）はすべてJS側に持ち、
   再描画のたびにDOMへ復元する。
   ========================================================================== */

// ---------------------------------------------------------------------------
// 共通ユーティリティ
// ---------------------------------------------------------------------------
function esc(s) {
  if (s === 0) return '0';
  if (!s) return '';
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// onclick="fn('...')" の引数に安全に埋め込む
function jsq(s) {
  return String(s == null ? '' : s)
    .replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    .replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function el(id) { return document.getElementById(id); }

function fmtTime(secs) {
  var m = Math.floor(secs / 60), s = secs % 60;
  return m > 0 ? (m + '分' + (s > 0 ? s + '秒' : '')) : s + '秒';
}

function fmtCountdown(secs) {
  var m = Math.floor(secs / 60), s = secs % 60;
  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

var toastTimer = null, toastClearTimer = null;
function showToast(msg, opts) {
  opts = opts || {};
  var t = el('toast');
  clearTimeout(toastTimer); clearTimeout(toastClearTimer);
  t.textContent = '';
  if (opts.action) {
    // 「元に戻す」などのボタン付き。押せるのはこのトーストが出ている間だけ
    var m = document.createElement('span');
    m.className = 'toast-msg';
    m.textContent = msg;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = opts.action;
    b.onclick = function () { hideToast(); if (opts.onAction) opts.onAction(); };
    t.appendChild(m); t.appendChild(b);
  } else {
    t.textContent = msg;
  }
  t.classList.toggle('has-action', !!opts.action);
  t.classList.add('show');
  // エラー系は読み終える前に消えないよう長めに出す
  var isErr = /^\s*(⚠|エラー|通信エラー)/.test(String(msg));
  var ms = opts.duration || (isErr ? 4500 : 2400);
  toastTimer = setTimeout(hideToast, ms);
}

function hideToast() {
  var t = el('toast');
  clearTimeout(toastTimer); clearTimeout(toastClearTimer);
  t.classList.remove('show');
  // フェードアウトが終わったら中身（見えないボタン）も消す
  toastClearTimer = setTimeout(function () {
    if (t.classList.contains('show')) return;
    t.textContent = '';
    t.classList.remove('has-action');
  }, 300);
}

function showError(msg) {
  var e = el('error-box');
  e.textContent = '⚠ ' + msg;
  e.style.display = 'block';
}
function hideError() { el('error-box').style.display = 'none'; }

// ---------------------------------------------------------------------------
// スコープごとの状態
//   list: レシピ配列 / subsMap: 代替食材の辞書 / chats: 会話 / applied: 反映済み数
//   open: チャット開閉 / drafts: 入力途中 / subs: 選択した代替 / adds: 選択した追加食材
//   kept: 決定済みの提案 {提案番号: 履歴ID}（提案結果 'r' のみ使う）
//   prev: レシピ更新前の内容を1世代 {番号: {...}} / have: 用意済みの材料 {番号: {材料: true}}
//   cook: 調理モードの現在位置 {番号: 0=材料チェック, 1以上=手順の番号}
// ---------------------------------------------------------------------------
function newScope() {
  return { list: [], subsMap: [], chats: {}, applied: {}, open: {}, drafts: {}, subs: {}, adds: {}, kept: {},
    prev: {}, have: {}, cook: {} };
}
var S = { r: newScope(), k: newScope() };

var accState     = {};  // アコーディオン開閉 {"r:0:ing": true}
var activeTimers = {};  // {timerId: {sc, key, si, total, endAt, remaining, paused, done}} 終了時刻ベース。画面(DOM)とは独立
var cardObserver = null;
var selectedIdx  = {};  // 提案カードの複数選択
var keptOpenId   = null;

// 入力条件
var tags = [];
var lastIngredients = [], lastMood = '', lastServings = 2;
var lastMaxTime = '', lastDrink = '', lastModel = '';
var shownTitles = [], lastGenAt = '', lastCandCount = 0;

var LS_HISTORY = 'recipe_history';
var LS_STATE   = 'recipe_state';
var HISTORY_WARN_AT = 50;

// ---------------------------------------------------------------------------
// 履歴（決定した献立）
// ---------------------------------------------------------------------------
function newId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now() + '-' + Math.random().toString(36).slice(2, 10);
}

function loadHistory() {
  var list = [];
  try { list = JSON.parse(localStorage.getItem(LS_HISTORY)) || []; } catch (e) { return []; }
  if (!Array.isArray(list)) return [];
  var changed = false;
  list.forEach(function (r) {
    if (!r._id) { r._id = newId(); changed = true; }
    if (!r._keptAtISO && r._keptAt) {
      var d = new Date(String(r._keptAt).replace(/-/g, '/'));
      if (!isNaN(d.getTime())) { r._keptAtISO = d.toISOString(); changed = true; }
    }
  });
  if (changed) { try { localStorage.setItem(LS_HISTORY, JSON.stringify(list)); } catch (e) {} }
  return list;
}

var keptDishes = loadHistory();

function saveHistoryList() {
  try {
    localStorage.setItem(LS_HISTORY, JSON.stringify(keptDishes));
    return true;
  } catch (e) {
    console.error('[RecipeApp] history save failed:', e);
    showToast('⚠ 履歴を保存できませんでした（保存容量の上限に達した可能性があります）');
    return false;
  }
}

function updateHistCount() {
  var c = el('hist-count');
  if (c) c.textContent = keptDishes.length ? '（' + keptDishes.length + '）' : '';
  var t = el('hist-total');
  if (t) t.textContent = keptDishes.length ? ' — ' + keptDishes.length + '件' : '';
  renderQuickTags();
  pruneTimers('k');          // 履歴から消えたレシピのタイマーは片付ける
}

function makeKeptEntry(r) {
  var entry = JSON.parse(JSON.stringify(r));
  var now = new Date();
  entry._id        = newId();
  entry._keptAt    = now.toLocaleString('ja-JP');
  entry._keptAtISO = now.toISOString();
  entry._context = {
    ingredients: lastIngredients.slice(),
    mood: lastMood, servings: lastServings,
    max_time: lastMaxTime, drink: lastDrink
  };
  return entry;
}

function keepDish(i) {
  var r = S.r.list[i];
  if (!r || isKeptIdx(i)) return;
  var made = commitKeep([i]);
  if (made) keepToast(made, '✅ 「' + r.title_ja + '」を決定しました');
}

// 提案 i はこの画面で決定済みか（履歴から消されていれば未決定に戻る）
function isKeptId(id) {
  return !!id && keptDishes.some(function (x) { return String(x._id) === String(id); });
}
function isKeptIdx(i) {
  return isKeptId(S.r.kept[i]);
}

// 未決定の提案 idxs を履歴へ追加し、決定済み表示で再描画する。保存に失敗したら null
function commitKeep(idxs) {
  var made = idxs.map(function (i) { return { i: i, entry: makeKeptEntry(S.r.list[i]) }; });
  made.forEach(function (m) { keptDishes.push(m.entry); });
  if (!saveHistoryList()) {
    keptDishes.splice(keptDishes.length - made.length, made.length);
    return null;
  }
  made.forEach(function (m) { S.r.kept[m.i] = m.entry._id; delete selectedIdx[m.i]; });
  updateHistCount();
  rerender('r');
  return made;
}

function keepToast(made, msg) {
  showToast(keptDishes.length >= HISTORY_WARN_AT
    ? '⚠ 履歴が' + keptDishes.length + '件です。古いものを整理してください' : msg,
    { action: '元に戻す', duration: 6000, onAction: function () { undoKeep(made); } });
}

function keepSelected() {
  var idxs = Object.keys(selectedIdx).filter(function (k) { return selectedIdx[k]; })
    .map(Number).filter(function (i) { return S.r.list[i]; });
  if (!idxs.length) { showToast('レシピを選択してください'); return; }
  var fresh = idxs.filter(function (i) { return !isKeptIdx(i); });
  if (!fresh.length) { showToast('選んだレシピはすでに決定済みです'); return; }
  var made = commitKeep(fresh);
  if (made) keepToast(made, '✅ ' + made.length + '品を決定しました');
}

// 決定を取り消す（トーストの「元に戻す」）
function undoKeep(made) {
  var ids = {};
  made.forEach(function (m) { ids[m.entry._id] = true; });
  keptDishes = keptDishes.filter(function (x) { return !ids[x._id]; });
  saveHistoryList();
  made.forEach(function (m) { if (S.r.kept[m.i] === m.entry._id) delete S.r.kept[m.i]; });
  afterHistoryChange();
  showToast('決定を取り消しました');
}

// カードの「取り消す」
function unkeepDish(i) {
  var id = S.r.kept[i];
  var entry = id && keptDishes.find(function (x) { return String(x._id) === String(id); });
  if (!entry) return;
  if (entry._chat && entry._chat.length && !window.confirm(
      '「' + entry.title_ja + '」には保存後の会話があります。取り消すと履歴からも削除されます。よろしいですか？')) return;
  keptDishes = keptDishes.filter(function (x) { return x !== entry; });
  saveHistoryList();
  delete S.r.kept[i];
  afterHistoryChange();
  showToast('決定を取り消しました');
}

// 履歴が変わったあとの表示の追従
function afterHistoryChange() {
  updateHistCount();
  renderHistoryChips();
  renderHistoryGrid();
  if (S.r.list.length) rerender('r');
}

// 決定済みの提案をレシピ更新したら、履歴側の内容も揃える
function syncKeptEntry(r, id) {
  var e = keptDishes.find(function (x) { return String(x._id) === String(id); });
  if (!e) return;
  e.ingredients_ja = (r.ingredients_ja || []).slice();
  e.steps_ja = (r.steps_ja || []).slice();
  e.tips = (r.tips || []).slice();
  e._updatedAtISO = new Date().toISOString();
  saveHistoryList();
}

// 「次の献立を探す」: 食材はそのまま、結果だけ片付ける
function nextMenu() {
  softReset();
  showToast('食材はそのまま、次の献立を探せます');
}

function removeKeptDish(id) {
  var idx = keptDishes.findIndex(function (x) { return String(x._id) === String(id); });
  if (idx === -1) return;
  var entry = keptDishes[idx];
  var tsnap = timersOfKept(entry._id);     // 履歴から消すとタイマーも片付くので、元に戻せるよう控えておく
  keptDishes.splice(idx, 1);
  if (!saveHistoryList()) { keptDishes.splice(idx, 0, entry); return; }
  if (String(keptOpenId) === String(id)) closeKeptModal();
  updateHistCount();
  renderHistoryGrid();
  if (S.r.list.length) rerender('r');   // 決定済みだった提案は未決定の表示に戻す
  var name = String(entry.title_ja || '');
  if (name.length > 16) name = name.slice(0, 16) + '…';
  showToast('🗑 「' + name + '」を削除しました',
    { action: '元に戻す', duration: 6000, onAction: function () { undoRemoveKept(entry, idx, tsnap); } });
}

// 履歴から消す前の、そのレシピのタイマー（取り消したときに戻す）
function timersOfKept(id) {
  var out = {};
  Object.keys(activeTimers).forEach(function (tid) {
    var t = activeTimers[tid];
    if (t.sc === 'k' && String(t.key) === String(id)) out[tid] = JSON.parse(JSON.stringify(t));
  });
  return out;
}

// 削除の取り消し（トーストの「元に戻す」）。元の位置に戻し、決定済みの表示とタイマーも元どおりにする
function undoRemoveKept(entry, idx, tsnap) {
  if (isKeptId(entry._id)) return;
  var pos = Math.min(idx, keptDishes.length);
  keptDishes.splice(pos, 0, entry);
  if (!saveHistoryList()) { keptDishes.splice(pos, 1); return; }
  var any = false;
  Object.keys(tsnap || {}).forEach(function (tid) {
    if (!activeTimers[tid]) { activeTimers[tid] = tsnap[tid]; any = true; }
  });
  if (any) { saveTimers(); renderDock(); ensureTicker(); updateWakeLock(); }
  updateHistCount();
  renderHistoryGrid();
  if (S.r.list.length) rerender('r');
  showToast('履歴に戻しました');
}

// ---- 履歴パネル ----
var histFilter = null;
var histSelected = {};   // {_id: true} 履歴側の複数選択

function toggleHistSelect(id, cb) {
  if (cb.checked) histSelected[id] = true; else delete histSelected[id];
  var card = cb.closest('.hist-card');
  if (card) card.classList.toggle('selected', cb.checked);
  updateHistBar();
}

function clearHistSelection() {
  histSelected = {};
  renderHistoryGrid();
}

function selectedKeptDishes() {
  return keptDishes.filter(function (r) { return histSelected[r._id]; });
}

function updateHistBar() {
  var n = selectedKeptDishes().length;
  var bar = el('hist-bar');
  if (!bar) return;
  bar.classList.toggle('show', n > 0);
  el('hist-mb-count').textContent = n + '件選択中';
  syncHistBarMetrics();
}

// 選択バーは画面の下に固定される（リストの末尾では本来の位置に戻る）。出ている間は、
// トーストがバーに重ならないよう、バーの上端の位置（画面の下端から）を CSS に知らせる
function syncHistBarMetrics() {
  var bar = el('hist-bar'), panel = el('history-panel');
  var on = !!bar && !!panel && bar.classList.contains('show') && panel.classList.contains('open');
  document.body.classList.toggle('has-histbar', on);
  if (on) {
    var top = bar.getBoundingClientRect().top;
    document.documentElement.style.setProperty('--hb-top', Math.max(0, Math.round(document.documentElement.clientHeight - top)) + 'px');
  }
}

// 「表示中のN件をコピー」: コピーされるのは検索・食材の絞り込み結果なので、ボタンの表記もそれに合わせる
function setHistCopyLabel(n) {
  var b = el('hist-copy-btn');
  if (!b) return;
  b.textContent = n ? '📋 表示中の' + n + '件をコピー' : '📋 表示中の件をコピー';
  b.disabled = !n;
}

function shoppingFromHistory() {
  var list = selectedKeptDishes();
  if (!list.length) { showToast('献立を選択してください'); return; }
  var servings = (list[0]._context && list[0]._context.servings) || lastServings;
  openShoppingListFor(list, servings, []);
}

function timelineFromHistory() {
  var list = selectedKeptDishes();
  if (!list.length) { showToast('献立を選択してください'); return; }
  openTimelineFor(list);
}

function openHistory() {
  renderHistoryChips();
  renderHistoryGrid();
  openPanel('history-panel');
}
function closeHistory() { closePanel('history-panel'); }

function historyIngredients() {
  var counts = {};
  keptDishes.forEach(function (r) {
    ((r._context && r._context.ingredients) || []).forEach(function (ing) {
      counts[ing] = (counts[ing] || 0) + 1;
    });
  });
  return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 12);
}

function renderHistoryChips() {
  var wrap = el('hist-chips');
  var ings = historyIngredients();
  if (!ings.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = ings.map(function (ing) {
    return '<button class="hist-chip' + (histFilter === ing ? ' on' : '') + '" '
      + 'onclick="toggleHistFilter(\'' + jsq(ing) + '\')">' + esc(ing) + '</button>';
  }).join('');
}

function toggleHistFilter(ing) {
  histFilter = (histFilter === ing) ? null : ing;
  renderHistoryChips();
  renderHistoryGrid();
}

function filteredHistory() {
  var q = (el('hist-search') ? el('hist-search').value : '').trim().toLowerCase();
  var sort = el('hist-sort') ? el('hist-sort').value : 'new';

  var list = keptDishes.filter(function (r) {
    if (histFilter) {
      var ctxIngs = (r._context && r._context.ingredients) || [];
      if (ctxIngs.indexOf(histFilter) === -1) return false;
    }
    if (!q) return true;
    var hay = [r.title_ja, (r.ingredients_ja || []).join(' '),
      ((r._context && r._context.ingredients) || []).join(' ')].join(' ').toLowerCase();
    return hay.indexOf(q) !== -1;
  });

  var key = function (r) { return r._keptAtISO || ''; };
  if (sort === 'new')        list.sort(function (a, b) { return key(b) < key(a) ? -1 : 1; });
  else if (sort === 'old')   list.sort(function (a, b) { return key(a) < key(b) ? -1 : 1; });
  else if (sort === 'title') list.sort(function (a, b) { return String(a.title_ja).localeCompare(String(b.title_ja), 'ja'); });
  else if (sort === 'time')  list.sort(function (a, b) { return (a.cook_time_min || 999) - (b.cook_time_min || 999); });
  return list;
}

function renderHistoryGrid() {
  var grid = el('hist-grid');
  var list = filteredHistory();
  updateHistCount();
  setHistCopyLabel(list.length);
  if (!list.length) {
    grid.innerHTML = '<div class="panel-empty">'
      + (keptDishes.length ? '条件に合う献立がありません' : 'まだ決定した献立はありません')
      + '</div>';
    updateHistBar();
    return;
  }
  grid.innerHTML = list.map(function (r) {
    var date = r._keptAtISO ? new Date(r._keptAtISO).toLocaleDateString('ja-JP') : (r._keptAt || '');
    var ings = (r._context && r._context.ingredients || []).slice(0, 4).join('・');
    return '<div class="hist-card has-check' + (r._photo ? ' has-photo' : '')
      + (histSelected[r._id] ? ' selected' : '') + '" '
      + 'onclick="openKeptModal(\'' + jsq(r._id) + '\')">'
      + '<label class="chk-hit" onclick="event.stopPropagation()">'
      + '<input type="checkbox" class="hist-check" ' + (histSelected[r._id] ? 'checked ' : '')
      + 'onclick="event.stopPropagation()" onchange="toggleHistSelect(\'' + jsq(r._id) + '\',this)" '
      + 'aria-label="この献立を選択"></label>'
      + '<button class="hist-del" onclick="event.stopPropagation();removeKeptDish(\'' + jsq(r._id) + '\')" aria-label="削除">✕</button>'
      + (r._photo ? '<div class="photo-wrap hist-photo-wrap">' + photoHtml(r._photo, 'hist-photo') + '</div>' : '')
      + '<div class="hist-card-title">' + esc(r.title_ja) + '</div>'
      + '<div class="hist-card-meta">'
      + '<span>' + esc(date) + '</span>'
      + (r.cook_time_min ? '<span>⏱ ' + r.cook_time_min + '分</span>' : '')
      + (r.difficulty ? '<span>' + esc(r.difficulty) + '</span>' : '')
      + ((r._chat && r._chat.length) ? '<span>💬 ' + Math.ceil(r._chat.length / 2) + '</span>' : '')
      + '</div>'
      + (ings ? '<div class="hist-card-ings">🥕 ' + esc(ings) + '</div>' : '')
      + '</div>';
  }).join('');
  updateHistBar();
}

var histWasOpen = false;

function openKeptModal(id) {
  var dish = keptDishes.find(function (x) { return String(x._id) === String(id); });
  if (!dish) return;
  keptOpenId = id;
  histWasOpen = el('history-panel').classList.contains('open');
  if (histWasOpen) el('history-panel').classList.remove('open');
  syncHistBarMetrics();
  S.k = newScope();
  S.k.list = [dish];
  S.k.chats[0]   = (dish._chat || []).slice();
  S.k.applied[0] = dish._chatApplied || 0;
  renderKeptDetail();
  openPanel('kept-modal');
}

function renderKeptDetail() {
  var dish = S.k.list[0];
  if (!dish) return;
  var servings = (dish._context && dish._context.servings) || 2;
  snapshotAccStates(); snapshotChatDrafts('k');
  var ctx = dish._context || {};
  var reuseBtn = (ctx.ingredients && ctx.ingredients.length)
    ? '<button class="btn-reuse" onclick="reuseContext()">🔄 この条件でもう一度提案する'
      + '<br><span style="font-size:.74rem;color:var(--muted)">🥕 ' + esc(ctx.ingredients.join('・'))
      + (ctx.mood ? ' / ' + esc(ctx.mood) : '') + '</span></button>'
    : '';
  el('kept-modal-body').innerHTML =
    '<div class="hint" style="margin-bottom:10px">決定日時: ' + esc(dish._keptAt || '') + '</div>'
    + reuseBtn
    + renderCard('k', 0, dish, { servings: servings, showKeep: false, showCheck: false });
  restoreAccStates(); restoreChats('k'); restoreTimers();
  loadPhotos('k');
}

function closeKeptModal() {
  keptOpenId = null;
  closePanel('kept-modal');
  if (histWasOpen) {          // 履歴から開いた場合は履歴に戻る
    histWasOpen = false;
    renderHistoryChips();
    renderHistoryGrid();
    openPanel('history-panel');
  }
}

// 保存時の条件を入力欄に戻して、そのまま再提案する
function reuseContext() {
  var dish = S.k.list[0];
  var ctx = dish && dish._context;
  if (!ctx || !ctx.ingredients || !ctx.ingredients.length) return;

  tags = ctx.ingredients.slice();
  lastMood = ctx.mood || '';
  lastServings = ctx.servings || 2;
  lastMaxTime = ctx.max_time || '';
  lastDrink = ctx.drink || '';
  el('mood').value = lastMood;
  el('servings').value = lastServings;
  el('max-time').value = lastMaxTime;
  el('drink').value = lastDrink;
  renderTags();

  histWasOpen = false;            // 履歴には戻らずに提案画面へ
  closeKeptModal();
  closePanel('history-panel');
  suggest();
}

// 保存レシピへの変更を localStorage に書き戻す
function persistKeptDish() {
  var dish = S.k.list[0];
  if (!dish) return;
  dish._chat = (S.k.chats[0] || []).slice();
  dish._chatApplied = S.k.applied[0] || 0;
  dish._updatedAtISO = new Date().toISOString();
  var i = keptDishes.findIndex(function (x) { return String(x._id) === String(dish._id); });
  if (i !== -1) { keptDishes[i] = dish; saveHistoryList(); }
}

// ---- エクスポート / インポート ----
function recipeToText(r) {
  var lines = ['【' + r.title_ja + '】'];
  if (r.cook_time_min) lines.push('調理時間: ' + r.cook_time_min + '分');
  if (r.difficulty) lines.push('難易度: ' + r.difficulty);
  if ((r.ingredients_ja || []).length) {
    lines.push('', '■ 材料');
    r.ingredients_ja.forEach(function (x) { lines.push('・' + x); });
  }
  if ((r.steps_ja || []).length) {
    lines.push('', '■ 作り方');
    r.steps_ja.forEach(function (s, i) { lines.push((i + 1) + '. ' + s); });
  }
  if ((r.tips || []).length) {
    lines.push('', '■ コツ・ポイント');
    r.tips.forEach(function (t) { lines.push('・' + t); });
  }
  if (r.pairing) lines.push('', '■ お酒のペアリング', r.pairing.drink + ': ' + r.pairing.reason);
  return lines.join('\n');
}

function exportHistory(kind) {
  if (!keptDishes.length) { showToast('履歴がありません'); return; }
  if (kind === 'json') {
    var blob = new Blob([JSON.stringify(keptDishes, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'recipe-history-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    showToast('⬇ JSONを書き出しました');
    return;
  }
  var shown = filteredHistory();      // コピーするのは、いま表示している（絞り込み後の）履歴
  if (!shown.length) { showToast('表示中の履歴がありません'); return; }
  copyText(shown.map(recipeToText).join('\n\n────────\n\n'),
    function () { showToast('📋 ' + shown.length + '件をコピーしました'); });
}

function importHistoryPrompt() {
  var input = document.createElement('input');
  input.type = 'file'; input.accept = 'application/json,.json';
  input.onchange = function () {
    var f = input.files && input.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var incoming = JSON.parse(reader.result);
        if (!Array.isArray(incoming)) throw new Error('形式が違います');
        var existing = {};
        keptDishes.forEach(function (r) { existing[r._id] = true; });
        var added = 0;
        incoming.forEach(function (r) {
          if (r && r.title_ja && !existing[r._id]) {
            if (!r._id) r._id = newId();
            keptDishes.push(r); added++;
          }
        });
        saveHistoryList(); updateHistCount(); renderHistoryChips(); renderHistoryGrid();
        showToast('⬆ ' + added + '件を追加しました');
      } catch (e) {
        showToast('⚠ 読み込めませんでした: ' + e.message);
      }
    };
    reader.readAsText(f);
  };
  input.click();
}

// ---------------------------------------------------------------------------
// パネル / モーダル共通（Escキー・背景クリックで閉じる）
// ---------------------------------------------------------------------------
var focusStack = [];

function focusablesIn(root) {
  return Array.prototype.slice.call(root.querySelectorAll(
    'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),'
    + 'textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
  )).filter(function (e) { return e.offsetParent !== null; });
}

// 開いているオーバーレイのうち最前面（z-indexが最大）のものを返す
function topOverlay() {
  var open = Array.prototype.slice.call(
    document.querySelectorAll('.panel-overlay.open, .modal-overlay.open'));
  if (!open.length) return null;
  return open.reduce(function (best, e) {
    var z = parseInt(getComputedStyle(e).zIndex, 10) || 0;
    var bz = parseInt(getComputedStyle(best).zIndex, 10) || 0;
    return z >= bz ? e : best;
  });
}

function openPanel(id) {
  var node = el(id);
  var wasOpen = node.classList.contains('open');
  node.classList.add('open');
  document.body.style.overflow = 'hidden';
  if (!wasOpen) {
    focusStack.push(document.activeElement);
    setTimeout(function () {
      var f = focusablesIn(node);
      if (f.length) { try { f[0].focus(); } catch (e) {} }
    }, 0);
  }
  if (id === 'history-panel') syncHistBarMetrics();
  scheduleHistorySync();
}

function closePanel(id) {
  var node = el(id);
  var wasOpen = node.classList.contains('open');
  node.classList.remove('open');
  if (!document.querySelector('.panel-overlay.open, .modal-overlay.open')) {
    document.body.style.overflow = '';
  }
  if (wasOpen) {
    var prev = focusStack.pop();
    if (prev && prev.focus) { try { prev.focus(); } catch (e) {} }
  }
  if (id === 'history-panel') syncHistBarMetrics();
  scheduleHistorySync();
}

function closeTopOverlay() {
  var top = topOverlay();
  if (!top) return false;
  closeOverlay(top.id);
  return true;
}

// id から閉じる（保存レシピ詳細は、履歴へ戻る処理も通す）
function closeOverlay(id) {
  if (id === 'kept-modal') closeKeptModal();
  else if (id === 'sub-modal') closeSubModal();
  else if (id === 'cook-panel') closeCookMode();
  else closePanel(id);
}

// ---- 「戻る」ボタンでオーバーレイを閉じる ----
// 開いているオーバーレイの数と、積んだ履歴エントリ数(histDepth)を一致させる。
// 開閉のたびに push/back を対にすると、保存レシピ詳細→履歴 の切り替えなどで食い違うため、
// 状態が落ち着いた次のtickで、差分だけ調整する。
var histDepth = 0;        // 積んでいる履歴エントリ数（history.state.ovDepth と一致）
var navBusy = false;      // 自分で起こした history.go の完了待ち
var histSyncTimer = null;

function openOverlayCount() {
  return document.querySelectorAll('.panel-overlay.open, .modal-overlay.open').length;
}

function scheduleHistorySync() {
  clearTimeout(histSyncTimer);
  histSyncTimer = setTimeout(syncHistory, 0);
}

function syncHistory() {
  if (navBusy) return;                 // 完了後（popstate）にもう一度呼ばれる
  var want = openOverlayCount();
  try {
    if (want > histDepth) {
      while (histDepth < want) { histDepth++; history.pushState({ ovDepth: histDepth }, ''); }
    } else if (want < histDepth) {
      navBusy = true;
      history.go(want - histDepth);
      setTimeout(function () {         // popstate が来なかったときの保険
        if (!navBusy) return;
        navBusy = false;
        histDepth = (history.state && history.state.ovDepth) || 0;
        scheduleHistorySync();
      }, 800);
    }
  } catch (e) { navBusy = false; }
}

window.addEventListener('popstate', function (e) {
  var prev = histDepth;
  histDepth = (e.state && e.state.ovDepth) || 0;
  if (navBusy) { navBusy = false; scheduleHistorySync(); return; }   // 自分で戻した分
  if (histDepth < prev) closeTopOverlay();                          // ユーザーの「戻る」→ 最前面を閉じる
  scheduleHistorySync();
});

// モーダルの外へフォーカスが出ないようにする
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Tab') return;
  var top = topOverlay();
  if (!top) return;
  var f = focusablesIn(top);
  if (!f.length) return;
  var first = f[0], last = f[f.length - 1];
  if (!top.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeTopOverlay();
});
document.addEventListener('click', function (e) {
  if (e.target.classList && e.target.classList.contains('panel-overlay')) closeOverlay(e.target.id);
});

// ---------------------------------------------------------------------------
// 食材タグ入力
// ---------------------------------------------------------------------------
var suppressBlurAdd = false;

function addTag(val) {
  if (!val || tags.indexOf(val) !== -1) return;
  tags.push(val);
  renderTags();
}
function removeTag(val) {
  tags = tags.filter(function (t) { return t !== val; });
  renderTags();
}
function renderTags() {
  var wrap = el('tag-wrap'), input = el('ingredient-input');
  Array.prototype.forEach.call(wrap.querySelectorAll('.tag'), function (e) { e.remove(); });
  tags.forEach(function (t) {
    var d = document.createElement('div');
    d.className = 'tag';
    d.innerHTML = esc(t) + '<button type="button" class="tag-del" aria-label="「' + esc(t) + '」を削除" '
      + 'onclick="removeTag(\'' + jsq(t) + '\')">✕</button>';
    wrap.insertBefore(d, input);
  });
  renderQuickTags();
}

// 履歴でよく使う食材を、ワンタップで追加できるチップにする（追加済みは出さない）
function renderQuickTags() {
  var wrap = el('tag-quick');
  if (!wrap) return;
  var cand = historyIngredients().filter(function (ing) { return tags.indexOf(ing) === -1; });
  wrap.innerHTML = cand.length
    ? '<span class="qlabel">よく使う</span>' + cand.map(function (ing) {
        return '<button type="button" class="qchip" onclick="addTag(\'' + jsq(ing) + '\')">＋ ' + esc(ing) + '</button>';
      }).join('')
    : '';
}

// 食材の区切り文字（半角・全角カンマ、読点）
var TAG_SEP = /[,，、]/;

// 入力欄の中身をタグに確定する。keepTail=true のときは最後の区切りより後ろ（入力途中）を残す
function commitTagInput(input, keepTail) {
  var parts = input.value.split(/[,，、]+/);
  var tail = keepTail ? parts.pop() : '';
  parts.forEach(function (p) { addTag(p.trim()); });
  if (input.value !== tail) input.value = tail;
}

// 「＋ 追加」ボタン
function addFromInput() {
  var input = el('ingredient-input');
  commitTagInput(input, false);
  input.focus();
}

function setupTagInput() {
  var input = el('ingredient-input'), wrap = el('tag-wrap');
  input.addEventListener('keydown', function (e) {
    // 日本語入力の変換確定Enterでは追加しない（Safariは isComposing が false になるので keyCode 229 も見る）
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commitTagInput(this, false);
    }
  });
  // 読点・カンマが入力/貼り付けされたらタグに分割する。変換中は触らない
  input.addEventListener('input', function (e) {
    if (e.isComposing || !TAG_SEP.test(this.value)) return;
    var pasted = e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop';
    commitTagInput(this, !pasted);   // 貼り付けは最後の1件まで確定する
  });
  input.addEventListener('compositionend', function () {
    var self = this;   // Safari は compositionend が最後の input より先に来るので1tick待つ
    setTimeout(function () { if (TAG_SEP.test(self.value)) commitTagInput(self, true); }, 0);
  });
  // ✕ をタップしたときのblurで意図しないタグが増えるのを防ぐ
  function guard(e) { if (e.target.classList.contains('tag-del')) suppressBlurAdd = true; }
  wrap.addEventListener('mousedown', guard);
  wrap.addEventListener('touchstart', guard, { passive: true });
  input.addEventListener('blur', function () {
    if (suppressBlurAdd) { suppressBlurAdd = false; return; }
    commitTagInput(this, false);
  });
  wrap.addEventListener('click', function (e) {
    if (e.target === this || e.target.id === 'ingredient-input') input.focus();
  });
}

// ---------------------------------------------------------------------------
// 通信
// ---------------------------------------------------------------------------
function postJSON(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).then(function (r) {
    return r.json().catch(function () { throw new Error('サーバー応答が不正です (' + r.status + ')'); });
  });
}

var loadingMsgs = ['✨ 食材の組み合わせを考えています…', '📝 レシピを書いています…', '🍷 ペアリングを選んでいます…'];
var msgIdx = 0, msgTimer = null, secTimer = null, loadStart = 0;
var loadGen = 0;   // 提案リクエストの世代。キャンセル・再実行・リセットで進め、古い応答を捨てる

function setLoading(on) {
  el('loading').style.display = on ? 'block' : 'none';
  el('btn-suggest').disabled = on;
  var rb = el('btn-retry');
  if (rb) rb.disabled = on;
  clearInterval(msgTimer); clearInterval(secTimer);
  if (on) {
    msgIdx = 0;
    el('loading-msg').textContent = loadingMsgs[0];
    msgTimer = setInterval(function () {
      msgIdx = (msgIdx + 1) % loadingMsgs.length;
      el('loading-msg').textContent = loadingMsgs[msgIdx];
    }, 4000);
    loadStart = Date.now();
    el('loading-sec').textContent = '0';
    secTimer = setInterval(function () {
      el('loading-sec').textContent = String(Math.floor((Date.now() - loadStart) / 1000));
    }, 1000);
  } else {
    setStale(false);
  }
}

// 再取得中は、いま表示している結果を薄くして操作を止める
function setStale(on) {
  el('results').classList.toggle('is-stale', on);
  document.body.classList.toggle('results-stale', on);
}

function loadFail(msg) {
  setLoading(false);
  showError(msg);
}

// 待ちをやめる（サーバー側の生成は止まらないが、返ってきた結果は捨てる）
function cancelLoading() {
  loadGen++;
  setLoading(false);
  showToast('提案をキャンセルしました');
}

var POLL_MAX = 90;   // 2秒 × 90 = 最長3分でタイムアウト

function pollJob(jobId, onSuccess, attempt, gen) {
  attempt = attempt || 0;
  if (gen !== loadGen) return;                 // キャンセル・再実行・リセット済み
  if (attempt >= POLL_MAX) {
    loadFail('時間内に応答がありませんでした。もう一度お試しください');
    return;
  }
  fetch('/api/job/' + jobId)
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (gen !== loadGen) return;
      if (data.status === 'pending') {
        setTimeout(function () { pollJob(jobId, onSuccess, attempt + 1, gen); }, 2000);
      } else if (data.status === 'done') {
        setLoading(false); onSuccess(data);
      } else {
        loadFail(data.error || 'エラーが発生しました');
      }
    })
    .catch(function (e) { if (gen === loadGen) loadFail('通信エラー: ' + e.message); });
}

function fetchRecipes(body, onSuccess) {
  var gen = ++loadGen;
  postJSON('/api/recipe', body)
    .then(function (data) {
      if (gen !== loadGen) return;
      if (data.error) { loadFail(data.error); return; }
      if (data.job_id) { pollJob(data.job_id, onSuccess, 0, gen); return; }
      setLoading(false); onSuccess(data);
    })
    .catch(function (e) { if (gen === loadGen) loadFail('通信エラー: ' + e.message); });
}

function currentParams() {
  return {
    ingredients: lastIngredients, mood: lastMood, servings: lastServings,
    max_time: lastMaxTime, drink: lastDrink, model: lastModel
  };
}

function readForm() {
  lastIngredients = tags.slice();
  lastMood     = el('mood').value.trim();
  lastServings = parseInt(el('servings').value, 10) || 2;
  lastMaxTime  = el('max-time').value;
  lastDrink    = el('drink').value.trim();
  lastModel    = el('model').value || '';
}

function suggest() {
  if (!tags.length) { showError('食材を1つ以上入力してください'); return; }
  hideError();
  readForm();
  shownTitles = [];
  clearResults();
  setLoading(true);
  scrollToEl(el('loading'));
  var body = currentParams();
  body.exclude_titles = keptDishes.map(function (r) { return r.title_ja; });
  fetchRecipes(body, function (data) {
    shownTitles = data.recipes.map(function (r) { return r.title_ja; });
    renderResults(data);
    scrollToEl(el('results'), 'start');
  });
}

// 旧結果を状態ごと破棄する（選択バー・条件の要約を残さないよう、DOMだけでなくS.rも空にする）
function clearResults() {
  S.r = newScope();
  selectedIdx = {};
  formCollapsed = false;
  if (cardObserver) { cardObserver.disconnect(); cardObserver = null; }
  el('results').innerHTML = '';
  updateMultiBar();
  syncFormUi();
}

function scrollToEl(node, block) {
  if (!node || !node.scrollIntoView) return;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  node.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: block || 'nearest' });
}

// ---- 条件欄の折りたたみ（結果があるときは1行の要約バーにする） ----
var formCollapsed = false;

function formSummaryText() {
  var ing = lastIngredients.slice(0, 2).join('・');
  if (lastIngredients.length > 2) ing += ' ほか' + (lastIngredients.length - 2);
  var parts = ['🥕 ' + ing, lastServings + '人前'];
  if (lastMaxTime) parts.push(lastMaxTime);
  if (lastMood) parts.push(lastMood);
  return parts.join(' ／ ');
}

function toggleForm() {
  formCollapsed = !formCollapsed;
  syncFormUi();
}

function syncFormUi() {
  var has = S.r.list.length > 0;
  var collapsed = has && formCollapsed;
  document.body.classList.toggle('has-results', has);
  document.body.classList.toggle('form-collapsed', collapsed);
  el('form-summary-btn').setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  el('form-summary-text').textContent = collapsed ? formSummaryText() : '提案の条件';
  el('form-summary-act').textContent = collapsed ? '✏️ 変更' : '▲ 閉じる';
}

function retry() {
  hideError();
  setLoading(true);
  setStale(true);
  scrollToEl(el('loading'));
  var body = currentParams();
  body.exclude_titles = shownTitles.concat(keptDishes.map(function (r) { return r.title_ja; }));
  fetchRecipes(body, function (data) {
    shownTitles = shownTitles.concat(data.recipes.map(function (r) { return r.title_ja; }));
    renderResults(data);
    scrollToEl(el('results'), 'start');
  });
}

// ---------------------------------------------------------------------------
// 料理のイメージ写真（Pexels）
//   レシピはAI生成なので実物の写真は存在しない。ジャンルの近い写真を当てるだけ。
//   誤解を避けるため必ず「イメージ」と明示し、撮影者クレジットを出す。
// ---------------------------------------------------------------------------
var photosEnabled = true;    // /api/version の photos_enabled で上書き
var photoPending  = {};

function photoQueryOf(r) { return String(r.image_query || r.title_ja || '').trim(); }

function photoHtml(p, cls) {
  var big = (cls === 'recipe-photo');
  var src = big ? (p.url || p.thumb) : (p.thumb || p.url);
  if (!src) return '';
  // サムネイル側のクレジットはリンクにしない。
  // カード中央がリンクと重なると、カード自体のタップを奪ってしまうため。
  var credit = '';
  if (p.credit) {
    credit = big
      ? '<a class="photo-credit" href="' + esc(p.credit_url || p.page) + '" target="_blank" '
        + 'rel="noopener" onclick="event.stopPropagation()">📷 ' + esc(p.credit) + ' / Pexels</a>'
      : '<span class="photo-credit">📷 ' + esc(p.credit) + ' / Pexels</span>';
  }
  return '<img class="' + cls + '" src="' + esc(src) + '" alt="" loading="lazy">'
    + '<span class="photo-note">イメージ</span>' + credit;
}

function applyPhoto(sc, i, p) {
  var box = el(sc + '-photo-' + i);
  if (box) box.innerHTML = photoHtml(p, 'recipe-photo');
  if (sc === 'r') {
    var sum = el('sum-photo-' + i);
    if (sum) sum.innerHTML = photoHtml(p, 'sum-photo');
  }
}

// 表示中のレシピに写真が無ければ非同期で取りに行く。失敗しても画面は壊さない
function loadPhotos(sc) {
  if (!photosEnabled) return;
  S[sc].list.forEach(function (r, i) {
    if (r._photo) { applyPhoto(sc, i, r._photo); return; }
    if (r._photo === null) return;          // 検索済みで見つからなかった
    var q = photoQueryOf(r);
    var pkey = sc + ':' + i;
    if (!q || photoPending[pkey]) return;
    photoPending[pkey] = true;
    fetch('/api/photo?q=' + encodeURIComponent(q))
      .then(function (res) { return res.json(); })
      .then(function (d) {
        delete photoPending[pkey];
        if (d.reason === 'no_key') { photosEnabled = false; return; }
        r._photo = d.photo || null;
        if (!r._photo) return;
        applyPhoto(sc, i, r._photo);
        if (sc === 'k') persistKeptDish(); else saveState();
      })
      .catch(function () { delete photoPending[pkey]; });
  });
}

// ---------------------------------------------------------------------------
// カード描画（提案結果・保存レシピ共通）
// ---------------------------------------------------------------------------
function diffClass(d) { return d === '難しい' ? 'badge-diff hard' : 'badge-diff'; }

// 材料名から代替食材の定義を引く。部分一致の誤爆を避けるため最長一致を採用
function findSubKey(subs, ing) {
  var keys = Object.keys(subs).filter(function (k) {
    return k.length >= 2 && ing.indexOf(k) !== -1;
  });
  keys.sort(function (a, b) { return b.length - a.length; });
  return keys[0];
}

function renderCard(sc, i, r, opts) {
  opts = opts || {};
  var st = S[sc];
  var servings = opts.servings || lastServings;
  var P = sc + '-';
  var decided = (sc === 'r' && isKeptIdx(i));

  var tkey = timerKey(sc, i, r);
  var steps = (r.steps_ja || []).map(function (s, si) {
    var secs = parseStepTime(s);
    var timerHtml = secs ? timerCtlHtml(timerId(sc, tkey, si), secs, sc, tkey, si, '') : '';
    return '<li id="' + P + 'step-' + i + '-' + si + '" style="align-items:center"><span class="step-num">' + (si + 1) + '</span>'
      + '<span style="flex:1">' + esc(s) + '</span>' + timerHtml + '</li>';
  }).join('');

  var subs = {};
  (r.substitutions || []).forEach(function (s) { if (s.ingredient_name) subs[s.ingredient_name] = s; });
  st.subsMap[i] = subs;

  var ings = ingRowsHtml(sc, i, r, false);

  var additionsHtml = (r.suggested_additions && r.suggested_additions.length)
    ? '<details class="acc" data-acc="' + sc + ':' + i + ':add"><summary>➕ 追加するともっと美味しくなる食材<span class="arrow">▾</span></summary>'
      + '<div class="d-body" style="display:flex;flex-wrap:wrap;gap:8px">'
      + r.suggested_additions.map(function (a) {
          var on = (st.adds[i] || []).indexOf(a.name_ja) !== -1;
          return '<button class="chip-add' + (on ? ' chip-add--selected' : '') + '" '
            + 'onclick="toggleAddition(\'' + sc + '\',' + i + ',\'' + jsq(a.name_ja) + '\',this)" '
            + 'title="' + esc(a.reason) + '">＋ ' + esc(a.name_ja)
            + '<span class="chip-add-reason">' + esc(a.reason) + '</span></button>';
        }).join('')
      + '</div></details>'
    : '';

  var tipsHtml = (r.tips && r.tips.length)
    ? '<details class="acc" data-acc="' + sc + ':' + i + ':tips"><summary>✦ コツ・ポイント<span class="arrow">▾</span></summary>'
      + '<div class="d-body"><ul style="list-style:none;display:flex;flex-direction:column;gap:6px">'
      + r.tips.map(function (t) {
          return '<li style="font-size:.84rem;display:flex;gap:8px;line-height:1.5">'
            + '<span style="color:var(--gold);flex-shrink:0">✦</span><span>' + esc(t) + '</span></li>';
        }).join('')
      + '</ul></div></details>'
    : '';

  var pairingHtml = r.pairing
    ? '<div class="pairing-box"><div class="pairing-icon">🍷</div>'
      + '<div><div class="pairing-drink">' + esc(r.pairing.drink) + '</div>'
      + '<div class="pairing-reason">' + esc(r.pairing.reason) + '</div></div></div>'
    : '';

  var hasChanges = (st.subs[i] && Object.keys(st.subs[i]).length > 0)
    || (st.adds[i] && st.adds[i].length > 0);

  return '<div class="recipe-card' + (selectedIdx[i] && sc === 'r' ? ' selected' : '')
    + (decided ? ' is-decided' : '') + '" '
    + 'id="' + P + 'recipe-card-' + i + '" data-idx="' + i + '">'
    + '<div class="photo-wrap" id="' + P + 'photo-' + i + '">'
    + (r._photo ? photoHtml(r._photo, 'recipe-photo') : '') + '</div>'
    + '<div class="recipe-header">'
    + '<div class="recipe-top">'
    + '<div class="recipe-num">' + (sc === 'k' ? '保存済み' : 'レシピ ' + (i + 1)) + '</div>'
    + (decided ? '<span class="kept-badge">決定済み</span>' : '')
    + (opts.showCheck
        ? '<label class="chk-pick"><input type="checkbox" class="card-check" id="' + P + 'check-' + i + '" '
          + (selectedIdx[i] ? 'checked ' : '')
          + 'onchange="toggleCardSelect(' + i + ',this)" aria-label="レシピ ' + (i + 1) + ' を選ぶ"><span>選ぶ</span></label>'
        : '')
    + '</div>'
    + '<div class="recipe-title">' + esc(r.title_ja) + '</div>'
    + '<div class="recipe-badges">'
    + (r.cook_time_min ? '<span class="badge badge-time">⏱ ' + r.cook_time_min + '分</span>' : '')
    + (r.difficulty ? '<span class="badge ' + diffClass(r.difficulty) + '">' + esc(r.difficulty) + '</span>' : '')
    + '<button class="btn-copy" id="' + P + 'copy-btn-' + i + '" onclick="copyRecipe(\'' + sc + '\',' + i + ')">📋 コピー</button>'
    + '</div>'
    + '</div>'
    + '<div class="recipe-body">'
    + (r.reason ? '<div class="reason-box">' + esc(r.reason) + '</div>' : '')
    + (steps ? '<button type="button" class="btn-cook" onclick="openCookMode(\'' + sc + '\',' + i + ')">👨‍🍳 調理モード</button>' : '')
    + (st.prev[i] ? '<div class="undo-update"><button type="button" class="btn-undo-update" onclick="undoUpdate(\'' + sc + '\',' + i + ')">↩ 更新前に戻す</button></div>' : '')
    + (ings ? '<details class="acc" data-acc="' + sc + ':' + i + ':ing" open><summary>🥕 材料（' + servings + '人前）<span class="arrow">▾</span></summary><div class="d-body"><ul class="ing-list">' + ings + '</ul></div></details>' : '')
    + (steps ? '<details class="acc" data-acc="' + sc + ':' + i + ':steps" open><summary>👨‍🍳 作り方<span class="arrow">▾</span></summary><div class="d-body"><ul class="steps-list">' + steps + '</ul></div></details>' : '')
    + '<div id="' + P + 'rewrite-bar-' + i + '" class="rewrite-bar-wrap" style="display:' + (hasChanges ? 'block' : 'none') + '">'
    + '<button class="btn-rewrite" onclick="applyRewrite(\'' + sc + '\',' + i + ')">✨ この変更でレシピを更新</button></div>'
    + additionsHtml + tipsHtml + pairingHtml
    + '</div>'
    + '<div class="chat-section">'
    + '<button class="chat-toggle" onclick="toggleChat(\'' + sc + '\',' + i + ')">💬 このレシピについて質問する</button>'
    + '<div class="chat-body" id="' + P + 'chat-body-' + i + '">'
    + '<div class="chat-messages" id="' + P + 'chat-msgs-' + i + '"></div>'
    + '<div class="chat-chips" id="' + P + 'chat-chips-' + i + '">' + chatChipsHtml(sc, i) + '</div>'
    + '<div class="chat-input-row">'
    + '<input class="chat-input" id="' + P + 'chat-input-' + i + '" type="text" placeholder="例: 代替食材は？ アレンジは？" '
    + 'onkeydown="if(event.key===\'Enter\'&&!event.isComposing&&event.keyCode!==229)sendChat(\'' + sc + '\',' + i + ')">'
    + '<button class="chat-send" id="' + P + 'chat-send-' + i + '" onclick="sendChat(\'' + sc + '\',' + i + ')">送信</button>'
    + '</div>'
    + '<div id="' + P + 'chat-rewrite-bar-' + i + '" style="display:none;margin-top:10px">'
    + '<button class="btn-rewrite btn-rewrite--chat" onclick="applyRewriteFromChat(\'' + sc + '\',' + i + ')">💬 この会話を踏まえてレシピを更新</button>'
    + '</div></div></div>'
    + (opts.showKeep
        ? (decided
          ? '<div class="keep-bar is-decided"><button class="btn-keep is-kept" disabled>✅ 決定済み</button>'
            + '<button class="btn-unkeep" onclick="unkeepDish(' + i + ')">取り消す</button></div>'
          : '<div class="keep-bar"><button class="btn-keep" onclick="keepDish(' + i + ')">✅ これに決めた</button></div>')
        : '')
    + '</div>';
}

// ---------------------------------------------------------------------------
// 提案結果の描画
// ---------------------------------------------------------------------------
// 「鶏もも肉 300g」→「鶏もも肉」
function stripAmount(s) {
  return String(s)
    .replace(/[\s　]+[^\s　]*[0-9０-９].*$/, '')
    .replace(/[\s　]+(少々|適量|お好みで).*$/, '')
    .trim();
}

// 材料の縦リスト。名前を左・分量を右に並べ、行をタップで「用意済み」。代替できる材料は右端に「変更」
function ingRowsHtml(sc, i, r, cook) {
  var st = S[sc];
  var subs = st.subsMap[i] || {};
  var have = st.have[i] || {};
  return (r.ingredients_ja || []).map(function (ing) {
    var subKey = findSubKey(subs, ing);
    var sub = subKey ? subs[subKey] : null;
    var selSub = sub && st.subs[i] && st.subs[i][subKey];
    var name = stripAmount(ing);
    var amt = String(ing).slice(name.length).trim();
    var nameHtml = selSub === '省略'
      ? '<span class="chip-sub-orig">' + esc(name) + '</span> <span class="chip-sub-note">省略</span>'
      : selSub
        ? '<span class="chip-sub-orig">' + esc(name) + '</span> <span class="chip-sub-note">→ ' + esc(selSub) + '</span>'
        : esc(name);
    var on = !!have[ing];
    return '<li class="ing-row' + (on ? ' is-have' : '') + '" data-sc="' + sc + '" data-i="' + i + '" data-k="' + esc(ing) + '">'
      + '<button type="button" class="ing-main" aria-pressed="' + (on ? 'true' : 'false') + '" onclick="toggleHave(\'' + sc + '\',' + i + ',this)">'
      + '<span class="ing-check" aria-hidden="true"></span>'
      + '<span class="ing-name">' + nameHtml + '</span>'
      + '<span class="ing-amt">' + esc(amt) + '</span></button>'
      + ((sub && !cook)
          ? '<button type="button" class="chip-sub ing-change' + (selSub ? ' chip-sub--selected' : '') + '" '
            + 'onclick="openSubModal(\'' + sc + '\',' + i + ',\'' + jsq(subKey) + '\')" aria-label="' + esc(name) + 'を変更">変更</button>'
          : '')
      + '</li>';
  }).join('');
}
function toggleHave(sc, i, btn) {
  var key = btn.parentNode.getAttribute('data-k');
  var st = S[sc];
  if (!st.have[i]) st.have[i] = {};
  if (st.have[i][key]) delete st.have[i][key]; else st.have[i][key] = true;
  syncHaveUi(sc, i);
  if (sc === 'r') saveState();
}
// カードと調理モードの両方に出ている行を、状態に合わせる（再描画しない）
function syncHaveUi(sc, i) {
  var have = S[sc].have[i] || {};
  var rows = document.querySelectorAll('.ing-row[data-sc="' + sc + '"][data-i="' + i + '"]');
  for (var n = 0; n < rows.length; n++) {
    var on = !!have[rows[n].getAttribute('data-k')];
    rows[n].classList.toggle('is-have', on);
    rows[n].querySelector('.ing-main').setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  updateCookProg();
}
var SEASONINGS = ['塩', 'こしょう', '胡椒', '醤油', 'しょうゆ', '味噌', 'みそ', '砂糖', '酒', 'みりん', '酢',
  '油', 'オイル', 'バター', 'マヨネーズ', 'ケチャップ', 'ソース', 'だし', '出汁', 'コンソメ', '片栗粉',
  '小麦粉', '水', '料理酒', 'ごま', '七味', '一味'];
function isSeasoning(nm) {
  return SEASONINGS.some(function (s) { return nm.indexOf(s) !== -1; });
}

function renderResults(data) {
  if (data._fresh !== false) {
    S.r = newScope();
    selectedIdx = {};
    accState = {};
    dropTimersOf('r');        // 前の提案カードのタイマーは片付ける（保存レシピのタイマーは残す）
    formCollapsed = true;     // 新しい結果が出たら、条件欄は要約バーに畳む
  }
  if (data.recipes) S.r.list = data.recipes;
  if (data.generated_at) lastGenAt = data.generated_at;
  if (data.candidate_count) lastCandCount = data.candidate_count;

  var recipes = S.r.list;
  var meta = '<div class="results-meta">'
    + '<span>' + (lastCandCount || recipes.length) + '件のレシピから選出 · ' + esc(lastGenAt) + '</span>'
    + '<button class="btn-retry" id="btn-retry" onclick="retry()">🔄 別の提案を見る</button></div>';

  var summaryHtml = '';
  if (recipes.length) {
    var sumCards = recipes.map(function (r, i) {
      // 比較できるよう主要食材と「買い足しが要る食材」を出す
      var main = (r.ingredients_ja || []).slice(0, 3).map(stripAmount).filter(Boolean).join('・');
      var missing = (r.ingredients_ja || []).map(stripAmount).filter(function (nm) {
        if (!nm || isSeasoning(nm)) return false;
        return !lastIngredients.some(function (h) {
          return h && (nm.indexOf(h) !== -1 || h.indexOf(nm) !== -1);
        });
      }).slice(0, 3);
      var dec = isKeptIdx(i);
      return '<div class="sum-card' + (dec ? ' is-decided' : '') + (selectedIdx[i] ? ' selected' : '')
        + '" id="sum-card-' + i + '" onclick="scrollToRecipe(' + i + ')">'
        + '<div class="photo-wrap sum-photo-wrap" id="sum-photo-' + i + '">'
        + (r._photo ? photoHtml(r._photo, 'sum-photo') : '') + '</div>'
        + '<div class="sum-top"><div class="sum-num">レシピ ' + (i + 1) + '</div>'
        + (dec ? '<span class="kept-badge">決定済み</span>' : '')
        + '<label class="chk-pick" onclick="event.stopPropagation()">'
        + '<input type="checkbox" class="sum-check" id="sum-check-' + i + '" ' + (selectedIdx[i] ? 'checked ' : '')
        + 'onchange="toggleCardSelect(' + i + ',this)" aria-label="レシピ ' + (i + 1) + ' を選ぶ"><span>選ぶ</span></label></div>'
        + '<div class="sum-title">' + esc(r.title_ja) + '</div>'
        + '<div class="sum-meta">'
        + (r.cook_time_min ? '<span class="badge badge-time">⏱ ' + r.cook_time_min + '分</span>' : '')
        + (r.difficulty ? '<span class="badge ' + diffClass(r.difficulty) + '">' + esc(r.difficulty) + '</span>' : '')
        + '</div>'
        + (main ? '<div class="sum-ings">🥕 ' + esc(main) + '</div>' : '')
        + (missing.length ? '<div class="sum-missing">🛒 買い足し: ' + esc(missing.join('・')) + '</div>' : '')
        + (r.reason ? '<div class="sum-reason">' + esc(r.reason) + '</div>' : '')
        + (r.pairing ? '<div class="sum-pair">🍷 ' + esc(r.pairing.drink) + '</div>' : '')
        + '</div>';
    }).join('');
    summaryHtml = '<div class="sum-label">📊 ' + recipes.length + 'つの提案をくらべる（タップで詳細へ）</div>'
      + '<div class="summary-row" id="summary-row">' + sumCards + '</div>';
  }

  var cards = recipes.map(function (r, i) {
    return renderCard('r', i, r, { servings: lastServings, showKeep: true, showCheck: true });
  }).join('');
  var anyKept = recipes.some(function (_, i) { return isKeptIdx(i); });
  var nextHtml = anyKept
    ? '<div class="next-menu"><button class="btn-next" id="next-menu" onclick="nextMenu()">🍽 次の献立を探す</button></div>'
    : '';

  snapshotAccStates();
  snapshotChatDrafts('r');
  el('results').innerHTML = meta + summaryHtml + cards + nextHtml;
  restoreAccStates();
  restoreChats('r');
  restoreTimers();
  loadPhotos('r');
  updateMultiBar();
  syncFormUi();
  saveState();
  setupCardObserver();
}

// ---------------------------------------------------------------------------
// 状態のスナップショット / 復元
// ---------------------------------------------------------------------------
function snapshotAccStates() {
  document.querySelectorAll('details[data-acc]').forEach(function (d) {
    accState[d.getAttribute('data-acc')] = d.open;
  });
}
function restoreAccStates() {
  document.querySelectorAll('details[data-acc]').forEach(function (d) {
    var k = d.getAttribute('data-acc');
    if (Object.prototype.hasOwnProperty.call(accState, k)) d.open = accState[k];
  });
}
function snapshotChatDrafts(sc) {
  var st = S[sc];
  st.list.forEach(function (_, i) {
    var e = el(sc + '-chat-input-' + i);
    if (e) st.drafts[i] = e.value;
  });
}
function appendMsg(sc, i, type, text) {
  var msgs = el(sc + '-chat-msgs-' + i);
  if (!msgs) return null;
  var d = document.createElement('div');
  d.className = 'msg msg-' + type;
  d.textContent = text;
  msgs.appendChild(d);
  msgs.scrollTop = msgs.scrollHeight;
  return d;
}
function appendDivider(sc, i) {
  var msgs = el(sc + '-chat-msgs-' + i);
  if (!msgs) return;
  var d = document.createElement('div');
  d.className = 'chat-divider';
  d.textContent = '— ここまでレシピに反映済み —';
  msgs.appendChild(d);
}
function restoreChats(sc) {
  var st = S[sc];
  st.list.forEach(function (_, i) {
    var hist = st.chats[i] || [];
    var msgs = el(sc + '-chat-msgs-' + i);
    if (msgs) {
      msgs.innerHTML = '';
      hist.forEach(function (m, mi) {
        appendMsg(sc, i, m.role === 'user' ? 'user' : 'ai', m.content);
        if ((st.applied[i] || 0) === mi + 1) appendDivider(sc, i);
      });
    }
    var input = el(sc + '-chat-input-' + i);
    if (input && st.drafts[i]) input.value = st.drafts[i];
    if (hist.length && st.open[i] === undefined) st.open[i] = true;
    var body = el(sc + '-chat-body-' + i);
    if (body && st.open[i]) body.classList.add('open');
    var bar = el(sc + '-chat-rewrite-bar-' + i);
    if (bar) bar.style.display = (hist.length > (st.applied[i] || 0)) ? 'block' : 'none';
    var chips = el(sc + '-chat-chips-' + i);
    if (chips) chips.style.display = hist.length ? 'none' : '';   // 質問例は、会話が空のときだけ
  });
}

// ---------------------------------------------------------------------------
// タイマー（終了時刻ベース。バックグラウンドでもズレない）
// ---------------------------------------------------------------------------
function parseStepTime(text) {
  // 「3分の1」「分量」など時間でない表現を除外する
  var cleaned = String(text).replace(/\d+分の\d+/g, '').replace(/分量/g, '');
  var m = cleaned.match(/(\d+)分(\d+)秒/);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  m = cleaned.match(/(\d+)[〜～\-](\d+)\s*分/);
  if (m) { var mx = parseInt(m[2], 10); if (mx > 0 && mx <= 180) return mx * 60; }
  m = cleaned.match(/(\d+)\s*分/);
  if (m) { var mins = parseInt(m[1], 10); if (mins > 0 && mins <= 180) return mins * 60; }
  m = cleaned.match(/(\d+)\s*秒/);
  if (m) { var s = parseInt(m[1], 10); if (s > 0 && s <= 600) return s; }
  return null;
}

function remainingOf(st) {
  if (!st) return 0;
  if (st.paused || !st.endAt) return Math.max(0, st.remaining || 0);
  return Math.max(0, Math.round((st.endAt - Date.now()) / 1000));
}

function toggleTimer(btn) {
  var ctl = btn.parentNode;
  var tid = ctl.getAttribute('data-tid');
  var t = activeTimers[tid];
  unlockAudio();   // 完了音は、押した操作の中で使えるようにしておく（iOSは操作なしでは鳴らない）
  if (t && !t.done) {
    if (t.paused) {
      t.paused = false;
      t.endAt = Date.now() + (t.remaining || 0) * 1000;
    } else {
      t.remaining = remainingOf(t);
      t.paused = true;
      t.endAt = null;
    }
  } else {   // 未開始、または完了後の「もう一度」
    var secs = parseInt(ctl.getAttribute('data-secs'), 10) || 0;
    if (!secs) return;
    activeTimers[tid] = {
      sc: ctl.getAttribute('data-sc'), key: ctl.getAttribute('data-key'),
      si: parseInt(ctl.getAttribute('data-si'), 10) || 0,
      total: secs, endAt: Date.now() + secs * 1000, remaining: secs, paused: false, done: false
    };
  }
  afterTimerChange(tid);
}

function timerReset(btn) {
  var tid = btn.parentNode.getAttribute('data-tid');
  delete activeTimers[tid];
  afterTimerChange(tid);
}

// 状態が変わったときの後始末（表示・フローティング・保存・時計・画面ロック）
function afterTimerChange(tid) {
  paintTimer(tid);
  renderDock();
  saveTimers();
  ensureTicker();
  updateWakeLock();
}

// ---- タイマーの識別・表示 ----
// 保存レシピは _id で識別する（番号だと、別のレシピを開いたとき同じ番号のタイマーが付いてしまう）
function timerKey(sc, i, r) {
  return String(sc === 'k' ? (r && r._id != null ? r._id : i) : i);
}
function timerId(sc, key, si) {
  return 'timer-' + sc + '-' + String(key).replace(/[^A-Za-z0-9_-]/g, '_') + '-' + si;
}
function timerState(tid) {
  var t = activeTimers[tid];
  return !t ? 'idle' : t.done ? 'done' : t.paused ? 'paused' : 'run';
}
// 手順に付ける操作部。idp は要素idの接頭辞（調理モードは 'cm-'。カードと同時に出てもidが重ならないように）
function timerCtlHtml(tid, secs, sc, key, si, idp) {
  return '<span class="timer-ctl" data-tid="' + tid + '" data-secs="' + secs + '" data-sc="' + sc
    + '" data-key="' + esc(key) + '" data-si="' + si + '" data-idp="' + idp + '" data-st="' + timerState(tid) + '">'
    + timerCtlInner(tid, secs, idp) + '</span>';
}
function timerCtlInner(tid, secs, idp) {
  var t = activeTimers[tid], stt = timerState(tid);
  var disp = stt === 'idle' ? '' : stt === 'done' ? '✅ 完了' : fmtCountdown(remainingOf(t));
  var main = stt === 'idle' ? '⏱ ' + fmtTime(secs)
    : stt === 'run' ? '⏸' : stt === 'paused' ? '▶ 再開' : '🔁 もう一度';
  var label = stt === 'run' ? ' aria-label="一時停止"' : '';
  return '<span class="timer-display' + (stt === 'done' ? ' timer-done' : '') + '" id="' + idp + 'disp-' + tid
    + '" data-tdisp="' + tid + '">' + disp + '</span>'
    + '<button type="button" class="timer-btn" id="' + idp + 'btn-' + tid + '" onclick="toggleTimer(this)"' + label + '>' + main + '</button>'
    + (stt === 'idle' ? '' : '<button type="button" class="timer-reset" id="' + idp + 'rst-' + tid
        + '" onclick="timerReset(this)" aria-label="タイマーをリセット">↺ リセット</button>');
}
// 画面にあるその手順の操作部を、いまの状態で作り直す（押した直後のフォーカスは保つ）
function paintTimer(tid) {
  var nodes = document.querySelectorAll('.timer-ctl[data-tid="' + tid + '"]');
  for (var n = 0; n < nodes.length; n++) {
    var c = nodes[n];
    var had = c.contains(document.activeElement) ? document.activeElement.id : '';
    c.setAttribute('data-st', timerState(tid));
    c.innerHTML = timerCtlInner(tid, parseInt(c.getAttribute('data-secs'), 10) || 0, c.getAttribute('data-idp') || '');
    if (had) { var nb = el(had); if (nb) { try { nb.focus(); } catch (e) {} } }
  }
}
// 数字だけの更新（毎tickで作り直すと、押している最中のボタンが差し替わってタップが消える）
function setTimerText(tid, text) {
  var nodes = document.querySelectorAll('[data-tdisp="' + tid + '"], [data-dock-t="' + tid + '"]');
  for (var n = 0; n < nodes.length; n++) if (nodes[n].textContent !== text) nodes[n].textContent = text;
}

// ---- 時計（全タイマー共通。画面があるかどうかに関係なく進める） ----
var timerTick = null;
function anyRunning() {
  return Object.keys(activeTimers).some(function (k) {
    var t = activeTimers[k];
    return t && !t.done && !t.paused;
  });
}
function ensureTicker() {
  if (anyRunning()) { if (!timerTick) timerTick = setInterval(tickTimers, 500); }
  else if (timerTick) { clearInterval(timerTick); timerTick = null; }
}
function tickTimers() {
  Object.keys(activeTimers).forEach(function (tid) {
    var t = activeTimers[tid];
    if (!t || t.done || t.paused) return;
    var rest = remainingOf(t);
    if (rest <= 0) { finishTimer(tid); return; }
    t.remaining = rest;
    setTimerText(tid, fmtCountdown(rest));
  });
}
function finishTimer(tid) {
  var t = activeTimers[tid];
  if (!t || t.done) return;
  t.done = true; t.paused = false; t.remaining = 0; t.endAt = null;
  beep();
  notifyDone(t);
  afterTimerChange(tid);
  showToast('⏱ ' + timerLabel(t, true) + ' のタイマーが終わりました', { duration: 4000 });
}
function timerTitle(t) {
  var r = (t.sc === 'k')
    ? keptDishes.find(function (x) { return String(x._id) === String(t.key); })
    : S.r.list[parseInt(t.key, 10)];
  return r ? (r.title_ja || '') : '';
}
function shortTitle(s) {
  s = String(s || '');
  return s.length > 7 ? s.slice(0, 7) + '…' : s;
}
function timerLabel(t, withTitle) {
  var ti = withTitle ? timerTitle(t) : '';
  return (ti ? ti + ' ' : '') + '手順' + (t.si + 1);
}

// ---- 保存・復元（終了時刻ベースなので、リロードしても続きから） ----
var LS_TIMERS = 'recipe_timers';
function saveTimers() {
  try { localStorage.setItem(LS_TIMERS, JSON.stringify(activeTimers)); } catch (e) {}
}
function loadTimers() {
  var out = {};
  try {
    var o = JSON.parse(localStorage.getItem(LS_TIMERS) || '{}') || {};
    var now = Date.now();
    Object.keys(o).forEach(function (tid) {
      var t = o[tid];
      if (!t || (t.sc !== 'r' && t.sc !== 'k')) return;
      var c = { sc: t.sc, key: String(t.key), si: t.si | 0, total: t.total | 0,
        endAt: t.endAt || null, remaining: t.remaining || 0, paused: !!t.paused, done: !!t.done };
      if (!c.done && !c.paused && (!c.endAt || c.endAt <= now)) {   // 閉じている間に終わった
        c.done = true; c.remaining = 0; c.endAt = null;
      }
      out[tid] = c;
    });
  } catch (e) { out = {}; }
  activeTimers = out;
}
// 持ち主（提案カード/保存レシピ）がいなくなったタイマーを片付ける。only='r'|'k' でどちらかだけ
function pruneTimers(only) {
  var changed = false;
  Object.keys(activeTimers).forEach(function (tid) {
    var t = activeTimers[tid];
    if (only && t.sc !== only) return;
    var ok = (t.sc === 'k') ? isKeptId(t.key) : !!S.r.list[parseInt(t.key, 10)];
    if (!ok) { delete activeTimers[tid]; changed = true; }
  });
  if (changed) { saveTimers(); renderDock(); ensureTicker(); updateWakeLock(); }
  return changed;
}
function replaceTimersOf(sc, map) {
  Object.keys(activeTimers).forEach(function (tid) { if (activeTimers[tid].sc === sc) delete activeTimers[tid]; });
  Object.keys(map).forEach(function (tid) { activeTimers[tid] = map[tid]; });
  saveTimers(); renderDock(); ensureTicker(); updateWakeLock();
}
function dropTimersOf(sc) { replaceTimersOf(sc, {}); }

// ---- 画面下のフローティング表示（動作中・完了したタイマーを常に見せる） ----
function renderDock() {
  var dock = el('timer-dock');
  if (!dock) return;
  var ids = Object.keys(activeTimers);
  document.body.classList.toggle('has-dock', ids.length > 0);
  if (!ids.length) {
    dock.innerHTML = '';
    document.documentElement.style.setProperty('--dock-h', '0px');
    syncHistBarMetrics();
    return;
  }
  ids.sort(function (a, b) {   // 完了を先頭、次に残りが少ない順
    var x = activeTimers[a], y = activeTimers[b];
    if (x.done !== y.done) return x.done ? -1 : 1;
    return remainingOf(x) - remainingOf(y);
  });
  var owners = {};
  ids.forEach(function (id) { owners[activeTimers[id].sc + ':' + activeTimers[id].key] = true; });
  var multi = Object.keys(owners).length > 1;   // 複数レシピ同時なら、レシピ名も添える
  dock.innerHTML = ids.map(function (tid) {
    var t = activeTimers[tid];
    var label = (multi ? shortTitle(timerTitle(t)) + ' ' : '') + '手順' + (t.si + 1);
    var time = t.done ? '完了' : fmtCountdown(remainingOf(t));
    var cls = 'dock-chip' + (t.done ? ' is-done' : t.paused ? ' is-paused' : '');
    return '<button type="button" class="' + cls + '" data-tid="' + tid + '" onclick="dockTap(\'' + tid + '\')" '
      + 'aria-label="' + esc(timerLabel(t, true)) + (t.done ? ' 完了。タップで消す' : ' 残り' + time + '。タップでその手順へ') + '">'
      + (t.done ? '✅ ' : t.paused ? '⏸ ' : '⏱ ') + esc(label)
      + ' <span class="dock-t" data-dock-t="' + tid + '">' + time + '</span></button>';
  }).join('');
  document.documentElement.style.setProperty('--dock-h', dock.offsetHeight + 'px');
  syncHistBarMetrics();      // タイマー表示の高さが変わると、履歴の選択バーの位置も変わる
}
function dockTap(tid) {
  var t = activeTimers[tid];
  if (!t) return;
  if (t.done) { delete activeTimers[tid]; afterTimerChange(tid); return; }   // 完了のチップはタップで消す
  gotoTimerStep(t);
}
function gotoTimerStep(t) {
  var idx = (t.sc === 'k') ? 0 : parseInt(t.key, 10);
  // 調理モードで同じレシピを開いているなら、調理モードのままその手順へ
  if (cookOpen && cookCtx && cookCtx.sc === t.sc
      && timerKey(t.sc, cookCtx.i, S[t.sc].list[cookCtx.i]) === String(t.key)) {
    S[t.sc].cook[cookCtx.i] = t.si + 1;
    persistCook();
    renderCook();
    return;
  }
  if (cookOpen) closeCookMode();
  if (t.sc === 'k') {
    if (!isKeptId(t.key)) { pruneTimers('k'); return; }
    if (String(keptOpenId) !== String(t.key)) openKeptModal(t.key);
  } else {
    if (!S.r.list[idx]) { pruneTimers('r'); return; }
    var guard = 8;
    while (guard-- > 0 && closeTopOverlay()) {}   // 重なっている画面を閉じて、提案カードを見せる
  }
  setTimeout(function () { revealStep(t.sc, idx, t.si); }, 60);
}
function revealStep(sc, i, si) {
  var li = el(sc + '-step-' + i + '-' + si);
  if (!li) return;
  var d = li.closest ? li.closest('details') : null;
  if (d && !d.open) { d.open = true; accState[d.getAttribute('data-acc')] = true; }
  scrollToEl(li, 'center');
  li.classList.remove('step-flash');
  void li.offsetWidth;
  li.classList.add('step-flash');
  setTimeout(function () { li.classList.remove('step-flash'); }, 1900);
}

// ---- 完了音（AudioContext は1つを使い回す。タップの操作の中で resume しておく） ----
var audioCtx = null;
function unlockAudio() {
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) {}
}

function restoreTimers() {
  // 再描画のあと、画面にある操作部をいまの状態に合わせる。タイマー自体は画面とは独立して進んでいる
  pruneTimers();
  tickTimers();   // 画面を離れている間に終わったものを確定させる
  var seen = {};
  var nodes = document.querySelectorAll('.timer-ctl');
  for (var n = 0; n < nodes.length; n++) seen[nodes[n].getAttribute('data-tid')] = true;
  Object.keys(seen).forEach(paintTimer);
  renderDock();
  ensureTicker();
  updateWakeLock();
}

function beep() {
  try {
    unlockAudio();
    var ctx = audioCtx;
    if (!ctx) return;
    [0, 0.25, 0.5].forEach(function (t) {
      var osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = 880; osc.type = 'sine';
      gain.gain.setValueAtTime(0.4, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
      osc.start(ctx.currentTime + t); osc.stop(ctx.currentTime + t + 0.2);
    });
  } catch (e) {}
}

function notifyDone(t) {
  try {
    if (window.Notification && Notification.permission === 'granted') {
      new Notification('⏱ タイマー完了', { body: timerLabel(t, true) + ' のタイマーが終了しました' });
    }
  } catch (e) {}
}

// 調理中に画面が消えないようにする
var wakeLock = null;
function updateWakeLock() {
  if (!navigator.wakeLock) return;
  var running = cookOpen || anyRunning();   // 調理モードを開いている間と、タイマー動作中は画面を消さない
  if (running && !wakeLock) {
    navigator.wakeLock.request('screen').then(function (l) {
      wakeLock = l;
      l.addEventListener('release', function () { wakeLock = null; });
    }).catch(function () {});
  } else if (!running && wakeLock) {
    try { wakeLock.release(); } catch (e) {}
    wakeLock = null;
  }
}

// ---------------------------------------------------------------------------
// 調理モード（全画面。材料チェック → 手順を1つずつ大きく）
// ---------------------------------------------------------------------------
var cookOpen = false;
var cookCtx = null;   // {sc, i}

function openCookMode(sc, i) {
  if (!S[sc].list[i]) return;
  cookCtx = { sc: sc, i: i };
  cookOpen = true;
  document.body.classList.add('cook-open');
  renderCook();
  openPanel('cook-panel');
  updateWakeLock();   // 開いている間は画面を消さない
}

function closeCookMode() {
  cookOpen = false;
  cookCtx = null;
  document.body.classList.remove('cook-open');
  closePanel('cook-panel');
  el('cook-main').innerHTML = '';   // 閉じたあとに、見えない操作部が残らないように
  updateWakeLock();
}

function renderCook() {
  if (!cookCtx) return;
  var sc = cookCtx.sc, i = cookCtx.i, st = S[sc], r = st.list[i];
  if (!r) { closeCookMode(); return; }
  var steps = r.steps_ja || [], n = steps.length;
  var pos = Math.max(0, Math.min(n, st.cook[i] || 0));
  st.cook[i] = pos;
  el('cook-title').textContent = r.title_ja || '';
  var html;
  if (pos === 0) {
    html = '<div class="cook-sec">🥕 材料をそろえる（' + servingsOf(sc) + '人前）</div>'
      + '<ul class="ing-list cook-ing">' + ingRowsHtml(sc, i, r, true) + '</ul>'
      + '<div class="cook-hint">そろったら「次へ」で手順を始めます</div>';
  } else {
    var s = steps[pos - 1], secs = parseStepTime(s), key = timerKey(sc, i, r);
    html = '<div class="cook-stepno">手順 ' + pos + ' / ' + n + '</div>'
      + '<div class="cook-step">' + esc(s) + '</div>'
      + (secs ? '<div class="cook-timer">' + timerCtlHtml(timerId(sc, key, pos - 1), secs, sc, key, pos - 1, 'cm-') + '</div>' : '');
  }
  var main = el('cook-main');
  main.innerHTML = html;
  main.scrollTop = 0;
  el('cook-prev').disabled = (pos === 0);
  el('cook-next').textContent = (pos >= n) ? '🎉 完成' : '次へ ▶';
  updateCookProg();
}

function updateCookProg() {
  if (!cookCtx) return;
  var st = S[cookCtx.sc], i = cookCtx.i, r = st.list[i];
  if (!r) return;
  var n = (r.steps_ja || []).length, pos = st.cook[i] || 0;
  var ings = r.ingredients_ja || [], have = st.have[i] || {};
  var c = ings.filter(function (g) { return have[g]; }).length;
  el('cook-prog').textContent = pos === 0 ? '材料 ' + c + '/' + ings.length : pos + ' / ' + n;
}

function cookMove(d) {
  if (!cookCtx) return;
  var st = S[cookCtx.sc], i = cookCtx.i, n = (st.list[i].steps_ja || []).length;
  var pos = (st.cook[i] || 0) + d;
  if (pos > n) {   // 最後の手順で「完成」
    st.cook[i] = 0;
    persistCook();
    closeCookMode();
    showToast('🎉 おつかれさまでした！');
    return;
  }
  st.cook[i] = Math.max(0, pos);
  persistCook();
  renderCook();
}

function persistCook() {
  if (cookCtx && cookCtx.sc === 'r') saveState();
}

// ---------------------------------------------------------------------------
// 代替食材 / 追加食材
// ---------------------------------------------------------------------------
var modalState = {};

function openSubModal(sc, i, ingKey) {
  var sub = (S[sc].subsMap[i] || {})[ingKey];
  if (!sub) return;
  modalState = { sc: sc, i: i, key: ingKey };
  el('modal-ing-name').textContent = ingKey;
  var current = (S[sc].subs[i] || {})[ingKey];

  var opts = '<button class="modal-opt' + (!current ? ' selected' : '') + '" onclick="selectSub(null)">'
    + '<div class="modal-opt-label">そのまま使う</div><div class="modal-opt-text">変更なし</div></button>';
  if (sub.alternative) {
    opts += '<button class="modal-opt' + (current && current !== '省略' ? ' selected' : '') + '" '
      + 'onclick="selectSub(\'' + jsq(sub.alternative) + '\')">'
      + '<div class="modal-opt-label">🔄 代替する</div>'
      + '<div class="modal-opt-text">' + esc(sub.alternative) + '</div></button>';
  }
  if (sub.can_omit) {
    opts += '<button class="modal-opt' + (current === '省略' ? ' selected' : '') + '" onclick="selectSub(\'省略\')">'
      + '<div class="modal-opt-label">❌ 省略する</div>'
      + '<div class="modal-opt-text">このレシピから除外</div>'
      + (sub.omit_note ? '<div class="modal-opt-note">💡 ' + esc(sub.omit_note) + '</div>' : '')
      + '</button>';
  }
  el('modal-opts').innerHTML = opts;
  openPanel('sub-modal');
}

function selectSub(val) {
  var sc = modalState.sc, i = modalState.i, key = modalState.key;
  var st = S[sc];
  if (!st.subs[i]) st.subs[i] = {};
  if (val === null) delete st.subs[i][key];
  else st.subs[i][key] = val;
  closeSubModal();
  rerender(sc);
}

function closeSubModal() { closePanel('sub-modal'); }
function closeModal(e) { if (e.target === el('sub-modal')) closeSubModal(); }

function toggleAddition(sc, i, name, btnEl) {
  var st = S[sc];
  if (!st.adds[i]) st.adds[i] = [];
  var pos = st.adds[i].indexOf(name);
  if (pos === -1) {
    st.adds[i].push(name);
    if (btnEl) btnEl.classList.add('chip-add--selected');
    showToast('✓ ' + name + ' を選択');
  } else {
    st.adds[i].splice(pos, 1);
    if (btnEl) btnEl.classList.remove('chip-add--selected');
    showToast('✕ ' + name + ' の選択を解除');
  }
  var bar = el(sc + '-rewrite-bar-' + i);
  if (bar) {
    var has = (st.subs[i] && Object.keys(st.subs[i]).length > 0) || st.adds[i].length > 0;
    bar.style.display = has ? 'block' : 'none';
  }
  if (sc === 'r') saveState();
}

// スコープに応じた再描画
function rerender(sc) {
  if (sc === 'k') renderKeptDetail();
  else renderResults({ recipes: S.r.list, generated_at: lastGenAt, candidate_count: lastCandCount, _fresh: false });
}

// ---------------------------------------------------------------------------
// レシピ更新
// ---------------------------------------------------------------------------
function applyUpdated(sc, i, u) {
  var st = S[sc], r = st.list[i];
  // 上書きする前の内容を1世代だけ控える（「↩ 更新前に戻す」用）
  st.prev[i] = {
    ingredients_ja: (r.ingredients_ja || []).slice(), steps_ja: (r.steps_ja || []).slice(), tips: (r.tips || []).slice(),
    subs: JSON.parse(JSON.stringify(st.subs[i] || {})), adds: (st.adds[i] || []).slice(), applied: st.applied[i] || 0
  };
  if (u.ingredients_ja && u.ingredients_ja.length) r.ingredients_ja = u.ingredients_ja;
  if (u.steps_ja && u.steps_ja.length)             r.steps_ja       = u.steps_ja;
  if (u.tips && u.tips.length)                     r.tips           = u.tips;
  if (sc === 'k') persistKeptDish();
  else if (isKeptIdx(i)) syncKeptEntry(r, S.r.kept[i]);
}

// 更新を取り消して、更新前の材料・手順・コツ（と、選んでいた変更・会話の反映位置）に戻す
function undoUpdate(sc, i) {
  var st = S[sc], p = st.prev[i], r = st.list[i];
  if (!p || !r) return;
  r.ingredients_ja = p.ingredients_ja; r.steps_ja = p.steps_ja; r.tips = p.tips;
  st.subs[i] = p.subs; st.adds[i] = p.adds; st.applied[i] = p.applied;
  delete st.prev[i];
  if (sc === 'k') persistKeptDish();
  else if (isKeptIdx(i)) syncKeptEntry(r, S.r.kept[i]);
  rerender(sc);
  showToast('↩ 更新前に戻しました');
}

// 人数: 保存レシピは保存時の人数、提案はいまの入力
function servingsOf(sc) {
  if (sc === 'k') {
    var d = S.k.list[0];
    return (d && d._context && d._context.servings) || 2;
  }
  return lastServings;
}

function applyRewrite(sc, i) {
  var st = S[sc];
  var subs = st.subs[i] || {}, adds = st.adds[i] || [];
  if (!Object.keys(subs).length && !adds.length) return;

  var bar = el(sc + '-rewrite-bar-' + i);
  var btn = bar ? bar.querySelector('button') : null;
  if (btn) { btn.disabled = true; btn.textContent = '更新中…'; }

  postJSON('/api/rewrite', {
    recipe: st.list[i], selected_subs: subs, additions: adds,
    servings: servingsOf(sc), model: lastModel
  }).then(function (data) {
    if (data.error) { showToast('エラー: ' + data.error); return; }
    applyUpdated(sc, i, data.updated || {});
    st.subs[i] = {}; st.adds[i] = [];
    rerender(sc);
    showToast('✨ レシピを更新しました');
  }).catch(function (e) {
    showToast('通信エラー: ' + e.message);
  }).finally(function () {
    if (btn) { btn.disabled = false; btn.textContent = '✨ この変更でレシピを更新'; }
  });
}

function applyRewriteFromChat(sc, i) {
  var st = S[sc];
  var hist = st.chats[i] || [];
  var applied = st.applied[i] || 0;
  var pending = hist.slice(applied);
  if (!pending.length) { showToast('反映できる新しい会話がありません'); return; }

  var bar = el(sc + '-chat-rewrite-bar-' + i);
  var btn = bar ? bar.querySelector('button') : null;
  if (btn) { btn.disabled = true; btn.textContent = '更新中…'; }

  postJSON('/api/rewrite-from-chat', {
    recipe: st.list[i], chat_history: pending,
    servings: servingsOf(sc), model: lastModel
  }).then(function (data) {
    if (data.error) { showToast('エラー: ' + data.error); return; }
    applyUpdated(sc, i, data.updated || {});
    st.applied[i] = hist.length;
    if (sc === 'k') persistKeptDish();
    rerender(sc);
    showToast('✨ レシピを更新しました（このまま相談を続けられます）');
  }).catch(function (e) {
    showToast('通信エラー: ' + e.message);
  }).finally(function () {
    if (btn) { btn.disabled = false; btn.textContent = '💬 この会話を踏まえてレシピを更新'; }
  });
}

// ---------------------------------------------------------------------------
// チャット
// ---------------------------------------------------------------------------
function toggleChat(sc, i) {
  var body = el(sc + '-chat-body-' + i);
  body.classList.toggle('open');
  S[sc].open[i] = body.classList.contains('open');
}

// 会話が空のときに出す質問例（タップでそのまま送信）
var CHAT_EXAMPLES = [
  ['もっと時短に', 'もっと時短にするには？'], ['辛さ控えめに', '辛さを控えめにするには？'],
  ['子ども向けに', '子ども向けにするには？'], ['付け合わせは？', '付け合わせは？']
];
function chatChipsHtml(sc, i) {
  return CHAT_EXAMPLES.map(function (c) {
    return '<button type="button" class="chat-chip" onclick="sendChatText(\'' + sc + '\',' + i + ',\'' + jsq(c[1]) + '\')">'
      + esc(c[0]) + '</button>';
  }).join('');
}
function sendChatText(sc, i, text) {
  var input = el(sc + '-chat-input-' + i);
  if (!input) return;
  input.value = text;
  sendChat(sc, i);
}

function sendChat(sc, i) {
  var st = S[sc];
  var input = el(sc + '-chat-input-' + i);
  var msg = input.value.trim();
  if (!msg) return;
  input.value = '';
  st.drafts[i] = '';
  if (!st.chats[i]) st.chats[i] = [];

  appendMsg(sc, i, 'user', msg);
  var chips = el(sc + '-chat-chips-' + i);
  if (chips) chips.style.display = 'none';
  var thinking = appendMsg(sc, i, 'thinking', '考え中…');
  var sendBtn = el(sc + '-chat-send-' + i);
  if (sendBtn) sendBtn.disabled = true;

  postJSON('/api/chat', {
    recipe: st.list[i], history: st.chats[i].slice(), message: msg, model: lastModel
  }).then(function (data) {
    if (thinking) thinking.remove();
    if (sendBtn) sendBtn.disabled = false;
    if (data.error) { appendMsg(sc, i, 'ai', '⚠ ' + data.error); return; }
    appendMsg(sc, i, 'ai', data.reply);
    st.chats[i].push({ role: 'user', content: msg });
    st.chats[i].push({ role: 'assistant', content: data.reply });
    st.open[i] = true;
    var bar = el(sc + '-chat-rewrite-bar-' + i);
    if (bar) bar.style.display = 'block';
    if (sc === 'k') persistKeptDish(); else saveState();
  }).catch(function (e) {
    if (thinking) thinking.remove();
    if (sendBtn) sendBtn.disabled = false;
    appendMsg(sc, i, 'ai', '⚠ 通信エラー: ' + e.message);
  });
}

// ---------------------------------------------------------------------------
// コピー
// ---------------------------------------------------------------------------
function copyText(text, onOk) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(onOk).catch(function () { fallbackCopy(text); onOk(); });
  } else {
    fallbackCopy(text); onOk();
  }
}
function fallbackCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (e) {}
  document.body.removeChild(ta);
}
function copyRecipe(sc, i) {
  var r = S[sc].list[i];
  if (!r) return;
  copyText(recipeToText(r), function () {
    var btn = el(sc + '-copy-btn-' + i);
    if (!btn) return;
    var orig = btn.textContent;
    btn.textContent = 'コピーしました✓';
    btn.style.color = 'var(--green)';
    btn.style.borderColor = 'var(--green)';
    setTimeout(function () { btn.textContent = orig; btn.style.color = ''; btn.style.borderColor = ''; }, 1500);
  });
}

// ---------------------------------------------------------------------------
// 複数選択 → 買い物リスト / 並行調理
// ---------------------------------------------------------------------------
function toggleCardSelect(i, cb) {
  selectedIdx[i] = cb.checked;
  syncSelectionUi();
}
function clearSelection() {
  selectedIdx = {};
  syncSelectionUi();
}
function selectedRecipes() {
  return S.r.list.filter(function (_, i) { return selectedIdx[i]; });
}
function updateMultiBar() {
  // 選択バーは結果がある間ずっと出す。未選択なら「全N品が対象」（買い物・段取りは全件が対象になる）
  var total = S.r.list.length;
  var n = selectedRecipes().length;
  var canDecide = S.r.list.some(function (_, i) { return selectedIdx[i] && !isKeptIdx(i); });
  var bar = el('multi-bar');
  bar.classList.toggle('show', total > 0);
  el('mb-count').textContent = n + '件';
  el('mb-all').textContent = '全' + total + '品が対象';
  el('mb-all').style.display = n > 0 ? 'none' : '';
  el('mb-clear').style.display = n > 0 ? '' : 'none';
  el('mb-decide').disabled = !canDecide;
  document.body.classList.toggle('has-multibar', total > 0);
  // バーの実高さを下余白・トースト位置に反映する（折り返しや端末の下端余白で高さが変わる）
  if (total > 0) document.documentElement.style.setProperty('--mb-h', bar.offsetHeight + 'px');
}

// 選択状態（selectedIdx）を、詳細カード・サマリーカード・バーへ反映する
function syncSelectionUi() {
  S.r.list.forEach(function (_, i) {
    var on = !!selectedIdx[i];
    var c1 = el('r-check-' + i), c2 = el('sum-check-' + i);
    if (c1) c1.checked = on;
    if (c2) c2.checked = on;
    var card = el('r-recipe-card-' + i), sum = el('sum-card-' + i);
    if (card) card.classList.toggle('selected', on);
    if (sum) sum.classList.toggle('selected', on);
  });
  updateMultiBar();
}
function targetRecipes() {
  var sel = selectedRecipes();
  return sel.length ? sel : S.r.list;
}

// ---------------------------------------------------------------------------
// 買い物リスト / 並行調理タイムラインの保存
//   作った結果とチェック状態を端末に残す。同じ組み合わせ（レシピ＋人数＋手持ち食材）は
//   通信せずに即表示し、「🔄 作り直す」で作り直せる
// ---------------------------------------------------------------------------
var CACHE_MAX = 6;
var CV = {
  shop: { ls: 'recipe_shopping', panel: 'shopping-panel', body: 'shopping-body', url: '/api/shopping-list',
          field: 'list', btn: 'sl-regen', wait: '🛒 買い物リストを作成しています…',
          miss: '買い物リストを作れませんでした', cur: null, gen: 0 },
  tl:   { ls: 'recipe_timeline_cache', panel: 'timeline-panel', body: 'timeline-body', url: '/api/timeline',
          field: 'timeline', btn: 'tl-regen', wait: '⏱ 調理の段取りを組み立てています…',
          miss: 'タイムラインを作れませんでした', cur: null, gen: 0 }
};
var lastShoppingList = null;

function hash32(s) {
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// キー = レシピ（_id、なければタイトル）＋ 内容の指紋 ＋ 追加条件。
// 内容の指紋も混ぜるので、更新したレシピや、同じ名前の別の提案で古い結果が出ることはない
function cacheKey(recipes, fields, extra) {
  return recipes.map(function (r) {
    var sig = fields.map(function (f) { return (r[f] || []).join('\n'); }).join('\u0001');
    return (r._id ? 'i:' + r._id : 't:' + (r.title_ja || '')) + '#' + hash32(sig);
  }).sort().join('|') + '@' + extra;
}

function loadCache(ls) {
  var c = null;
  try { c = JSON.parse(localStorage.getItem(ls)); } catch (e) {}
  if (!c || typeof c !== 'object' || !c.items || typeof c.items !== 'object') c = { last: null, items: {} };
  return c;
}

function saveCache(ls, c) {
  var keys = Object.keys(c.items);
  if (keys.length > CACHE_MAX) {      // 古い順に捨てる（最後に開いたものは残す）
    keys.sort(function (a, b) { return String(c.items[a].used || '') < String(c.items[b].used || '') ? -1 : 1; });
    keys.slice(0, keys.length - CACHE_MAX).forEach(function (k) { if (k !== c.last) delete c.items[k]; });
  }
  try { localStorage.setItem(ls, JSON.stringify(c)); }
  catch (e) {                         // 容量が足りなければ最後の1件だけ残す（保存できなくても動く）
    var one = {};
    if (c.last && c.items[c.last]) one[c.last] = c.items[c.last];
    try { localStorage.setItem(ls, JSON.stringify({ last: c.last, items: one })); } catch (e2) {}
  }
}

function nowISO() { return new Date().toISOString(); }

function fmtWhen(iso) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function titlesLabel(titles) {
  titles = titles || [];
  if (!titles.length) return '';
  var t = String(titles[0]);
  if (t.length > 12) t = t.slice(0, 12) + '…';
  return t + (titles.length > 1 ? ' 他' + (titles.length - 1) + '品' : '');
}

// 作り直したあとも、同じ名前の品目のチェックは引き継ぐ
function carryChecks(old, list) {
  var out = {};
  if (!old || !old.checks) return out;
  ((list && list.categories) || []).forEach(function (cat) {
    (cat.items || []).forEach(function (it) { if (old.checks[it.name]) out[it.name] = true; });
  });
  return out;
}

// 表示・作り直しに必要な最小限の情報。サーバーが使うのは、買い物リストならレシピ名と材料、
// タイムラインならレシピ名・調理時間・手順だけ
function cvCtx(k, recipes, servings, have) {
  var titles = recipes.map(function (r) { return r.title_ja; });
  if (k === 'shop') {
    have = (have || []).slice();
    return {
      key: cacheKey(recipes, ['ingredients_ja'], servings + '#' + hash32(have.slice().sort().join(','))),
      recipes: recipes.map(function (r) { return { title_ja: r.title_ja, ingredients_ja: (r.ingredients_ja || []).slice() }; }),
      servings: servings, have: have, titles: titles
    };
  }
  return {
    key: cacheKey(recipes, ['steps_ja'], ''),
    recipes: recipes.map(function (r) { return { title_ja: r.title_ja, cook_time_min: r.cook_time_min, steps_ja: (r.steps_ja || []).slice() }; }),
    titles: titles
  };
}

function cvPayload(k, ctx) {
  return k === 'shop'
    ? { recipes: ctx.recipes, servings: ctx.servings, have: ctx.have, model: lastModel }
    : { recipes: ctx.recipes, model: lastModel };
}

// 保存してあれば通信せずに出し、なければ作る
function cvShow(k, ctx) {
  var v = CV[k], c = loadCache(v.ls), e = c.items[ctx.key];
  if (!e || !e.d) { cvFetch(k, ctx, false); return; }
  v.gen++;                       // 作成中だった別のリストの結果が、あとから上書きしないように
  v.cur = ctx;
  c.last = ctx.key; e.used = nowISO();
  saveCache(v.ls, c);
  cvPaint(k);
  openPanel(v.panel);
}

// keep=true は「作り直す」: 今の表示を残したまま作り、失敗しても元のまま
function cvFetch(k, ctx, keep) {
  var v = CV[k], gen = ++v.gen;
  var btn = el(v.btn);
  if (keep && btn) { btn.disabled = true; btn.textContent = '⏳ 作成中…'; }
  else el(v.body).innerHTML = '<div class="panel-empty">' + v.wait + '</div>';
  openPanel(v.panel);
  function fail(msg) {
    if (gen !== v.gen) return;
    if (keep) { cvPaint(k); showToast('⚠ ' + msg); }
    else el(v.body).innerHTML = '<div class="panel-empty">⚠ ' + esc(msg) + '</div>';
  }
  postJSON(v.url, cvPayload(k, ctx)).then(function (data) {
    if (gen !== v.gen) return;
    if (data.error) { fail(data.error); return; }
    var d = data[v.field];
    if (!d || (k === 'tl' && !d.steps)) { fail(v.miss); return; }
    var c = loadCache(v.ls), old = c.items[ctx.key], now = nowISO();
    c.items[ctx.key] = { at: now, used: now, d: d, titles: ctx.titles, servings: ctx.servings,
      recipes: ctx.recipes, have: ctx.have, checks: carryChecks(old, d) };
    c.last = ctx.key;
    saveCache(v.ls, c);
    v.cur = ctx;
    cvPaint(k);
  }).catch(function (e) { fail('通信エラー: ' + e.message); });
}

function cvPaint(k, focusCk) {
  var v = CV[k], c = loadCache(v.ls), e = v.cur && c.items[v.cur.key];
  if (!e || !e.d) return;
  var ov = el(v.panel), st = ov.scrollTop;
  var meta = '<div class="cache-meta"><span class="cache-meta-txt"><span class="nw">🕘 ' + esc(fmtWhen(e.at)) + ' に作成</span> ・ '
    + '<span class="nw">' + esc(titlesLabel(e.titles)) + '</span>'
    + (k === 'shop' ? ' ・ <span class="nw">' + esc(e.servings) + '人分</span>' : '') + '</span>'
    + '<button type="button" class="btn-regen" id="' + v.btn + '" onclick="cvRegen(\'' + k + '\')">🔄 作り直す</button></div>';
  if (k === 'shop') { lastShoppingList = e.d; renderShoppingList(e.d, e.checks || {}, meta); }
  else renderTimeline(e.d, meta);
  ov.scrollTop = st;
  if (focusCk) {                 // 描き直しで外れたフォーカスを、同じ品目に戻す（スクロールはしない）
    var again = document.querySelector('#' + v.body + ' input[data-ck="' + focusCk + '"]');
    if (again) { try { again.focus({ preventScroll: true }); } catch (x) {} }
  }
}

function cvRegen(k) {
  if (CV[k].cur) cvFetch(k, CV[k].cur, true);
}

// ヘッダーの 🛒: 最後に作った（開いた）買い物リストを、いつでも開き直せる
function openLastShopping() {
  var c = loadCache(CV.shop.ls), e = c.last && c.items[c.last];
  if (!e || !e.d) { showToast('まだ買い物リストがありません。提案の「🛒 買い物リスト」から作れます'); return; }
  cvShow('shop', { key: c.last, recipes: e.recipes || [], servings: e.servings, have: e.have || [], titles: e.titles || [] });
}

// チェックの切り替え。結果に保存し、チェック済みを各カテゴリの下へ寄せて描き直す
function toggleShopItem(cb) {
  var v = CV.shop, ck = String(cb.getAttribute('data-ck') || ''), p = ck.split(':');
  var cat = lastShoppingList && (lastShoppingList.categories || [])[+p[0]];
  var it = cat && (cat.items || [])[+p[1]];
  if (!it || !v.cur) return;
  var c = loadCache(v.ls), e = c.items[v.cur.key];
  if (!e) return;
  e.checks = e.checks || {};
  if (cb.checked) e.checks[it.name] = true; else delete e.checks[it.name];
  saveCache(v.ls, c);
  cvPaint('shop', ck);
}

function openShoppingList() {
  var recipes = targetRecipes();
  if (!recipes.length) { showToast('レシピがありません'); return; }
  openShoppingListFor(recipes, lastServings, lastIngredients);
}

function openShoppingListFor(recipes, servings, have) {
  cvShow('shop', cvCtx('shop', recipes, servings, have));
}

function renderShoppingList(list, checks, metaHtml) {
  checks = checks || {};
  var html = (list.categories || []).map(function (cat, ci) {
    var rows = (cat.items || []).map(function (it, ii) { return { it: it, ii: ii, on: !!checks[it.name] }; });
    // チェック済みは各カテゴリの下へ（それぞれ元の並びは保つ）
    rows = rows.filter(function (x) { return !x.on; }).concat(rows.filter(function (x) { return x.on; }));
    return '<div class="sl-cat"><h4>' + esc(cat.name) + '</h4>'
      + rows.map(function (x) {
          var it = x.it;
          return '<label class="sl-item' + (x.on ? ' checked' : '') + '">'
            + '<input type="checkbox" data-ck="' + ci + ':' + x.ii + '"' + (x.on ? ' checked' : '')
            + ' onchange="toggleShopItem(this)">'
            + '<span class="nm">' + esc(it.name)
            + ((it.used_in && it.used_in.length) ? '<span class="sl-used">' + esc(it.used_in.join(' / ')) + '</span>' : '')
            + '</span>'
            + '<span class="amt">' + esc(it.amount || '') + '</span></label>';
        }).join('')
      + '</div>';
  }).join('');

  if (list.have_at_home && list.have_at_home.length) {
    html += '<div class="sl-cat sl-have"><h4>すでに手元にある</h4>'
      + list.have_at_home.map(function (it) {
          return '<div class="sl-item"><span class="nm">' + esc(it.name) + '</span>'
            + '<span class="amt">' + esc(it.amount || '') + '</span></div>';
        }).join('')
      + '</div>';
  }
  if (list.notes && list.notes.length) {
    html += '<div class="tl-notes">' + list.notes.map(function (n) { return '💡 ' + esc(n); }).join('<br>') + '</div>';
  }
  el('shopping-body').innerHTML = (metaHtml || '') + (html || '<div class="panel-empty">材料がありません</div>');
}

function copyShoppingList() {
  if (!lastShoppingList) { showToast('リストがありません'); return; }
  var lines = ['🛒 買い物リスト', ''];
  (lastShoppingList.categories || []).forEach(function (c) {
    lines.push('■ ' + c.name);
    (c.items || []).forEach(function (it) { lines.push('□ ' + it.name + ' ' + (it.amount || '')); });
    lines.push('');
  });
  copyText(lines.join('\n'), function () { showToast('📋 コピーしました'); });
}

function openTimeline() {
  var recipes = targetRecipes();
  if (!recipes.length) { showToast('レシピがありません'); return; }
  openTimelineFor(recipes);
}

function openTimelineFor(recipes) {
  cvShow('tl', cvCtx('tl', recipes));
}

function renderTimeline(tl, metaHtml) {
  if (!tl || !tl.steps) {
    el('timeline-body').innerHTML = '<div class="panel-empty">タイムラインを作れませんでした</div>';
    return;
  }
  var html = (metaHtml || '') + '<div class="hint" style="margin-bottom:12px">合計 約' + esc(tl.total_min || '?') + '分</div>'
    + tl.steps.map(function (s) {
        return '<div class="tl-step' + (s.is_wait ? ' wait' : '') + '">'
          + '<div class="tl-time">' + esc(s.at_min) + '分</div>'
          + '<div class="tl-body">'
          + '<div class="tl-recipe">' + esc(s.recipe || '') + (s.duration_min ? ' · ' + esc(s.duration_min) + '分' : '') + '</div>'
          + '<div class="tl-text">' + esc(s.text) + '</div>'
          + '</div></div>';
      }).join('');
  if (tl.notes && tl.notes.length) {
    html += '<div class="tl-notes">' + tl.notes.map(function (n) { return '💡 ' + esc(n); }).join('<br>') + '</div>';
  }
  el('timeline-body').innerHTML = html;
}

// ---------------------------------------------------------------------------
// サマリーと詳細カードの連動
// ---------------------------------------------------------------------------
function scrollToRecipe(i) {
  var target = el('r-recipe-card-' + i);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  highlightSummary(i);
}
function highlightSummary(i) {
  document.querySelectorAll('.sum-card').forEach(function (e) { e.classList.remove('current'); });
  document.querySelectorAll('#results .recipe-card').forEach(function (e) { e.classList.remove('current'); });
  var s = el('sum-card-' + i), rc = el('r-recipe-card-' + i);
  if (s) s.classList.add('current');
  if (rc) rc.classList.add('current');
}
function setupCardObserver() {
  if (cardObserver) { cardObserver.disconnect(); cardObserver = null; }
  var cards = document.querySelectorAll('#results .recipe-card');
  if (!cards.length || !('IntersectionObserver' in window)) return;
  cardObserver = new IntersectionObserver(function (entries) {
    var best = null;
    entries.forEach(function (e) {
      if (e.isIntersecting && (!best || e.intersectionRatio > best.intersectionRatio)) best = e;
    });
    if (best) highlightSummary(parseInt(best.target.getAttribute('data-idx'), 10));
  }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
  cards.forEach(function (c) { cardObserver.observe(c); });
  highlightSummary(0);
}

// ---------------------------------------------------------------------------
// 状態の保存 / 復元
// ---------------------------------------------------------------------------
function softReset() {
  loadGen++;                 // 取得中の提案があれば打ち切る（片付けたあとに結果が出ないように）
  setLoading(false);
  shownTitles = [];
  S.r = newScope();
  selectedIdx = {};
  accState = {};
  formCollapsed = false;
  dropTimersOf('r');         // 提案カードのタイマーだけ片付ける（保存レシピのタイマーは残す）
  updateWakeLock();
  if (cardObserver) { cardObserver.disconnect(); cardObserver = null; }
  el('results').innerHTML = '';
  updateMultiBar();
  syncFormUi();
  hideError();
  saveState();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetAll() {
  var snap = captureSession();     // 誤タップに備えて、リセット前の状態を控える
  tags = []; lastIngredients = []; lastMood = ''; lastServings = 2;
  lastMaxTime = ''; lastDrink = '';
  el('mood').value = '';
  el('servings').value = '2';
  el('max-time').value = '';
  el('drink').value = '';
  el('ingredient-input').value = '';
  renderTags();
  try { localStorage.removeItem(LS_STATE); } catch (e) {}
  softReset();
  showToast('🗑 リセットしました', {
    action: '元に戻す', duration: 6000, onAction: function () { restoreSession(snap); }
  });
}

// リセット前の状態を丸ごと控える（タイマーは終了時刻ごと）
function captureSession() {
  var snap = {
    state: JSON.parse(JSON.stringify(buildState())),
    form: {
      mood: el('mood').value, servings: el('servings').value, max_time: el('max-time').value,
      drink: el('drink').value, input: el('ingredient-input').value
    },
    selected: JSON.parse(JSON.stringify(selectedIdx)),
    acc: JSON.parse(JSON.stringify(accState)),
    collapsed: formCollapsed,
    timers: {}
  };
  Object.keys(activeTimers).forEach(function (id) {
    var st = activeTimers[id];
    if (!st || st.sc !== 'r') return;   // 戻すのは提案カードのタイマーだけ
    var c = JSON.parse(JSON.stringify(st));
    c.remaining = remainingOf(st);
    snap.timers[id] = c;
  });
  return snap;
}

function restoreSession(snap) {
  restoreState(snap.state, snap);
  var f = snap.form;
  el('mood').value = f.mood;
  el('servings').value = f.servings;
  el('max-time').value = f.max_time;
  el('drink').value = f.drink;
  el('ingredient-input').value = f.input;
  updateWakeLock();
  saveState();
  showToast('元に戻しました');
}

function saveState() {
  try { localStorage.setItem(LS_STATE, JSON.stringify(buildState())); } catch (e) {}
}

function buildState() {
  return {
    recipes: S.r.list, generated_at: lastGenAt, candidate_count: lastCandCount,
    tags: tags, mood: lastMood, servings: lastServings, max_time: lastMaxTime,
    drink: lastDrink, model: lastModel, shownTitles: shownTitles,
    chats: S.r.chats, applied: S.r.applied, subs: S.r.subs, adds: S.r.adds, kept: S.r.kept,
    prev: S.r.prev, have: S.r.have, cook: S.r.cook
  };
}

function restoreState(st, extra) {
  try {
    if (!st) {
      var raw = localStorage.getItem(LS_STATE);
      if (!raw) return;
      st = JSON.parse(raw);
    }

    // 入力条件は提案結果の有無に関わらず復元する
    lastIngredients = st.tags || [];
    tags = lastIngredients.slice();
    lastMood = st.mood || '';
    lastServings = st.servings || 2;
    lastMaxTime = st.max_time || '';
    lastDrink = st.drink || '';
    lastModel = st.model || '';
    shownTitles = st.shownTitles || [];

    el('mood').value = lastMood;
    el('servings').value = lastServings;
    el('max-time').value = lastMaxTime;
    el('drink').value = lastDrink;
    renderTags();

    if (st.recipes && st.recipes.length) {
      S.r = newScope();
      S.r.list    = st.recipes;
      S.r.chats   = st.chats || {};
      S.r.applied = st.applied || {};
      S.r.subs    = st.subs || {};
      S.r.adds    = st.adds || {};
      S.r.kept    = st.kept || {};
      S.r.prev    = st.prev || {};
      S.r.have    = st.have || {};
      S.r.cook    = st.cook || {};
      lastGenAt = st.generated_at || '';
      lastCandCount = st.candidate_count || st.recipes.length;
      // 結果があるときは条件欄を畳んで復元する（「元に戻す」では畳み状態もタイマーも戻す）
      formCollapsed = extra ? !!extra.collapsed : true;
      if (extra) {
        replaceTimersOf('r', extra.timers || {});
        selectedIdx = extra.selected || {};
        accState = extra.acc || {};
      }
      renderResults({
        recipes: st.recipes, generated_at: lastGenAt,
        candidate_count: lastCandCount, _fresh: false
      });
    }
  } catch (e) {
    console.error('[RecipeApp] restore failed:', e);
  }
}

// ---------------------------------------------------------------------------
// 起動
// ---------------------------------------------------------------------------
function loadVersion() {
  return fetch('/api/version').then(function (r) { return r.json(); }).then(function (d) {
    photosEnabled = d.photos_enabled !== false;
    el('deploy-info').textContent = 'deployed: ' + d.deployed_at
      + (d.theory_loaded === false ? '  ⚠ 料理セオリー未読込' : '');
    var sel = el('model');
    if (d.models && d.models.length) {
      sel.innerHTML = d.models.map(function (m) {
        return '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>';
      }).join('');
      if (lastModel) sel.value = lastModel;
      if (!sel.value) sel.selectedIndex = 0;
      lastModel = sel.value;
    }
  }).catch(function () {});
}

function registerSW() {
  // 非セキュアコンテキストやプライベートモードでは navigator.serviceWorker が
  // 存在しても中身が無いことがあるため、実体を確認してから登録する
  try {
    if (!navigator.serviceWorker || !navigator.serviceWorker.register) return;
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  } catch (e) {}
}

function init() {
  setupTagInput();
  updateHistCount();
  loadTimers();
  restoreState();
  restoreTimers();   // 提案が無くても保存レシピのタイマーは復元し、持ち主のいないタイマーはここで片付ける
  syncFormUi();
  loadVersion();
  registerSW();
  // 再読み込み直後に戻る用の履歴エントリだけ残っていたら畳む（オーバーレイは閉じた状態で始まる）
  histDepth = (history.state && history.state.ovDepth) || 0;
  if (histDepth) scheduleHistorySync();
  el('model').addEventListener('change', function () { lastModel = this.value; saveState(); });
  window.addEventListener('resize', function () {
    if (el('multi-bar').classList.contains('show')) updateMultiBar();
    syncHistBarMetrics();
  });
  el('history-panel').addEventListener('scroll', syncHistBarMetrics, { passive: true });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) restoreTimers();
  });
  // 完了音は、画面を触った操作の中で用意しておかないと鳴らないことがある（iOS）
  ['touchend', 'click'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (Object.keys(activeTimers).length && (!audioCtx || audioCtx.state !== 'running')) unlockAudio();
    }, true);
  });
  // タイマーを初めて押したときに通知許可を求める（起動直後には出さない）
  if (window.Notification && Notification.permission === 'default') {
    document.addEventListener('click', function once(e) {
      if (e.target && e.target.classList && e.target.classList.contains('timer-btn')) {
        try { Notification.requestPermission(); } catch (err) {}
        document.removeEventListener('click', once);
      }
    });
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
