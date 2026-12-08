// 170-1 封包见证 · 隔离 Chromium 冷开全流程验证。
//
// 覆盖题面要求的完整办理链：
//   S0 身份门控（无 clerk 会话 → 门控 + 一键本地进入）
//   S1 同一见证重复签 → 仍封闭、零内件图片请求
//   S2 冷开 → 先重复签被拦 → 换第二位不同见证开封 → 四件缩略稳定
//      （累计图片响应体 ≤ 20 KiB）→ 记录请求批次/缩略可核内容 → 不打开原图直接离开
//   S3 冷开 → 两位不同见证开封 → 只开 C 原图（核对字节哈希/160×120/像素指纹）
//      → 重封 S14 → 刷新后待归属事实恢复 → 柜台保管历史可见封包记录
//
// 用法: node tools/verify-seal.mjs
//   脚本会先执行 `node build.mjs` 重建 dist（哈希钉死附件资产），再启动 serve.py。
// 产出:
//   verification/seal-verify-summary.json   全部断言 + 网络/渲染/三段消耗记录
//   verification/seal-<scenario>.har       每场景完整 HAR
//   verification/shots/01..06-*.png         关键渲染截图
// 任一断言失败：进程退出码非零。
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import {
  loadPlaywright, startServer, collectResources, newHarContext, repoRoot,
} from './common.mjs';

const ROOT = repoRoot();
const DIST = path.join(ROOT, 'dist');
const SERVE = path.join(ROOT, 'serve.py');
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(ROOT, 'verification');
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const BUDGET_BYTES = 20 * 1024;           // 进入页面 → 四件预览稳定 的图片响应体上限
const THUMB_BYTES = 146;                  // 附件每张缩略 PNG 的响应体字节
const PHOTO_BYTES = 57803;                // 附件每张原图 PNG 的响应体字节

// 与 build.mjs / fixture《版本索引.json》一致的资产 SHA-256。
const PIN = {
  '/seal/sheet.png': 'e8b2e83fcb64fbaa99d39c2488077c752e88890b40a6b425947d0041c5b5d4b1',
  '/seal/thumb/A.png': '90eee04628f4fda0444a2c925a77638b0de1e42dc61bf6d75438aebd937a3b46',
  '/seal/thumb/B.png': '787c1de56a4f4604757dbc5f017643b3388b4a03bdd7239324e521a92f8a613a',
  '/seal/thumb/C.png': '59609230f0c4fbc3490d4ae4cfdc6b6120ad1a828090424e935440991409be68',
  '/seal/thumb/D.png': '2adfc42a2a20f80bf05e14fbe50ff8efc663a84215e861a1f072c118b0c08b11',
  '/seal/photo/A.png': 'd96b4aec24f397ac0472432401238ee8251289501c64b7b9e6603969f5a35d1f',
  '/seal/photo/B.png': 'c20fa9b9e855b667bb8a8c3d457fbde8696497961eedc150ae89a6b8a3aa8f94',
  '/seal/photo/C.png': 'c067bf60561b77f885f97d81264abfcc7d415b80abca3d6ea58a8f84ca1c50e0',
  '/seal/photo/D.png': '66b1ee25f9df3361accacf200c4aa2e945088927a7f323d7cd7d615a72cfc3c5',
};
const MARKER = { A: '#b45535', B: '#196079', C: '#547c42', D: '#b6852c' };
// C 原图解码后 RGB 字节的 FNV-1a(32) 指纹 / 均值 / 颜色数（用 Python 按 PNG 反滤波解码附件 photo/C.png 得到，
// 与浏览器 canvas getImageData 提取 RGB 的同一算法一致），用于证明浏览器实际渲染的就是附件 C 内容。
const C_GOLDEN = { w: 160, h: 120, fnv1aRgb: 849415901, avg: [127, 128, 127], distinct: 19187 };

// ---- 先重建 dist（确保交付产物与钉死资产最新）----
console.log('==> node build.mjs');
execSync(`${JSON.stringify(process.execPath)} build.mjs`, { cwd: ROOT, stdio: 'inherit' });

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [SERVE, DIST], ROOT);
const BASE = server.url;
const SEAL_URL = BASE + '/seal.html';
console.log('seal site at', BASE);

const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
const browserVersion = browser.version();

