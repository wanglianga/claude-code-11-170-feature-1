# 170-1 封包见证 · 网络与渲染记录分析

日期：2026-12-08（本容器内真实执行）
对象：`/seal.html` 封包见证视图（在基础公告 / 柜台身份 / 保管记录工程上新增）
工具：Playwright 1.65.1（全局 `/opt/node-22/lib/node_modules/playwright`）+ 隔离 Chromium 159.0.8154.6
      （`/home/node/.cache/ms-playwright/chromium-1255`），每场景**全新 BrowserContext**（空缓存、空 sessionStorage）冷开；
      服务端 `serve.py` 对所有响应发 `Cache-Control: no-store`，图片为 identity 编码，响应体字节即源 PNG 字节。

复跑：

```bash
node build.mjs                         # 校验 9 张附件图片 SHA-256 并产出 dist/
node tools/repro-seal-baseline.mjs /tmp/fixture2/dist /tmp/fixture2/lab.py   # 附件原始反例基线
node tools/verify-seal.mjs              # 50 项断言；产出 seal-verify-summary.json / seal-*.har / shots/
```

> 下文毫秒数取自交付前最后一次通过运行（`seal-verify-summary.json` 的 `generatedAt=2026-12-08T16:19:38Z`，
> 50/50、退出码 0）；不同运行的毫秒会随自动化操作时机小幅波动，**响应体字节、SHA-256、canvas 指纹与断言结果为确定性证据**。
> 附件解包：`unzip /task-input/fixture.zip -d /tmp/fixture-seal`（`dist/` 内 ASCII 路径不受中文文件名编码影响）。
> 本次基线实际使用的解包目录为 `/tmp/fixture2`，数字来自 `verification/seal-original-baseline.json`（15:58 运行，未再变动）。

## 1. 结论速览

| 指标 | 要求 | 实测（修订实现） | 附件原始实现（反例基线） |
| --- | --- | --- | --- |
| 见证通过前的内件图片请求 | 0 | **0 请求 / 0 B**（S1/S2 重复签阶段同样为 0） | 进页后 +76ms 即 `fetch('/photo/C.png')`，**57,803 B** 预取 |
| 进页 → 四件预览稳定的图片响应体 | ≤ 20 KiB（20,480 B） | **584 B = 0.570 KiB**（4 × 146 B 缩略） | **289,015 B ≈ 282.2 KiB**（预取 C 57,803 + 四张原图 231,212） |
| 四件预览内容 | 缩略可核、每件可开本件原图 | 4 × 72×54 纯色标记，主色与 `sheet.png` 色带 A–D 完全一致（主色占比 100%） | 4 × 160×120 高熵原图直接当缩略（各 57,803 B） |
| 查看 C 原图 | 只开 C、核对内容与源尺寸 | 仅 `GET /seal/photo/C.png` **57,803 B**；SHA-256 与附件一致；canvas 像素指纹 FNV-1a=849415901 与附件解码一致；`naturalWidth/Height=160×120` | C 在见证前已被预取、开封批又下载一次；点 C 对话框复用已加载资源 |
| 同一见证重复签 | 仍封闭 | 拦截文案 + 审计事件；`#contents` 隐藏、无图片节点、0 图片字节（S1 共 10 项断言） | 附件页同样拒绝（`需要两名不同见证`），但**预取已经发生** |
| 两位不同见证开封 → 离开 | 覆盖“一眼四件就走” | S2：W-01 林岚 + W-02 周彻；离开小结；离开后图片请求仍为 4、原图 0 | 无“离开”办理与持久化 |
| 重封 | S14；四件保持待归属 | 写 `S13→S14` + 四件 `待归属` 日志；刷新后恢复；`/clerk.html` 保管历史可见 | 仅把 output 文案改成“已重封 S14 · 4 件待归属”，无记录、刷新即失 |

主验证 **50/50 断言通过**（`verification/seal-verify-summary.json`，`allPassed:true`）；
既有修订版回归 `tools/verify-revised.mjs` **18/18 通过**，证明对 `staff-core.js / clerk.js / public.js / build.mjs / serve.py`
的扩展没有破坏基础公告、柜台身份与交接/保管流程。

## 2. 三段消耗分别落在哪里

字节口径：Playwright `response.body()` 实际取得的响应体字节，并与浏览器 Resource Timing
`encodedBodySize` 交叉核对（PNG 无 Content-Encoding，二者相等）。时间为页面内 Resource Timing /
录制器相对导航起点的毫秒。

