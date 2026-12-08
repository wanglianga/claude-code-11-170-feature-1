# 多站失物招领与保管交还 · 含 170-1 封包见证的前端发布

公众公告 + 工作人员柜台的前端发布构建。在既有“公众/柜台代码分离 + 保管归属语义”修订版之上，
新增 **170-1 柜台封包见证视图**（`/seal.html`）：袋号 `LF-014` 与封签 `S13` 分开识别，
两位**不同**见证人各自完成本地确认后才展示四件内物的**缩略标记**；每件可按需打开本件
160×120 完整原图；清点后重封 `S14`，四件始终保留**待归属**事实，开封/重封均不产生领取权。

## 170-1 封包见证（本次新增）

针对题面反例（附件 `fixture.zip` 的 `dist/app.js`）：原页面在脚本顶层无条件 `fetch('/photo/C.png')`
——**见证完成前就拉取 C 原图 57,803 B**；两位见证开封时又把四张 160×120 原图（各 57,803 B，
合计 231,212 B）同时塞进清点网格。修订后的网络消耗（隔离 Chromium 冷开实测，详见
`verification/SEAL-ANALYSIS.md` 与 `verification/seal-verify-summary.json`）：

| 段 | 附件原始实现 | 本工程实现 |
| --- | --- | --- |
| 开封前（进页→见证通过） | 预取 C 原图 **57,803 B** | **0 图片请求 / 0 B** |
| 进页→四件预览稳定 | 四张原图 + 预取共 **289,015 B**（≈282 KiB） | 四张 72×54 缩略共 **584 B = 0.57 KiB**（预算 20 KiB，余量 35×） |
| 查看某件原图 | 四件原图已全部预付，点 C 复用已加载资源 | 仅点击的那件请求 160×120 原图（C = 57,803 B，SHA-256 与附件一致，canvas 像素指纹一致） |
| 不打开原图离开 / 重封 S14 | 无离开办理；重封仅改文案、无持久化 | 离开/重封均 **0 新增图片**；S14 与“四件待归属”写入只追加保管日志，刷新与柜台保管历史均可查 |

业务规则：

1. **标识分离**：`LF-014` 是手提袋（案件）编号，`S13` 是当前封签编号；重封后封签更新为 `S14`，袋号不变。
2. **双见证本地确认**：两个见证位各填姓名/工号并点击“本地确认”（可“更正”）；两位身份相同
   （同一见证重复签）时点开封会被拦截，页面保持封闭、不加载任何内件图片，并写一条
   `duplicate-reject` 审计记录。
3. **缩略先行、原图按需**：开封成功后才把四张 `/seal/thumb/{A,B,C,D}.png`（146 B/张，纯色可核标记，
   色值与附件 `sheet.png` 四条色带一一对应：A `#b45535` 赭红、B `#196079` 青蓝、C `#547c42` 墨绿、
   D `#b6852c` 赭黄）插入页面；点击任意卡片才请求 `/seal/photo/<该件>.png`（57,803 B/张，160×120）。
4. **待归属语义**：开封与重封只是见证清点/保管动作；页面不提供领取/认领/出库按钮，
   归属变更仍只认柜台保管记录中的“已确认接收”（沿用 `staff-core.js` 既有语义；封包事件
   `type:'seal'` 不参与实际归属计算）。
5. **沿用基础工程**：页头保留基础公告入口；封包页与 `/clerk.html` 共用同一柜台身份门控
   （`sessionStorage.user='clerk'`）与同一只 `sessionStorage` 只追加保管日志；柜台页工具栏新增
   “封包见证 LF-014 / S13”入口，公告页也有通往封包页的普通链接（不加载任何柜台资产）。

图片资产来自题目附件 `fixture.zip`，复制到 `src/seal/` 并在 `build.mjs` 中按附件
《版本索引.json》的 SHA-256 逐字节钉死（构建输出 `frozen-ok`）；`src/seal-lab.json`
保留附件延迟语义（缩略 65ms、标记图 95ms，原图无延迟），由 `serve.py` 与基础 `lab.json` 合并加载。

## 目录结构

