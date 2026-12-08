// 170-1 基线复现：用题目 fixture.zip 内未修复的 dist（app.js 是题面描述的原始反例）
//  + 附件 lab.py 起服务，用真实 Chromium 冷开，记录“见证前预取 C 原图 / 开封时四张原图齐发”的消耗。
//
// 用法:
//   node tools/repro-seal-baseline.mjs [fixtureDist] [fixtureLabPy]
// 默认: /tmp/fixture2/dist  /tmp/fixture2/lab.py（即本任务容器内解包位置）
// 产出: verification/seal-original.har + verification/seal-original-baseline.json
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  loadPlaywright, startServer, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || '/tmp/fixture2/dist';
const LAB = process.argv[3] || '/tmp/fixture2/lab.py';
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const PIN = {
  '/photo/A.png': 'd96b4aec24f397ac0472432401238ee8251289501c64b7b9e6603969f5a35d1f',
  '/photo/B.png': 'c20fa9b9e855b667bb8a8c3d457fbde8696497961eedc150ae89a6b8a3aa8f94',
  '/photo/C.png': 'c067bf60561b77f885f97d81264abfcc7d415b80abca3d6ea58a8f84ca1c50e0',
  '/photo/D.png': '66b1ee25f9df3361accacf200c4aa2e945088927a7f323d7cd7d615a72cfc3c5',
};

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [LAB, DIST], path.dirname(LAB));
console.log('original seal fixture at', server.url);

const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
const context = await newHarContext(browser, path.join(OUT, 'seal-original.har'));
const page = await context.newPage();