### 段 A —— 开封前预取（进入页面 → 两位见证通过）

**原始反例（附件 `dist/app.js`，`seal-original-baseline.json`）**

请求时间线（录制器起点≈导航）：

```
+14ms  GET document /            （附件 index.html）
+63ms  GET script   /app.js
+76ms  GET fetch    /photo/C.png   ← app.js 第 5 行顶层无条件 fetch，见证字段都还没填
```

- 该响应体 **57,803 B**（SHA-256 `c067bf60…c50e0`，即附件 `photo/C.png`），资源类型是 `fetch`；
  页面代码没有消费响应体，却已经把 C 的完整原图拉到柜台链路。
- 随后同一见证填两个相同编号点击，被 `需要两名不同见证` 拒绝——拒绝发生在预取之后，**泄露与浪费已经成立**。

**修订实现（S1/S2 实测，`seal-verify-summary.json`）**

```
+2~4ms  GET document /seal.html
+18~26ms GET script  /seal.js
+30~45ms GET script  /staff-core.js   （身份为 clerk 后动态 import；服务端 200ms 延迟）
        …… 填见证、同见证重复签被拦截、更正第二见证人 ……
```

- 此阶段**没有任何** `/seal/thumb|photo|sheet/*.png` 请求；S1 专门在重复签后结算：
  `responses=0 bytes=0`。
- 结构性保证：缩略 `<img>` 元素只在 `openBag()` 校验通过后才由 `renderGrid()` 创建并设置 `src`；
  `seal.js` 顶层与任何事件处理器中都不存在对原图的 `fetch`/`new Image()`/`<link preload>`；
  `sheet.png` 只作为 `<a target=_blank>` 链接，点击才会请求。
- 门控场景 S0（无 clerk 会话）更早：只返回门控 HTML，连 `staff-core.js` 都不加载。

**落点**：原始实现的开封前消耗 = **1 张 C 原图 57,803 B**，落在“脚本顶层副作用”；修订实现 = **0 B**，
页面在封闭态只加载 `seal.html + seal.js + staff-core.js` 三个文本/脚本资源（gzip 后更小，不计入图片预算）。

### 段 B —— 开封后渲染（见证通过 → 四件预览稳定）

**原始反例**：两位不同见证点击后，附件 `app.js` 循环为 A/B/C/D 直接设置
`image.src='/photo/'+id+'.png'`，四张 **160×120 原图同批**进入网格：

```
+981ms GET image /photo/A.png  57,803B  sha d96b4aec…
+981ms GET image /photo/B.png  57,803B  sha c20fa9b9…
+981ms GET image /photo/C.png  57,803B  sha c067bf60…   （与段 A 的预取是两个独立响应）
+981ms GET image /photo/D.png  57,803B  sha 66b1ee25…
```

- 本批图片响应体合计 **231,212 B（225.8 KiB）**；从冷开到四件“预览”稳定累计
  **289,015 B（282.2 KiB）**，是本题 20 KiB 预算的 **14.1 倍**。
- CSS 把原图裁进 72×54 的 `.crop` 框，用户看到的是小图，网络上却按完整原图付费——
  正是题面“清点时四张原图又一起占用柜台链路”。

**修订实现（S2，`scenarios.previewLeave`）**：校验两位不同见证后，`renderGrid()` 同批插入四张缩略：

```
+602ms GET image /seal/thumb/A.png  200  146B  sha 90eee046…  RT start=576.9 end=657.9
+602ms GET image /seal/thumb/B.png  200  146B  sha 787c1de5…  RT start=577.0 end=657.2
+602ms GET image /seal/thumb/C.png  200  146B  sha 59609230…  RT start=577.1 end=658.9
+602ms GET image /seal/thumb/D.png  200  146B  sha 2adfc42a…  RT start=577.1 end=656.3
```

（`startTime/responseEnd` 为 Resource Timing 相对导航起点；65ms 缩略延迟沿用附件 fixture `lab.json`
语义、由本工程 `src/seal-lab.json` 配置并经 `serve.py` 合并；四张由 ThreadingHTTPServer 并行处理，
RT 区间约 79–82ms（含 65ms 延迟）全部落地。录制器 +602ms 是 Node 侧
`Date.now()` 偏移，其起点早于浏览器导航起点，与 RT 时钟相差约 25ms；该偏移还包含同会话内先做重复签、
再更正第二见证的自动化操作时间。）

