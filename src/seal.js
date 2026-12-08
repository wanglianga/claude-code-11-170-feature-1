// 170-1 封包见证视图：柜台为袋 LF-014 开启封签 S13 的双见证人本地确认流程。
//
// 沿用基础工程的三件东西：
//   - 基础公告：页头保留“多站失物公告”入口与 LF-014 同一案件编号；
//   - 柜台身份：与 /clerk.html 相同的本地角色模拟（sessionStorage.user='clerk'），
//     未通过身份只显示门控，不动态加载 staff-core、不创建任何内件图片；
//   - 保管记录：封包事件以 type:'seal' 追加进 staff-core 的同一只只追加日志。
//
// 网络/字节不变量（由 tools/verify-seal.mjs 用隔离 Chromium 实测）：
//   1. 见证通过前，页面不请求缩略图、原图、标记图或任何携带内件内容的图片；
//   2. 两位“不同”见证人各自完成本地确认后，才把四张 72×54 纯色标记缩略图插入 DOM
//      （每张响应体 146B，四件合计 584B ≪ 20 KiB 预算）；
//   3. 160×120 完整原图（每张 57803B）只在柜台点击某一件时请求本件一张；
//   4. 重封 S14 后四件仍为“待归属”，开封与重封均不产生领取权。
const app = document.querySelector('#app');

const BAG = 'LF-014';          // 手提袋编号（与封签是两个独立标识）
const SEAL_OPEN = 'S13';       // 见证开封时的当前封签
const SEAL_RESEAL = 'S14';     // 清点完成后的重封封签

// 四件内物元数据：缩略/原图均与题目 fixture.zip 内 dist 资产逐字节一致（SHA-256 见 build.mjs 钉死）。
// marker 为 72×54 缩略图的纯色可核标记，与附件 sheet.png 的四条色带 A→D 一一对应。
const ITEMS = [
  { id: 'A', marker: '#b45535', markerName: '赭红', thumb: '/seal/thumb/A.png', photo: '/seal/photo/A.png',
    photoW: 160, photoH: 120, photoBytes: 57803,
    sha256: 'd96b4aec24f397ac0472432401238ee8251289501c64b7b9e6603969f5a35d1f' },
  { id: 'B', marker: '#196079', markerName: '青蓝', thumb: '/seal/thumb/B.png', photo: '/seal/photo/B.png',
    photoW: 160, photoH: 120, photoBytes: 57803,
    sha256: 'c20fa9b9e855b667bb8a8c3d457fbde8696497961eedc150ae89a6b8a3aa8f94' },
  { id: 'C', marker: '#547c42', markerName: '墨绿', thumb: '/seal/thumb/C.png', photo: '/seal/photo/C.png',
    photoW: 160, photoH: 120, photoBytes: 57803,
    sha256: 'c067bf60561b77f885f97d81264abfcc7d415b80abca3d6ea58a8f84ca1c50e0' },
  { id: 'D', marker: '#b6852c', markerName: '赭黄', thumb: '/seal/thumb/D.png', photo: '/seal/photo/D.png',
    photoW: 160, photoH: 120, photoBytes: 57803,
    sha256: '66b1ee25f9df3361accacf200c4aa2e945088927a7f323d7cd7d615a72cfc3c5' },
];