const assertions = [];
const check = (name, ok, detail = '') => {
  assertions.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const scenarios = {};

// ---- 网络/响应体记录器：只把 /seal 下 PNG 计为“内件图片”，并实际读取响应体字节与 SHA-256 ----
function createRecorder(page) {
  const rec = { startedAt: Date.now(), requests: [], responses: [], bodyJobs: [],
    checkpoints: [], consoleErrors: [], pageErrors: [], failedRequests: [] };
  page.on('request', (req) => {
    const u = new URL(req.url());
    rec.requests.push({ ms: Date.now() - rec.startedAt, method: req.method(), path: u.pathname, type: req.resourceType() });
  });
  page.on('response', (resp) => {
    try {
      const u = new URL(resp.url());
      if (!/^\/seal\/(thumb|photo|sheet)\//.test(u.pathname) || !u.pathname.endsWith('.png')) return;
      const entry = { ms: Date.now() - rec.startedAt, path: u.pathname, status: resp.status(),
        rtype: resp.request().resourceType(), contentLength: Number(resp.headers()['content-length'] || 0),
        bodyBytes: 0, sha256: null };
      rec.responses.push(entry);
      const job = (async () => {
        try {
          const buf = await resp.body();
          entry.bodyBytes = buf.length;
          entry.sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        } catch (e) {
          entry.error = String((e && e.message) || e);
          entry.bodyBytes = entry.contentLength;
        }
      })();
      rec.bodyJobs.push(job);
    } catch (e) {
      rec.pageErrors.push('recorder response handler: ' + String((e && e.message) || e));
    }
  });
  page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => rec.pageErrors.push(String((e && e.stack) || e)));
  page.on('requestfailed', (r) => {
    rec.failedRequests.push({ path: new URL(r.url()).pathname, error: (r.failure() && r.failure().errorText) || '' });
  });
  rec.checkpoint = (label) => rec.checkpoints.push({ label, ms: Date.now() - rec.startedAt });
  rec.settle = async () => { await Promise.allSettled(rec.bodyJobs); };
  rec.sealImageRequests = () => rec.requests.filter((r) => /^\/seal\/(thumb|photo|sheet)\//.test(r.path) && r.path.endsWith('.png'));
  rec.thumbResponses = () => rec.responses.filter((e) => e.path.startsWith('/seal/thumb/'));
  rec.photoResponses = () => rec.responses.filter((e) => e.path.startsWith('/seal/photo/'));
  rec.imageBodyBytes = (list) => (list || rec.responses).reduce((a, e) => a + (e.bodyBytes || e.contentLength || 0), 0);
  return rec;
}

// 等待四张缩略图解码完成且尺寸正确，再等两帧+400ms 让渲染稳定。
async function waitPreviewsStable(page) {
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('#item-grid img.thumb')];
    return imgs.length === 4 && imgs.every((i) => i.complete && i.naturalWidth === 72 && i.naturalHeight === 54);
  }, null, { timeout: 20000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(400);
}

// 在浏览器内解码每张缩略图：主色/占比/均值/渲染几何，作为“缩略图可核内容”的渲染记录。
async function readThumbMarkers(page) {
  return page.$$eval('#item-grid .item-card', (cards) => cards.map((card) => {
    const img = card.querySelector('img.thumb');
    const w = img.naturalWidth, h = img.naturalHeight;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data;
    const counts = new Map();
    let sr = 0, sg = 0, sb = 0;
    for (let p = 0; p < w * h; p++) {
      const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
      const k = (r << 16) | (g << 8) | b;
      counts.set(k, (counts.get(k) || 0) + 1);
      sr += r; sg += g; sb += b;
    }
    let best = null, bn = 0;
    for (const [k, n] of counts) if (n > bn) { bn = n; best = k; }
    const hex = (k) => '#' + [(k >> 16) & 255, (k >> 8) & 255, k & 255].map((v) => v.toString(16).padStart(2, '0')).join('');
    const rect = img.getBoundingClientRect();
    return { item: card.dataset.item, complete: img.complete,
      natural: { w, h }, rendered: { w: Math.round(rect.width * 10) / 10, h: Math.round(rect.height * 10) / 10 },
      dominant: hex(best), dominantRatio: bn / (w * h), distinctColors: counts.size,
      avg: [Math.round(sr / (w * h)), Math.round(sg / (w * h)), Math.round(sb / (w * h))] };
  }));
}

// 解码对话框中 C 原图的像素指纹（与 C_GOLDEN 同算法）。
async function readPhotoFingerprint(page) {
  return page.evaluate(() => {
    const img = document.querySelector('#photo-detail');
    const w = img.naturalWidth, h = img.naturalHeight;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data;
    const rgb = new Uint8Array(w * h * 3);
    let sr = 0, sg = 0, sb = 0;
    const colors = new Set();
    for (let p = 0; p < w * h; p++) {
      const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
      rgb[p * 3] = r; rgb[p * 3 + 1] = g; rgb[p * 3 + 2] = b;
      sr += r; sg += g; sb += b;
      colors.add((r << 16) | (g << 8) | b);
    }
    let hsh = 2166136261;
    for (let i = 0; i < rgb.length; i++) hsh = Math.imul(hsh ^ rgb[i], 16777619);
    const rect = img.getBoundingClientRect();
    return { w, h, fnv1aRgb: hsh >>> 0,
      avg: [Math.round(sr / (w * h)), Math.round(sg / (w * h)), Math.round(sb / (w * h))],
      distinct: colors.size, rendered: { w: Math.round(rect.width), h: Math.round(rect.height) },
      dialogOpen: document.querySelector('#photo-dialog').open };
  });
}

async function readSealLog(page) {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('handoffs') || '[]'));
}

