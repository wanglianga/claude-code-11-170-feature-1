// 公众公告入口：只含允许公开的数据（公开描述 + 咨询站）。
// 修订要点：不再静态 import 任何柜台资产（staff-core/handover/inventory），
// 公众会话的脚本加载只限本文件。实际存放地点、认领证据、工作人员指引一律不进入本入口。
// 170-1：公告页仅增加一个指向封包见证视图的普通链接（导航后由柜台身份门控），不触发任何图片/柜台资产请求。
const DIRECTORY = {
  'LF-014': { label: 'Blue flask', consult: 'East/West service' },
};

export function publicNotice(app) {
  app.innerHTML = '<h1>多站失物公告</h1><form><label>失物编号 <input value=LF-014></label>'
    + '<button>查询</button></form><output>等待查询</output>'
    + '<p><a href="/clerk.html">柜台入口</a> · <a href="/seal.html">柜台封包见证（需柜台身份）</a></p>';
  app.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const hit = DIRECTORY[app.querySelector('input').value.trim()];
    app.querySelector('output').textContent = hit ? `${hit.label} · ${hit.consult}` : '未找到';
  };
}

publicNotice(document.querySelector('#app'));
