# 多站失物招领与保管交还 · 修订版前端发布

公众公告 + 工作人员柜台的前端发布构建。本次修订解决了原发布版**公众公告导航即拉取大批柜台资源**的问题，并修正了保管归属语义（拟移交不得当作已接收）。

## 修订点

1. **公众/柜台代码分离**：原发布版 `public.js` 与 `clerk.js` 是同一文件，静态 `import` 了
   `handover.js`（交接指引，约 126 KiB）与 `inventory.js`（保管指引，约 128 KiB），导致公众打开公告
   即下载约 255.5 KiB 柜台资源。修订后：
   - `public.js` 只含允许公开的数据（公开描述 + 咨询站），不 import 任何柜台资产；
   - `clerk.js` 先校验本地角色，通过后才动态 `import('/staff-core.js')`；
   - `handover.js` / `inventory.js` 只在柜台员点击对应按钮时按需动态导入。
2. **归属语义修正**：保管事件为只追加日志，`拟移交` 与 `已确认接收` 是两条独立事件；
   查询实际归属只认 `已确认接收`，在途的拟移交不计入。
3. **公众入口信息边界**：公众页只显示公开描述与咨询站（`Blue flask · East/West service`），
   不显示实际存放地点、认领证据、工作人员指引；柜台指引资源也不会进入公众会话。

冻结资产 `handover.js` / `inventory.js` / `staff-reference.txt` / `lab.json` 与题目附件字节一致
（构建时 SHA-256 校验，见 `build.mjs` 输出 `frozen-ok`），延迟配置不变：
`staff-core.js` 200ms、`handover.js` 220ms、`inventory.js` 220ms。

## 目录结构

```
dist/            修订版发布产物（构建输出，可直接运行）
src/             发布源码（src/assets/ 为与附件一致的冻结资产）
build.mjs        发布构建：node build.mjs（零依赖，Node 22）
serve.py         静态服务：lab.json 延迟 + no-store + gzip 内容编码
tools/           浏览器复现/验证脚本（Playwright + 真实 Chromium）
verification/    浏览器记录（HAR + 指标 JSON + 分析）
Dockerfile / docker-compose.yml
```

## 本地启动

```bash
# 方式一：直接运行（Python 3.12，无第三方依赖）
python3 serve.py dist --port 8000
# 公众公告  http://127.0.0.1:8000/
# 柜台      http://127.0.0.1:8000/clerk.html

# 方式二：Docker / Compose（一键）
docker compose up --build
# 公众公告  http://localhost:8000/
```

重新构建发布产物：`node build.mjs`（会校验冻结资产与题目附件的 SHA-256 一致）。

## 测试账号（本地角色模拟，无真实账号）

- **公众（游客）**：不需要任何设置，会话为空即是公众身份。
- **柜台员**：在同源会话中把 `user` 设为 `clerk` 再访问柜台页。DevTools 控制台执行：
  ```js
  sessionStorage.setItem('user', 'clerk')
  ```
  然后打开 `/clerk.html`（或在公告页设置后点击“柜台入口”）。清除：`sessionStorage.clear()`。

## 使用流程

- **公众**：打开公告 → 输入编号（预填 `LF-014`）→ 查询 → 显示公开描述与咨询站。
- **柜台员**：柜台页显示 `LF-014 · 当前实际归属`（初始 East）：
  - `核实际原站`：显示该件实际归属；若有在途拟移交，会注明“未确认接收，不计入实际归属”；
  - `移交到 West`：按需加载交接指引（HANDOVER-012），登记一条**拟移交**，实际归属不变；
  - `确认接收`：补记**已确认接收**，实际归属变更为 West；
  - `打开保管历史`：按需加载保管指引（INVENTORY-012），并列出该件全部保管事件。

## 本题的验证方式

浏览器验证脚本使用真实 Chromium（Playwright，全局安装于 `/opt/node-22/lib/node_modules/playwright`），
每个场景均为全新浏览器上下文（空缓存），服务端 `no-store` 且按 `lab.json` 施加延迟；
脚本字节取自浏览器 Resource Timing 的 `encodedBodySize`（即压缩后响应体字节）。

```bash
# 1) 复现原始发布版异常（需先解包题目附件到 /tmp/fixture）
node tools/repro-original.mjs /tmp/fixture/dist /tmp/fixture/lab.py
#    产出 verification/original-release.har / .json

# 2) 修订版全流程验证（18 项断言，任一失败退出码非零）
node tools/verify-revised.mjs
#    产出 verification/revised-*.har / verify-summary.json
```

### 实际验证结论（2026-12-08，本容器内真实执行）

原始发布版（附件 `dist`，附件 `lab.py` 提供服务）：
- 空缓存打开公告并查询 `LF-014`，**第一次（公众）导航**即请求 `public.js` + `handover.js` + `inventory.js`，
  脚本响应体合计 **255.5 KiB**（无压缩传输）；游客直访 `/clerk.html` 的第二次导航再次拉取两份柜台指引。
  异常请求来自公众公告导航，根因是 `public.js` 与 `clerk.js` 为同一文件并静态导入柜台数据。
  记录见 `verification/original-release.har` 与 `verification/ANALYSIS.md`。

修订版（`dist/`，`serve.py` 提供服务，gzip 生效）——`node tools/verify-revised.mjs` 18/18 通过：
- **公众段**（空缓存开公告 → 查询 LF-014 → 结果显示，约 145ms）：实际获取脚本仅 `public.js`，
  压缩后 **704 B（0.69 KiB）≤ 28 KiB**；该段无任何柜台资产请求，页面无存放地点/认领证据/工作人员指引。
- **公众会话点柜台入口 / 直访 `/clerk.html`**：显示“此页面需要柜台身份”，且仍不请求任何柜台资产。
- **柜台冷开·只移交**（延迟生效）：请求顺序 `clerk.html → clerk.js → staff-core.js → handover.js`，
  累计脚本压缩 **7.61 KiB**（解码 133,636 B）；未请求 `inventory.js`。
  过程中：登记拟移交后归属仍为 East；`核实际原站` 显示 East 并标注拟移交不计入；确认接收后归属 West。
- **柜台冷开·移交后紧接着查历史**：请求顺序 `clerk.html → clerk.js → staff-core.js → handover.js → inventory.js`；
  从点击“打开保管历史”到指引可读 **257 ms**（墙钟；页面内自测 229 ms，对应 inventory.js 的 220 ms 延迟）。
- **复验**：有效柜台员移交后 `核实际原站` 为 West，保管历史含 `拟移交` 与 `已确认接收` 两条事件；
  刷新（同会话）后 West 与历史保持（归属源自保管日志）。

注：本容器内无 Docker 守护进程，镜像构建未实际执行；`Dockerfile` / `docker-compose.yml` 已经静态检查，
容器启动命令与本地启动命令一致（`python serve.py dist --host 0.0.0.0 --port 8000`）。