async function fillAndConfirm(page, slot, name) {
  await page.fill(`#w${slot + 1}-name`, name);
  await page.click(`#w${slot + 1}-confirm`);
}

// =====================================================================
// S0：无柜台身份冷开 → 门控；一键本地进入后出现见证表单，且无内件图片
// =====================================================================
{
  const context = await newHarContext(browser, path.join(OUT, 'seal-gate.har'));
  const page = await context.newPage();
  const rec = createRecorder(page);
  await page.goto(SEAL_URL, { waitUntil: 'load' });
  await page.waitForSelector('#assume-clerk');
  const gateText = await page.textContent('.gate');
  check('S0 游客打开封包页显示柜台身份门控', gateText.includes('需要柜台身份'), gateText.replace(/\s+/g, ' ').slice(0, 120));
  check('S0 门控阶段无任何封包图片请求', rec.sealImageRequests().length === 0 && rec.imageBodyBytes() === 0,
    `${rec.sealImageRequests().length} 个图片请求 / ${rec.imageBodyBytes()}B`);
  check('S0 门控阶段未加载 staff-core', !rec.requests.some((r) => r.path === '/staff-core.js'), '');

  await page.screenshot({ path: path.join(SHOTS, '00-seal-gate.png'), fullPage: true });
  await page.click('#assume-clerk');
  await page.waitForSelector('#open-btn');
  await page.waitForTimeout(300);
  const afterEnter = await page.textContent('#seal-status');
  check('S0 一键以柜台演练身份进入后出现双见证表单', afterEnter.includes('保持封闭'), afterEnter);
  check('S0 进入表单后仍无内件图片', rec.sealImageRequests().length === 0, rec.sealImageRequests().map((r) => r.path).join(',') || '无');
  scenarios.gate = { gateText: gateText.replace(/\s+/g, ' ').slice(0, 200), requests: rec.requests.map((r) => r.path) };
  await context.close();
}

// =====================================================================
// S1：同一见证重复签（两个见证位填同一人）→ 仍封闭，零图片
// =====================================================================
{
  const context = await newHarContext(browser, path.join(OUT, 'seal-duplicate.har'));
  await context.addInitScript(() => sessionStorage.setItem('user', 'clerk'));
  const page = await context.newPage();
  const rec = createRecorder(page);
  const tEnter = Date.now();
  await page.goto(SEAL_URL, { waitUntil: 'load' });
  await page.waitForSelector('#open-btn');
  rec.checkpoint('entered');

  check('S1 初始状态保持封闭', (await page.textContent('#seal-status')).includes('保持封闭'));
  check('S1 初始 contents 隐藏且无缩略图节点',
    await page.evaluate(() => document.querySelector('#contents').hidden && document.querySelectorAll('#item-grid img').length === 0));
  check('S1 见证前零内件图片请求/字节', rec.sealImageRequests().length === 0 && rec.imageBodyBytes() === 0,
    `${rec.sealImageRequests().length} 请求 / ${rec.imageBodyBytes()}B`);

  await fillAndConfirm(page, 0, 'W-01 林岚');
  await fillAndConfirm(page, 1, 'W-01 林岚');     // 同一见证人
  const openEnabled = await page.$eval('#open-btn', (b) => !b.disabled);
  check('S1 两位都点了本地确认后开封按钮可用（交给业务规则裁决）', openEnabled, `disabled=${!openEnabled}`);
  await page.click('#open-btn');
  await page.waitForFunction(() => document.querySelector('#form-msg')?.textContent.includes('不能为同一人'));
  const msg = await page.textContent('#form-msg');
  check('S1 同一见证重复签被明确拦截', msg.includes('两位见证人不能为同一人') && msg.includes('重复签署无效'), msg);
  check('S1 拦截后封袋仍封闭（contents 隐藏、无图片节点）',
    await page.evaluate(() => document.querySelector('#contents').hidden && document.querySelectorAll('#item-grid img').length === 0));
  await rec.settle();
  check('S1 重复签全过程零内件图片响应体', rec.responses.length === 0 && rec.imageBodyBytes() === 0,
    `responses=${rec.responses.length} bytes=${rec.imageBodyBytes()}`);

  const log1 = await readSealLog(page);
  const dupEv = log1.find((e) => e.kind === 'duplicate-reject');
  check('S1 保管日志记录重复签拦截审计事件', !!dupEv && dupEv.duplicateName === 'W-01 林岚', dupEv ? JSON.stringify(dupEv).slice(0, 160) : '无');

  // 空姓名确认也应被拦
  await page.click('#w1-correct');
  await page.fill('#w1-name', '');
  await page.click('#w1-confirm');
  await page.waitForFunction(() => document.querySelector('#form-msg')?.textContent.includes('请先填写'));
  check('S1 空见证身份的本地确认被拦截', (await page.textContent('#form-msg')).includes('请先填写'));

  await page.screenshot({ path: path.join(SHOTS, '01-duplicate-blocked.png'), fullPage: true });
  scenarios.duplicate = {
    coldToBlockedMs: rec.checkpoints.at(-1)?.ms ?? Date.now() - tEnter,
    message: msg,
    imageResponses: rec.responses,
    sealRequests: rec.sealImageRequests().map((r) => ({ ms: r.ms, path: r.path })),
    duplicateAuditEvent: dupEv || null,
    consoleErrors: rec.consoleErrors, pageErrors: rec.pageErrors, failedRequests: rec.failedRequests,
  };
  check('S1 无控制台/页面错误、无失败请求',
    rec.consoleErrors.length === 0 && rec.pageErrors.length === 0 && rec.failedRequests.length === 0,
    JSON.stringify({ ce: rec.consoleErrors, pe: rec.pageErrors, fr: rec.failedRequests }).slice(0, 300));
  await context.close();
}