const SHELL = `
<div class="wrap">
  <nav class="crumbs"><a href="/">多站失物公告（基础公告）</a> · <a href="/clerk.html">柜台交接</a></nav>
  <h1>柜台封包见证</h1>

  <section class="card case-card" aria-label="案件与封签标识">
    <div class="chips">
      <span class="chip chip-bag">手提袋编号 <b id="bag-no">LF-014</b></span>
      <span class="chip chip-seal" id="seal-chip">当前封签 <b id="seal-no">S13</b></span>
    </div>
    <p class="hint">袋号 <b>LF-014</b> 是手提袋的案件编号；封签 <b>S13</b> 是贴在袋口的防拆编号，
      两者分开识别。本次动作是对封签 S13 的开封见证，不是对袋内物品的归属处置。</p>
  </section>

  <section class="card" id="witness-panel" aria-label="双见证人本地确认">
    <h2>两位不同见证人 · 本地确认</h2>
    <p class="hint">两位见证人须为<b>不同人员</b>：各自填写姓名/工号并点击“本地确认”。
      同一人在两个见证位重复签署会被拦截，封袋保持封闭；两位齐备且身份不同后，“开封 S13”才会执行。</p>
    <div class="slots">
      <div class="slot" data-slot="0">
        <label for="w1-name">见证人一 · 姓名/工号</label>
        <input id="w1-name" type="text" autocomplete="off" placeholder="如 W-01 林岚">
        <div>
          <button type="button" id="w1-confirm">本地确认</button>
          <button type="button" id="w1-correct" class="ghost" hidden>更正</button>
        </div>
        <p class="slot-state" id="w1-state">尚未确认</p>
      </div>
      <div class="slot" data-slot="1">
        <label for="w2-name">见证人二 · 姓名/工号</label>
        <input id="w2-name" type="text" autocomplete="off" placeholder="如 W-02 周彻">
        <div>
          <button type="button" id="w2-confirm">本地确认</button>
          <button type="button" id="w2-correct" class="ghost" hidden>更正</button>
        </div>
        <p class="slot-state" id="w2-state">尚未确认</p>
      </div>
    </div>
    <p class="form-msg" id="form-msg" role="alert"></p>
    <div class="actions">
      <button type="button" id="open-btn" disabled>双见证齐备 · 开封 S13</button>
      <output class="status" id="seal-status">保持封闭：等待两位不同见证人完成本地确认</output>
    </div>
  </section>

  <section class="card contents" id="contents" hidden aria-label="袋内四件清点">
    <h2>袋内四件清点 · 缩略标记视图</h2>
    <p class="hint">清点视图先展示每件 72×54 缩略内容（纯色可核标记，与标记对照色带一致）。
      柜台常一眼看四件后离开；也可点击任意一件，<b>仅打开该件</b> 160×120 完整原图核对。</p>
    <div class="item-grid" id="item-grid"></div>
    <div class="contents-actions">
      <button type="button" id="leave-btn" class="ghost">清点完毕 · 离开（不打开原图）</button>
      <button type="button" id="reseal-btn">见证清点完成 · 重封 S14</button>
      <a class="marker-sheet" href="/seal/sheet.png" target="_blank" rel="noopener">打开可核标记对照图 sheet.png</a>
    </div>
    <p class="attribution-note">归属事实：开封 S13 与重封 S14 都只是见证清点/保管动作，
      四件内物始终为 <b>待归属</b>，<b>不代表任何柜台或见证人有权领走</b>；
      归属变更仍以柜台保管记录中“已确认接收”事件为准。</p>
  </section>

  <section class="card receipt" id="receipt" hidden aria-live="polite"></section>

  <section class="card" aria-label="本案保管记录">
    <h2>本案保管记录（只追加日志）</h2>
    <ul class="records" id="seal-records"></ul>
    <p class="hint" style="margin-bottom:0"><a href="/clerk.html">前往柜台交接，在“打开保管历史”中查看同一日志 →</a></p>
  </section>

  <p class="footer-note">本地虚构演练数据 · 图片来自题目附件（四件原图与可核标记）· 所有见证确认均在本浏览器本地完成。</p>
</div>

<dialog id="photo-dialog" aria-label="内件完整原图">
  <div class="dialog-head">
    <h3 id="dialog-title">内件原图</h3>
    <button type="button" id="photo-close" class="ghost">关闭原图</button>
  </div>
  <img id="photo-detail" alt="">
  <p class="photo-meta" id="photo-meta"></p>
</dialog>`;