- 本批实际取得图片响应体 **4 × 146 = 584 B = 0.570 KiB**，对 20 KiB 上限有 **35 倍余量**；
  与原始实现同窗口 289,015 B 相比降至 **0.20%（约 495 分之一）**。
- 渲染记录（浏览器 canvas 解码每张缩略后取主色，`scenarios.previewLeave.thumbRender`）：

| 件 | 源尺寸 | 主色（canvas 实测） | 与 `sheet.png` 色带/附件缩略一致性 | 主色占比 | 渲染几何（CSS 放大展示） |
| --- | --- | --- | --- | --- | --- |
| A | 72×54 | `#b45535` 赭红 RGB(180,85,53) | = `thumb/A.png` 唯一色 = sheet 第 1 带 | 100% | ~230×172 |
| B | 72×54 | `#196079` 青蓝 RGB(25,96,121) | = `thumb/B.png` = sheet 第 2 带 | 100% | ~230×172 |
| C | 72×54 | `#547c42` 墨绿 RGB(84,124,66) | = `thumb/C.png` = sheet 第 3 带 | 100% | ~230×172 |
| D | 72×54 | `#b6852c` 赭黄 RGB(182,133,44) | = `thumb/D.png` = sheet 第 4 带 | 100% | ~230×172 |

  四张缩略均 `complete=true`、`naturalWidth/Height=72/54`；页面卡片同时以圆点 + 十六进制色码 + 色名
  把“可核标记”直接呈现在柜台视图上（截图 `shots/02-four-previews.png`）。
- 稳定判定：等待四张 `img.complete && naturalWidth===72`，再两帧 rAF + 400ms 渲染沉降；
  末次运行墙钟“开封点击→稳定”556ms（含 400ms 沉降等待）。

**落点**：开封后渲染段的消耗从“4 张完整原图 231,212 B”落到“4 张专用缩略 584 B”，
且请求批次仍是同一个并行批次，柜台“一眼看四件”的交互不变。

### 段 C —— 查看原图（柜台选择任意一件核原图）

**修订实现 S3（只点 C）**：

```
+580ms  四张缩略同批（584B，冷开预算段）
+1116ms GET image /seal/photo/C.png   200  57,803B
        RT startTime=1112.5 responseEnd=1133.3 encodedBodySize=57803
```

- 全场景 `/seal/photo/` 响应**只有 C 一条**；A/B/D 的原图请求数为 0（断言
  “点击 C 后仅请求 C 一张原图”通过）。
- 内容核对（三重）：
  1. 线上响应体 SHA-256 = `c067bf60561b77f885f97d81264abfcc7d415b80abca3d6ea58a8f84ca1c50e0`，
     与 fixture《版本索引.json》中 `dist/photo/C.png` 完全一致；
  2. 对话框 `<img>` 的 `naturalWidth×naturalHeight = 160×120`（源图尺寸；对话框 CSS 放大渲染为 560×421，
     截图 `shots/03-c-original-dialog.png`）；
  3. 浏览器把已解码像素画到 canvas 提取 RGB，计算 FNV-1a(32) = **849415901**、平均色 (127,128,127)、
     独立颜色数 19187——与用 Python 按 PNG 反滤波解码附件 `photo/C.png` 后同一算法的黄金值逐项相等，
     证明浏览器实际渲染的就是附件 C 的真实内容（高熵彩色噪声图，而非占位图）。
- 点击到原图可读约 67ms（本机回环、照片未配置延迟）；查看动作另写一条
  `view-original` 保管事件（含件号、尺寸、字节、哈希）。
- 完整 S3 旅程图片总消耗 = 缩略 584 + C 原图 57,803 = **58,387 B（57.0 KiB）**；
  注意 20 KiB 预算的口径仅覆盖“进入页面→四件预览稳定”的缩略段（584 B），原图段是用户显式触发、
  按件计费的独立段。

**原始反例对照**：段 C 在原始实现里没有“按需”语义——C 在段 A 被顶层 `fetch` 预取一次、
在段 B 作为网格 `<img>` 又下载一次（基线 `countByPath['/photo/C.png']=2`）；
点击 C 打开对话框时，`#detail.src` 指向同一 URL，Chromium 复用仍存活的图片资源，
录制器未观察到新的网络响应（`seal-original-baseline.json` 时间线止于重封）。
也就是说，原始页面把“查看原图”的成本提前到了见证前和清点批，且四件原图全部预付。

### 段 D —— 不打开原图就离开 / 重封