// =====================================================================
// S2：冷开 → 重复签拦截 → 两位不同见证开封 → 四缩略稳定 → 记录批次/标记
//      → 不打开原图离开（核心 20KiB 预算场景）
// =====================================================================
{
  const context = await newHarContext(browser, path.join(OUT, 'seal-preview-leave.har'));
  await context.addInitScript(() => sessionStorage.setItem('user', 'clerk'));
  const page = await context.newPage();
  const rec = createRecorder(page);
  const tEnter = Date.now();
  await page.goto(SEAL_URL, { waitUntil: 'load' });
  await page.waitForSelector('#open-btn');
  rec.checkpoint('entered');

  // 先在同一次冷开中复现“同一见证重复签仍封闭”
  await fillAndConfirm(page, 0, 'W-01 林岚');
  await fillAndConfirm(page, 1, 'W-01 林岚');
  await page.click('#open-btn');
  await page.waitForFunction(() => document.querySelector('#form-msg')?.textContent.includes('不能为同一人'));
  check('S2 同一会话先做重复签：仍被拦截', (await page.textContent('#form-msg')).includes('不能为同一人'));
  check('S2 重复签阶段无图片请求', rec.sealImageRequests().length === 0);

  // 更正第二见证为不同人员
  await page.click('#w2-correct');
  await page.fill('#w2-name', 'W-02 周彻');
  await page.click('#w2-confirm');
  check('S2 更正为不同见证人后开封按钮可用', await page.$eval('#open-btn', (b) => !b.disabled));

  rec.checkpoint('open-click');
  const tOpen = Date.now();
  await page.click('#open-btn');
  await waitPreviewsStable(page);
  rec.checkpoint('previews-stable');
  const tStable = Date.now();
  await rec.settle();

  const thumbs = rec.thumbResponses().sort((a, b) => a.path.localeCompare(b.path));
  const previewBytes = rec.imageBodyBytes(thumbs);
  const markers = await readThumbMarkers(page);
  const resources = await collectResources(page);
  const thumbTiming = resources.resources
    .filter((r) => r.name.includes('/seal/thumb/'))
    .map((r) => ({ path: new URL(r.name).pathname, startTime: r.startTime, responseEnd: r.responseEnd,
      encodedBodySize: r.encodedBodySize, decodedBodySize: r.decodedBodySize }));

  check('S2 四件缩略各发起一次请求（A/B/C/D）',
    thumbs.length === 4 && ['A', 'B', 'C', 'D'].every((id) => thumbs.some((e) => e.path === `/seal/thumb/${id}.png`)),
    thumbs.map((e) => e.path).join(','));
  check('S2 缩略响应全部 200 且每张 146B', thumbs.every((e) => e.status === 200 && e.bodyBytes === THUMB_BYTES),
    thumbs.map((e) => `${e.path}:${e.status}:${e.bodyBytes}B`).join(' '));
  check('S2 缩略字节 SHA-256 与附件一致', thumbs.every((e) => e.sha256 === PIN[e.path]),
    thumbs.map((e) => `${e.path} ${(e.sha256 || '').slice(0, 12)}`).join(' '));
  check(`S2 进入页面→四预览稳定 累计图片响应体 ≤ 20 KiB（实测 ${previewBytes}B = ${(previewBytes / 1024).toFixed(3)} KiB）`,
    previewBytes <= BUDGET_BYTES && previewBytes === 4 * THUMB_BYTES,
    `预算 ${BUDGET_BYTES}B；四张缩略合计 ${previewBytes}B`);
  check('S2 Resource Timing 交叉印证缩略 encodedBodySize=146',
    thumbTiming.length === 4 && thumbTiming.every((t) => t.encodedBodySize === THUMB_BYTES),
    JSON.stringify(thumbTiming));
  check('S2 四缩略渲染尺寸均为 72×54 源尺寸且已 complete',
    markers.length === 4 && markers.every((m) => m.natural.w === 72 && m.natural.h === 54 && m.complete),
    markers.map((m) => `${m.item}:${m.natural.w}x${m.natural.h}`).join(' '));
  check('S2 缩略可核内容=附件色带标记主色（A赭红/B青蓝/C墨绿/D赭黄，纯色占比100%）',
    markers.every((m) => m.dominant === MARKER[m.item] && m.dominantRatio === 1 && m.distinctColors === 1),
    markers.map((m) => `${m.item}:${m.dominant}@${(m.dominantRatio * 100).toFixed(0)}%`).join(' '));
  check('S2 开封后到预览稳定未请求任何原图', rec.photoResponses().length === 0
    && !rec.requests.some((r) => r.path.startsWith('/seal/photo/')),
    rec.photoResponses().map((e) => e.path).join(',') || '无原图请求');

  await page.screenshot({ path: path.join(SHOTS, '02-four-previews.png'), fullPage: true });

  // ---- 路径一：不打开原图，直接离开 ----
  rec.checkpoint('leave-click');
  const imageReqsAtLeave = rec.sealImageRequests().length;
  await page.click('#leave-btn');
  await page.waitForFunction(() => {
    const r = document.querySelector('#receipt');
    return r && !r.hidden && r.textContent.includes('未打开任何完整原图');
  });
  const receiptText = await page.textContent('#receipt');
  await rec.settle();
  const snapshotLeave = await page.evaluate(() => window.__seal.snapshot());
  const log2 = await readSealLog(page);
  const sealEvents2 = log2.filter((e) => e.type === 'seal');

  check('S2 离开小结展示且含“四件待归属”', receiptText.includes('待归属') && receiptText.includes('未打开任何完整原图'),
    receiptText.replace(/\s+/g, ' ').slice(0, 220));
  check('S2 离开办理不新增任何图片请求（仍只有 4 张缩略）',
    rec.sealImageRequests().length === imageReqsAtLeave && rec.sealImageRequests().length === 4
    && rec.photoResponses().length === 0,
    `图片请求数 ${rec.sealImageRequests().length}`);
  check('S2 页面状态钩子 phase=left 且 viewedOriginals 为空',
    snapshotLeave.phase === 'left' && Array.isArray(snapshotLeave.viewedOriginals) && snapshotLeave.viewedOriginals.length === 0,
    JSON.stringify({ phase: snapshotLeave.phase, viewed: snapshotLeave.viewedOriginals }));
  check('S2 保管日志含双不同见证开封事件',
    sealEvents2.some((e) => e.kind === 'open' && e.witnesses?.length === 2
      && e.witnesses[0].name !== e.witnesses[1].name
      && e.witnesses[0].name === 'W-01 林岚' && e.witnesses[1].name === 'W-02 周彻'),
    sealEvents2.map((e) => `${e.kind}:${(e.witnesses || []).map((w) => w.name).join('+')}`).join(' | '));
  check('S2 保管日志含“清点后离开（未打开原图）”事件',
    sealEvents2.some((e) => e.kind === 'leave' && Array.isArray(e.originalsViewed) && e.originalsViewed.length === 0),
    sealEvents2.map((e) => e.kind).join(','));
  check('S2 无控制台/页面错误、无失败请求',
    rec.consoleErrors.length === 0 && rec.pageErrors.length === 0 && rec.failedRequests.length === 0,
    JSON.stringify({ ce: rec.consoleErrors, pe: rec.pageErrors, fr: rec.failedRequests }).slice(0, 300));

  scenarios.previewLeave = {
    coldEnterToStableMs: Date.now() - tEnter,
    openClickToStableMs: tStable - tOpen,
    checkpoints: rec.checkpoints,
    budget: { limitBytes: BUDGET_BYTES, previewImageBodyBytes: previewBytes, previewKiB: +(previewBytes / 1024).toFixed(3), pass: previewBytes <= BUDGET_BYTES },
    thumbBatch: thumbs.map((e) => ({ path: e.path, status: e.status, bodyBytes: e.bodyBytes, sha256: e.sha256, responseOffsetMs: e.ms })),
    thumbRender: markers,
    thumbResourceTiming: thumbTiming,
    requestTimeline: rec.requests.map((r) => ({ ms: r.ms, method: r.method, path: r.path, type: r.type })),
    receiptText: receiptText.replace(/\s+/g, ' ').trim(),
    sealEvents: sealEvents2,
    screenshot: 'verification/shots/02-four-previews.png',
  };
  await context.close();
}