function mountSealView(app, core) {
  app.innerHTML = SHELL;

  const $ = (id) => document.getElementById(id);
  const els = {
    bagNo: $('bag-no'), sealNo: $('seal-no'), sealChip: $('seal-chip'),
    panel: $('witness-panel'), msg: $('form-msg'), status: $('seal-status'),
    openBtn: $('open-btn'), contents: $('contents'), grid: $('item-grid'),
    leaveBtn: $('leave-btn'), resealBtn: $('reseal-btn'), receipt: $('receipt'),
    records: $('seal-records'), dialog: $('photo-dialog'),
    dialogTitle: $('dialog-title'), detail: $('photo-detail'), photoMeta: $('photo-meta'),
    photoClose: $('photo-close'),
  };

  const state = {
    phase: 'sealed',            // sealed | opened | left | resealed
    slots: [
      { name: '', confirmed: false, at: null },
      { name: '', confirmed: false, at: null },
    ],
    viewedOriginals: [],
  };

  const nowText = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const setMsg = (text, ok = false) => {
    els.msg.textContent = text || '';
    els.msg.classList.toggle('ok', !!ok);
  };

  function renderSlot(i) {
    const slot = document.querySelector(`.slot[data-slot="${i}"]`);
    const s = state.slots[i];
    const input = $(`w${i + 1}-name`);
    const confirmBtn = $(`w${i + 1}-confirm`);
    const correctBtn = $(`w${i + 1}-correct`);
    const stateEl = $(`w${i + 1}-state`);
    slot.classList.toggle('confirmed', s.confirmed);
    input.disabled = s.confirmed;
    confirmBtn.hidden = s.confirmed;
    correctBtn.hidden = !s.confirmed;
    stateEl.textContent = s.confirmed
      ? `✓ 已于 ${s.at} 本地确认：${s.name}`
      : '尚未确认';
  }

  function updateOpenButton() {
    els.openBtn.disabled = !(state.slots[0].confirmed && state.slots[1].confirmed);
  }

  function confirmSlot(i) {
    const input = $(`w${i + 1}-name`);
    const name = input.value.trim();
    if (!name) {
      setMsg(`见证人${i + 1}请先填写姓名/工号，再完成本地确认`);
      input.focus();
      return;
    }
    state.slots[i] = { name, confirmed: true, at: nowText() };
    renderSlot(i);
    updateOpenButton();
    setMsg('', true);
  }

  function correctSlot(i) {
    state.slots[i] = { name: '', confirmed: false, at: null };
    renderSlot(i);
    updateOpenButton();
    setMsg('', true);
    $(`w${i + 1}-name`).focus();
  }

  for (let i = 0; i < 2; i++) {
    $(`w${i + 1}-confirm`).addEventListener('click', () => confirmSlot(i));
    $(`w${i + 1}-correct`).addEventListener('click', () => correctSlot(i));
  }

  function lockWitnessPanel() {
    els.panel.querySelectorAll('input,button').forEach((n) => { n.disabled = true; });
  }

  function renderRecords() {
    const recs = core.sealRecords(BAG);
    els.records.innerHTML = '';
    if (!recs.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = '暂无封包见证记录';
      els.records.append(li);
      return;
    }
    for (const e of recs) {
      const li = document.createElement('li');
      li.dataset.kind = e.kind || 'event';
      li.textContent = `[${(e.at || '').replace('T', ' ').slice(0, 19)}] ${core.describeEvent(e)}`;
      els.records.append(li);
    }
  }

  // 开封成功：此刻才把缩略图元素插入 DOM（图片请求由此发起，此前零内件图片）。
  function renderGrid() {
    els.grid.innerHTML = '';
    for (const it of ITEMS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'item-card';
      card.dataset.item = it.id;
      card.setAttribute('aria-label', `内件 ${it.id}，可核标记 ${it.markerName} ${it.marker}，点击打开本件完整原图`);

      const wrap = document.createElement('span');
      wrap.className = 'thumb-wrap';
      const img = document.createElement('img');
      img.className = 'thumb';
      img.alt = `内件 ${it.id} 的缩略内容与可核标记（${it.markerName} ${it.marker}，72×54）`;
      img.width = 72;
      img.height = 54;
      img.loading = 'eager';
      img.decoding = 'sync';
      img.src = it.thumb;                       // 仅在见证通过后设置 src
      wrap.append(img);

      const meta = document.createElement('span');
      meta.className = 'item-meta';
      meta.innerHTML = `<b>内件 ${it.id}</b>`
        + `<span class="marker-dot" style="background:${it.marker}" title="可核标记色"></span>`
        + `<code>${it.marker}</code><span>${it.markerName}标记</span>`
        + `<span class="open-hint">点击查看本件完整原图（160×120）→</span>`;

      card.append(wrap, meta);
      card.addEventListener('click', () => openOriginal(it));
      els.grid.append(card);
    }
  }

  function openBag() {
    const [w1, w2] = state.slots;
    if (!w1.confirmed || !w2.confirmed) {
      setMsg('两位见证人均须先完成各自的本地确认');
      return;
    }
    if (w1.name === w2.name) {
      // 同一见证重复签：拦截并保持封闭，记录一条审计事件；不渲染任何内件图片。
      setMsg(`两位见证人不能为同一人：“${w1.name}”在两个见证位重复签署无效。`
        + `袋 ${BAG} / 封签 ${SEAL_OPEN} 保持封闭，未展示任何内件。`);
      core.recordSealEvent({
        kind: 'duplicate-reject', bag: BAG, seal: SEAL_OPEN,
        duplicateName: w1.name, status: '同一见证重复签被拦截',
      });
      renderRecords();
      return;
    }

    state.phase = 'opened';
    core.recordSealEvent({
      kind: 'open', bag: BAG, seal: SEAL_OPEN,
      witnesses: [{ slot: 1, name: w1.name }, { slot: 2, name: w2.name }],
      items: ITEMS.map((i) => i.id),
      status: '封包见证开封',
    });

    renderGrid();
    els.contents.hidden = false;
    els.openBtn.disabled = true;
    lockWitnessPanel();
    els.status.textContent = `已凭两位不同见证人（${w1.name} + ${w2.name}）本地确认开封 ${SEAL_OPEN}：`
      + '四件缩略预览已加载；四件内物仍处于待归属。';
    setMsg('');
    renderRecords();
  }
  els.openBtn.addEventListener('click', openBag);

  // 仅打开被点击的那一件完整原图；不预取其他原图。
  function openOriginal(it) {
    if (!state.viewedOriginals.includes(it.id)) state.viewedOriginals.push(it.id);
    els.dialogTitle.textContent = `内件 ${it.id} · 完整原图（本件）`;
    els.photoMeta.textContent = `源文件 ${it.photo} · 源图尺寸 ${it.photoW}×${it.photoH} · `
      + `${it.photoBytes} B · 附件 SHA-256 ${it.sha256.slice(0, 24)}… · 缩略可核标记 ${it.marker}（${it.markerName}）`;
    els.detail.alt = `内件 ${it.id} 完整原图，源尺寸 ${it.photoW}×${it.photoH}`;
    els.detail.onload = () => {
      core.recordSealEvent({
        kind: 'view-original', bag: BAG, seal: SEAL_OPEN, item: it.id,
        naturalWidth: els.detail.naturalWidth, naturalHeight: els.detail.naturalHeight,
        photoBytes: it.photoBytes, sha256: it.sha256, status: `核原图 ${it.id}`,
      });
      renderRecords();
    };
    els.detail.src = it.photo;                  // 点击时才请求本件原图
    if (!els.dialog.open) els.dialog.showModal();
  }
  els.photoClose.addEventListener('click', () => els.dialog.close());
  els.dialog.addEventListener('click', (e) => { if (e.target === els.dialog) els.dialog.close(); });

  // 路径一：一眼看四件后直接离开，不打开任何原图。
  els.leaveBtn.addEventListener('click', () => {
    core.recordSealEvent({
      kind: 'leave', bag: BAG, seal: SEAL_OPEN,
      witnesses: state.slots.map((s, i) => ({ slot: i + 1, name: s.name })),
      thumbnails: ITEMS.map((i) => i.id),
      originalsViewed: [...state.viewedOriginals],
      status: '清点后离开（未打开原图）',
    });
    state.phase = 'left';
    els.contents.hidden = true;
    els.receipt.className = 'card receipt';
    els.receipt.innerHTML = `
      <h2>办理小结 · 已完成清点并离开</h2>
      <p>袋号 <b>${BAG}</b> / 封签 <b>${SEAL_OPEN}</b> 已经两位不同见证人开封，
         四件缩略标记（A ${ITEMS[0].marker}、B ${ITEMS[1].marker}、C ${ITEMS[2].marker}、D ${ITEMS[3].marker}）均已预览稳定。</p>
      <p>本次办理<b>未打开任何完整原图</b>（viewedOriginals = ${state.viewedOriginals.length ? state.viewedOriginals.join(',') : '无'}）。</p>
      <p class="attribution-note">四件内物仍为 <b>待归属</b>；开封与离开均不构成领取或归属转移。</p>
      <p><a class="btn-link" href="/clerk.html">返回柜台交接 / 保管历史 →</a></p>`;
    els.receipt.hidden = false;
    els.status.textContent = '已记录“一眼四件后离开”：未核原图，四件待归属。';
    renderRecords();
  });

  // 路径二收尾：重封 S14，案件保留四件待归属事实。
  function applyResealed(ev, restored = false) {
    const newSeal = ev.newSeal || SEAL_RESEAL;
    els.sealNo.textContent = newSeal;
    els.sealChip.classList.add('sealed-new');
    els.contents.hidden = true;
    els.panel.hidden = true;
    els.receipt.className = 'card receipt resealed';
    const witnessText = Array.isArray(ev.witnesses)
      ? ev.witnesses.map((w) => `${w.slot ? `见证${w.slot} ` : ''}${w.name}`).join(' + ')
      : state.slots.map((s, i) => `见证${i + 1} ${s.name}`).join(' + ');
    const items = Array.isArray(ev.items) && ev.items.length
      ? ev.items.map((i) => `${i.id}（${i.marker || ''} · ${i.attribution}）`).join('、')
      : ITEMS.map((i) => `${i.id}（${i.marker} · 待归属）`).join('、');
    els.receipt.innerHTML = `
      <h2>${restored ? '案件状态已从保管记录恢复' : '已重封 · 封签 ' + newSeal}</h2>
      <p>袋号 <b>${BAG}</b> ：封签由 <b>${ev.oldSeal || SEAL_OPEN}</b> 更换为 <b>${newSeal}</b>
         （${restored ? '刷新/重开页面后依据只追加保管日志恢复' : '两位见证人清点确认后执行重封'}）。</p>
      <p>开封见证：${witnessText}。</p>
      <p>四件内物归属：<b>${items}</b> —— 全部仍为 <b>待归属</b>。</p>
      <p class="attribution-note">${BAG} 的开封（${SEAL_OPEN}）与重封（${newSeal}）都只是见证/保管动作，
         <b>不代表任何人有权领走</b>；本视图不提供领取或出库操作，归属以柜台“已确认接收”记录为准。</p>
      <p><a class="btn-link" href="/clerk.html">查看柜台保管历史 →</a></p>`;
    els.receipt.hidden = false;
    els.status.textContent = `已重封 ${newSeal}：四件内物仍待归属；开封/重封不产生领取权。`;
    state.phase = 'resealed';
    renderRecords();
  }

  els.resealBtn.addEventListener('click', () => {
    const ev = core.recordSealEvent({
      kind: 'reseal', bag: BAG, oldSeal: SEAL_OPEN, newSeal: SEAL_RESEAL,
      witnesses: state.slots.map((s, i) => ({ slot: i + 1, name: s.name })),
      items: ITEMS.map((i) => ({ id: i.id, marker: i.marker, attribution: '待归属' })),
      status: `重封 ${SEAL_RESEAL} · 四件待归属`,
    });
    applyResealed(ev, false);
  });

  // 初始化：渲染空记录；若日志里已有最近一次重封（如刷新后），恢复 S14 待归属事实。
  renderRecords();
  const latest = core.latestSealState(BAG);
  if (latest && latest.kind === 'reseal') {
    applyResealed(latest, true);
  }

  // 供自动化验证读取的只读状态钩子。
  window.__seal = {
    BAG, SEAL_OPEN, SEAL_RESEAL, ITEMS,
    get phase() { return state.phase; },
    snapshot: () => ({
      phase: state.phase,
      slots: state.slots.map((s) => ({ name: s.name, confirmed: s.confirmed })),
      viewedOriginals: [...state.viewedOriginals],
      records: core.sealRecords(BAG),
    }),
  };
}