- **离开路径（S2）**：四预览记录完成后点击“清点完毕 · 离开（不打开原图）”，
  页面收起清点区、出具办理小结（含四件标记色与“未打开任何完整原图”），写 `leave` 保管事件；
  结算图片请求数仍为 4（仅缩略），原图 0，**离开段新增图片字节 0**。
- **重封 S14（S3）**：点击“重封 S14”写 `reseal` 事件
  `{oldSeal:'S13', newSeal:'S14', items:[{id:A..D, attribution:'待归属'}…]}`，
  顶部封签 chip 由橙色 S13 变为绿色 S14（袋号 chip 始终 LF-014），清点区收起，
  出现重封小结与“不代表任何人有权领走”声明；**重封段新增图片字节 0**，页面无任何领取/认领/出库按钮。
- **待归属事实保留**：同一上下文 `page.reload()` 后，`seal.js` 从 sessionStorage 只追加日志读取
  最新 `reseal` 事件并恢复 S14 小结与记录列表（截图 `shots/05-restored-after-reload.png`）；
  再导航到 `/clerk.html` 点击“打开保管历史”（按需加载 `inventory.js`，220ms 延迟），
  同一日志经 `staff-core.describeEvent` 渲染出“封包见证开封 / 核原图 C / 重封 S13→S14·四件待归属”
  三条记录（截图 `shots/06-clerk-history-with-seal.png`）。既有归属语义未被污染：
  封包事件 `type:'seal'` 不参与 `custody()` 的实际归属计算，柜台初始归属仍为 East，
  18/18 回归通过。

## 3. 场景与产物索引

| 场景 | 上下文/HAR | 关键断言 | 截图 |
| --- | --- | --- | --- |
| S0 身份门控 + 一键进入 | `seal-gate.har` | 门控文案、0 图片、不加载 staff-core、进入后表单 | `shots/00-seal-gate.png` |
| S1 同一见证重复签 | `seal-duplicate.har` | 10 项：初始封闭、重复签拦截、0 图片字节、审计事件、空身份拦截、无错误 | `shots/01-duplicate-blocked.png` |
| S2 重复签→两不同见证→四缩略→离开 | `seal-preview-leave.har` | 17 项：批次/字节/哈希/尺寸/主色/预算 584B≤20KiB、无原图、离开 0 新增、日志三事件 | `shots/02-four-previews.png` |
| S3 只开 C→核对→重封→刷新→柜台历史 | `seal-c-reseal.har` | 18 项：C 唯一请求/57803B/SHA/160×120/像素指纹、S14、待归属、刷新恢复、柜台历史 | `shots/03..06-*.png` |
| 附件原始基线 | `seal-original.har` | 预取 57,803B、开封批 231,212B、累计 289,015B、哈希核对 | `shots/00-original-baseline-*.png` |

机器可读记录：`verification/seal-verify-summary.json`（50 条断言 + 每场景请求时间线/响应体哈希/
canvas 渲染记录/三段消耗汇总）、`verification/seal-original-baseline.json`、四个 `seal-*.har`。

## 4. 启动与复现

```bash
# 本地（Python 3.12 标准库 + Node 22 构建，零运行时依赖）
node build.mjs
/opt/python-3.12/bin/python3 serve.py dist --host 127.0.0.1 --port 8000
#   封包见证  http://127.0.0.1:8000/seal.html
#   公众公告  http://127.0.0.1:8000/      柜台 http://127.0.0.1:8000/clerk.html

# 浏览器手工验证：先在同源会话设置柜台身份
sessionStorage.setItem('user','clerk')
# 见证输入建议：见证人一 W-01 林岚 / 见证人二 W-02 周彻；
# 重复签测试：两个见证位都填 W-01 林岚（各自点“本地确认”后点开封，应被拦截）。

# 一键验证（自动构建 + 起服务 + 隔离 Chromium 全流程）
node tools/verify-seal.mjs
```

Docker / Compose：`Dockerfile` 以 `python:3.12-slim` 运行 `serve.py dist`，`COPY dist/ ./dist/`
已包含 `seal/` 图片树与 `seal-lab.json`；`docker compose up --build` 后访问
`http://localhost:8000/seal.html`。**本容器内无 Docker 守护进程/CLI，镜像构建未实际执行**
（与上一轮记录一致）；已用与容器内相同的启动命令（`python serve.py dist --host 0.0.0.0 --port 8000`）
完成真实服务与浏览器验证。