```
src/
  index.html / public.js      基础公众公告（仅公开数据；新增 /seal.html 导航链接）
  clerk.html / clerk.js       柜台交接（身份门控 + 按需加载指引；新增封包见证入口、封包记录展示）
  seal.html / seal.js         170-1 封包见证视图（双见证/缩略/单件原图/离开/重封/恢复）
  staff-core.js               保管领域逻辑 + 封包事件记录（同一只追加日志、统一事件描述）
  assets/                     基础冻结资产 handover.js / inventory.js / lab.json / staff-reference.txt
  seal/                       附件图片（sheet.png、thumb/A-D.png、photo/A-D.png），字节钉死
  seal-lab.json               封包图片延迟清单（serve.py 合并）
build.mjs                     发布构建：src/ -> dist/（零依赖，Node 22；SHA-256 校验）
serve.py                      静态服务：lab.json + seal-lab.json 延迟、no-store、文本 gzip
tools/
  common.mjs                  Playwright/服务/HAR/资源计时公共工具
  repro-original.mjs          复现上一轮“公众导航拉取柜台资源”原始异常
  verify-revised.mjs          基础修订版 18 项回归
  repro-seal-baseline.mjs     复现附件 170-1 原始反例（见证前预取 + 四原图齐发）
  verify-seal.mjs             170-1 封包见证 50 项隔离 Chromium 验证（自动构建）
verification/
  SEAL-ANALYSIS.md            封包三段消耗网络/渲染分析（本题主分析）
  seal-verify-summary.json    50 项断言 + 网络时间线/响应体哈希/canvas 渲染记录
  seal-original-baseline.json 附件原始反例基线数字
  seal-*.har                  S0-S3 与原始基线的完整 HAR
  shots/                      门控/重复签/四预览/C 原图/重封/恢复/柜台历史/基线截图
  ANALYSIS.md / verify-summary.json / original-release.json  上一轮修订验证记录
Dockerfile / docker-compose.yml
```

## 本地启动

```bash
# 方式一：直接运行（Python 3.12 标准库，无第三方依赖；Node 22 仅构建/验证用）
node build.mjs                      # 生成 dist/（含 seal/ 图片树），校验冻结哈希
/opt/python-3.12/bin/python3 serve.py dist --host 127.0.0.1 --port 8000
#   公众公告   http://127.0.0.1:8000/
#   柜台交接   http://127.0.0.1:8000/clerk.html
#   封包见证   http://127.0.0.1:8000/seal.html

# 方式二：Docker / Compose（一键；构建上下文为仓库根，镜像内运行同一 serve.py）
# 本工作区已执行过 node build.mjs 并保留 dist/（含 seal/ 图片树）；
# 若在纯 git 检出（dist/ 被 .gitignore 忽略）中构建，先在宿主执行一次 node build.mjs。
docker compose up --build
#   公众公告 http://localhost:8000/  封包见证 http://localhost:8000/seal.html
```

> 本任务容器内没有 Docker 守护进程/CLI，镜像构建未在本容器实际执行；Dockerfile 仅 `COPY dist/`
> 与 `serve.py`，`dist/` 已包含全部封包资产，容器启动命令与上面的本地命令一致。

重新构建：`node build.mjs`（基础冻结资产与 9 张封包图片均做 SHA-256 校验，不匹配则构建失败）。

## 测试账号与见证输入（均为本地模拟，无真实账号）

- **公众（游客）**：无需设置；直接访问 `/seal.html` 会看到“需要柜台身份”门控，
  可点击门控页的“以柜台演练身份进入”（等价于下面的控制台操作）。
- **柜台员**：同源会话在 DevTools 控制台执行
  ```js
  sessionStorage.setItem('user', 'clerk')
  ```
  然后打开 `/clerk.html` 或 `/seal.html`（公告页/柜台页也有入口链接）。清除：`sessionStorage.clear()`。
- **见证人（封包视图内填写，纯本地确认）**：
  - 正常开封：见证人一 `W-01 林岚`（点“本地确认”），见证人二 `W-02 周彻`（点“本地确认”），
    再点“双见证齐备 · 开封 S13”。
  - 重复签拦截测试：两个见证位都填 `W-01 林岚` 并分别确认后点开封 → 应提示
    “两位见证人不能为同一人……保持封闭”，四件不出现、无图片请求；随后对第二位点“更正”，
    改为 `W-02 周彻` 再确认即可开封。

## 封包办理操作路径（可在真实浏览器手工走查）

1. 冷开 `/seal.html`（柜台身份）：页面只显示 LF-014 / S13 标识、双见证表单与空保管记录，
   网络面板中无任何内件图片。
2. 同一见证重复签 → 被拦截仍封闭（保管记录新增 `duplicate-reject`）。
3. 两位不同见证确认并开封 → 四件缩略标记同批出现（A/B/C/D 纯色 + 色码），可截图/记录；
   此时网络只有 4 个 146 B 缩略响应。
4. **路径一（一眼四件后离开）**：点“清点完毕 · 离开（不打开原图）”→ 办理小结注明未开原图、
   四件待归属；网络无原图请求。
5. **路径二（核 C 原图）**：重新冷开并双见证开封后，点“内件 C”卡片 → 对话框打开
   `/seal/photo/C.png`（160×120，57,803 B），caption 给出源路径、尺寸与 SHA-256；
   核对后点“关闭原图”。
