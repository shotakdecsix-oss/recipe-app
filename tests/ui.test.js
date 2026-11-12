/* フロント側のUIテスト。tests/mockserver.py を起動してから実行する。
 *   python3 tests/mockserver.py    # 別ターミナル
 *   node tests/ui.test.js
 */
const { chromium } = require('playwright');
const R = [];
const ck = (n, c, x) => R.push((c ? 'PASS  ' : 'FAIL  ') + n + (c ? '' : '  << ' + JSON.stringify(x)));
const URL_BASE = 'http://localhost:8900/';

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);   // 失敗時に長く待たない
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 160)); });
  // Service Worker はテスト間でキャッシュが残るため無効化する
  await page.addInitScript(() => { Object.defineProperty(navigator, 'serviceWorker', { get: () => undefined }); });

  await page.goto(URL_BASE); await page.waitForTimeout(400);
  ck('初期ロードでJSエラーなし', errors.length === 0, errors);
  ck('モデル選択がサーバーから入る', await page.locator('#model option').count() === 2);
  ck('deploy時刻が表示される', (await page.locator('#deploy-info').innerText()).includes('deployed'));

  // ---- 食材入力（読点区切り・貼り付け・IME・追加ボタン）----
  const tagCount = () => page.locator('#tag-wrap .tag').count();
  await page.fill('#ingredient-input', '鶏肉、にんじん、');
  ck('読点で区切るとタグになる',
    await tagCount() === 2 && (await page.inputValue('#ingredient-input')) === '', await tagCount());
  await page.fill('#ingredient-input', '玉ねぎ、ピ');
  ck('区切りより後ろは入力途中として残る',
    await tagCount() === 3 && (await page.inputValue('#ingredient-input')) === 'ピ');
  await page.evaluate(() => {
    const i = document.getElementById('ingredient-input');
    i.value = 'ピーマン，なす,しいたけ';
    i.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  });
  ck('貼り付けた複数食材が最後の1件まで全部タグになる',
    await tagCount() === 6 && (await page.inputValue('#ingredient-input')) === '', await tagCount());
  await page.evaluate(() => {
    const i = document.getElementById('ingredient-input');
    i.value = 'とりむね';
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    const k = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });   // Safari: keyCode 229
    Object.defineProperty(k, 'keyCode', { get: () => 229 });
    i.dispatchEvent(k);
  });
  ck('変換確定のEnterではタグを追加しない',
    await tagCount() === 6 && (await page.inputValue('#ingredient-input')) === 'とりむね');
  await page.press('#ingredient-input', 'Enter');
  ck('通常のEnterでタグが追加される', await tagCount() === 7);
  const during = await page.evaluate(() => {
    const i = document.getElementById('ingredient-input');
    i.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    i.value = 'ぶた肉、';
    i.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true, bubbles: true }));
    return i.value;
  });
  ck('変換中は読点があっても分割しない', during === 'ぶた肉、' && await tagCount() === 7, during);
  await page.evaluate(() => {
    document.getElementById('ingredient-input')
      .dispatchEvent(new CompositionEvent('compositionend', { data: 'ぶた肉、', bubbles: true }));
  });
  await page.waitForTimeout(60);
  ck('変換確定後に分割される',
    await tagCount() === 8 && (await page.inputValue('#ingredient-input')) === '', await tagCount());
  await page.fill('#ingredient-input', 'ごぼう');
  await page.click('.btn-tag-add');
  ck('「＋ 追加」ボタンでタグが増える', await tagCount() === 9, await tagCount());
  ck('追加後も入力欄にフォーカスが残る',
    await page.evaluate(() => !!document.activeElement && document.activeElement.id === 'ingredient-input'));
  const delHit = await page.evaluate(() => {
    const d = document.querySelector('#tag-wrap .tag-del');
    const r = d.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    return [[cx, cy - 21], [cx, cy + 21], [cx - 17, cy], [cx + 21, cy]]
      .map(([x, y]) => document.elementFromPoint(x, y) === d);
  });
  ck('タグの✕は44px角の範囲で押せる', delHit.every(Boolean), delHit);
  ck('タグの✕に読み上げラベルがある',
    (await page.locator('#tag-wrap .tag-del').first().getAttribute('aria-label')).includes('削除'));
  await page.evaluate(() => { tags = []; renderTags(); });
  ck('ノッチ対応(safe-area)の指定がある',
    await page.evaluate(() => fetch('/style.css').then(r => r.text()).then(t => t.includes('safe-area-inset-top'))));

  // ---- 提案フロー ----
  await page.fill('#ingredient-input', '鶏もも肉'); await page.press('#ingredient-input', 'Enter');
  await page.fill('#ingredient-input', 'にんじん'); await page.press('#ingredient-input', 'Enter');
  await page.click('#btn-suggest');
  await page.waitForSelector('#results .recipe-card', { timeout: 10000 });
  ck('レシピカードが2枚出る', await page.locator('#results .recipe-card').count() === 2);
  const sum0 = await page.locator('#sum-card-0').innerText();
  ck('サマリーに主要食材が出る', sum0.includes('🥕') && sum0.includes('鶏もも肉'), sum0);
  ck('サマリーに買い足しが出る', sum0.includes('買い足し') && sum0.includes('長ねぎ'), sum0);
  ck('調味料は買い足しに出ない', !sum0.split('買い足し')[1].includes('醤油'), sum0);

  // ---- 料理のイメージ写真 ----
  await page.waitForTimeout(500);
  ck('提案カードに写真が出る', await page.locator('#r-recipe-card-0 img.recipe-photo').count() === 1);
  ck('サマリーにも写真が出る', await page.locator('#sum-photo-0 img.sum-photo').count() === 1);
  ck('「イメージ」と明示される',
    (await page.locator('#r-photo-0 .photo-note').innerText()).includes('イメージ'));
  ck('撮影者クレジットが出る',
    (await page.locator('#r-photo-0 .photo-credit').innerText()).includes('Pexels'));
  ck('写真がレシピに保持される',
    await page.evaluate(() => !!(window.S.r.list[0]._photo && window.S.r.list[0]._photo.url)));

  // ---- タイマーの誤検出 ----
  ck('「中火で5分焼く」にタイマーが付く', await page.locator('#btn-timer-r-0-1').count() === 1);
  ck('「3分の1」でタイマーを作らない', await page.locator('#btn-timer-r-0-2').count() === 0);
  ck('停止中のタイマー表示は幅を取らない',
    await page.locator('#disp-timer-r-0-1').evaluate(e => getComputedStyle(e).display) === 'none');
  const bbTimer = await page.locator('#btn-timer-r-0-1').boundingBox();
  ck('タイマーボタンが44px角以上', bbTimer.height >= 44 && bbTimer.width >= 44, bbTimer);
  const bbToggle = await page.locator('#r-recipe-card-0 .chat-toggle').boundingBox();
  ck('チャット開閉ボタンが44px以上', bbToggle.height >= 44, bbToggle);
  const bbChk = await page.locator('#r-recipe-card-0 .chk-pick').boundingBox();
  ck('提案カードの選択チェックが44px角以上', bbChk.width >= 44 && bbChk.height >= 44, bbChk);
  await page.locator('#r-recipe-card-0 .chk-pick').click({ position: { x: 4, y: 4 } });
  ck('チェックの余白をタップしても選択される', await page.locator('#r-check-0').isChecked());
  await page.locator('#r-recipe-card-0 .chk-pick').click({ position: { x: 4, y: 4 } });
  ck('もう一度タップすると解除される', !(await page.locator('#r-check-0').isChecked()));
  ck('コピーボタンが見出しと重ならない', await page.evaluate(() => {
    const btn = document.getElementById('r-copy-btn-0');
    const b = btn.getBoundingClientRect();
    const t = document.querySelector('#r-recipe-card-0 .recipe-title').getBoundingClientRect();
    return b.top >= t.bottom - 1 && getComputedStyle(btn).position !== 'absolute';
  }));
  ck('入力欄・セレクトが16px以上（iOSでズームしない）', await page.evaluate(() =>
    [...document.querySelectorAll('input[type=text],input[type=search],select,.chat-input')]
      .every(e => parseFloat(getComputedStyle(e).fontSize) >= 16)));

  // ---- チャットと再描画 ----
  await page.click('#r-recipe-card-0 .chat-toggle');
  await page.fill('#r-chat-input-0', '変換中');
  await page.evaluate(() => {
    document.getElementById('r-chat-input-0').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(200);
  ck('変換確定のEnterでチャットが送信されない',
    await page.evaluate(() => !(S.r.chats[0] && S.r.chats[0].length))
      && (await page.locator('#r-chat-msgs-0').innerText()) === '');
  await page.fill('#r-chat-input-0', '代替食材は？');
  await page.click('#r-chat-send-0'); await page.waitForTimeout(600);
  ck('チャット応答が表示される', (await page.locator('#r-chat-msgs-0').innerText()).includes('回答ベータ'));

  await page.click('#r-recipe-card-0 .chip-sub'); await page.waitForTimeout(200);
  ck('代替モーダルが開く', await page.locator('#sub-modal.open').count() === 1);
  ck('モーダルを開くとフォーカスが中に入る',
    await page.evaluate(() => document.getElementById('sub-modal').contains(document.activeElement)));
  await page.locator('#modal-opts .modal-opt').nth(1).click(); await page.waitForTimeout(300);
  ck('再描画後もチャットが残る', (await page.locator('#r-chat-msgs-0').innerText()).includes('回答ベータ'));
  ck('代替の選択がチップに反映される', await page.locator('#r-recipe-card-0 .chip-sub--selected').count() === 1);
  ck('更新ボタンが出る', await page.locator('#r-rewrite-bar-0').evaluate(e => e.style.display) === 'block');

  // ---- タイマーが再描画をまたぐ ----
  await page.click('#btn-timer-r-0-1'); await page.waitForTimeout(1100);
  const t1 = await page.locator('#disp-timer-r-0-1').innerText();
  await page.click('#r-recipe-card-0 .chip-sub--selected'); await page.waitForTimeout(200);
  await page.locator('#modal-opts .modal-opt').nth(0).click(); await page.waitForTimeout(1100);
  const t2 = await page.locator('#disp-timer-r-0-1').innerText();
  ck('再描画後もタイマーが動き続ける', /^\d\d:\d\d$/.test(t2) && t2 < t1, { t1, t2 });

  // ---- 会話からレシピ更新 ----
  await page.click('#r-chat-rewrite-bar-0 button'); await page.waitForTimeout(700);
  const msgs = await page.locator('#r-chat-msgs-0').innerText();
  ck('更新後も会話が残る', msgs.includes('回答ベータ'), msgs);
  ck('反映済みの区切りが出る', msgs.includes('ここまでレシピに反映済み'));
  ck('更新ボタンが消える', await page.locator('#r-chat-rewrite-bar-0').evaluate(e => e.style.display) === 'none');
  ck('手順が更新される', (await page.locator('#r-recipe-card-0 .steps-list').innerText()).includes('更新手順1'));

  // ---- 提案の複数選択 ----
  await page.locator('#r-check-0').check();
  await page.locator('#r-check-1').check();
  ck('選択バーが出る', await page.locator('#multi-bar.show').count() === 1);
  ck('選択件数が正しい', (await page.locator('#mb-count').innerText()).includes('2件'));

  await page.click('#multi-bar >> text=🛒 買い物'); await page.waitForTimeout(600);
  const sl = await page.locator('#shopping-body').innerText();
  ck('買い物リストが出る', sl.includes('長ねぎ') && sl.includes('1本'), sl);
  ck('手持ち食材が分けられる', sl.includes('すでに手元にある') && sl.includes('醤油'));
  ck('買い物リストの行が44px以上',
    await page.locator('#shopping-body label.sl-item').first().evaluate(e => e.getBoundingClientRect().height >= 44));
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  ck('Escでパネルが閉じる', await page.locator('#shopping-panel.open').count() === 0);

  await page.click('#multi-bar >> text=⏱ 段取り'); await page.waitForTimeout(600);
  ck('タイムラインが出る', (await page.locator('#timeline-body').innerText()).includes('コンロ2口'));
  await page.keyboard.press('Escape');

  // ---- まとめて決定 ----
  await page.click('#multi-bar >> text=✅ 決定'); await page.waitForTimeout(400);
  const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe_history')));
  ck('2件まとめて保存される', hist.length === 2, hist && hist.length);
  ck('提案条件も保存される', hist[0]._context.ingredients.length === 2, hist[0]._context);
  ck('決定後も食材タグが残る', await page.locator('#tag-wrap .tag').count() === 2);
  ck('決定しても提案は消えず、決定済み表示になる',
    await page.locator('#results .recipe-card').count() === 2 && await page.locator('#results .recipe-card.is-decided').count() === 2);
  ck('決定後は「次の献立を探す」が出る', await page.locator('#next-menu').count() === 1);
  await page.click('#next-menu'); await page.waitForTimeout(400);
  ck('「次の献立を探す」で結果が片付く', await page.locator('#results .recipe-card').count() === 0);
  ck('履歴バッジが更新される', (await page.locator('#hist-count').innerText()).includes('2'));

  // ---- 履歴パネル ----
  await page.click('#btn-history'); await page.waitForTimeout(300);
  ck('履歴カードが2枚', await page.locator('.hist-card').count() === 2);
  ck('履歴カードに写真が出る', await page.locator('.hist-card img.hist-photo').count() === 2);
  const hb = await page.evaluate(() => {
    const m = s => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
    return { close: m('#history-panel .panel-close'), del: m('.hist-del'), chk: m('.hist-card .chk-hit') };
  });
  ck('履歴の閉じる/削除/選択が44px角以上', Object.values(hb).every(([w, h]) => w >= 44 && h >= 44), hb);
  await page.locator('.hist-card .chk-hit').first().click({ position: { x: 4, y: 4 } });
  await page.waitForTimeout(200);
  ck('履歴のチェック余白をタップしてもカードは開かず、選択だけ切り替わる',
    await page.locator('#kept-modal.open').count() === 0 && await page.locator('.hist-card.selected').count() === 1);
  await page.locator('.hist-card .chk-hit').first().click({ position: { x: 4, y: 4 } });
  await page.waitForTimeout(200);
  ck('履歴の選択を戻すとハイライトも消える', await page.locator('.hist-card.selected').count() === 0);
  ck('履歴のタイトルが削除ボタンの下に潜らない', await page.evaluate(() => {
    const c = document.querySelector('.hist-card'), t = c.querySelector('.hist-card-title');
    return parseFloat(getComputedStyle(t).paddingRight) >= 44;
  }));
  ck('パネルを開くとフォーカスが中に入る',
    await page.evaluate(() => document.getElementById('history-panel').contains(document.activeElement)));
  await page.fill('#hist-search', 'サラダ'); await page.waitForTimeout(200);
  ck('検索で絞り込める', await page.locator('.hist-card').count() === 1);
  await page.fill('#hist-search', '');
  await page.selectOption('#hist-sort', 'time'); await page.waitForTimeout(200);
  ck('時間順に並び替わる', (await page.locator('.hist-card').first().innerText()).includes('サラダ'));
  ck('食材チップが出る', await page.locator('.hist-chip').count() >= 1);
  await page.locator('.hist-chip').first().click(); await page.waitForTimeout(200);
  ck('食材で絞り込める', await page.locator('.hist-card').count() === 2);
  await page.locator('.hist-chip').first().click(); await page.waitForTimeout(200);

  // ---- 履歴からの複数選択 → 買い物リスト / 並行調理 ----
  await page.locator('.hist-check').nth(0).check();
  await page.locator('.hist-check').nth(1).check();
  ck('履歴の選択バーが出る', await page.locator('#hist-bar.show').count() === 1);
  ck('履歴の選択件数が正しい', (await page.locator('#hist-mb-count').innerText()).includes('2件'));
  await page.click('#hist-bar >> text=🛒 買い物リスト'); await page.waitForTimeout(600);
  ck('履歴から買い物リストが作れる', (await page.locator('#shopping-body').innerText()).includes('長ねぎ'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await page.click('#hist-bar >> text=⏱ 並行調理'); await page.waitForTimeout(600);
  ck('履歴から並行調理が作れる', (await page.locator('#timeline-body').innerText()).includes('コンロ2口'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await page.click('#hist-bar >> text=解除'); await page.waitForTimeout(200);
  ck('選択解除できる', await page.locator('#hist-bar.show').count() === 0);

  // ---- 保存レシピでの相談・更新 ----
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).click(); await page.waitForTimeout(400);
  ck('保存レシピが詳細表示される', await page.locator('#kept-modal.open').count() === 1);
  ck('詳細を開くと履歴は閉じる', await page.locator('#history-panel.open').count() === 0);
  ck('保存レシピにチャット欄がある', await page.locator('#k-chat-input-0').count() === 1);
  ck('保存レシピにコピーがある', await page.locator('#k-copy-btn-0').count() === 1);
  ck('保存レシピにタイマーがある', await page.locator('#k-step-0-1 .timer-btn').count() === 1);
  ck('.hint が定義されている',
    await page.locator('#kept-modal .hint').first().evaluate(e => parseFloat(getComputedStyle(e).fontSize) < 14));
  ck('保存レシピに「これに決めた」は出ない', await page.locator('#kept-modal .btn-keep').count() === 0);
  ck('「もう一度提案」ボタンがある', await page.locator('#kept-modal .btn-reuse').count() === 1);
  ck('保存レシピにも写真が出る', await page.locator('#k-photo-0 img.recipe-photo').count() === 1);

  await page.click('#k-recipe-card-0 .chat-toggle');
  await page.fill('#k-chat-input-0', '保存後の質問です');
  await page.click('#k-chat-send-0'); await page.waitForTimeout(600);
  ck('保存レシピでもAIが答える', (await page.locator('#k-chat-msgs-0').innerText()).includes('回答ベータ'));
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe_history')));
  const withChat = saved.find(r => r._chat && r._chat.length);
  ck('保存レシピの会話が永続化される', !!withChat && withChat._chat.length === 2, withChat && withChat._chat);

  await page.click('#k-chat-rewrite-bar-0 button'); await page.waitForTimeout(700);
  ck('保存レシピを会話から更新できる',
    (await page.locator('#k-recipe-card-0 .steps-list').innerText()).includes('更新手順1'));
  const saved2 = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe_history')));
  ck('更新内容が履歴に保存される',
    saved2.some(r => (r.steps_ja || []).some(s => s.includes('更新手順1'))));

  // 詳細を閉じると履歴に戻る
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('詳細を閉じると履歴に戻る', await page.locator('#history-panel.open').count() === 1);

  // ---- 「この条件でもう一度」 ----
  await page.evaluate(() => { document.getElementById('mood').value = ''; window.tags = []; renderTags(); });
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).click(); await page.waitForTimeout(400);
  await page.click('#kept-modal .btn-reuse');
  await page.waitForSelector('#results .recipe-card', { timeout: 10000 });
  ck('もう一度提案で食材が復元される', await page.locator('#tag-wrap .tag').count() === 2);
  ck('もう一度提案でパネルが閉じる',
    await page.locator('#kept-modal.open, #history-panel.open').count() === 0);
  ck('もう一度提案で再提案が走る', await page.locator('#results .recipe-card').count() === 2);

  // ---- スマホ幅(375px)での表示 ----
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(200);
  const sw0 = await page.evaluate(() => document.documentElement.scrollWidth);
  ck('375px幅で横スクロールが出ない', sw0 <= 375, sw0);
  await page.locator('#r-check-0').check(); await page.waitForTimeout(200);
  const mb = await page.evaluate(() => {
    const bar = document.getElementById('multi-bar').getBoundingClientRect();
    const btns = [...document.querySelectorAll('#multi-bar button')].map(x => x.getBoundingClientRect());
    return {
      h: Math.round(bar.height), rows: new Set(btns.map(r => Math.round(r.top))).size,
      minH: Math.round(Math.min(...btns.map(r => r.height))),
      padB: parseFloat(getComputedStyle(document.body).paddingBottom),
      overflow: document.documentElement.scrollWidth > window.innerWidth
    };
  });
  ck('選択バーが1段に収まる', mb.rows === 1, mb);
  ck('選択バーのボタンが44px以上', mb.minH >= 44, mb);
  ck('選択バー表示中は下余白が確保される', mb.padB >= mb.h, mb);
  ck('選択バーで横スクロールが出ない', !mb.overflow, mb);
  ck('最下部の「これに決めた」が選択バーに隠れない', await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
    const keep = [...document.querySelectorAll('#results .btn-keep')].pop().getBoundingClientRect();
    return keep.bottom <= document.getElementById('multi-bar').getBoundingClientRect().top;
  }));
  await page.evaluate(() => showToast('✅ 「鶏もも肉と長ねぎの甘辛照り焼き」を決定！食材はそのまま次の献立を探せます'));
  await page.waitForTimeout(300);
  const tr = await page.evaluate(() => {
    const t = document.getElementById('toast').getBoundingClientRect();
    const b = document.getElementById('multi-bar').getBoundingClientRect();
    return { l: Math.round(t.left), r: Math.round(t.right), w: window.innerWidth, h: Math.round(t.height),
             bottom: Math.round(t.bottom), barTop: Math.round(b.top) };
  });
  ck('長いトーストが画面内に収まる', tr.l >= 0 && tr.r <= tr.w, tr);
  ck('長いトーストは折り返される', tr.h > 40, tr);
  ck('トーストが選択バーに重ならない', tr.bottom <= tr.barTop, tr);
  ck('トーストが aria-live を持つ', (await page.locator('#toast').getAttribute('aria-live')) === 'polite');
  await page.evaluate(() => showToast('⚠ 保存に失敗しました'));
  await page.waitForTimeout(2800);
  ck('エラーのトーストは長めに表示される', await page.locator('#toast.show').count() === 1);
  await page.evaluate(() => showToast('✅ ふつうのトースト'));
  await page.waitForTimeout(2700);
  ck('通常のトーストは約2.4秒で消える', await page.locator('#toast.show').count() === 0);
  await page.evaluate(() => clearSelection());
  ck('選択を解除しても、バーは「全N品が対象」で残る', await page.evaluate(() =>
    document.getElementById('multi-bar').classList.contains('show')
    && document.getElementById('mb-all').innerText.includes('全2品が対象')));
  await page.setViewportSize({ width: 1280, height: 720 });

  // ---- リロード後の復元 ----
  errors.length = 0;
  await page.reload(); await page.waitForTimeout(600);
  ck('リロード後にJSエラーなし', errors.length === 0, errors);
  ck('リロード後も食材が残る', await page.locator('#tag-wrap .tag').count() === 2);
  ck('リロード後も履歴が残る', (await page.locator('#hist-count').innerText()).includes('2'));
  await page.click('#btn-history'); await page.waitForTimeout(300);
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).click(); await page.waitForTimeout(400);
  ck('リロード後も保存レシピの会話が復元される',
    (await page.locator('#k-chat-msgs-0').innerText()).includes('保存後の質問です'));

  // =====================================================================
  // Phase 2: 導線の改善
  // =====================================================================
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);   // 保存レシピ詳細 → 履歴へ戻る
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);   // 履歴を閉じる
  await page.evaluate(() => localStorage.clear());
  await page.addInitScript(() => {   // 再読み込み時にプログラムからスクロールしていないかを数える
    window.__scrollCalls = 0;
    const o = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () { window.__scrollCalls++; return o.apply(this, arguments); };
  });
  errors.length = 0;
  await page.reload(); await page.waitForTimeout(500);
  ck('Phase 2: 初期化でJSエラーなし', errors.length === 0, errors);
  const histNow = () => page.evaluate(() => JSON.parse(localStorage.getItem('recipe_history') || '[]'));
  const depthNow = () => page.evaluate(() => (history.state && history.state.ovDepth) || 0);
  let jobReqs = 0;
  page.on('request', r => { if (r.url().includes('/api/job/')) jobReqs++; });

  // ---- 2-0 アクション付きトースト ----
  await page.evaluate(() => {
    window.__undo = 0;
    showToast('✅ テスト', { action: '元に戻す', duration: 3000, onAction: () => { window.__undo++; } });
  });
  await page.waitForTimeout(300);
  const abox = await page.locator('#toast .toast-action').boundingBox();
  ck('アクション付きトーストにボタンが出る（44px以上）', !!abox && abox.height >= 44 && abox.width >= 44, abox);
  ck('アクション付きトーストは押せる',
    await page.evaluate(() => getComputedStyle(document.getElementById('toast')).pointerEvents) === 'auto');
  await page.click('#toast .toast-action'); await page.waitForTimeout(100);
  ck('「元に戻す」で処理が呼ばれてトーストが閉じる',
    await page.evaluate(() => window.__undo) === 1 && await page.locator('#toast.show').count() === 0);
  await page.evaluate(() => showToast('ふつうのトースト'));
  ck('通常のトーストは操作の邪魔をしない',
    await page.evaluate(() => getComputedStyle(document.getElementById('toast')).pointerEvents) === 'none');
  await page.evaluate(() => showToast('短い', { action: '戻す', duration: 400 }));
  await page.waitForTimeout(1000);
  ck('期限が切れたトーストは、見えないボタンも残さない',
    await page.locator('#toast .toast-action').count() === 0 && await page.locator('#toast.show').count() === 0);

  // ---- 2-1/2-2 失敗したら条件欄は開いたまま ----
  await page.fill('#ingredient-input', '鶏もも肉'); await page.press('#ingredient-input', 'Enter');
  await page.fill('#ingredient-input', 'にんじん'); await page.press('#ingredient-input', 'Enter');
  await page.fill('#mood', 'さっぱり'); await page.selectOption('#max-time', '30分以内');
  ck('履歴が無いうちは「よく使う食材」を出さない', await page.locator('.qchip').count() === 0
    && !(await page.locator('#tag-quick').isVisible()));
  await page.route('**/api/recipe', r => r.fulfill({ json: { error: 'テスト用エラー' } }));
  await page.click('#btn-suggest'); await page.waitForTimeout(400);
  ck('失敗するとエラーが出て、条件欄は開いたまま',
    (await page.locator('#error-box').innerText()).includes('テスト用エラー')
    && await page.locator('#form-card').isVisible() && !(await page.locator('#form-summary').isVisible()));
  ck('失敗したら待ち表示は消え、提案ボタンが戻る',
    !(await page.locator('#loading').isVisible()) && await page.locator('#btn-suggest').isEnabled());
  await page.unroute('**/api/recipe');

  // ---- 2-1 結果が出たら条件欄を畳む ----
  await page.click('#btn-suggest');
  await page.waitForSelector('#results .recipe-card', { timeout: 10000 });
  await page.waitForTimeout(800);
  ck('結果が出たら条件欄が畳まれ、要約バーが出る',
    !(await page.locator('#form-card').isVisible()) && await page.locator('#form-summary').isVisible());
  const fsText = await page.locator('#form-summary-text').innerText();
  ck('要約に食材・人数・時間・気分が出る',
    ['鶏もも肉', 'にんじん', '2人前', '30分以内', 'さっぱり'].every(s => fsText.includes(s)), fsText);
  ck('要約バーが48px以上', (await page.locator('#form-summary-btn').boundingBox()).height >= 48);
  ck('食材が3つ以上なら「ほか」で省略する', await page.evaluate(() => {
    const keep = lastIngredients; lastIngredients = ['a', 'b', 'c', 'd'];
    const t = formSummaryText(); lastIngredients = keep; return t.includes('a・b ほか2');
  }));
  await page.click('#form-summary-btn');
  ck('要約バーで条件欄が開く', await page.locator('#form-card').isVisible()
    && (await page.locator('#form-summary-btn').getAttribute('aria-expanded')) === 'true');
  await page.click('#form-summary-btn');
  ck('もう一度押すと畳まれる', !(await page.locator('#form-card').isVisible())
    && (await page.locator('#form-summary-btn').getAttribute('aria-expanded')) === 'false');

  // ---- 2-3 選択バーは結果がある間ずっと出る ----
  ck('結果があれば選択バーが常に出る', await page.locator('#multi-bar.show').count() === 1);
  ck('未選択では「全2品が対象」と出て、解除ボタンは出ない',
    (await page.locator('#mb-all').innerText()).includes('全2品が対象') && !(await page.locator('#mb-clear').isVisible()));
  ck('未選択では「決定」だけ無効',
    await page.locator('#mb-decide').isDisabled()
    && await page.locator('#multi-bar button', { hasText: '買い物' }).isEnabled()
    && await page.locator('#multi-bar button', { hasText: '段取り' }).isEnabled());
  const [shopReq] = await Promise.all([
    page.waitForRequest(r => r.url().includes('/api/shopping-list')),
    page.click('#multi-bar >> text=🛒 買い物')
  ]);
  ck('未選択なら全レシピで買い物リストを作る', shopReq.postDataJSON().recipes.length === 2);
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('各カードに「選ぶ」ラベル付きのチェックがある',
    (await page.locator('#r-recipe-card-0 .chk-pick').innerText()).includes('選ぶ')
    && (await page.locator('#sum-card-0 .chk-pick').innerText()).includes('選ぶ'));
  const sbox = await page.locator('#sum-card-0 .chk-pick').boundingBox();
  ck('サマリーのチェックも44px以上', sbox.height >= 44 && sbox.width >= 44, sbox);
  const y0 = await page.evaluate(() => window.scrollY);
  await page.locator('#sum-card-0 .chk-pick').click({ position: { x: 4, y: 4 } });
  await page.waitForTimeout(500);
  ck('サマリーのチェックで、詳細カード・件数・強調が連動する',
    await page.locator('#sum-check-0').isChecked() && await page.locator('#r-check-0').isChecked()
    && (await page.locator('#mb-count').innerText()).includes('1件')
    && await page.locator('#r-recipe-card-0.selected').count() === 1
    && await page.locator('#sum-card-0.selected').count() === 1);
  ck('サマリーのチェックを押してもスクロールしない', (await page.evaluate(() => window.scrollY)) === y0);
  await page.locator('#r-check-0').uncheck();
  ck('詳細カード側で外すとサマリーも外れる',
    !(await page.locator('#sum-check-0').isChecked()) && await page.locator('#mb-all').isVisible());

  // ---- 2-2 待ち時間・キャンセル・旧結果の扱い ----
  let holdJob = true;
  await page.route('**/api/job/*', r => holdJob ? r.fulfill({ json: { status: 'pending' } }) : r.continue());
  await page.click('#btn-retry');
  await page.waitForTimeout(1400);
  ck('待ち中は経過秒・目安・キャンセルが出る',
    await page.locator('#loading').isVisible() && /^[1-9]\d*$/.test(await page.locator('#loading-sec').innerText())
    && (await page.locator('.loading-sub').innerText()).includes('20〜40秒') && await page.locator('#btn-cancel').isVisible());
  ck('再取得中は旧結果が薄くなり、操作できない',
    await page.locator('#results.is-stale').count() === 1
    && await page.evaluate(() => getComputedStyle(document.getElementById('results')).pointerEvents) === 'none');
  ck('再取得中は選択バーも押せない',
    await page.evaluate(() => getComputedStyle(document.getElementById('multi-bar')).pointerEvents) === 'none');
  ck('待ち中は提案ボタンが無効', await page.locator('#btn-suggest').isDisabled());
  await page.click('#btn-cancel'); await page.waitForTimeout(150);
  ck('キャンセルすると待ち表示が消え、旧結果が元に戻る',
    !(await page.locator('#loading').isVisible()) && await page.locator('#results.is-stale').count() === 0
    && await page.locator('#results .recipe-card').count() === 2 && await page.locator('#btn-retry').isEnabled());
  const jobsAtCancel = jobReqs;
  holdJob = false;
  await page.waitForTimeout(2600);
  ck('キャンセル後はポーリングが止まり、結果も差し替わらない',
    jobReqs === jobsAtCancel && !(await page.locator('#loading').isVisible())
    && await page.locator('#results .recipe-card').count() === 2, jobReqs - jobsAtCancel);
  await page.unroute('**/api/job/*');
  await page.route('**/api/recipe', async r => {
    await new Promise(s => setTimeout(s, 1200));
    try { await r.fulfill({ json: { job_id: 'late' } }); } catch (e) {}
  });
  const jobsBeforeLate = jobReqs;
  await page.click('#btn-retry'); await page.waitForTimeout(250);
  await page.click('#btn-cancel'); await page.waitForTimeout(1700);
  ck('キャンセル後に遅れて届いた応答は無視される',
    jobReqs === jobsBeforeLate && !(await page.locator('#loading').isVisible())
    && await page.locator('#results .recipe-card').count() === 2, jobReqs - jobsBeforeLate);
  await page.unroute('**/api/recipe');
  await page.route('**/api/recipe', r => r.fulfill({ json: { error: '再取得に失敗' } }));
  await page.click('#btn-retry'); await page.waitForTimeout(400);
  ck('再取得に失敗しても旧結果は残り、薄くならない',
    (await page.locator('#error-box').innerText()).includes('再取得に失敗')
    && await page.locator('#results .recipe-card').count() === 2
    && await page.locator('#results.is-stale').count() === 0 && await page.locator('#btn-retry').isEnabled());
  await page.unroute('**/api/recipe');
  await page.click('#btn-retry'); await page.waitForTimeout(1200);
  ck('再取得に成功すると新しい結果に差し替わる（薄い表示は解除）',
    await page.locator('#results.is-stale').count() === 0 && await page.locator('#results .recipe-card').count() === 2
    && !(await page.locator('#error-box').isVisible()) && !(await page.locator('#form-card').isVisible()));

  // ---- 2-4 決定（案A: 決定したカードを残す） ----
  await page.click('#r-recipe-card-1 .chat-toggle');
  await page.fill('#r-chat-input-1', '副菜の相談'); await page.click('#r-chat-send-1');
  await page.waitForTimeout(600);
  await page.click('#r-recipe-card-0 .btn-keep'); await page.waitForTimeout(400);
  ck('決定すると履歴に1件入る', (await histNow()).length === 1);
  ck('決定したカードは「決定済み」表示になる',
    await page.locator('#r-recipe-card-0.is-decided').count() === 1
    && (await page.locator('#r-recipe-card-0 .kept-badge').innerText()).includes('決定済み')
    && await page.locator('#r-recipe-card-0 .btn-keep.is-kept').isDisabled()
    && await page.locator('#sum-card-0 .kept-badge').count() === 1);
  ck('他の提案は残り、会話も消えない',
    await page.locator('#results .recipe-card').count() === 2
    && (await page.locator('#r-chat-msgs-1').innerText()).includes('回答ベータ'));
  ck('決定後は「次の献立を探す」が出る', await page.locator('#next-menu').isVisible());
  ck('決定のトーストに「元に戻す」が付く',
    (await page.locator('#toast .toast-action').innerText()) === '元に戻す'
    && (await page.locator('#toast').innerText()).includes('を決定しました'));
  await page.locator('#r-check-0').check();
  ck('決定済みだけを選んでいるときは「決定」が無効', await page.locator('#mb-decide').isDisabled());
  await page.locator('#r-check-1').check();
  ck('未決定のカードも選べば「決定」が有効になる', await page.locator('#mb-decide').isEnabled());
  await page.click('#mb-clear');
  await page.click('#toast .toast-action'); await page.waitForTimeout(300);
  ck('「元に戻す」で履歴から外れ、未決定の表示に戻る',
    (await histNow()).length === 0 && await page.locator('.recipe-card.is-decided').count() === 0
    && await page.locator('#next-menu').count() === 0);
  ck('元に戻しても他のカードの会話は残る',
    (await page.locator('#r-chat-msgs-1').innerText()).includes('回答ベータ'));
  await page.click('#r-recipe-card-0 .btn-keep'); await page.waitForTimeout(300);
  await page.click('#r-recipe-card-0 .btn-unkeep'); await page.waitForTimeout(300);
  ck('カードの「取り消す」で履歴から外れる',
    (await histNow()).length === 0 && await page.locator('.recipe-card.is-decided').count() === 0);
  await page.locator('#sum-card-0 .chk-pick').click({ position: { x: 4, y: 4 } });
  await page.locator('#r-check-1').check();
  await page.click('#mb-decide'); await page.waitForTimeout(400);
  ck('2品をまとめて決定できる',
    (await histNow()).length === 2 && await page.locator('.recipe-card.is-decided').count() === 2
    && (await page.locator('#toast').innerText()).includes('2品を決定しました'));
  ck('まとめて決定したあとは選択が外れる', await page.locator('#mb-all').isVisible() && await page.locator('.card-check:checked').count() === 0);
  await page.click('#next-menu'); await page.waitForTimeout(500);
  ck('「次の献立を探す」で結果が片付き、条件欄が開いて食材は残る',
    await page.locator('#results .recipe-card').count() === 0 && await page.locator('#multi-bar.show').count() === 0
    && await page.locator('#form-card').isVisible() && !(await page.locator('#form-summary').isVisible())
    && await page.locator('#tag-wrap .tag').count() === 2);
  ck('追加済みの食材は「よく使う」に出ない', await page.locator('.qchip').count() === 0);

  // ---- 途中でリロードしても、決定済みの表示が続きから出る ----
  await page.click('#btn-suggest');
  await page.waitForSelector('#results .recipe-card', { timeout: 10000 });
  await page.waitForTimeout(500);
  await page.click('#r-recipe-card-0 .btn-keep'); await page.waitForTimeout(300);
  await page.reload(); await page.waitForTimeout(600);
  ck('リロード後も決定済みの表示と「次の献立を探す」が残る',
    await page.locator('#r-recipe-card-0.is-decided').count() === 1
    && await page.locator('#r-recipe-card-1.is-decided').count() === 0
    && await page.locator('#next-menu').count() === 1);
  ck('リロード後は条件欄が畳まれ、自動スクロールもしない',
    !(await page.locator('#form-card').isVisible()) && await page.evaluate(() => window.__scrollCalls) === 0);
  await page.click('#btn-history'); await page.waitForTimeout(300);
  await page.locator('.hist-del').first().click(); await page.waitForTimeout(300);   // 4-1: 確認なしで即削除（元に戻すトースト）
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('履歴から削除すると、提案カードも未決定に戻る',
    await page.locator('.recipe-card.is-decided').count() === 0 && await page.locator('#next-menu').count() === 0);

  // ---- 決定済みの提案を更新したら、履歴にも反映される ----
  await page.click('#r-recipe-card-0 .btn-keep'); await page.waitForTimeout(300);
  await page.click('#r-recipe-card-0 .chat-toggle');
  await page.fill('#r-chat-input-0', '相談です'); await page.click('#r-chat-send-0'); await page.waitForTimeout(600);
  await page.click('#r-chat-rewrite-bar-0 button'); await page.waitForTimeout(700);
  ck('決定済みの提案を更新すると、履歴の内容も更新される',
    (await histNow()).some(r => (r.steps_ja || []).some(s => s.includes('更新手順1')))
    && await page.locator('#r-recipe-card-0.is-decided').count() === 1);
  await page.evaluate(() => {
    const e = keptDishes.find(x => x._id === S.r.kept[0]);
    e._chat = [{ role: 'user', content: 'x' }];
  });
  page.once('dialog', d => d.dismiss());
  await page.click('#r-recipe-card-0 .btn-unkeep'); await page.waitForTimeout(300);
  ck('会話付きの決定は、確認で止めると取り消されない', await page.locator('#r-recipe-card-0.is-decided').count() === 1);
  page.once('dialog', d => d.accept());
  await page.click('#r-recipe-card-0 .btn-unkeep'); await page.waitForTimeout(300);
  ck('確認で進めると取り消される', await page.locator('#r-recipe-card-0.is-decided').count() === 0);

  // ---- 2-5 リセットの取り消し / 2-7 よく使う食材 ----
  await page.click('#btn-timer-r-0-1'); await page.waitForTimeout(1100);
  const tm1 = await page.locator('#disp-timer-r-0-1').innerText();
  ck('結果を出している間は、追加済みの食材をチップに出さない', await page.locator('.qchip').count() === 0);
  await page.click('.btn-reset'); await page.waitForTimeout(400);
  ck('リセットすると食材・結果が消える',
    await page.locator('#tag-wrap .tag').count() === 0 && await page.locator('#results .recipe-card').count() === 0
    && await page.locator('#form-card').isVisible());
  ck('リセットのトーストに「元に戻す」が付く',
    (await page.locator('#toast').innerText()).includes('リセットしました')
    && (await page.locator('#toast .toast-action').innerText()) === '元に戻す');
  const chips = await page.locator('.qchip').allInnerTexts();
  ck('履歴の頻出食材がチップで出る', chips.some(t => t.includes('鶏もも肉')) && chips.some(t => t.includes('にんじん')), chips);
  const chipHit = await page.evaluate(() => {
    const c = document.querySelector('.qchip'), r = c.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    return [cy - 21, cy + 21].map(y => document.elementFromPoint(cx, y) === c);
  });
  ck('チップは見た目より広い44px角のタップ領域を持つ', chipHit.every(Boolean), chipHit);
  await page.locator('.qchip', { hasText: '鶏もも肉' }).click();
  ck('チップをタップすると食材に追加され、チップは消える',
    await page.locator('#tag-wrap .tag').count() === 1 && await page.locator('.qchip', { hasText: '鶏もも肉' }).count() === 0
    && await page.locator('.qchip').count() === 1);
  await page.click('#toast .toast-action'); await page.waitForTimeout(1300);
  ck('「元に戻す」で食材・条件・結果が戻る',
    await page.locator('#tag-wrap .tag').count() === 2 && (await page.inputValue('#mood')) === 'さっぱり'
    && (await page.inputValue('#max-time')) === '30分以内' && await page.locator('#results .recipe-card').count() === 2
    && !(await page.locator('#form-card').isVisible()));
  const tm2 = await page.locator('#disp-timer-r-0-1').innerText();
  ck('タイマーも続きから動く', /^\d\d:\d\d$/.test(tm2) && tm2 < tm1, { tm1, tm2 });
  ck('元に戻した状態が保存される',
    await page.evaluate(() => (JSON.parse(localStorage.getItem('recipe_state')).recipes || []).length === 2));

  // ---- 2-6 スマホの「戻る」でパネルを閉じる ----
  const lenBefore = await page.evaluate(() => history.length);
  await page.click('#btn-history'); await page.waitForTimeout(250);
  ck('パネルを開くと戻る用の履歴が1つ積まれる', await depthNow() === 1 && await page.locator('#history-panel.open').count() === 1);
  await page.goBack(); await page.waitForTimeout(300);
  ck('「戻る」でパネルが閉じ、ページに留まる',
    await page.locator('#history-panel.open').count() === 0 && await depthNow() === 0
    && await page.evaluate(() => location.pathname) === '/');
  await page.click('#btn-history'); await page.waitForTimeout(250);
  await page.locator('.hist-card').first().click(); await page.waitForTimeout(300);
  ck('履歴→詳細でも、積む履歴は1つのまま',
    await page.locator('#kept-modal.open').count() === 1 && await depthNow() === 1);
  await page.goBack(); await page.waitForTimeout(300);
  ck('「戻る」で詳細が閉じて履歴に戻る',
    await page.locator('#kept-modal.open').count() === 0 && await page.locator('#history-panel.open').count() === 1
    && await depthNow() === 1);
  await page.goBack(); await page.waitForTimeout(300);
  ck('もう一度「戻る」と履歴も閉じる', await page.locator('#history-panel.open').count() === 0 && await depthNow() === 0);
  await page.click('#btn-retry'); await page.waitForTimeout(1200);   // 更新前のレシピ（食材変更チップあり）に戻す
  await page.click('#r-recipe-card-0 .chip-sub'); await page.waitForTimeout(250);
  ck('食材変更モーダルを開いても積む履歴は1つ', await page.locator('#sub-modal.open').count() === 1 && await depthNow() === 1);
  await page.goBack(); await page.waitForTimeout(300);
  ck('「戻る」で食材変更モーダルだけ閉じる', await page.locator('#sub-modal.open').count() === 0 && await depthNow() === 0);
  for (let k = 0; k < 4; k++) {
    await page.click('#btn-history'); await page.waitForTimeout(200);
    await page.keyboard.press('Escape'); await page.waitForTimeout(280);
  }
  ck('画面の操作で開閉を繰り返しても、履歴が溜まらない',
    await depthNow() === 0 && (await page.evaluate(() => history.length)) - lenBefore <= 1,
    (await page.evaluate(() => history.length)) - lenBefore);
  await page.click('#btn-history'); await page.waitForTimeout(250);
  await page.locator('.hist-card').first().click(); await page.waitForTimeout(300);
  await page.click('#kept-modal', { position: { x: 4, y: 4 } }); await page.waitForTimeout(300);
  ck('詳細の背景タップでも履歴に戻る（開きっぱなしの状態を残さない）',
    await page.locator('#kept-modal.open').count() === 0 && await page.locator('#history-panel.open').count() === 1
    && await page.evaluate(() => keptOpenId) === null);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('閉じたあとは積んだ履歴が残らない', await depthNow() === 0);
  await page.click('#btn-history'); await page.waitForTimeout(250);
  await page.reload(); await page.waitForTimeout(1200);
  ck('パネルを開いたまま再読み込みしても、閉じた状態で始まり履歴も整う',
    await page.locator('.panel-overlay.open').count() === 0 && await depthNow() === 0);

  // ---- スマホ幅(375px/360px)での確認 ----
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => localStorage.removeItem('recipe_state'));
  await page.reload(); await page.waitForTimeout(500);
  const hdr = await page.evaluate(() => {
    const h = document.querySelector('.app-header h1').getBoundingClientRect();
    const r = document.querySelector('.btn-reset').getBoundingClientRect();
    const g = document.querySelector('#btn-history').getBoundingClientRect();   // 先頭の .btn-ghost は 🛒 になったので、履歴ボタンを直接見る
    return { h: Math.round(h.height), r: Math.round(r.height), g: Math.round(g.height), w: document.documentElement.scrollWidth };
  });
  ck('履歴の件数が付いても、ヘッダーが折り返さない', hdr.h < 32 && hdr.r < 40 && hdr.g < 44 && hdr.w <= 375, hdr);
  await page.evaluate(() => { tags = ['鶏もも肉', 'にんじん', '玉ねぎ']; renderTags(); });
  await page.fill('#mood', 'さっぱり'); await page.selectOption('#max-time', '30分以内');
  holdJob = true;
  await page.route('**/api/job/*', r => holdJob ? r.fulfill({ json: { status: 'pending' } }) : r.continue());
  await page.click('#btn-suggest'); await page.waitForTimeout(1200);
  const ld = await page.evaluate(() => {
    const c = document.getElementById('btn-cancel').getBoundingClientRect();
    return { top: Math.round(c.top), bottom: Math.round(c.bottom), vh: window.innerHeight };
  });
  ck('提案を押すと、待ち表示とキャンセルが画面内に出る', ld.top >= 0 && ld.bottom <= ld.vh, ld);
  holdJob = false;
  await page.waitForSelector('#results .recipe-card', { timeout: 10000 });
  await page.waitForTimeout(1200);
  const rs = await page.evaluate(() => {
    const r = document.getElementById('results').getBoundingClientRect();
    const s = document.getElementById('form-summary-btn').getBoundingClientRect();
    return { resTop: Math.round(r.top), sumTop: Math.round(s.top), sumH: Math.round(s.height),
             vh: window.innerHeight, w: document.documentElement.scrollWidth };
  });
  ck('結果が出たら、要約バーと結果の先頭が画面内に見える', rs.sumTop >= 0 && rs.resTop > rs.sumTop && rs.resTop < rs.vh / 2, rs);
  ck('要約バーは2行まで・横にはみ出さない', rs.sumH <= 64 && rs.w <= 375, rs);
  await page.unroute('**/api/job/*');
  const sumClip = await page.evaluate(() => {
    const e = document.getElementById('form-summary-text');
    return { text: e.innerText, clipped: e.scrollHeight > e.clientHeight + 1 };
  });
  ck('375pxでも要約が2行に収まる（食材・人数・時間・気分が切れない）',
    sumClip.text.includes('ほか1') && sumClip.text.includes('2人前') && !sumClip.clipped, sumClip);
  const barRows = () => page.evaluate(() => {
    const items = [...document.querySelectorAll('#multi-bar > *')].filter(e => e.offsetParent !== null)
      .map(e => { const b = e.getBoundingClientRect(); return b.top + b.height / 2; });
    return { spread: Math.round(Math.max(...items) - Math.min(...items)), n: items.length,
             over: document.documentElement.scrollWidth > window.innerWidth,
             padB: parseFloat(getComputedStyle(document.body).paddingBottom),
             h: Math.round(document.getElementById('multi-bar').getBoundingClientRect().height) };
  });
  for (const w of [375, 360]) {
    await page.setViewportSize({ width: w, height: 812 }); await page.waitForTimeout(300);
    const b0 = await barRows();
    ck('選択バーが1段に収まる（未選択・' + w + 'px）', b0.spread <= 12 && b0.n === 4 && !b0.over && b0.padB >= b0.h, b0);
    await page.locator('#r-check-0').check(); await page.waitForTimeout(200);
    const b1 = await barRows();
    ck('選択バーが1段に収まる（選択中・' + w + 'px）', b1.spread <= 12 && b1.n === 4 && !b1.over, b1);
    await page.click('#mb-clear');
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => showToast('✅ 「鶏もも肉と長ねぎの甘辛照り焼き」を決定しました', { action: '元に戻す', duration: 4000 }));
  await page.waitForTimeout(300);
  const tt = await page.evaluate(() => {
    const t = document.getElementById('toast').getBoundingClientRect();
    const a = document.querySelector('#toast .toast-action').getBoundingClientRect();
    const b = document.getElementById('multi-bar').getBoundingClientRect();
    return { l: Math.round(t.left), r: Math.round(t.right), w: window.innerWidth, bottom: Math.round(t.bottom),
             barTop: Math.round(b.top), ah: Math.round(a.height), aw: Math.round(a.width) };
  });
  ck('「元に戻す」付きの長いトーストも画面内に収まり、バーに重ならない',
    tt.l >= 0 && tt.r <= tt.w && tt.bottom <= tt.barTop && tt.ah >= 44 && tt.aw >= 44, tt);
  await page.setViewportSize({ width: 1280, height: 720 });
  ck('Phase 2: 全体でJSエラーなし', errors.length === 0, errors);

  // =====================================================================
  // Phase 3: 調理中の使いやすさ
  // =====================================================================
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await page.evaluate(() => localStorage.clear());
  await page.addInitScript(() => {   // 完了音の AudioContext 生成回数と、画面ロックの取得/解放を数える
    window.__ac = 0; window.__wl = { req: 0, rel: 0 };
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      const W = function () { window.__ac++; return new AC(); };
      window.AudioContext = W; window.webkitAudioContext = W;
    }
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      request: () => { window.__wl.req++; return Promise.resolve({
        release() { window.__wl.rel++; return Promise.resolve(); }, addEventListener() {} }); } } });
  });
  errors.length = 0;
  await page.reload(); await page.waitForTimeout(500);
  ck('Phase 3: 初期化でJSエラーなし', errors.length === 0, errors);
  const chatBodies = [], rewBodies = [];
  page.on('request', r => {
    if (r.url().endsWith('/api/chat')) chatBodies.push(JSON.parse(r.postData() || '{}'));
    if (r.url().includes('/api/rewrite')) rewBodies.push(JSON.parse(r.postData() || '{}'));
  });
  await page.fill('#ingredient-input', '鶏もも肉'); await page.press('#ingredient-input', 'Enter');
  await page.click('#btn-suggest');
  await page.waitForSelector('#results .recipe-card', { timeout: 10000 });
  await page.waitForTimeout(600);
  const stOf = (tid) => page.evaluate(t => (document.querySelector('.timer-ctl[data-tid="' + t + '"]') || {}).dataset && document.querySelector('.timer-ctl[data-tid="' + t + '"]').dataset.st, tid);

  // ---- 3-3 材料の縦リスト ----
  ck('材料が縦リストで出る', await page.locator('#r-recipe-card-0 .ing-row').count() === 3);
  const nm0 = await page.locator('#r-recipe-card-0 .ing-row').first().evaluate(e => ({
    n: e.querySelector('.ing-name').innerText, a: e.querySelector('.ing-amt').innerText,
    nl: e.querySelector('.ing-name').getBoundingClientRect().left, al: e.querySelector('.ing-amt').getBoundingClientRect().left }));
  ck('名前は左・分量は右に分かれる', nm0.n === '鶏もも肉' && nm0.a === '300g' && nm0.al > nm0.nl, nm0);
  ck('代替できる材料の行だけに「変更」ボタンが出る',
    await page.locator('#r-recipe-card-0 .ing-change').count() === 1
    && (await page.locator('#r-recipe-card-0 .ing-row', { hasText: '醤油' }).locator('.ing-change').count()) === 1);
  const chg = await page.locator('#r-recipe-card-0 .ing-change').evaluate(e => ({
    c: getComputedStyle(e).color, h: e.getBoundingClientRect().height, t: e.innerText }));
  ck('「変更」はアクセント色で44px以上', chg.c === 'rgb(108, 138, 255)' && chg.h >= 44 && chg.t === '変更', chg);
  await page.locator('#r-recipe-card-0 .ing-main').first().click();
  ck('行をタップで「用意済み」になる',
    await page.locator('#r-recipe-card-0 .ing-row.is-have').count() === 1
    && await page.locator('#r-recipe-card-0 .ing-main').first().getAttribute('aria-pressed') === 'true');
  await page.click('#r-recipe-card-0 .ing-change'); await page.waitForTimeout(250);
  await page.locator('#modal-opts .modal-opt').nth(1).click(); await page.waitForTimeout(250);
  ck('代替を選ぶと取り消し線＋→代替が出て、「用意済み」は保たれる',
    await page.locator('#r-recipe-card-0 .ing-row .chip-sub-orig').count() === 1
    && (await page.locator('#r-recipe-card-0 .ing-row .chip-sub-note').innerText()).includes('たまり醤油')
    && await page.locator('#r-recipe-card-0 .chip-sub--selected').count() === 1
    && await page.locator('#r-recipe-card-0 .ing-row.is-have').count() === 1);
  ck('「用意済み」は保存される',
    await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('recipe_state')).have) !== '{}'));

  // ---- 3-4 レシピ更新を取り消す ----
  ck('更新前は「更新前に戻す」が出ない', await page.locator('#r-recipe-card-0 .btn-undo-update').count() === 0);
  await page.click('#r-rewrite-bar-0 button'); await page.waitForTimeout(700);
  ck('更新すると材料が入れ替わる', await page.locator('#r-recipe-card-0 .ing-row').count() === 1
    && (await page.locator('#r-recipe-card-0 .ing-row').innerText()).includes('更新食材'));
  ck('「↩ 更新前に戻す」が出る', await page.locator('#r-recipe-card-0 .btn-undo-update').count() === 1);
  ck('提案カードの更新には、いまの人数を送る', rewBodies.length === 1 && rewBodies[0].servings === 2, rewBodies);
  await page.reload(); await page.waitForTimeout(500);
  ck('リロード後も「更新前に戻す」が残る', await page.locator('#r-recipe-card-0 .btn-undo-update').count() === 1);
  await page.click('#r-recipe-card-0 .btn-undo-update'); await page.waitForTimeout(300);
  ck('取り消すと材料・手順が更新前に戻る',
    await page.locator('#r-recipe-card-0 .ing-row').count() === 3
    && (await page.locator('#r-step-0-0').innerText()).includes('下準備')
    && await page.locator('#r-recipe-card-0 .btn-undo-update').count() === 0);
  ck('取り消すと選んでいた変更が戻り、更新ボタンが再び出る',
    await page.locator('#r-recipe-card-0 .chip-sub--selected').count() === 1
    && await page.locator('#r-rewrite-bar-0').evaluate(e => getComputedStyle(e).display !== 'none'));
  await page.locator('#r-recipe-card-0 .ing-change').click(); await page.waitForTimeout(250);
  await page.locator('#modal-opts .modal-opt').first().click(); await page.waitForTimeout(250);   // 変更なしに戻す

  // ---- 3-5 チャットの質問例 ----
  const tg = await page.locator('#r-recipe-card-1 .chat-toggle').evaluate(e => {
    const b = e.getBoundingClientRect(), cs = getComputedStyle(e);
    return { h: Math.round(b.height), jc: cs.justifyContent, ta: cs.textAlign, bg: cs.backgroundColor };
  });
  ck('チャットを開くボタンは中央寄せ・44px以上で背景がある',
    tg.h >= 44 && tg.jc === 'center' && tg.ta === 'center' && tg.bg !== 'rgba(0, 0, 0, 0)', tg);
  ck('開く前は質問例が見えない', !(await page.locator('#r-chat-chips-1').isVisible()));
  await page.click('#r-recipe-card-1 .chat-toggle'); await page.waitForTimeout(200);
  ck('会話が空なら質問例が4つ出る', await page.locator('#r-chat-chips-1 .chat-chip').count() === 4
    && await page.locator('#r-chat-chips-1').isVisible());
  const cb = await page.locator('#r-chat-chips-1 .chat-chip').first().boundingBox();
  ck('質問例は44px以上のタップ領域', cb.height >= 44, cb);
  await page.locator('#r-chat-chips-1 .chat-chip', { hasText: '付け合わせは？' }).click();
  await page.waitForTimeout(700);
  ck('質問例をタップするとそのまま送信される',
    chatBodies.length === 1 && chatBodies[0].message === '付け合わせは？'
    && (await page.locator('#r-chat-msgs-1').innerText()).includes('回答ベータです'), chatBodies);
  ck('送信後は質問例が消える', !(await page.locator('#r-chat-chips-1').isVisible()));
  await page.reload(); await page.waitForTimeout(500);
  ck('会話があるカードは再描画後も質問例を出さない',
    !(await page.locator('#r-chat-chips-1').isVisible()) && await page.locator('#r-chat-chips-0').count() === 1);

  // ---- 3-1 タイマー: 操作・フローティング・完了・保存 ----
  const T0 = 'timer-r-0-1';
  await page.click('#btn-' + T0); await page.waitForTimeout(1100);
  ck('タイマーを始めるとカウントダウンが出て、一時停止とリセットが並ぶ',
    await stOf(T0) === 'run' && /^0[45]:\d\d$/.test(await page.locator('#disp-' + T0).innerText())
    && (await page.locator('#btn-' + T0).innerText()) === '⏸' && await page.locator('#rst-' + T0).isVisible());
  const rb = await page.locator('#rst-' + T0).boundingBox();
  ck('リセットは44px以上', rb.height >= 44 && rb.width >= 44, rb);
  const lay = await page.evaluate(t => {
    const c = document.querySelector('.timer-ctl[data-tid="' + t + '"]'), li = c.closest('li');
    const cb = c.getBoundingClientRect(), lb = li.getBoundingClientRect(), tx = li.querySelector('span[style]').getBoundingClientRect();
    return { right: Math.round(cb.right), liRight: Math.round(lb.right), below: cb.top >= tx.bottom - 1, over: c.scrollWidth > c.clientWidth + 1 };
  }, T0);
  ck('動作中は操作部が手順の下の行に回り、はみ出さない', lay.below && !lay.over && lay.right <= lay.liRight + 1, lay);
  ck('フローティングに「手順2」と残り時間が出る',
    await page.locator('#timer-dock .dock-chip').count() === 1
    && /手順2\s+0[45]:\d\d/.test(await page.locator('#timer-dock .dock-chip').innerText())
    && await page.evaluate(() => document.body.classList.contains('has-dock')));
  const dz = await page.evaluate(() => ({ dock: +getComputedStyle(document.getElementById('timer-dock')).zIndex,
    toast: +getComputedStyle(document.getElementById('toast')).zIndex,
    kept: +getComputedStyle(document.getElementById('kept-modal')).zIndex,
    sub: +getComputedStyle(document.getElementById('sub-modal')).zIndex }));
  ck('フローティングは食材変更(140)より上、トースト(200)より下', dz.dock > dz.sub && dz.dock > dz.kept && dz.dock < dz.toast, dz);
  const dk = await page.locator('#timer-dock .dock-chip').boundingBox();
  const mbb = await page.locator('#multi-bar').boundingBox();
  ck('フローティングのチップは44px以上で、画面内・選択バーの上に収まる',
    dk.height >= 44 && dk.x >= 0 && dk.y >= 0 && dk.y + dk.height <= mbb.y + 1, { dk, mbb });
  ck('完了音のAudioContextは1つだけ作って使い回す', await page.evaluate(() => { beep(); beep(); return window.__ac; }) === 1);
  await page.click('#btn-' + T0);
  const pausedTxt = await page.locator('#disp-' + T0).innerText();
  await page.waitForTimeout(1200);
  ck('一時停止すると止まり、「再開」が出る',
    await stOf(T0) === 'paused' && (await page.locator('#disp-' + T0).innerText()) === pausedTxt
    && (await page.locator('#btn-' + T0).innerText()).includes('再開')
    && await page.locator('#timer-dock .dock-chip.is-paused').count() === 1);
  await page.click('#btn-' + T0); await page.waitForTimeout(800);
  ck('再開すると進む', await stOf(T0) === 'run' && (await page.locator('#disp-' + T0).innerText()) !== pausedTxt);
  await page.click('#rst-' + T0);
  ck('リセットすると最初の状態に戻り、フローティングも消える',
    await stOf(T0) === 'idle' && (await page.locator('#disp-' + T0).innerText()) === ''
    && await page.locator('#timer-dock .dock-chip').count() === 0
    && !(await page.evaluate(() => document.body.classList.contains('has-dock')))
    && (await page.evaluate(() => localStorage.getItem('recipe_timers'))) === '{}');
  await page.evaluate(() => { window.__beeps = 0; window.beep = function () { window.__beeps++; }; });
  await page.click('#btn-' + T0);
  await page.evaluate(t => { activeTimers[t].endAt = Date.now() + 700; }, T0);
  await page.waitForTimeout(1600);
  ck('終了すると音が1回鳴り、「完了」と「もう一度」が出る',
    await page.evaluate(() => window.__beeps) === 1 && await stOf(T0) === 'done'
    && (await page.locator('#disp-' + T0).innerText()).includes('完了')
    && (await page.locator('#btn-' + T0).innerText()).includes('もう一度')
    && await page.locator('#timer-dock .dock-chip.is-done').count() === 1);
  ck('終了はトーストでも知らせる', (await page.locator('#toast').innerText()).includes('終わりました'));
  await page.click('#timer-dock .dock-chip.is-done'); await page.waitForTimeout(200);
  ck('完了のチップはタップで消える', await page.locator('#timer-dock .dock-chip').count() === 0 && await stOf(T0) === 'idle');
  await page.click('#btn-' + T0);
  await page.evaluate(t => { activeTimers[t].endAt = Date.now() + 500; }, T0);
  await page.waitForTimeout(1300);
  await page.click('#btn-' + T0); await page.waitForTimeout(300);
  ck('完了後の「もう一度」で最初から数え直す',
    await stOf(T0) === 'run' && /^0[45]:\d\d$/.test(await page.locator('#disp-' + T0).innerText()));
  const endAt = await page.evaluate(t => activeTimers[t].endAt, T0);
  await page.reload(); await page.waitForTimeout(700);
  ck('リロードしても動作中のタイマーが続く（終了時刻はそのまま）',
    await stOf(T0) === 'run' && await page.evaluate(t => activeTimers[t].endAt, T0) === endAt
    && await page.locator('#timer-dock .dock-chip').count() === 1
    && /^0[0-5]:\d\d$/.test(await page.locator('#disp-' + T0).innerText()));
  await page.evaluate(t => {
    const o = JSON.parse(localStorage.getItem('recipe_timers')); o[t].endAt = Date.now() - 5000;
    localStorage.setItem('recipe_timers', JSON.stringify(o));
  }, T0);
  await page.reload(); await page.waitForTimeout(700);
  ck('閉じている間に終わったタイマーは「完了」で出る',
    await stOf(T0) === 'done' && await page.locator('#timer-dock .dock-chip.is-done').count() === 1);
  await page.click('#timer-dock .dock-chip.is-done');
  await page.click('#btn-' + T0);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(400);
  await page.click('#btn-history'); await page.waitForTimeout(300);
  const topEl = await page.evaluate(() => {
    const b = document.querySelector('#timer-dock .dock-chip').getBoundingClientRect();
    const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return e && e.closest('.dock-chip') ? 'dock' : (e && (e.id || e.className));
  });
  ck('履歴パネルを開いていてもフローティングは前面にある', topEl === 'dock', topEl);
  await page.click('#timer-dock .dock-chip'); await page.waitForTimeout(900);
  const stp = await page.locator('#r-step-0-1').boundingBox();
  ck('フローティングをタップすると、開いている画面を閉じてその手順まで移動する',
    await page.locator('#history-panel.open').count() === 0 && stp.y >= 0 && stp.y + stp.height <= 720
    && await page.locator('#r-step-0-1.step-flash').count() === 1, stp);
  ck('画面を閉じると積んだ履歴も戻る', await depthNow() === 0, await depthNow());
  await page.click('#rst-' + T0);

  // ---- 3-1 保存レシピのタイマー（_id で識別・画面を閉じても完了） ----
  await page.click('#r-recipe-card-0 .btn-keep'); await page.waitForTimeout(400);
  await page.click('#r-recipe-card-1 .btn-keep'); await page.waitForTimeout(400);
  const hist3 = await histNow();
  const idA = hist3.find(h => h.title_ja === '鶏の照り焼き')._id, idB = hist3.find(h => h.title_ja === 'にんじんサラダ')._id;
  const openKept = async (txt) => {
    await page.click('#btn-history'); await page.waitForTimeout(300);
    await page.locator('.hist-card').filter({ hasText: txt }).click(); await page.waitForTimeout(400);
  };
  await openKept('照り焼き');
  await page.click('#k-step-0-1 .timer-btn'); await page.waitForTimeout(300);
  const kt = await page.evaluate(() => Object.keys(activeTimers).filter(k => k.indexOf('timer-k-') === 0));
  ck('保存レシピのタイマーidには _id が入る', kt.length === 1 && kt[0] === 'timer-k-' + idA + '-1', kt);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('詳細を閉じてもタイマーは続き、フローティングに出る',
    await stOf('timer-k-' + idA + '-1') === 'run' && await page.locator('#timer-dock .dock-chip').count() === 1);
  await openKept('サラダ');
  ck('別の保存レシピを開いても、前のレシピのタイマーは付かない',
    await page.locator('#k-step-0-1 .timer-ctl[data-st="idle"]').count() === 1
    && await page.locator('#timer-dock .dock-chip').count() === 1);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.click('#timer-dock .dock-chip'); await page.waitForTimeout(700);
  ck('詳細を閉じていても、フローティングのタップで該当レシピの手順が開く',
    await page.locator('#kept-modal.open').count() === 1
    && await page.evaluate(id => String(keptOpenId) === String(id), idA) && await page.locator('#k-step-0-1').isVisible());
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.evaluate(() => { window.__beeps = 0; window.beep = function () { window.__beeps++; }; });
  await page.evaluate(t => { activeTimers[t].endAt = Date.now() + 600; }, 'timer-k-' + idA + '-1');
  await page.waitForTimeout(1500);
  ck('画面を閉じていても、終わったら音と完了表示が出る',
    await page.evaluate(() => window.__beeps) === 1 && await page.locator('#timer-dock .dock-chip.is-done').count() === 1);
  await page.click('#timer-dock .dock-chip.is-done'); await page.waitForTimeout(200);
  await openKept('照り焼き');
  await page.click('#k-step-0-1 .timer-btn'); await page.waitForTimeout(300);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).locator('.hist-del').click(); await page.waitForTimeout(400);
  ck('履歴から消したレシピのタイマーも片付く',
    await page.locator('#timer-dock .dock-chip').count() === 0
    && !(await page.evaluate(() => Object.keys(activeTimers).some(k => k.indexOf('timer-k-') === 0))));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);

  // ---- 3-4 保存レシピの更新: 人数は保存時のもの。取り消しもできる ----
  await page.evaluate(id => {
    const h = JSON.parse(localStorage.getItem('recipe_history')); const e = h.find(x => x._id === id);
    e._context = Object.assign({}, e._context, { servings: 4 }); localStorage.setItem('recipe_history', JSON.stringify(h));
  }, idB);
  await page.reload(); await page.waitForTimeout(600);
  await openKept('サラダ');
  await page.click('#k-recipe-card-0 .chat-toggle'); await page.waitForTimeout(200);
  await page.locator('#k-chat-chips-0 .chat-chip').first().click(); await page.waitForTimeout(700);
  await page.click('#k-chat-rewrite-bar-0 button'); await page.waitForTimeout(700);
  const rbK = rewBodies[rewBodies.length - 1];
  ck('保存レシピの更新には、保存時の人数（4人）を送る', rbK && rbK.servings === 4, rbK && rbK.servings);
  ck('保存レシピにも「更新前に戻す」が出て、履歴にも更新が入る',
    await page.locator('#k-recipe-card-0 .btn-undo-update').count() === 1
    && (await histNow()).find(h => h._id === idB).steps_ja[0] === '更新手順1');
  await page.click('#k-recipe-card-0 .btn-undo-update'); await page.waitForTimeout(300);
  const hB = (await histNow()).find(h => h._id === idB);
  ck('取り消すと履歴の内容も会話の反映位置も元に戻る',
    hB.steps_ja[0].includes('下準備') && (hB._chatApplied || 0) === 0
    && await page.locator('#k-chat-rewrite-bar-0').evaluate(e => getComputedStyle(e).display !== 'none'), hB);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);

  // ---- 3-2 調理モード ----
  const cookBtn = page.locator('#r-recipe-card-0 .btn-cook');
  ck('カードに調理モードのボタンがある（44px以上）', await cookBtn.count() === 1 && (await cookBtn.boundingBox()).height >= 44);
  const wl0 = await page.evaluate(() => window.__wl.req);
  await cookBtn.click(); await page.waitForTimeout(400);
  const cz = await page.evaluate(() => { const p = document.getElementById('cook-panel'), b = p.getBoundingClientRect();
    return { open: p.classList.contains('open'), z: getComputedStyle(p).zIndex, w: b.width, h: b.height }; });
  ck('調理モードは全画面（z-index 130）で開く', cz.open && cz.z === '130' && cz.w === 1280 && cz.h === 720, cz);
  ck('開くと画面ロックを取得する', await page.evaluate(() => window.__wl.req) > wl0);
  ck('最初は材料チェックリスト', await page.locator('#cook-main .ing-row').count() === 3
    && /^材料 \d\/3$/.test(await page.locator('#cook-prog').innerText()) && await page.locator('#cook-prev').isDisabled());
  const p0 = parseInt((await page.locator('#cook-prog').innerText()).match(/\d/)[0], 10);
  await page.locator('#cook-main .ing-row:not(.is-have) .ing-main').first().click();
  ck('材料をタップすると進捗が進む', (await page.locator('#cook-prog').innerText()) === '材料 ' + (p0 + 1) + '/3');
  const nb = await page.locator('#cook-next').boundingBox(), pb = await page.locator('#cook-prev').boundingBox();
  ck('「前へ」「次へ」は56px以上の大ボタン', nb.height >= 56 && pb.height >= 56, { nb, pb });
  await page.click('#cook-next'); await page.waitForTimeout(150);
  const fsz = await page.locator('.cook-step').evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  ck('手順は1つずつ大きな文字（20px以上）で出て、進捗は「1 / 3」',
    fsz >= 20 && (await page.locator('.cook-step').innerText()).includes('下準備')
    && (await page.locator('#cook-prog').innerText()) === '1 / 3' && await page.locator('#cook-prev').isEnabled(), fsz);
  await page.click('#cook-next'); await page.waitForTimeout(150);
  ck('タイマーのある手順では、その場にタイマーが出る', await page.locator('#cm-btn-' + T0).count() === 1);
  await page.click('#cm-btn-' + T0); await page.waitForTimeout(1100);
  ck('調理モードのタイマーが動き、カード側も同じ状態',
    /^0[45]:\d\d$/.test(await page.locator('#cm-disp-' + T0).innerText()) && await stOf(T0) === 'run');
  const dkb = await page.locator('#timer-dock .dock-chip').first().boundingBox(), nbb = await page.locator('#cook-next').boundingBox();
  ck('調理モード中、フローティングは「次へ」に重ならない', dkb.y >= nbb.y + nbb.height - 1, { dkb, nbb });
  await page.click('#cook-prev'); await page.waitForTimeout(150);
  await page.click('#timer-dock .dock-chip'); await page.waitForTimeout(250);
  ck('調理モード中にフローティングをタップすると、その手順へ進む', (await page.locator('#cook-prog').innerText()) === '2 / 3');
  ck('現在位置が保存される', await page.evaluate(() => JSON.parse(localStorage.getItem('recipe_state')).cook['0']) === 2);
  await page.click('#cm-rst-' + T0);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('閉じると画面ロックを手放す（タイマーが動いていなければ）',
    await page.locator('#cook-panel.open').count() === 0 && await page.evaluate(() => window.__wl.rel) >= 1);
  ck('調理モードで付けた「用意済み」がカードにも反映される',
    await page.locator('#r-recipe-card-0 .ing-row.is-have').count() === p0 + 1);
  await page.reload(); await page.waitForTimeout(600);
  await page.click('#r-recipe-card-0 .btn-cook'); await page.waitForTimeout(300);
  ck('リロード後も、続きの手順から再開できる', (await page.locator('#cook-prog').innerText()) === '2 / 3');
  await page.goBack(); await page.waitForTimeout(500);
  ck('スマホの「戻る」で調理モードが閉じる', await page.locator('#cook-panel.open').count() === 0 && await depthNow() === 0);
  await page.click('#r-recipe-card-0 .btn-cook'); await page.waitForTimeout(300);
  await page.click('#cook-next'); await page.waitForTimeout(150);
  ck('最後の手順の「次へ」は「完成」になる', (await page.locator('#cook-next').innerText()).includes('完成')
    && (await page.locator('#cook-prog').innerText()) === '3 / 3');
  await page.click('#cook-next'); await page.waitForTimeout(400);
  ck('「完成」で閉じ、位置は最初に戻る',
    await page.locator('#cook-panel.open').count() === 0
    && await page.evaluate(() => JSON.parse(localStorage.getItem('recipe_state')).cook['0']) === 0
    && (await page.locator('#toast').innerText()).includes('おつかれさま'));

  // ---- 375px幅での見た目 ----
  await page.setViewportSize({ width: 375, height: 667 });
  await page.waitForTimeout(200);
  await page.click('#btn-' + T0); await page.waitForTimeout(500);
  await page.click('#r-recipe-card-0 .btn-cook'); await page.waitForTimeout(300);
  await page.click('#cook-next'); await page.click('#cook-next'); await page.waitForTimeout(200);
  const m375 = await page.evaluate(() => {
    const r = id => document.getElementById(id).getBoundingClientRect();
    const d = document.querySelector('#timer-dock .dock-chip').getBoundingClientRect();
    return { navBottom: Math.round(r('cook-next').bottom), navRight: Math.round(r('cook-next').right), dockTop: Math.round(d.top),
      dockBottom: Math.round(d.bottom), h: window.innerHeight, w: window.innerWidth,
      ctlOver: document.querySelector('.cook-timer .timer-ctl').scrollWidth > document.querySelector('.cook-timer .timer-ctl').clientWidth + 1,
      step: Math.round(document.querySelector('.cook-step').getBoundingClientRect().bottom) };
  });
  ck('375px: 調理モードの下ボタンとフローティングが画面内で重ならない',
    m375.navBottom <= m375.dockTop && m375.dockBottom <= m375.h && m375.navRight <= m375.w && !m375.ctlOver, m375);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  const c375 = await page.evaluate(t => {
    const c = document.querySelector('#r-step-0-1 .timer-ctl'), card = c.closest('.recipe-card');
    const row = document.querySelector('#r-recipe-card-0 .ing-row'), amt = row.querySelector('.ing-amt').getBoundingClientRect();
    return { over: c.scrollWidth > c.clientWidth + 1, inCard: c.getBoundingClientRect().right <= card.getBoundingClientRect().right,
      amtIn: amt.right <= row.getBoundingClientRect().right + 1, doc: document.documentElement.scrollWidth <= window.innerWidth };
  }, T0);
  ck('375px: カード内のタイマー操作・材料の分量がはみ出さず、横スクロールも出ない',
    !c375.over && c375.inCard && c375.amtIn && c375.doc, c375);
  await page.click('#rst-' + T0);
  await page.setViewportSize({ width: 1280, height: 720 });
  ck('Phase 3: 全体でJSエラーなし', errors.length === 0, errors);

  // =====================================================================
  // Phase 4: 履歴・買い物リスト
  // =====================================================================
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await page.evaluate(() => localStorage.clear());
  errors.length = 0;
  let dlg4 = 0; page.on('dialog', d => { dlg4++; d.dismiss(); });
  const shopReqs = [], tlReqs = [];
  page.on('request', r => {
    if (r.url().includes('/api/shopping-list')) shopReqs.push(JSON.parse(r.postData() || '{}'));
    if (r.url().includes('/api/timeline')) tlReqs.push(JSON.parse(r.postData() || '{}'));
  });
  const SL = { list: { categories: [
    { name: '野菜', items: [
      { name: '長ねぎ', amount: '1本', used_in: ['鶏の照り焼き'] },
      { name: 'にんじん', amount: '2本', used_in: ['にんじんサラダ'] },
      { name: '玉ねぎ', amount: '1個', used_in: [] }] },
    { name: '調味料', items: [{ name: 'みりん', amount: '大さじ2', used_in: [] }] }],
    have_at_home: [{ name: '醤油', amount: '大さじ2' }], notes: ['まとめ買い推奨'] } };
  let slMode = 'ok';
  await page.route('**/api/shopping-list', route => slMode === 'err'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '失敗テスト' }) })
    : route.fulfill({ contentType: 'application/json', body: JSON.stringify(SL) }));
  await page.reload(); await page.waitForTimeout(500);
  ck('Phase 4: 初期化でJSエラーなし', errors.length === 0, errors);
  await page.fill('#ingredient-input', '鶏もも肉'); await page.press('#ingredient-input', 'Enter');
  await page.click('#btn-suggest');
  await page.waitForSelector('#results .recipe-card', { timeout: 10000 });
  await page.waitForTimeout(600);
  await page.click('#r-recipe-card-0 .btn-keep'); await page.waitForTimeout(400);
  await page.click('#r-recipe-card-1 .btn-keep'); await page.waitForTimeout(400);

  // ---- 4-1 履歴の削除: 確認ダイアログなしで即削除。「元に戻す」で元の位置へ ----
  const titles0 = (await histNow()).map(h => h.title_ja);
  await page.click('#btn-history'); await page.waitForTimeout(300);
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).locator('.hist-del').click(); await page.waitForTimeout(300);
  ck('削除は確認ダイアログなしで即実行される',
    dlg4 === 0 && await page.locator('.hist-card').count() === 1 && (await histNow()).length === 1, dlg4);
  ck('削除のトーストに「元に戻す」が付く',
    (await page.locator('#toast').innerText()).includes('削除しました')
    && (await page.locator('#toast .toast-action').innerText()) === '元に戻す');
  await page.click('#toast .toast-action'); await page.waitForTimeout(300);
  ck('「元に戻す」で履歴の元の位置に戻る',
    await page.locator('.hist-card').count() === 2 && (await histNow()).map(h => h.title_ja).join() === titles0.join(),
    (await histNow()).map(h => h.title_ja));

  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).locator('.hist-del').click(); await page.waitForTimeout(300);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('削除すると、提案カードは未決定の表示に戻る', await page.locator('#r-recipe-card-0.is-decided').count() === 0);
  await page.click('#toast .toast-action'); await page.waitForTimeout(300);
  ck('元に戻すと、提案カードも決定済みの表示に戻る',
    await page.locator('#r-recipe-card-0.is-decided').count() === 1 && (await histNow()).length === 2);

  await openKept('照り焼き');
  await page.click('#k-step-0-1 .timer-btn'); await page.waitForTimeout(300);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);   // 履歴へ戻る
  const idA4 = (await histNow()).find(h => h.title_ja === '鶏の照り焼き')._id;
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).locator('.hist-del').click(); await page.waitForTimeout(300);
  ck('削除すると、そのレシピのタイマーも片付く',
    !(await page.evaluate(() => Object.keys(activeTimers).some(k => k.indexOf('timer-k-') === 0))));
  await page.click('#toast .toast-action'); await page.waitForTimeout(400);
  ck('元に戻すと、そのレシピのタイマーも戻る',
    await page.evaluate(t => !!activeTimers[t], 'timer-k-' + idA4 + '-1')
    && await page.locator('#timer-dock .dock-chip').count() === 1);
  await page.evaluate(() => dropTimersOf('k'));
  ck('4-1 の操作でダイアログは一度も出ない', dlg4 === 0, dlg4);

  // ---- 4-4 コピーは「表示中のN件」 ----
  ck('コピーボタンは「表示中のN件をコピー」', (await page.locator('#hist-copy-btn').innerText()).includes('表示中の2件をコピー'));
  await page.fill('#hist-search', 'サラダ'); await page.waitForTimeout(200);
  ck('絞り込むと、ボタンの件数も変わる', (await page.locator('#hist-copy-btn').innerText()).includes('表示中の1件をコピー'));
  await page.evaluate(() => { window.__copied = []; window.copyText = function (t, cb) { window.__copied.push(t); if (cb) cb(); }; });
  await page.click('#hist-copy-btn'); await page.waitForTimeout(200);
  const cp = await page.evaluate(() => window.__copied);
  ck('コピーされるのは表示中の履歴だけ',
    cp.length === 1 && cp[0].includes('にんじんサラダ') && !cp[0].includes('照り焼き')
    && (await page.locator('#toast').innerText()).includes('1件をコピーしました'), cp);
  await page.fill('#hist-search', 'zzzz'); await page.waitForTimeout(200);
  ck('該当なしではコピーボタンが押せない', await page.locator('#hist-copy-btn').isDisabled());
  await page.fill('#hist-search', ''); await page.waitForTimeout(200);
  ck('絞り込みを外すと全件に戻る', (await page.locator('#hist-copy-btn').innerText()).includes('表示中の2件をコピー'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);

  // ---- 4-3 買い物リスト: 保存・チェック・並び替え・作り直し ----
  await page.evaluate(() => { localStorage.removeItem('recipe_shopping'); localStorage.removeItem('recipe_timeline_cache'); });
  ck('まだ作っていないときは、ヘッダーの🛒でトーストが出る',
    await (async () => {
      await page.click('#btn-shopping'); await page.waitForTimeout(250);
      return (await page.locator('#toast').innerText()).includes('まだ買い物リストがありません')
        && await page.locator('#shopping-panel.open').count() === 0;
    })());
  const slNames = async () => (await page.locator('#shopping-body .sl-cat:not(.sl-have)').first()
    .locator('.sl-item .nm').allInnerTexts()).map(t => t.split('\n')[0]);
  const n0 = shopReqs.length;
  await page.click('#multi-bar >> text=🛒 買い物'); await page.waitForTimeout(500);
  ck('買い物リストを作ると、作成日時と「🔄 作り直す」が出る',
    shopReqs.length === n0 + 1 && shopReqs[n0].recipes.length === 2
    && (await page.locator('#shopping-body .cache-meta').innerText()).includes('作成')
    && (await page.locator('#sl-regen').innerText()).includes('作り直す'));
  ck('作ったリストが端末に保存される', await page.evaluate(() => {
    const c = JSON.parse(localStorage.getItem('recipe_shopping') || '{}');
    return Object.keys(c.items || {}).length === 1 && !!c.last && c.items[c.last].d.categories.length === 2;
  }));
  const rowM = await page.evaluate(() => {
    const l = document.querySelector('#shopping-body label.sl-item'), i = l.querySelector('input').getBoundingClientRect();
    return { rowH: Math.round(l.getBoundingClientRect().height), w: Math.round(i.width), h: Math.round(i.height) };
  });
  ck('買い物リストは行が44px以上で、チェックは22px角', rowM.rowH >= 44 && rowM.w === 22 && rowM.h === 22, rowM);
  ck('はじめの並びは作成順', (await slNames()).join() === '長ねぎ,にんじん,玉ねぎ', await slNames());
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.click('#multi-bar >> text=🛒 買い物'); await page.waitForTimeout(120);
  ck('同じ組み合わせは通信せずに即表示される',
    shopReqs.length === n0 + 1 && (await page.locator('#shopping-body').innerText()).includes('玉ねぎ'));
  await page.locator('#shopping-body .sl-item').filter({ hasText: '長ねぎ' }).locator('.amt').click(); await page.waitForTimeout(200);
  ck('行のどこ（分量）をタップしてもチェックでき、チェック済みはカテゴリの下へ移る',
    (await slNames()).join() === 'にんじん,玉ねぎ,長ねぎ' && await page.locator('#shopping-body .sl-item.checked').count() === 1,
    await slNames());
  await page.locator('#shopping-body .sl-item').filter({ hasText: 'にんじん' }).locator('.nm').click(); await page.waitForTimeout(200);
  ck('チェック済みの中でも元の並びが保たれる', (await slNames()).join() === '玉ねぎ,長ねぎ,にんじん', await slNames());
  ck('他のカテゴリの並びは変わらない',
    (await page.locator('#shopping-body .sl-cat:not(.sl-have)').nth(1).locator('.nm').first().innerText()).includes('みりん'));
  ck('チェック状態が保存される', await page.evaluate(() => {
    const c = JSON.parse(localStorage.getItem('recipe_shopping')), e = c.items[c.last];
    return !!e.checks['長ねぎ'] && !!e.checks['にんじん'] && !e.checks['玉ねぎ'];
  }));
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.reload(); await page.waitForTimeout(600);
  await page.click('#btn-shopping'); await page.waitForTimeout(300);
  ck('リロードしたあとも、ヘッダーの🛒からチェック付きのまま開き直せる（通信なし）',
    shopReqs.length === n0 + 1 && (await slNames()).join() === '玉ねぎ,長ねぎ,にんじん'
    && await page.locator('#shopping-body input:checked').count() === 2, await slNames());
  await page.click('#sl-regen'); await page.waitForTimeout(500);
  ck('「🔄 作り直す」で作り直す（チェックは引き継ぐ）',
    shopReqs.length === n0 + 2 && shopReqs[n0 + 1].recipes.length === 2 && shopReqs[n0 + 1].servings >= 1
    && Array.isArray(shopReqs[n0 + 1].have)
    && (await slNames()).join() === '玉ねぎ,長ねぎ,にんじん' && await page.locator('#shopping-body input:checked').count() === 2);
  ck('Phase 4: ここまでJSエラーなし', errors.length === 0, errors);
  slMode = 'err';
  await page.click('#sl-regen'); await page.waitForTimeout(500);
  ck('作り直しに失敗しても、今のリストは残り、ボタンも押せる',
    (await slNames()).join() === '玉ねぎ,長ねぎ,にんじん' && (await page.locator('#toast').innerText()).includes('失敗テスト')
    && await page.locator('#sl-regen').isEnabled());
  slMode = 'ok';
  errors.length = 0;   // わざと返した500のログを、以降の判定から外す
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);

  // 履歴から作る買い物リスト（_id がキー）も保存される。材料が変わったら別のリストになる
  await page.click('#btn-history'); await page.waitForTimeout(300);
  await page.locator('.hist-check').nth(0).check(); await page.locator('.hist-check').nth(1).check();
  const n1 = shopReqs.length;
  await page.click('#hist-bar >> text=🛒 買い物リスト'); await page.waitForTimeout(500);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.click('#hist-bar >> text=🛒 買い物リスト'); await page.waitForTimeout(200);
  ck('履歴から作る買い物リストも保存され、2回目は通信しない', shopReqs.length === n1 + 1, shopReqs.length - n1);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.evaluate(() => { keptDishes[0].ingredients_ja = keptDishes[0].ingredients_ja.concat(['追加材料 1個']); });
  await page.click('#hist-bar >> text=🛒 買い物リスト'); await page.waitForTimeout(500);
  ck('レシピの材料が変わると、別のリストとして作り直される', shopReqs.length === n1 + 2, shopReqs.length - n1);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.click('#hist-bar >> text=解除'); await page.waitForTimeout(200);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);

  // ---- 4-3 並行調理タイムラインも同じ仕組みで保存 ----
  const t0 = tlReqs.length;
  await page.click('#multi-bar >> text=⏱ 段取り'); await page.waitForTimeout(500);
  ck('並行調理を作ると、作成日時と「🔄 作り直す」が出る',
    tlReqs.length === t0 + 1 && (await page.locator('#timeline-body').innerText()).includes('コンロ2口')
    && (await page.locator('#tl-regen').innerText()).includes('作り直す'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.click('#multi-bar >> text=⏱ 段取り'); await page.waitForTimeout(120);
  ck('同じ組み合わせは通信せずに即表示される',
    tlReqs.length === t0 + 1 && (await page.locator('#timeline-body').innerText()).includes('コンロ2口'));
  await page.click('#tl-regen'); await page.waitForTimeout(500);
  ck('タイムラインも「🔄 作り直す」で作り直せる',
    tlReqs.length === t0 + 2 && (await page.locator('#timeline-body').innerText()).includes('コンロ2口'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);

  // ---- 4-2 見出し・選択バーの固定 / 幅560px未満は全画面 ----
  await page.evaluate(() => {
    const l = JSON.parse(localStorage.getItem('recipe_history') || '[]');
    for (let i = 0; i < 30; i++) l.push({ _id: 'bulk' + i, title_ja: '長い履歴の料理' + i, cook_time_min: 10, difficulty: '簡単',
      _keptAtISO: new Date(Date.now() - (i + 1) * 60000).toISOString(),
      _context: { ingredients: ['鶏もも肉'], servings: 2 }, ingredients_ja: ['材料 1個'], steps_ja: ['手順1'] });
    localStorage.setItem('recipe_history', JSON.stringify(l));
  });
  await page.reload(); await page.waitForTimeout(600);
  await page.click('#btn-history'); await page.waitForTimeout(300);
  await page.evaluate(() => { document.getElementById('history-panel').scrollTop = 900; });
  await page.waitForTimeout(150);
  const hs = await page.evaluate(() => {
    const r = document.querySelector('#history-panel .panel-head').getBoundingClientRect(), ov = document.getElementById('history-panel');
    return { top: Math.round(r.top), h: Math.round(r.height), st: ov.scrollTop, sh: ov.scrollHeight, vh: innerHeight };
  });
  ck('履歴が長くても、スクロール中は見出し（✕）が上に固定される', hs.st > 500 && hs.top === 0 && hs.h >= 44 && hs.sh > hs.vh * 2, hs);
  await page.click('#history-panel .panel-close'); await page.waitForTimeout(250);
  ck('スクロールした位置からでも✕で閉じられる', await page.locator('#history-panel.open').count() === 0);

  await page.click('#btn-history'); await page.waitForTimeout(300);
  await page.locator('.hist-check').nth(0).check(); await page.waitForTimeout(150);
  const bb = await page.evaluate(() => {
    const b = document.getElementById('hist-bar').getBoundingClientRect(), ov = document.getElementById('history-panel');
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), vh: innerHeight, st: ov.scrollTop, sh: ov.scrollHeight,
      cls: document.body.classList.contains('has-histbar') };
  });
  ck('選択バーは、リストの先頭にいても画面の下に固定される',
    bb.st === 0 && bb.top >= 0 && bb.bottom <= bb.vh && bb.bottom >= bb.vh - 24 && bb.sh > bb.vh * 2 && bb.cls, bb);
  await page.evaluate(() => { const o = document.getElementById('history-panel'); o.scrollTop = o.scrollHeight; });
  await page.waitForTimeout(150);
  const be = await page.evaluate(() => {
    const b = document.getElementById('hist-bar').getBoundingClientRect(), f = document.querySelector('#history-panel .panel-foot').getBoundingClientRect();
    return { bBottom: Math.round(b.bottom), fTop: Math.round(f.top), fBottom: Math.round(f.bottom), vh: innerHeight };
  });
  ck('一番下までスクロールしても、選択バーが下のコピー等のボタンに重ならない', be.bBottom <= be.fTop && be.fBottom <= be.vh, be);
  await page.evaluate(() => showToast('重なりテスト', { action: '元に戻す', duration: 6000, onAction: function () {} }));
  await page.waitForTimeout(350);
  const tb = await page.evaluate(() => {
    const t = document.getElementById('toast').getBoundingClientRect(), b = document.getElementById('hist-bar').getBoundingClientRect();
    return { tBottom: Math.round(t.bottom), bTop: Math.round(b.top) };
  });
  ck('選択バーが出ている間、トーストはバーの上に出る', tb.tBottom <= tb.bTop, tb);

  // 動作中のタイマー（フローティング）があっても、バー・トーストが重ならない
  await page.evaluate(() => { document.getElementById('history-panel').scrollTop = 0; });
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).click(); await page.waitForTimeout(400);
  await page.click('#k-step-0-1 .timer-btn'); await page.waitForTimeout(300);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.evaluate(() => showToast('重なりテスト', { action: '元に戻す', duration: 6000, onAction: function () {} }));
  await page.waitForTimeout(350);
  const db = await page.evaluate(() => {
    const r = s => Math.round(document.querySelector(s).getBoundingClientRect().top), q = s => Math.round(document.querySelector(s).getBoundingClientRect().bottom);
    return { barBottom: q('#hist-bar'), dockTop: r('#timer-dock .dock-chip'), toastBottom: q('#toast'), barTop: r('#hist-bar'),
      shown: document.getElementById('hist-bar').classList.contains('show') };
  });
  ck('動作中タイマーの表示・選択バー・トーストが上下に重ならない',
    db.shown && db.barBottom <= db.dockTop && db.toastBottom <= db.barTop, db);
  await page.evaluate(() => dropTimersOf('k'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ck('履歴を閉じると、トースト位置の補正も外れる', !(await page.evaluate(() => document.body.classList.contains('has-histbar'))));

  // 375px: パネルは全画面
  await page.setViewportSize({ width: 375, height: 667 }); await page.waitForTimeout(250);
  await page.click('#btn-history'); await page.waitForTimeout(300);
  const fs = await page.evaluate(() => {
    const p = document.querySelector('#history-panel .panel'), r = p.getBoundingClientRect(), cs = getComputedStyle(p), ov = document.getElementById('history-panel');
    return { left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height), br: cs.borderTopLeftRadius, bw: cs.borderTopWidth,
      vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth, ovOver: ov.scrollWidth > ov.clientWidth };
  });
  ck('幅560px未満では、履歴パネルが全画面（余白・角丸・枠なし）',
    fs.left === 0 && fs.right === fs.vw && fs.br === '0px' && fs.bw === '0px' && fs.h >= fs.vh, fs);
  ck('375px: 履歴パネルで横スクロールが出ない', fs.sw <= 375 && !fs.ovOver, fs);
  await page.evaluate(() => { document.getElementById('history-panel').scrollTop = 800; });
  await page.locator('.hist-check').nth(0).check(); await page.waitForTimeout(200);
  const s375 = await page.evaluate(() => {
    const h = document.querySelector('#history-panel .panel-head').getBoundingClientRect(), b = document.getElementById('hist-bar').getBoundingClientRect();
    return { headTop: Math.round(h.top), headH: Math.round(h.height), barBottom: Math.round(b.bottom), barH: Math.round(b.height), barRight: Math.round(b.right), vw: innerWidth, vh: innerHeight };
  });
  ck('375px: 見出しは上、選択バーは下に固定され、画面からはみ出さない',
    s375.headTop === 0 && s375.headH >= 44 && s375.barBottom <= s375.vh && s375.barBottom >= s375.vh - 24
    && s375.barRight <= s375.vw && s375.barH < 130, s375);
  await page.evaluate(() => showToast('重なりテスト', { action: '元に戻す', duration: 6000, onAction: function () {} }));
  await page.waitForTimeout(350);
  ck('375px: トーストが選択バーに重ならない', await page.evaluate(() =>
    document.getElementById('toast').getBoundingClientRect().bottom <= document.getElementById('hist-bar').getBoundingClientRect().top + 0.5));
  await page.click('#hist-bar >> text=解除'); await page.waitForTimeout(200);
  await page.locator('.hist-card').filter({ hasText: '照り焼き' }).click(); await page.waitForTimeout(400);
  await page.evaluate(() => { document.getElementById('kept-modal').scrollTop = 300; });
  await page.waitForTimeout(150);
  const km = await page.evaluate(() => {
    const h = document.querySelector('#kept-modal .panel-head').getBoundingClientRect(), p = document.querySelector('#kept-modal .panel').getBoundingClientRect();
    return { headTop: Math.round(h.top), left: Math.round(p.left), right: Math.round(p.right), vw: innerWidth, sw: document.documentElement.scrollWidth };
  });
  ck('375px: 保存レシピも全画面で、見出しが固定される', km.headTop === 0 && km.left === 0 && km.right === km.vw && km.sw <= 375, km);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await page.click('#btn-shopping'); await page.waitForTimeout(300);
  const sp = await page.evaluate(() => {
    const p = document.querySelector('#shopping-panel .panel').getBoundingClientRect();
    return { left: Math.round(p.left), right: Math.round(p.right), h: Math.round(p.height), vw: innerWidth, vh: innerHeight,
      sw: document.documentElement.scrollWidth, meta: document.querySelector('#shopping-body .cache-meta').getBoundingClientRect().right };
  });
  ck('375px: 買い物リストも全画面で、横にはみ出さない', sp.left === 0 && sp.right === sp.vw && sp.h >= sp.vh && sp.sw <= 375 && sp.meta <= sp.vw, sp);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);

  // 幅600px（560px以上）は、これまでどおり余白と角丸のあるパネル
  await page.setViewportSize({ width: 600, height: 700 }); await page.waitForTimeout(250);
  await page.click('#btn-history'); await page.waitForTimeout(300);
  const w600 = await page.evaluate(() => {
    const p = document.querySelector('#history-panel .panel'), r = p.getBoundingClientRect(), cs = getComputedStyle(p);
    return { left: Math.round(r.left), br: cs.borderTopLeftRadius };
  });
  ck('幅600pxでは、余白と角丸のあるパネルのまま', w600.left > 0 && w600.br !== '0px', w600);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);

  // 履歴が2桁でも、ヘッダーは1行に収まる（360px）
  await page.setViewportSize({ width: 360, height: 640 }); await page.waitForTimeout(250);
  const h360 = await page.evaluate(() => {
    const h1 = document.querySelector('.app-header h1');
    return { sw: document.documentElement.scrollWidth, clip: h1.scrollWidth > h1.clientWidth,
      hdrH: Math.round(document.querySelector('.app-header').getBoundingClientRect().height), cnt: document.getElementById('hist-count').textContent };
  });
  ck('360px: 履歴が2桁でも、ヘッダーは1行で横にはみ出さない（🛒・履歴・リセットが並ぶ）',
    h360.sw <= 360 && !h360.clip && h360.hdrH < 44 && /\d{2}/.test(h360.cnt), h360);
  await page.setViewportSize({ width: 1280, height: 720 });
  ck('Phase 4: 全体でJSエラーなし', errors.length === 0, errors);

  await browser.close();
  console.log(R.join('\n'));
  const p = R.filter(r => r.startsWith('PASS')).length;
  console.log('\n' + p + '/' + R.length + ' passed');
  process.exit(p === R.length ? 0 : 1);
})().catch(e => { console.log(R.join('\n')); console.error('TEST CRASH:', e.message); process.exit(1); });
