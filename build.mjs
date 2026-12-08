// 发布构建：src/ -> dist/。零依赖，Node 22 直接运行：node build.mjs
// 入口与核心逻辑文件来自 src/ 根；柜台指引数据等冻结资产来自 src/assets/（与题目附件字节一致）；
// 170-1 封包见证的图片资产来自 src/seal/（与题目 fixture.zip 内 dist 的 SHA-256 逐字节一致）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'dist');

const ENTRY_FILES = [
  'index.html', 'clerk.html', 'seal.html',
  'public.js', 'clerk.js', 'seal.js', 'staff-core.js',
];
const ASSET_FILES = ['handover.js', 'inventory.js', 'staff-reference.txt', 'lab.json'];

// 封包见证资产：[src 内相对路径, dist 内相对路径]（保留 seal/ 目录结构）。
const SEAL_FILES = [
  ['seal-lab.json', 'seal-lab.json'],
  ['seal/sheet.png', 'seal/sheet.png'],
  ['seal/thumb/A.png', 'seal/thumb/A.png'],
  ['seal/thumb/B.png', 'seal/thumb/B.png'],
  ['seal/thumb/C.png', 'seal/thumb/C.png'],
  ['seal/thumb/D.png', 'seal/thumb/D.png'],
  ['seal/photo/A.png', 'seal/photo/A.png'],
  ['seal/photo/B.png', 'seal/photo/B.png'],
  ['seal/photo/C.png', 'seal/photo/C.png'],
  ['seal/photo/D.png', 'seal/photo/D.png'],
];

// 题目附件清单（版本索引.json / 既有冻结资产）中的 SHA-256，构建时必须字节一致。
const FROZEN_SHA256 = {
  // 基础项目冻结资产（父任务附件）
  'handover.js': 'dbb1c637d1955bc2af93ecc99cf0e2f134a5074a944fd4eec0a9b659d04a954b',
  'inventory.js': '2acf4e958f56c2156ab11e7d1042a7f442b7d006e2c3a38bcc2c010a06c59faa',
  'staff-reference.txt': '322c5654640ab975f677ceb9f5503ee335c5626fb917265a7a0f8b77e03c7223',
  'lab.json': '0800e53eb1e2b2c50585d27bd2f0604d24fa250370109e2db809ea7bb04b8916',
  // 170-1 fixture.zip《版本索引.json》钉住的封包图片
  'seal/sheet.png': 'e8b2e83fcb64fbaa99d39c2488077c752e88890b40a6b425947d0041c5b5d4b1',
  'seal/thumb/A.png': '90eee04628f4fda0444a2c925a77638b0de1e42dc61bf6d75438aebd937a3b46',
  'seal/thumb/B.png': '787c1de56a4f4604757dbc5f017643b3388b4a03bdd7239324e521a92f8a613a',
  'seal/thumb/C.png': '59609230f0c4fbc3490d4ae4cfdc6b6120ad1a828090424e935440991409be68',
  'seal/thumb/D.png': '2adfc42a2a20f80bf05e14fbe50ff8efc663a84215e861a1f072c118b0c08b11',
  'seal/photo/A.png': 'd96b4aec24f397ac0472432401238ee8251289501c64b7b9e6603969f5a35d1f',
  'seal/photo/B.png': 'c20fa9b9e855b667bb8a8c3d457fbde8696497961eedc150ae89a6b8a3aa8f94',
  'seal/photo/C.png': 'c067bf60561b77f885f97d81264abfcc7d415b80abca3d6ea58a8f84ca1c50e0',
  'seal/photo/D.png': '66b1ee25f9df3361accacf200c4aa2e945088927a7f323d7cd7d615a72cfc3c5',
};

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let fail = 0;
let copied = 0;

function copyVerified(fromAbs, toRel, pinKey) {
  const buf = fs.readFileSync(fromAbs);
  const toAbs = path.join(OUT, toRel);
  fs.mkdirSync(path.dirname(toAbs), { recursive: true });
  fs.writeFileSync(toAbs, buf);
  const digest = sha(buf);
  const frozen = FROZEN_SHA256[pinKey];
  const mark = frozen ? (digest === frozen ? 'frozen-ok' : 'FROZEN-MISMATCH') : 'revised';
  if (frozen && digest !== frozen) fail++;
  console.log(`${mark.padEnd(15)} ${toRel}  ${buf.length}B  sha256=${digest}`);
  copied++;
}

for (const name of ENTRY_FILES) {
  copyVerified(path.join(SRC, name), name, name);
}
for (const name of ASSET_FILES) {
  copyVerified(path.join(SRC, 'assets', name), name, name);
}
for (const [fromRel, toRel] of SEAL_FILES) {
  // seal-lab.json 是本工程新增的延迟清单（非附件冻结文件），不做哈希钉死；图片全部钉死。
  copyVerified(path.join(SRC, fromRel), toRel, toRel);
}

if (fail) {
  console.error(`构建失败：${fail} 个冻结资产与题目附件不一致`);
  process.exit(1);
}
console.log(`dist/ 构建完成：${copied} 个文件（入口 ${ENTRY_FILES.length} + 基础资产 ${ASSET_FILES.length} + 封包资产 ${SEAL_FILES.length}）`);
