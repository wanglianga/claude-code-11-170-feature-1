// 柜台核心：多站保管/交还的领域逻辑（仅柜台会话动态加载）。
// 保管事件为只追加日志：拟移交 与 已确认接收 是两条独立事件。
// 实际归属只认“已确认接收”；拟移交（在途未接收）不计入实际归属。
//
// 170-1 封包见证：封包/重封/核原图/离开等事件以 type:'seal' 写入同一只日志，
// 与交接事件共用“保管记录”，但不参与站点实际归属计算——
// 开封 S13、重封 S14 都只是见证清点与保管动作，四件内物始终“待归属”，
// 领取权仍只来自交接流程里的“已确认接收”。
const KEY = 'handoffs';
const ITEM = 'LF-014';
const ORIGIN_STATION = 'East';

const read = () => JSON.parse(sessionStorage.getItem(KEY) || '[]');
const write = (log) => sessionStorage.setItem(KEY, JSON.stringify(log));

export function custody(id = ITEM) {
  const events = read().filter((e) => e.id === id);
  const received = events.filter((e) => e.status === '已确认接收');
  const pending = events.filter((e) => e.status === '拟移交'
    && !events.some((r) => r.status === '已确认接收' && r.from === e.from && r.to === e.to));
  return {
    id,
    stations: ['East', 'West', 'South'],
    publicLabel: 'Blue flask',
    actualStation: received.length ? received[received.length - 1].to : ORIGIN_STATION,
    pending,
  };
}

// 发起移交：登记一条“拟移交”，实际归属不变。
export function planTransfer(to, id = ITEM) {
  const view = custody(id);
  if (view.pending.some((e) => e.to === to)) return view;      // 已有相同在途移交
  const log = read();
  log.push({ id, from: view.actualStation, to, status: '拟移交' });
  write(log);
  return custody(id);
}

// 确认接收：补记一条“已确认接收”，实际归属自此变更。
export function confirmReceipt(id = ITEM) {
  const view = custody(id);
  const target = view.pending[0];
  if (!target) return null;
  const log = read();
  log.push({ id, from: target.from, to: target.to, status: '已确认接收' });
  write(log);
  return custody(id);
}

export function history(id = ITEM) {
  return read().filter((e) => e.id === id);
}

export function output(node, text) { node.textContent = text; }

// ============ 170-1 封包见证记录（沿用同一份保管日志） ============

// 追加一条封包见证事件。rec 例如：
//   { kind:'open', bag:'LF-014', seal:'S13', witnesses:[{slot:1,name:'W-01'}...] }
//   { kind:'reseal', bag:'LF-014', oldSeal:'S13', newSeal:'S14', items:[{id:'A',attribution:'待归属'}...] }
export function recordSealEvent(rec) {
  const log = read();
  const ev = { id: ITEM, type: 'seal', at: new Date().toISOString(), ...rec };
  log.push(ev);
  write(log);
  return ev;
}

export function sealRecords(id = ITEM) {
  return read().filter((e) => e.id === id && e.type === 'seal');
}

// 案件最新封包状态（用于刷新/重开页面后恢复“已重封 S14 · 四件待归属”事实）。
export function latestSealState(id = ITEM) {
  const records = sealRecords(id);
  return records.length ? records[records.length - 1] : null;
}

// 保管历史行的统一文案：交接事件保持原四段格式，封包事件给出可读中文记录。
export function describeEvent(e) {
  if (e.type !== 'seal') {
    return [e.id, e.from, e.to, e.status].join(' · ');
  }
  const witnessText = Array.isArray(e.witnesses)
    ? e.witnesses.map((w) => `${w.slot ? `见证${w.slot} ` : ''}${w.name}`).join(' + ')
    : '';
  switch (e.kind) {
    case 'open':
      return `封包见证开封 · 袋 ${e.bag} · 封签 ${e.seal} · 两位不同见证人：${witnessText}（开封后展示四件缩略，内物待归属）`;
    case 'duplicate-reject':
      return `重复签署拦截 · 袋 ${e.bag} · 封签 ${e.seal} · 同一见证人“${e.duplicateName}”签两次，封袋保持封闭`;
    case 'view-original':
      return `核原图 · 袋 ${e.bag} · 封签 ${e.seal} · 仅打开内件 ${e.item} 完整原图（${e.naturalWidth}×${e.naturalHeight}，${e.photoBytes}B）`;
    case 'leave':
      return `清点后离开 · 袋 ${e.bag} · 封签 ${e.seal} · 四件缩略均已预览、未打开任何原图（${witnessText}）· 四件待归属`;
    case 'reseal': {
      const items = Array.isArray(e.items) ? e.items.map((i) => `${i.id}:${i.attribution}`).join('、') : 'A/B/C/D:待归属';
      return `重封 · 袋 ${e.bag} · ${e.oldSeal} → ${e.newSeal} · 四件（${items}）仍待归属；开封/重封均不产生领取权`;
    }
    default:
      return `封包记录 · ${e.kind || 'unknown'} · ${e.status || ''}`;
  }
}