6. 点“见证清点完成 · 重封 S14”→ 封签 chip 变 S14，小结列出四件均“待归属”并声明无领取权；
   刷新页面，状态从保管日志恢复；到 `/clerk.html` →“打开保管历史”可见开封/核 C/重封记录。

## 本题的验证方式与实际结论（2026-12-08，本容器真实执行）

浏览器验证使用真实 Chromium（Playwright 全局安装于 `/opt/node-22/lib/node_modules/playwright`，
浏览器在 `/home/node/.cache/ms-playwright`），每个场景全新上下文、空缓存，服务端 `no-store`
并按 `lab.json` / `seal-lab.json` 施加延迟；图片字节取自 Playwright 实际读取的响应体
（`response.body()` + SHA-256）并用 Resource Timing `encodedBodySize` 交叉核对，
渲染内容用 canvas 解码取主色/像素指纹核对。

```bash
# 1) 附件原始反例基线（先解包 fixture.zip；路径按实际解包位置）
node tools/repro-seal-baseline.mjs /tmp/fixture2/dist /tmp/fixture2/lab.py
#    -> verification/seal-original-baseline.json + seal-original.har + shots/00-original-*

# 2) 封包见证全流程（脚本自动 node build.mjs；50 项断言，失败退出码非零）
node tools/verify-seal.mjs
#    -> verification/seal-verify-summary.json + seal-{gate,duplicate,preview-leave,c-reseal}.har + shots/01..06

# 3) 基础修订版回归（18 项，确认共用文件改动无破坏）
node tools/verify-revised.mjs
```

实际结果：

- **`verify-seal.mjs` 50/50 通过**（退出码 0），按场景分布：S0 身份门控 5 项、S1 同一见证重复签 10 项、
  S2 四缩略预览+不打开原图离开 17 项、S3 只开 C 原图+重封 S14+刷新恢复+柜台历史 18 项，合计 50 项；
  各场景均含“无控制台/页面错误、无失败请求”检查。
  - 预算：S2/S3 冷开到四缩略稳定的图片响应体均为 **584 B（0.570 KiB）≤ 20 KiB**；
    见证前与重复签阶段图片请求 **0**。
  - 批次：四缩略在开封后同一批发起（末次记录 Resource Timing `startTime≈577ms`、`responseEnd≈656–659ms`，
    每张 `encodedBodySize=146`；毫秒随自动化操作时机小幅波动，字节/哈希为确定性证据）；canvas 主色实测 A `#b45535`、B `#196079`、C `#547c42`、
    D `#b6852c`，纯色占比 100%，与附件缩略字节 SHA-256 全部一致。
  - C 核对：仅 `/seal/photo/C.png` 一条原图请求，200 / 57,803 B，SHA-256
    `c067bf60…c50e0` 与附件一致；`naturalWidth×Height=160×120`；浏览器 canvas 像素指纹
    FNV-1a/RGB=`849415901`、均值 (127,128,127)、19187 色，与 Python 解码附件源图的黄金值逐项相同。
  - 流程语义：同一见证重复签被拦截且仍封闭；两位不同见证（W-01 林岚 + W-02 周彻）才开封；
    离开路径零原图；重封 S14 后刷新恢复“四件待归属”，柜台保管历史含三条封包记录；
    全程无领取类按钮、无控制台错误。
- **附件基线 `repro-seal-baseline.mjs` 实测**：见证前预取 C **57,803 B**；
  开封批四张原图 **231,212 B**；冷开到四预览稳定累计 **289,015 B**；
  C 共出现 2 次响应（顶层 fetch + 网格 img），四个图片 SHA 均与清单一致。
- **`verify-revised.mjs` 18/18 通过**：公众公告段脚本 gzip 后 835 B、无柜台资产请求；
  柜台移交/确认接收/保管历史/刷新持久化等既有行为全部保持。
- 三段消耗（开封前预取 / 开封后渲染 / 查看原图）的逐请求时间线、字节与渲染落点见
  `verification/SEAL-ANALYSIS.md`，HAR 与截图在 `verification/`、`verification/shots/`。

## 附：上一轮修订（公众/柜台代码分离与归属语义）仍然有效

- `public.js` 不再静态 import 任何柜台资产；`clerk.js` 校验本地角色后才动态 `import('/staff-core.js')`；
  `handover.js` / `inventory.js` 仅在点击对应按钮时按需加载（延迟 220ms）。
- 保管事件为只追加日志，`拟移交` 与 `已确认接收` 独立；实际归属只认 `已确认接收`。
- 冻结资产 `handover.js` / `inventory.js` / `staff-reference.txt` / `lab.json` 与原附件字节一致
  （构建 `frozen-ok`）。上一轮验证结论见 `verification/ANALYSIS.md` 与 `verification/verify-summary.json`。