// =====================================================================
// S3：两位不同见证开封 → 只开 C 原图并核对 → 重封 S14 → 刷新恢复 → 柜台历史
// =====================================================================
{
  const context = await newHarContext(browser, path.join(OUT, 'seal-c-reseal.har'));
  await context.addInitScript(() => sessionStorage.setItem('user', 'clerk'));
  const page = await context.newPage();
  const rec = createRecorder(page);
  await page.goto(SEAL_URL, { waitUntil: 'load' });
  await page.waitForSelector('#open-btn');

  await fillAndConfirm(page, 0, 'W-01 林岚');
  await fillAndConfirm(page, 1, 'W-02 周彻');
  await page.click('#open-btn');
  await waitPreviewsStable(page);
  await rec.settle();
  const previewBytesS3 = rec.imageBodyBytes(rec.thumbResponses());
  check('S3 冷开后四缩略预算同样为 584B', previewBytesS3 === 4 * THUMB_BYTES, `${previewBytesS3}B`);

  // ---- 只打开 C 的完整原图 ----
  const tCClick = Date.now();
  await page.click('.item-card[data-item="C"]');
  await page.waitForFunction(() => {
    const i = document.querySelector('#photo-detail');
    return document.querySelector('#photo-dialog').open && i.complete
      && i.naturalWidth === 160 && i.naturalHeight === 120;
  }, null, { timeout: 20000 });
  await rec.settle();
  const cWaitMs = Date.now() - tCClick;

  const cEntries = rec.photoResponses().filter((e) => e.path === '/seal/photo/C.png');
  const cEntry = cEntries.at(-1);
  const fp = await readPhotoFingerprint(page);
  const resources3 = await collectResources(page);
  const cTiming = resources3.resources.filter((r) => r.name.includes('/seal/photo/C.png')).map((r) => ({
    startTime: r.startTime, responseEnd: r.responseEnd, encodedBodySize: r.encodedBodySize, decodedBodySize: r.decodedBodySize }));

  check('S3 点击 C 后仅请求 C 一张原图（无 A/B/D 原图）',
    rec.photoResponses().length === 1 && rec.photoResponses()[0].path === '/seal/photo/C.png'
    && !['A', 'B', 'D'].some((id) => rec.requests.some((r) => r.path === `/seal/photo/${id}.png`)),
    rec.photoResponses().map((e) => e.path).join(','));
  check('S3 C 原图响应 200 且响应体 57803B', !!cEntry && cEntry.status === 200 && cEntry.bodyBytes === PHOTO_BYTES,
    cEntry ? `${cEntry.status} ${cEntry.bodyBytes}B` : '无 C 响应');
  check('S3 C 原图响应体 SHA-256 与附件 photo/C.png 完全一致',
    !!cEntry && cEntry.sha256 === PIN['/seal/photo/C.png'], cEntry ? cEntry.sha256 : '');
  check('S3 C 源图尺寸为 160×120（naturalWidth/Height）', fp.w === C_GOLDEN.w && fp.h === C_GOLDEN.h, `${fp.w}×${fp.h}`);
  check('S3 浏览器实际解码像素指纹与附件 C 一致（FNV-1a/RGB）',
    fp.fnv1aRgb === C_GOLDEN.fnv1aRgb && fp.distinct === C_GOLDEN.distinct && JSON.stringify(fp.avg) === JSON.stringify(C_GOLDEN.avg),
    `browser=${JSON.stringify(fp)} golden=${JSON.stringify(C_GOLDEN)}`);
  check('S3 Resource Timing 印证 C encodedBodySize=57803',
    cTiming.length >= 1 && cTiming.some((t) => t.encodedBodySize === PHOTO_BYTES), JSON.stringify(cTiming));
  check('S3 C 对话框处于打开且图片有渲染几何', fp.dialogOpen && fp.rendered.w > 0 && fp.rendered.h > 0, JSON.stringify(fp.rendered));

  await page.screenshot({ path: path.join(SHOTS, '03-c-original-dialog.png') });

  // 关闭原图对话框后再重封（避免模态遮罩拦截）
  await page.click('#photo-close');
  await page.waitForFunction(() => !document.querySelector('#photo-dialog').open);

  // ---- 重封 S14 ----
  await page.click('#reseal-btn');
  await page.waitForFunction(() => {
    const r = document.querySelector('#receipt');
    return r && !r.hidden && r.textContent.includes('S14') && r.textContent.includes('待归属');
  });
  const resealText = await page.textContent('#receipt');
  const sealNo = await page.textContent('#seal-no');
  const noClaimButtons = await page.$$eval('button', (bs) => bs
    .map((b) => b.textContent.trim())
    .filter((t) => /领取|认领|出库|提走/.test(t)));
  const log3BeforeReload = await readSealLog(page);
  const resealEv = log3BeforeReload.filter((e) => e.kind === 'reseal').at(-1);
  const viewEv = log3BeforeReload.filter((e) => e.kind === 'view-original' && e.item === 'C').at(-1);

  check('S3 顶部封签标识由 S13 更新为 S14（袋号 LF-014 不变）', sealNo === 'S14' && (await page.textContent('#bag-no')) === 'LF-014',
    `seal=${sealNo} bag=${await page.textContent('#bag-no')}`);
  check('S3 重封小结含 S14 与四件待归属、且声明不产生领取权',
    resealText.includes('S14') && resealText.includes('待归属') && resealText.includes('不代表任何人有权领走'),
    resealText.replace(/\s+/g, ' ').slice(0, 260));
  check('S3 重封后清点区收起', await page.$eval('#contents', (c) => c.hidden));
  check('S3 页面不存在领取/认领/出库类操作按钮', noClaimButtons.length === 0, noClaimButtons.join(' | ') || '无');
  check('S3 保管日志含 C 核原图事件（160×120/57803B）',
    !!viewEv && viewEv.naturalWidth === 160 && viewEv.naturalHeight === 120 && viewEv.photoBytes === PHOTO_BYTES,
    viewEv ? JSON.stringify({ item: viewEv.item, w: viewEv.naturalWidth, h: viewEv.naturalHeight, bytes: viewEv.photoBytes }) : '无');
  check('S3 保管日志含重封事件 S13→S14 且四件均为待归属',
    !!resealEv && resealEv.oldSeal === 'S13' && resealEv.newSeal === 'S14'
      && resealEv.items.length === 4 && resealEv.items.every((i) => i.attribution === '待归属'),
    resealEv ? JSON.stringify({ old: resealEv.oldSeal, new: resealEv.newSeal, items: resealEv.items }) : '无');

  await page.screenshot({ path: path.join(SHOTS, '04-resealed-s14.png'), fullPage: true });

  // ---- 刷新：案件待归属事实应从只追加保管日志恢复 ----
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#receipt:not([hidden])', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#seal-no')?.textContent === 'S14');
  const restoredText = await page.textContent('#receipt');
  const recordsAfterReload = await page.$$eval('#seal-records li', (ls) => ls.map((l) => l.textContent));
  check('S3 刷新后恢复“已重封 S14 · 四件待归属”事实',
    restoredText.includes('S14') && restoredText.includes('待归属') && restoredText.includes('从保管记录恢复'),
    restoredText.replace(/\s+/g, ' ').slice(0, 260));
  check('S3 刷新后保管记录列出 开封/核C/重封 三类事件',
    recordsAfterReload.some((t) => t.includes('封包见证开封'))
      && recordsAfterReload.some((t) => t.includes('仅打开内件 C 完整原图'))
      && recordsAfterReload.some((t) => t.includes('S13 → S14') && t.includes('待归属')),
    recordsAfterReload.join(' || ').slice(0, 500));
  await page.screenshot({ path: path.join(SHOTS, '05-restored-after-reload.png'), fullPage: true });

  // ---- 同一柜台会话进入 /clerk.html 打开保管历史：沿用同一份保管记录 ----
  await page.goto(BASE + '/clerk.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('output')?.textContent?.startsWith('LF-014'));
  await page.click('#hist');
  await page.waitForFunction(() => document.querySelector('article')?.textContent?.includes('INVENTORY-012'));
  const clerkHist = await page.textContent('article');
  const clerkLines = await page.$$eval('article p[data-event]', (ns) => ns.map((n) => n.textContent));
  check('S3 柜台保管历史（inventory 指引加载后）含封包 S13/S14 与待归属记录',
    clerkHist.includes('S13') && clerkHist.includes('S14') && clerkHist.includes('待归属')
      && clerkLines.some((t) => t.includes('封包见证开封'))
      && clerkLines.some((t) => t.includes('重封')),
    clerkLines.join(' | ').slice(0, 600));
  await page.screenshot({ path: path.join(SHOTS, '06-clerk-history-with-seal.png'), fullPage: true });

  check('S3 无控制台/页面错误、无失败请求',
    rec.consoleErrors.length === 0 && rec.pageErrors.length === 0 && rec.failedRequests.length === 0,
    JSON.stringify({ ce: rec.consoleErrors, pe: rec.pageErrors, fr: rec.failedRequests }).slice(0, 300));

  scenarios.cOriginalReseal = {
    cClickToStableMs: cWaitMs,
    previewBytes: previewBytesS3,
    cEntry: cEntry ? { path: cEntry.path, status: cEntry.status, bodyBytes: cEntry.bodyBytes, sha256: cEntry.sha256 } : null,
    cFingerprint: fp,
    cGolden: C_GOLDEN,
    cResourceTiming: cTiming,
    photoRequests: rec.photoResponses().map((e) => ({ path: e.path, bodyBytes: e.bodyBytes, sha256: e.sha256 })),
    resealText: resealText.replace(/\s+/g, ' ').trim(),
    restoredText: restoredText.replace(/\s+/g, ' ').trim(),
    recordsAfterReload,
    clerkHistoryLines: clerkLines,
    sealEventsBeforeReload: log3BeforeReload.filter((e) => e.type === 'seal'),
    requestTimeline: rec.requests.map((r) => ({ ms: r.ms, method: r.method, path: r.path, type: r.type })),
  };
  await context.close();
}

await browser.close();
server.proc.kill('SIGTERM');

// ---- 汇总三段消耗（开封前预取 / 开封后渲染 / 查看原图），并对照附件原始基线 ----
let baseline = null;
const baselinePath = path.join(OUT, 'seal-original-baseline.json');
if (fs.existsSync(baselinePath)) baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));