// 柜台身份门控：与 /clerk.html 同一套本地角色模拟；未通过时只渲染门控，
// 不动态加载 staff-core、不创建任何内件图片。提供一键本地进入，便于真实浏览器操作。
function mountGate(app) {
  app.innerHTML = `
    <div class="gate">
      <h1>封包见证 · 需要柜台身份</h1>
      <p class="hint">封包见证是柜台办理动作，沿用柜台页的本地角色模拟（无真实账号）。</p>
      <p>在浏览器控制台执行 <code>sessionStorage.setItem('user','clerk')</code> 后刷新，
         或直接点击下方按钮以柜台演练身份进入本页。</p>
      <button type="button" id="assume-clerk">以柜台演练身份进入</button>
      <p class="footer-note"><a href="/">返回多站失物公告</a> · <a href="/clerk.html">柜台交接</a></p>
    </div>`;
  app.querySelector('#assume-clerk').addEventListener('click', () => {
    sessionStorage.setItem('user', 'clerk');
    location.reload();
  });
}

// 身份分发放在所有常量与函数声明之后：clerk 会话才动态加载保管核心并挂载见证视图。
const user = sessionStorage.getItem('user') || 'public';
if (user !== 'clerk') {
  mountGate(app);
} else {
  const core = await import('/staff-core.js');   // 200ms 延迟资产，身份通过后才加载
  mountSealView(app, core);
}