// 记录所有携带内件内容的响应（含 app.js 顶部无条件 fetch 的 /photo/C.png，其 resourceType 为 fetch）。
const imageLike = [];
const requests = [];
page.on('request', (req) => {
  const u = new URL(req.url());
  requests.push({ ms: Date.now() - t0, method: req.method(), path: u.pathname, type: req.resourceType() });
});
page.on('response', async (resp) => {
  const u = new URL(resp.url());
  if (!/^\/(photo|thumb|sheet)\//.test(u.pathname) || !u.pathname.endsWith('.png')) return;
  const entry = { path: u.pathname, status: resp.status(), rtype: resp.request().resourceType(),
    contentLength: Number(resp.headers()['content-length'] || 0), bodyBytes: 0, sha256: null };
  imageLike.push(entry);
  try {
    const buf = await resp.body();
    entry.bodyBytes = buf.length;
    entry.sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  } catch (e) { entry.error = String(e && e.message || e); entry.bodyBytes = entry.contentLength; }
});

const t0 = Date.now();
const phases = [];
const mark = (label) => phases.push({ label, ms: Date.now() - t0 });

// ---- 冷开附件原始页（无缓存新上下文；lab.py 对 thumb/sheet 加延迟，photo 无延迟）----
await page.goto(server.url + '/', { waitUntil: 'load' });
await page.waitForTimeout(600);                 // 等顶部 fetch('/photo/C.png') 落地
mark('page-loaded-and-prefetch-settled');
const preWitness = imageLike.map((e) => ({ ...e }));

// ---- 同一见证填两个相同编号 → 应被附件页面拒绝 ----
await page.fill('#one', 'W-01 林岚');
await page.fill('#two', 'W-01 林岚');
await page.click('#open');
await page.waitForFunction(() => document.querySelector('output')?.textContent.includes('需要两名不同见证'));
const duplicateText = await page.textContent('output');
mark('duplicate-rejected');
const afterDuplicate = imageLike.length;

// ---- 两位不同见证人 → 附件实现直接把四张 /photo 原图塞进清点网格 ----
await page.fill('#one', 'W-01 林岚');
await page.fill('#two', 'W-02 周彻');
await page.click('#open');
await page.waitForFunction(() => {
  const imgs = [...document.querySelectorAll('#contents img')];
  return imgs.length === 4 && imgs.every((i) => i.complete && i.naturalWidth === 160);
}, null, { timeout: 20000 });
await page.waitForTimeout(500);
mark('four-original-previews-stable');
const atOpen = imageLike.map((e) => ({ ...e }));

await page.screenshot({ path: path.join(SHOTS, '00-original-baseline-four-photos.png'), fullPage: true });

// ---- 点击 C → 对话框再次设置 /photo/C.png ----
await page.click('[data-id="C"]');
await page.waitForFunction(() => {
  const d = document.querySelector('dialog');
  const i = document.querySelector('#detail');
  return d?.open && i.complete && i.naturalWidth === 160;
}, null, { timeout: 20000 });
await page.waitForTimeout(300);
mark('c-original-dialog');
const cDialog = imageLike.filter((e) => e.path === '/photo/C.png').length;
await page.screenshot({ path: path.join(SHOTS, '00-original-baseline-c-dialog.png') });

// 关闭模态原图对话框（否则 <dialog> 遮罩会拦截后续“重封”点击）。
await page.click('#close');
await page.waitForFunction(() => !document.querySelector('dialog')?.open);
mark('c-dialog-closed');

// ---- 重封 S14（附件仅改状态文案）----
await page.click('#seal');
await page.waitForFunction(() => document.querySelector('output')?.textContent.includes('S14'));
const resealText = await page.textContent('output');
mark('resealed-s14');

await context.close();
await browser.close();
server.proc.kill('SIGTERM');

const sum = (arr) => arr.reduce((a, e) => a + (e.bodyBytes || e.contentLength || 0), 0);
const countByPath = {};
for (const e of imageLike) countByPath[e.path] = (countByPath[e.path] || 0) + 1;

const report = {
  question: '170-1 封包见证 · 附件原始反例基线',
  generatedAt: new Date().toISOString(),
  fixtureDist: DIST,
  fixtureLab: LAB,
  site: server.url,
  scenario: '附件 dist/app.js 原始实现：冷开即 fetch /photo/C.png；同见证被拒；两不同见证开封时四张 160x120 原图齐发；点 C 再开原图；重封仅改文案。',
  duplicateRejectText: duplicateText,
  duplicateStageImageResponses: afterDuplicate,
  resealText,
  phases,
  requestTimeline: requests,
  imageResponses: imageLike,
  countByPath,
  preWitnessImageResponses: preWitness,
  preWitnessImageBodyBytes: sum(preWitness),
  openBatchImageBodyBytes: sum(atOpen.filter((e) => e.path.startsWith('/photo/'))) - sum(preWitness),
  // 从进入页面到四件“预览”稳定这一段，原始实现实际取得的图片响应体（含见证前预取的 C）
  coldToFourStableImageBodyBytes: sum(atOpen),
  cPhotoResponseCountByEnd: cDialog,
  totalImageLikeBodyBytes: sum(imageLike),
  pinChecks: imageLike
    .filter((e) => PIN[e.path] && e.sha256)
    .map((e) => ({ path: e.path, shaOk: e.sha256 === PIN[e.path], sha256: e.sha256 })),
  conclusion: '原始实现把内件原图当作清点缩略：见证完成前脚本顶层 fetch 了 C 原图（57803B 预取）；'
    + '开封瞬间四张 160×120 原图（每张 57803B，合计 231212B）同时占用柜台链路；'
    + '点击 C 又重复请求 C 原图。正确做法是见证通过后只加载 4 张 146B 纯色标记缩略（合计 584B），'
    + '原图仅在点击本件时按需加载一张。',
};
fs.writeFileSync(path.join(OUT, 'seal-original-baseline.json'), JSON.stringify(report, null, 2));
console.log('\n=== 原始基线关键数字 ===');
console.log('见证前预取图片字节:', report.preWitnessImageBodyBytes);
console.log('开封批次(四张原图)字节:', report.openBatchImageBodyBytes);
console.log('冷开到四预览稳定累计图片字节:', report.coldToFourStableImageBodyBytes);
console.log('全程图片响应字节:', report.totalImageLikeBodyBytes, '按路径次数:', countByPath);
console.log('duplicate text:', duplicateText, '| reseal:', resealText);
console.log('JSON ->', path.join(OUT, 'seal-original-baseline.json'));