const s2 = scenarios.previewLeave;
const s3 = scenarios.cOriginalReseal;
const report = {
  question: '170-1 封包见证',
  generatedAt: new Date().toISOString(),
  site: BASE,
  browser: { engine: 'playwright-chromium', version: browserVersion, isolation: '每场景全新 BrowserContext（空缓存/空 sessionStorage）+ 隔离 Chromium 冷启' },
  budget: {
    requirement: '隔离 Chromium 冷开，从进入页面到四件预览稳定，累计实际取得的图片响应体 ≤ 20 KiB；见证通过前不得请求任何携带内件内容的图片',
    limitBytes: BUDGET_BYTES,
    measuredPreviewImageBodyBytes: s2 ? s2.budget.previewImageBodyBytes : null,
    measuredPreviewKiB: s2 ? s2.budget.previewKiB : null,
    pass: s2 ? s2.budget.pass : false,
  },
  segments: {
    beforeWitnessPrefetch: {
      fixedApp: { imageRequests: 0, imageBodyBytes: 0,
        note: '冷开 /seal.html → seal.js →（身份通过后）staff-core.js；见证表单阶段不创建任何内件 <img>、无 fetch 图片、无 preload。S1/S2 重复签阶段实测图片请求 0。' },
      originalFixture: baseline ? { imageRequests: baseline.preWitnessImageResponses.length,
        imageBodyBytes: baseline.preWitnessImageBodyBytes,
        detail: baseline.preWitnessImageResponses.map((e) => ({ path: e.path, rtype: e.rtype, bodyBytes: e.bodyBytes || e.contentLength })),
        note: '附件 dist/app.js 顶层无条件 fetch(\'/photo/C.png\')，见证完成前就取得 C 原图 57803B。' } : null,
    },
    openRenderPreviews: {
      fixedApp: { batch: 'GET /seal/thumb/A.png + B + C + D（见证通过后同一批插入 DOM）',
        requestCount: 4, imageBodyBytes: s2?.budget.previewImageBodyBytes ?? null,
        kiB: s2?.budget.previewKiB ?? null, perFileBytes: THUMB_BYTES,
        rendered: '4 × 72×54 纯色可核标记（主色与 sheet.png 色带 A-D 一致，canvas 主色占比 100%）',
        coldEnterToStableMs: s2?.coldEnterToStableMs ?? null, openClickToStableMs: s2?.openClickToStableMs ?? null },
      originalFixture: baseline ? { batch: 'GET /photo/A.png + B + C + D（四张 160×120 完整原图同时入网格）',
        requestCount: 4, imageBodyBytes: baseline.openBatchImageBodyBytes,
        kiB: +(baseline.openBatchImageBodyBytes / 1024).toFixed(2), perFileBytes: PHOTO_BYTES,
        note: '清点视图直接用原图当缩略，四张原图一起占用柜台链路。' } : null,
    },
    viewOriginalOnDemand: {
      fixedApp: { trigger: '柜台点击某一件卡片（S3 仅点 C）', request: 'GET /seal/photo/C.png',
        imageBodyBytes: s3?.cEntry?.bodyBytes ?? null, dimensions: '160×120',
        sha256: s3?.cEntry?.sha256 ?? null, pixelFingerprint: s3?.cFingerprint ?? null,
        otherOriginalsRequested: 0, clickToStableMs: s3?.cClickToStableMs ?? null },
      originalFixture: baseline ? { note: '原图在开封批次已全部下载（含 C 的预取与网格两次），点击 C 的对话框复用已加载资源，未产生新的网络响应；浪费在开封前/开封时已经发生。',
        totalImageLikeBodyBytes: baseline.totalImageLikeBodyBytes, countByPath: baseline.countByPath } : null,
    },
    leaveWithoutOriginal: { fixedApp: { extraImageRequests: 0, extraImageBodyBytes: 0,
      note: 'S2 点击“清点完毕·离开”后仅写保管记录与办理小结，不请求任何图片；全程只有 4 张缩略。' } },
    reseal: { fixedApp: { extraImageRequests: 0, extraImageBodyBytes: 0,
      persistence: '重封 S14 事件写入 sessionStorage 只追加日志；刷新后 seal.js 读取最新 seal 事件恢复 S14·四件待归属；/clerk.html 保管历史同日志可见。' } },
  },
  scenarios,
  assertions,
  allPassed: assertions.every((a) => a.ok),
};

fs.writeFileSync(path.join(OUT, 'seal-verify-summary.json'), JSON.stringify(report, null, 2));
console.log(`\n断言 ${assertions.filter((a) => a.ok).length}/${assertions.length} 通过`);
console.log('summary ->', path.join(OUT, 'seal-verify-summary.json'));
if (!report.allPassed) {
  console.error('存在失败断言，详见 seal-verify-summary.json');
  process.exitCode = 1;
}
