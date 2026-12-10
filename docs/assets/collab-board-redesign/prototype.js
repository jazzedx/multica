(() => {
  "use strict";
  const $ = (sel, root = document) => root.querySelector(sel);

  // ---------- triage ----------
  const count = (pred) => TASKS.filter(pred).length;
  const STATS = [
    { group: "需要人处理", attention: true, items: [
      { key: "confirm", icon: "i-user-check", label: "等人确认", n: count((t) => t.state === "wait"), tone: "amber", sub: "最久已等 2 天 22 小时" },
      { key: "failed", icon: "i-alert", label: "运行失败", n: count((t) => t.state === "failed"), tone: "red", red: true, sub: "日报自动化已连续 3 天失败" },
      { key: "blocked", icon: "i-ban", label: "阻塞", n: count((t) => t.state === "blocked"), tone: "", sub: "待 ligang 确认范围" },
    ] },
    { group: "机器在运转", attention: false, items: [
      { key: "running", icon: "i-loader", label: "运行中", n: count((t) => t.state === "running"), tone: "", sub: "4 个智能体在跑" },
      { key: "queued", icon: "i-clock", label: "排队中", n: count((t) => t.state === "queued"), tone: "", sub: "1 个将在 50 分钟后过期" },
      { key: null, icon: "i-branch", label: "任务外的运行", n: 184, tone: "", sub: "聊天与自动化 · 19 次失败" },
    ] },
    { group: "代码侧", attention: false, pending: true, items: [
      { key: null, icon: "i-git-pull", label: "合并请求", n: "–", tone: "", sub: "占位 · 数据来自已连接的 Gitea" },
    ] },
  ];
  $("#triage").innerHTML = STATS.map((g) => `
    <div class="tgroup ${g.pending ? "pending" : ""} ${g.attention ? "attention" : ""}" role="group" aria-label="${g.group}">
      ${g.items.map((s) => `
        <button class="stat ${g.pending ? "pending" : ""} ${s.red ? "red" : ""}" data-filter="${s.key ?? ""}" aria-pressed="false" ${s.key ? "" : 'aria-disabled="true"'} title="${s.key ? `点击只看${s.label}的任务。${s.sub}` : g.pending ? "尚未接入：数据将由服务端从已连接的 Gitea 聚合" : "查看交付趋势"}">
          ${I(s.icon)}<span class="lab">${s.label}</span><span class="n num ${s.tone}">${s.n}</span>
        </button>`).join("")}
      ${g.attention ? `<div class="tnote">${g.items.find((x) => x.key === "confirm")?.sub ?? ""}</div>` : ""}
    </div>`).join('<div class="vdiv" role="separator"></div>');

  // ---------- stage board ----------
  const stepper = (t) => {
    if (!t.step) return `<span class="kind">${t.foot}</span>`;
    const cur = t.step.marks ? Object.keys(t.step.marks).find((k) => /cur|q/.test(t.step.marks[k])) : null;
    const label = cur != null ? `当前在${STAGES[cur][1]}` : `已完成 ${t.step.done} 道`;
    const MARK = { done: " ✓", cur: "（进行中）", wait: "（等人）", fail: "（失败）", q: "（排队）", skip: "（跳过）" };
    const detail = STAGES.map(([k, name], i) => name + (MARK[i < t.step.done ? "done" : (t.step.marks || {})[i]] || "")).join(" · ");
    return `<span class="stepper" role="img" aria-label="接力进度：${label}" title="接力进度：${detail}">${STAGES.map((s, i) => `<i class="${i < t.step.done ? "done" : (t.step.marks || {})[i] || ""}"></i>`).join("")}</span>`;
  };
  const card = (t) => {
    const st = STATE[t.state];
    const nb = (n) => (t.demo || []).includes(n) ? `<i class="nb">${n}</i>` : "";
    const acts = (t.acts || []).map((a, i) => `<button class="btn ${i === 0 && a === "确认" ? "pri" : ""}">${a === "重试" ? I("i-retry", "xs") : ""}${a}</button>`).join("");
    return `
      <article class="card ${st.cls}" data-id="${t.id}" data-state="${t.state}" tabindex="0" data-hot aria-label="${t.id} ${t.title}" title="打开接力详情">
        <div class="top">
          <span class="id">${t.id}</span>
          ${t.goal ? `<span class="goal" title="迭代目标">${I("i-target", "xs")}</span>` : ""}
          <span class="tags">${t.tags.map((x) => `<span class="tag">${x}</span>`).join("")}</span>
        </div>
        <h4>${t.title}</h4>
        <div class="baton">${t.agent ? A(t.agent) : I(st.icon)}<span class="txt">${(() => { const i = t.baton.indexOf(" · "); return i < 0 ? `<span>${t.baton}</span>` : `<span>${t.baton.slice(0, i)}</span><span>${t.baton.slice(i + 3)}</span>`; })()}</span></div>
        ${t.sub ? `<div class="sub ${t.lateSub ? "late" : ""} ${nb(3) ? "withnote" : ""}"><span>${t.sub}</span>${nb(3)}</div>` : ""}
        ${acts ? `<div class="acts">${acts}${nb(5)}</div>` : ""}
        <div class="foot"><span class="who">${P(t.requester)}${PEOPLE[t.requester]}</span>${nb(4)}${stepper(t)}</div>
      </article>`;
  };
  // 列内排序：等得最久的在前（优先级、等待时长、最近活动）。
  // 原型里只按等待时长倒序；真实实现先按优先级，再按等待时长。
  const waitHours = (s) => {
    let h = 0;
    for (const [, n, unit] of s.matchAll(/(\d+)\s*(天|小时|分)/g)) {
      h += unit === "天" ? n * 24 : unit === "分" ? n / 60 : +n;
    }
    return h;
  };
  const expandedCols = new Set();
  // 用户手动展开成整列的折叠列（按需列、空列）。和 expandedCols（列内卡片展开）分开记。
  const openedCols = new Set();
  const COL_LIMIT = 2;
  // 筛选状态。声明在渲染之前：renderBoard 首次执行时就要读它。
  let active = null, meOnly = false;
  let activeFilterWasOn = false;
  // 筛选或「只看需要我处理」生效时，折叠会把匹配的卡片藏在「还有 N 张」后面，所以一律展开。
  const filtering = () => active !== null || meOnly;

  // 窄屏排法：可用宽度放不下九列时（窗口不到 1600 宽），把两端的「待受理」「待人确认」从列里拿出来，
  // 各做成一条横条——待受理在最上面，待人确认在最下面——中间七道工序仍然排成一行，流水线的顺序不断。
  // 这样做不出现横向滚动条，也符合数据的形状：等人的和待排期的任务多，中间工序的少。
  const NINE_COL_MIN = 1600;
  const isNarrow = () => window.innerWidth < NINE_COL_MIN;
  // 文件末尾那段脚本在另一个作用域里，窗口变化时要靠这里挂到全局的两个函数重新排看板。
  window.boardNarrow = isNarrow;
  // 三种排法：wide（九列一行）、narrow（七列加上下两条横条）、veryNarrow（工序列换成多行）。窗口跨档时重排。
  window.boardLayoutNow = () => (window.innerWidth >= NINE_COL_MIN ? "wide" : window.innerWidth >= 1280 ? "narrow" : "veryNarrow");
  // 每次排完，记下当前是哪一档；窗口跨档时末尾那段脚本据此重排。
  const renderBoardLayoutTracked = () => { renderBoard(); window.boardLayout = window.boardLayoutNow(); };

  const renderBoard = () => {
    const narrow = isNarrow();
    // 方案 C：按需列（审计）和当前没有任务的列，默认折叠成一条竖列，把宽度让给有任务的列。
    // 来了任务、或用户点开、或正在筛选时展开。两端的「待受理」「待人确认」永远展开。
    const isFolded = (c, n) => !c.pinned && !openedCols.has(c.key) && !filtering() && (c.optional || n === 0);
    const tasksIn = (c) => TASKS.filter((t) => t.col === c.key)
      .sort((a, b) => waitHours(b.wait) - waitHours(a.wait) || a.id.localeCompare(b.id));
    // 竖列模板。
    const colHtml = (c) => {
      const cards = tasksIn(c);
      if (isFolded(c, cards.length)) {
        return `
      <div class="col folded ${c.optional ? "opt" : ""}" data-col="${c.key}">
        <button class="col-head" data-open-col="${c.key}" data-hot title="展开「${c.name}」列${c.optional ? "。按需工序：任务选择了审计才进入" : ""}" aria-expanded="false" aria-label="展开 ${c.name} 列，${cards.length} 张任务">
          <span class="rail-name">${c.owners.filter((k) => AGENTS[k]).map((k) => A(k)).join("") || `<span class="av h">${I("i-user", "xs")}</span>`}<b>${c.name}</b><span class="n">${cards.length}</span></span>
        </button>
      </div>`;
      }
      const expanded = expandedCols.has(c.key) || filtering();
      const visible = expanded ? cards : cards.slice(0, COL_LIMIT);
      const folded = cards.length - visible.length;
      const agentOwners = c.owners.filter((k) => AGENTS[k]);
      const owners = c.key === "confirm" ? `<span class="av h">${I("i-user", "xs")}</span>` : agentOwners.map((k) => A(k)).join("");
      const ownerNames = agentOwners.length ? agentOwners.map((k) => AGENTS[k].n).join('<span class="arrow">→</span>') : "";
      return `
      <div class="col ${c.optional ? "opt" : ""}" data-col="${c.key}">
        <header class="col-head ann tr" data-note="2">
          <div class="col-title"><span class="tt" tabindex="0" data-tt="${c.name}">${c.name}</span><span class="count ${c.late ? "hot" : ""}">${cards.length}</span>${c.optional ? `<button class="foldbtn" data-fold-col="${c.key}" data-hot title="收起这一列" aria-label="收起 ${c.name} 列">${I("i-chevron")}</button>` : ""}</div>
          <div class="col-meta">${owners}<span class="own tt" tabindex="0" data-tt="${ownerNames || c.ownerText}">${ownerNames || c.ownerText}</span></div>
          <div class="col-age tt ${c.late ? "late" : ""}" tabindex="0" data-tt="${c.age}">${c.age}</div>
        </header>
        <div class="cards">${visible.map(card).join("")}</div>
        ${folded > 0 ? `<button class="morebtn" data-col="${c.key}" data-hot title="展开这一列的其余任务">还有 ${folded} 张 · 显示全部</button>` : expanded && cards.length > COL_LIMIT ? `<button class="morebtn" data-col="${c.key}" data-hot title="折叠回默认张数">${I("i-chevron")}收起</button>` : ""}
      </div>`;
    };
    // 横条模板（只在窄屏用）：标题在左，卡片横向排开，放不下时换行。
    const BAND_LIMIT = 4;
    const bandHtml = (c, where) => {
      const cards = tasksIn(c);
      const expanded = expandedCols.has(c.key) || filtering();
      const visible = expanded ? cards : cards.slice(0, BAND_LIMIT);
      const folded = cards.length - visible.length;
      const human = c.key === "confirm";
      return `
      <section class="lane lane-${where} ${c.late ? "is-late" : ""} ${cards.length ? "" : "is-empty"}" data-col="${c.key}" aria-label="${c.name}">
        <header class="lane-head">
          <span class="lane-title">${human ? `<span class="av h">${I("i-user", "xs")}</span>` : c.owners.filter((k) => AGENTS[k]).map((k) => A(k)).join("")}${c.name}</span>
          <span class="lane-count ${c.late ? "hot" : ""}">${cards.length}</span>
          ${cards.length ? `<span class="lane-age ${c.late ? "late" : ""}">${c.age}</span>` : ""}
          ${folded > 0 ? `<button class="morebtn" data-col="${c.key}" data-hot title="展开其余任务">还有 ${folded} 张</button>` : expanded && cards.length > BAND_LIMIT ? `<button class="morebtn" data-col="${c.key}" data-hot title="折叠">收起</button>` : ""}
        </header>
        ${cards.length ? `<div class="lane-cards">${visible.map(card).join("")}</div>` : `<div class="lane-empty">${where === "top" ? "没有待排期的任务" : "没有等待确认的任务"}</div>`}
      </section>`;
    };
    const pinnedTop = COLS.find((c) => c.key === "inbox"), pinnedBottom = COLS.find((c) => c.key === "confirm");
    const middle = COLS.filter((c) => !c.pinned);
    // 极窄屏（窗口不到 1280）：七列也放不下时，工序列改成自动换行的网格，每列最小 220px，顺序仍然从左到右、从上到下。
    const veryNarrow = narrow && window.innerWidth < 1280;
    $("#board-wrap").classList.toggle("narrow", narrow);
    $("#board-wrap").classList.toggle("very-narrow", veryNarrow);
    $("#board").innerHTML = (narrow ? middle : COLS).map(colHtml).join("");
    // 一列一条轨道，顺序和 DOM 一致：展开的列平分宽度，折叠的列固定 44px。
    const shown = narrow ? middle : COLS;
    $("#board").style.gridTemplateColumns = veryNarrow
      ? "repeat(auto-fill, minmax(220px, 1fr))"
      : shown.map((c) => (isFolded(c, TASKS.filter((t) => t.col === c.key).length) ? "44px" : "minmax(157px, 1fr)")).join(" ");
    $("#band-top").innerHTML = narrow ? bandHtml(pinnedTop, "top") : "";
    $("#band-bottom").innerHTML = narrow ? bandHtml(pinnedBottom, "bottom") : "";
    $("#band-top").hidden = !narrow;
    $("#band-bottom").hidden = !narrow;
    window.syncTooltips?.();
  };
  window.renderBoardLayout = renderBoardLayoutTracked;
  window.boardLayout = window.boardLayoutNow();
  renderBoard();

  // ---------- list ----------
  const ORDER = ["wait", "failed", "blocked", "queued", "running", "idle", "backlog", "done"];
  // 列表用分页器：表体单独滚动、表头固定；右下角是总条数、页码和每页条数。
  // 数据量再大也是一页一页取，不把全部行堆在页面里，所以能长期兜底。
  const PAGE_SIZES = [10, 20, 50];
  let listPage = 1;
  let listSize = 20;
  const listMatches = () =>
    LIST_TASKS.filter((t) => (active === null || STATE[t.state].filter === active) && (!meOnly || t.needsMe));

  const pagerHtml = (total) => {
    const pages = Math.max(1, Math.ceil(total / listSize));
    listPage = Math.min(listPage, pages);
    const seq = pages <= 7
      ? Array.from({ length: pages }, (_, i) => i + 1)
      : [1, "...", listPage - 1, listPage, listPage + 1, "...", pages].map((n) => (n === "..." || (n >= 1 && n <= pages)) ? n : "...")
        .filter((v, i, a) => v !== "..." || a[i - 1] !== "...");
    return `
      <footer class="pager">
        <span class="pg-total">共 <b>${total}</b> 条</span>
        <span class="pg-size">
          <label class="pg-size-label" for="pgSize">每页</label>
          <span class="pg-select" role="combobox" aria-label="每页条数" tabindex="0">${listSize}<svg class="ic xs"><use href="#i-chevron"/></svg></span>
          <span class="pg-menu" role="listbox">
            ${PAGE_SIZES.map((s) => `<button role="option" aria-selected="${s === listSize}" data-size="${s}" class="${s === listSize ? "on" : ""}">${s}</button>`).join("")}
          </span>
        </span>
        <span class="pgnav">
          <button class="pgbtn" data-page="${listPage - 1}" ${listPage <= 1 ? "disabled" : ""} aria-label="上一页" title="上一页"><svg class="ic sm"><use href="#i-chevron"/></svg></button>
          ${seq.map((n) => n === "..." ? `<span class="pgdots">…</span>` : `<button class="pnum ${n === listPage ? "on" : ""}" data-page="${n}" aria-current="${n === listPage ? "page" : "false"}">${n}</button>`).join("")}
          <button class="pgbtn" data-page="${listPage + 1}" ${listPage >= pages ? "disabled" : ""} aria-label="下一页" title="下一页"><svg class="ic sm" style="transform:rotate(-90deg)"><use href="#i-chevron"/></svg></button>
        </span>
      </footer>`;
  };

  const renderList = () => {
    const rows = listMatches()
      .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || waitHours(b.wait) - waitHours(a.wait) || a.id.localeCompare(b.id));
    const slice = rows.slice((listPage - 1) * listSize, listPage * listSize);
    $("#view-list").innerHTML = `<div class="tbl">
    <table>
    <thead><tr><th>任务</th><th>工序</th><th>接力状态</th><th class="num">已等待</th><th class="num">运行</th><th>请求人</th></tr></thead>
    <tbody>${slice.length ? slice.map((t) => {
      const st = STATE[t.state];
      const late = ["wait", "failed", "blocked", "queued"].includes(t.state);
      return `<tr>
        <td class="title">${I(st.icon)}<span class="id">${t.id}</span><span class="tt" tabindex="0" data-tt="${t.title}">${t.title}</span></td>
        <td>${t.col ? COLS.find((c) => c.key === t.col).name : (COLS.find((c) => c.name === t.stage) || {}).name || "已交付"}</td>
        <td><span class="tt" tabindex="0" data-tt="${t.baton}" style="max-width:260px">${t.baton}</span></td>
        <td class="num ${late ? "late" : ""}">${t.wait}</td>
        <td class="num">${t.runs}</td>
        <td>${P(t.requester)} ${PEOPLE[t.requester]}</td>
      </tr>`;
    }).join("") : `<tr><td colspan="6" class="empty">没有符合条件的任务</td></tr>`}</tbody>
    </table></div>${pagerHtml(rows.length)}`;
    $("#view-list .tbl").scrollTop = 0; // 翻页后表体回到顶部
  };

  // ---------- stats ----------
  // 需求时长分析。每个需求 = 一个父任务；下面是它名下所有执行任务的运行和等待之和。
  // 四段：w 智能体工作（运行开始到完成的累加，剔除队长调度）、h 等人确认（停在「待人确认」的时长）、
  // m 等运行时（运行创建到开始）、q 排队。数据来自每次运行的创建/开始/完成三个时间和状态变更记录。
  const REQS = [
    { id: "VTX-14", title: "插件二开流水线迁移方案", w: 1.6, h: 69.5, m: 0.3, q: 0.1, elapsed: "2 天 23 小时", returns: 2, now: "方案设计 · 等 ligang 确认范围", col: "design", verdict: "卡在等人：方案早已出，范围确认等了近 3 天" },
    { id: "VTX-38", title: "转换最小产线：回归集 v0", w: 3.25, h: 5.25, m: 21.2, q: 0.3, elapsed: "30 小时", returns: 1, now: "验收 · 回归 2 项未通过", col: "test", verdict: "卡在运行时：回归环境离线占了 71%" },
    { id: "VTX-12", title: "验证内网 ONES 连通性并概括目标页面内容", w: 0.45, h: 70.8, m: 0.1, q: 0, elapsed: "2 天 22 小时", returns: 0, now: "待人确认 · 结果已就绪", col: "confirm", verdict: "卡在等人：结果早好了，验收等了 2 天 22 小时" },
    { id: "VTX-36", title: "读取器跑通：读入首批带参样本", w: 0.32, h: 0, m: 0, q: 0.07, elapsed: "23 分钟", returns: 0, now: "开发 · 运行中", col: "dev", verdict: "正常推进：机器在工作" },
    { id: "VTX-41", title: "同步 Gitea PR #12 到 GitLab", w: 0.1, h: 0, m: 0, q: 2.2, elapsed: "2 小时 10 分", returns: 0, now: "GitLab 同步 · 排队中", col: "sync", verdict: "卡在排队：运行时离线，50 分钟后过期" },
  ];
  // 小时数写成「X 天 Y 小时 Z 分」；不足 48 小时的只写小时和分（「30 小时」比「1 天 6 小时」直观），尾数舍去。
  const hms = (h) => { let m = Math.round(h * 60); const over = m >= 2880; const d = over ? Math.floor(m / 1440) : 0; m -= d * 1440; const hh = Math.floor(m / 60); m -= hh * 60; return ((d ? `${d} 天 ` : "") + (hh ? `${hh} 小时 ` : "") + (m ? `${m} 分` : "")).trim() || "0 分"; };
  // 每个需求属于哪个承接组（项目）、哪个迭代（标签）、哪个请求人。三种粒度都从同一份需求数据分组求和，
  // 所以各粒度之间的数字能互相对上。真实实现里这几个字段来自任务的项目、标签和 requester。
  const OF = {
    VTX_14: { squad: "建模内核", iter: "第 1 迭代", requester: "ligang" },
    VTX_38: { squad: "转换组件", iter: "第 1 迭代", requester: "zhaolei" },
    VTX_12: { squad: "平台工具", iter: "第 1 迭代", requester: "zhouyu" },
    VTX_36: { squad: "转换组件", iter: "第 1 迭代", requester: "zhaolei" },
    VTX_41: { squad: "平台工具", iter: "第 2 迭代", requester: "wanglin" },
  };
  const GROUPS = {
    req: { title: "需求时长分析", cap: "单个需求从受理至今的时长构成", col0: "需求", col2: "已用时长", col5: "当前状态", extra: "个需求" },
    squad: { title: "需求时长分析 · 按承接组", cap: "承接组内全部需求的时长构成，已用时长取组内需求的平均值", col0: "承接组", col2: "平均已用时长", col5: "当前状态", extra: "个需求" },
    iter: { title: "需求时长分析 · 按迭代", cap: "迭代内全部需求的时长构成，已用时长取迭代内需求的平均值", col0: "迭代", col2: "平均已用时长", col5: "当前状态", extra: "个需求" },
    requester: { title: "需求时长分析 · 按请求人", cap: "同一请求人提出的全部需求的时长构成，已用时长取其需求的平均值", col0: "请求人", col2: "平均已用时长", col5: "当前状态", extra: "个需求" },
  };
  let statsGroup = "req";
  const statsRows = () => {
    // 「已用」统一取四段之和，不另外手写，这样各粒度之间能对得上。
    if (statsGroup === "req") return REQS.map((r) => ({ ...r, name: r.title, elapsed: hms(r.w + r.h + r.m + r.q) }));
    const by = new Map();
    for (const r of REQS) {
      const k = OF[r.id.replace("-", "_")]?.[statsGroup] ?? "未分组";
      const g = by.get(k) || { id: null, name: k, w: 0, h: 0, m: 0, q: 0, returns: 0, count: 0, members: [] };
      g.w += r.w; g.h += r.h; g.m += r.m; g.q += r.q; g.returns += r.returns; g.count++; g.members.push(r);
      by.set(k, g);
    }
    // 当前状态取组内工作占比最低的那条需求
    // 按组汇总时，「已用」不显示合计（几个需求是并行的，时长相加没有意义），显示平均每个需求用了多久。
    return [...by.values()].map((g) => {
      const worst = g.members.slice().sort((a, b) => a.w / (a.w + a.h + a.m + a.q) - b.w / (b.w + b.h + b.m + b.q))[0];
      const total = g.w + g.h + g.m + g.q;
      return { ...g, elapsed: hms(total / g.count), now: worst.now, col: worst.col, verdict: `共 ${g.count} ${GROUPS[statsGroup].extra} · 最长 ${hms(Math.max(...g.members.map((r) => r.w + r.h + r.m + r.q)))}` };
    });
  };
  const renderReqTable = () => {
    const G = GROUPS[statsGroup];
    $("#reqTitle").textContent = G.title;
    $("#reqCap").textContent = G.cap;
    $("#reqCol0").textContent = G.col0;
    $("#reqCol2").textContent = G.col2;
    $("#reqCol5").textContent = G.col5;
    $("#reqRows").innerHTML = statsRows().map((r) => {
      const total = r.w + r.h + r.m + r.q;
      const pct = Math.round((r.w / total) * 100);
      const seg = (v, cls) => (v ? `<i class="${cls}" style="width:${(v / total) * 100}%" title="${{ w: "智能体工作", h: "等人确认", m: "等运行时", q: "排队" }[cls]} ${hms(v)}"></i>` : "");
      const tone = pct < 5 ? "late" : pct < 25 ? "" : "good";
      return `<tr data-hot ${r.id ? `data-req="${r.id}"` : ""} data-col="${r.col}" title="查看该需求在主面板中的位置">
        <td>${r.id ? `<span class="id">${r.id}</span>` : ""}<span class="tt" tabindex="0" data-tt="${r.name}" style="max-width:300px">${r.name}</span></td>
        <td><span class="split" role="img" aria-label="时长构成：智能体工作 ${hms(r.w)}，等人确认 ${hms(r.h)}，等运行时 ${hms(r.m)}，排队 ${hms(r.q)}">${seg(r.w, "w")}${seg(r.h, "h")}${seg(r.m, "m")}${seg(r.q, "q")}</span></td>
        <td class="num">${r.elapsed}</td>
        <td class="num ${tone}">${pct}%</td>
        <td class="num">${r.returns || "—"}</td>
        <td><span class="tt" tabindex="0" data-tt="${r.now}" style="max-width:240px">${r.now}</span>${statsGroup === "req" ? "" : `<div class="verdict">${r.verdict}</div>`}</td>
      </tr>`;
    }).join("");
  };
  renderReqTable();
  document.querySelector(".seg").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-group]");
    if (!btn || btn.dataset.group === statsGroup) return;
    statsGroup = btn.dataset.group;
    document.querySelectorAll(".seg-btn").forEach((b) => { const on = b === btn; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    renderReqTable();
  });

  const DAYS = [["12-01", 51, 13], ["12-02", 4, 0], ["12-03", 81, 1], ["12-04", 110, 5], ["12-05", 1, 1], ["12-06", 1, 1], ["12-07", 16, 3]];
  const maxDay = Math.max(...DAYS.map((d) => d[1] + d[2]));
  $("#days").innerHTML = DAYS.map(([l, ok, bad]) => `
    <div class="d" title="${l}：完成 ${ok}，失败 ${bad}">
      <span class="v">${ok + bad}</span>
      <span class="bar"><i class="bad" style="height:${(bad / maxDay) * 112}px"></i><i class="ok" style="height:${(ok / maxDay) * 112}px"></i></span>
      <span class="l">${l}</span>
    </div>`).join("");

  // ---------- filters ----------
  const apply = () => {
    document.querySelectorAll(".stat[data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(active !== null && b.dataset.filter === active)));
    if (filtering()) { activeFilterWasOn = true; renderBoard(); }
    document.querySelectorAll(".card").forEach((el) => {
    const t = TASKS.find((x) => x.id === el.dataset.id);
    const byState = active === null || STATE[t.state].filter === active;
    const byMe = !meOnly || t.needsMe;
    el.classList.toggle("dim", !(byState && byMe));
    });
    // 筛选解除后，把筛选期间强制展开的列折回用户原来的状态。
    if (!filtering() && activeFilterWasOn) { activeFilterWasOn = false; renderBoard(); }
    const labels = STATS.flatMap((g) => g.items).filter((s) => s.key);
    const parts = [];
    if (active !== null) parts.push(labels.find((s) => s.key === active).label);
    if (meOnly) parts.push("需要我处理");
    $("#filterBar").hidden = parts.length === 0;
    if (parts.length) {
      const n = TASKS.filter((t) => (active === null || STATE[t.state].filter === active) && (!meOnly || t.needsMe)).length;
      $("#filterBar").innerHTML = `已筛选：<b>${parts.join(" + ")}</b>&nbsp;·&nbsp;<span class="n">${n}</span>&nbsp;张&nbsp;<button id="clearFilter" title="恢复显示全部任务">清除</button>`;
    }
    listPage = 1; // 筛选变了，列表回到第 1 页
    renderList();
  };
  $("#triage").addEventListener("click", (e) => {
    const b = e.target.closest(".stat");
    if (!b || !b.dataset.filter) return;
    active = active === b.dataset.filter ? null : b.dataset.filter;
    apply();
  });
  $("#meToggle").addEventListener("click", (e) => {
    meOnly = !meOnly;
    e.currentTarget.setAttribute("aria-pressed", String(meOnly));
    apply();
  });
  $("#filterBar").addEventListener("click", (e) => {
    if (e.target.closest("#clearFilter")) {
      active = null;
      meOnly = false;
      $("#meToggle").setAttribute("aria-pressed", "false");
      apply();
    }
  });
  // 分页器的点击：页码、上一页下一页、每页条数。点空白处收起条数下拉。
  $("#view-list").addEventListener("click", (e) => {
    const size = e.target.closest("[data-size]");
    if (size) { listSize = Number(size.dataset.size); listPage = 1; renderList(); return; }
    const sel = e.target.closest(".pg-select");
    if (sel) { sel.parentElement.classList.toggle("open"); return; }
    const page = e.target.closest("[data-page]");
    if (page && !page.disabled) { listPage = Number(page.dataset.page); renderList(); return; }
    document.querySelector("#view-list .pg-size.open")?.classList.remove("open");
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#view-list .pg-size")) document.querySelector("#view-list .pg-size.open")?.classList.remove("open"); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelector("#view-list .pg-size.open")?.classList.remove("open"); });
  renderList();

  // 统计页里点一行：回到主面板，定位到该需求（或组内工作占比最低的需求）所在的列。
  $("#view-stats").addEventListener("click", (e) => {
    const hit = e.target.closest("[data-col]");
    if (!hit) return;
    const col = COLS.find((c) => c.key === hit.dataset.col);
    openedCols.add(col.key);
    setTab("flow");
    document.querySelector(`.col[data-col="${col.key}"]`)?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
    document.querySelector(`.card[data-id="${hit.dataset.req || ""}"]`)?.classList.add("sel");
  });
  $("#noteToggle").addEventListener("click", (e) => {
    const on = document.body.classList.toggle("nonotes");
    e.currentTarget.setAttribute("aria-pressed", String(!on));
  });

  // ---------- hotspots & hint ----------
  let hot = true;
  const syncHot = () => {
    document.body.classList.toggle("hotspots", hot);
    $("#hotToggle").setAttribute("aria-pressed", String(hot));
  };
  $("#hotToggle").addEventListener("click", () => { hot = !hot; syncHot(); });
  syncHot();
  const dismissHint = () => $("#hint").remove();
  $("#hintClose").addEventListener("click", dismissHint);

  // ---------- tabs ----------
  const setTab = (name) => {
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
    $("#view-flow").hidden = name !== "flow";
    $("#view-list").hidden = name !== "list";
    $("#view-stats").hidden = name !== "stats";
  };
  $("#tabs").addEventListener("click", (e) => setTab(e.target.closest("button").dataset.tab));

  // ---------- drawer ----------
  const RELAY = {
    VTX_38: {
      steps: [["done", "18 分钟"], ["done", "41 分钟"], ["done", "2 小时 10 分"], ["fail", "2 项回归未通过"], ["skip", "本次未选审计"], ["todo", "未开始"], ["todo", "未开始"]],
      rows: [
        ["req", "12-06 09:41", "18 分钟", "ok", "完成"],
        ["design", "12-06 10:12", "41 分钟", "ok", "完成"],
        ["@zl", "12-06 14:30", "3 小时 37 分", "ok", "方案评审通过"],
        ["dev", "12-06 14:30", "2 小时 10 分", "ok", "完成"],
        ["test", "12-07 13:52", "6 分钟", "bad", "失败 · <span class='why'>thickness_check、a_side_curvature 两项回归未通过</span>"],
      ],
    },
  };
  $("#tl").innerHTML = (() => {
    // A 30-hour window drawn with percentages so it fits any drawer width.
    const pct = (h) => `${((h / 30) * 100).toFixed(2)}%`;
    const ticks = [[2.5, "12-06 12:00"], [8.5, "18:00"], [14.5, "12-07 00:00"], [20.5, "06:00"], [26.5, "12:00"], [30, "现在"]];
    const lanes = [["req"], ["design"], ["@zl", "人 · 方案评审"], ["dev"], ["test"]];
    const bars = { req: [[0.18, 0.48, "done"]], design: [[0.7, 1.38, "done"]], dev: [[5.0, 7.17, "done"]], test: [[28.37, 28.47, "failed"]] };
    const waits = { req: [[0, 0.18]], design: [[0.48, 0.7]], dev: [[1.38, 5.0]], test: [[7.17, 28.37]] };
    const bands = [[1.38, 5.0, "human", 1], [7.17, 28.37, "machine", 2], [28.47, 30, "human", 3]];
    return `
      <div class="tl-axis">${ticks.map(([h, l], i) => `<span class="${l === "现在" ? "end" : i === 0 ? "start" : ""}" style="left:${pct(h)}">${l}</span>`).join("")}</div>
      <div class="tl-bands">${bands.map(([a, b, k, n]) => `<div class="band ${k}" style="left:${pct(a)};width:calc(${pct(b - a)} - 1px)" title="${k === "human" ? "等人" : "等运行时"}"><em>${n}</em></div>`).join("")}</div>
      ${lanes.map(([k, label]) => `<div class="tl-lane"><span class="tl-label">${k[0] === "@" ? P(k.slice(1)) : A(k)}${label || AGENTS[k].n}</span>
        <span class="tl-track">
          ${(waits[k] || []).map(([a, b]) => `<i class="waitline" style="left:${pct(a)};width:${pct(b - a)}"></i>`).join("")}
          ${(bars[k] || []).map(([a, b, cls]) => `<i class="rbar ${cls}" style="left:${pct(a)};width:${pct(b - a)}"></i>`).join("")}
          ${k === "@zl" ? `<span class="okmark" style="left:${pct(5.0)}" title="方案评审通过">${I("i-check", "xs")}</span>` : ""}
        </span></div>`).join("")}`;
  })();

  const openTask = (t) => {
    const st = STATE[t.state];
    const tone = { failed: "red", blocked: "amber", wait: "amber", running: "blue", queued: "blue" }[t.state] || "gray";
    const full = t.relay ? RELAY[t.id.replace("-", "_")] : null;
    $("#dwState").className = `state ${tone}`;
    $("#dwState").innerHTML = `${I(st.icon, "xs")}${st.text}`;
    $("#dwId").textContent = t.id;
    $("#dwTitle").textContent = t.title;
    $("#dwTags").innerHTML = t.tags.map((x) => `<span class="tag">${x}</span>`).join("") + (t.goal ? `<span class="tag">迭代目标</span>` : "");
    $("#dwReq").innerHTML = `${P(t.requester)}请求人 ${PEOPLE[t.requester]}`;
    $("#dwGoal").hidden = !t.goal;
    const marks = t.step?.marks || {};
    const marksOf = [], notesOf = [];
    STAGES.forEach(([k, name], i) => {
      marksOf[i] = full ? full.steps[i][0] : !t.step ? "todo" : marks[i] === "skip" ? "skip" : marks[i] === "cur" ? "cur" : marks[i] === "wait" ? "wait" : marks[i] === "fail" ? "fail" : marks[i] === "q" ? "todo" : i < t.step.done ? "done" : "todo";
      notesOf[i] = full ? full.steps[i][1] : !t.step ? "未开始" : marks[i] === "skip" ? "本次未选" : marks[i] === "cur" ? "进行中" : marks[i] === "wait" ? "等人确认" : marks[i] === "fail" ? "失败" : marks[i] === "q" ? "排队中" : i < t.step.done ? "已完成" : "未开始";
    });
    // 上面一条进度线，只画点和连接线；下面一张清单写全工序名、处理人和结果。
    $("#dwSteps").innerHTML = marksOf.map((m) => `<li class="${m}"><i></i></li>`).join("");
    $("#dwStepList").innerHTML = STAGES.map(([k, name], i) => `<li class="${marksOf[i]}"><i></i><b>${name}</b><span>${AGENTS[STAGE_ACTOR[k]].n}</span><span class="result">${notesOf[i]}</span></li>`).join("");
    ["dwSplit", "dwTimeline", "dwRuns"].forEach((id) => $("#" + id).hidden = !full);
    $("#dwOnly").hidden = !!full;
    if (full) $("#dwRunRows").innerHTML = full.rows.map(([who, at, dur, r, res]) => `
      <tr><td><span class="who">${who[0] === "@" ? P(who.slice(1)) + PEOPLE[who.slice(1)] : A(who) + AGENTS[who].n}</span></td><td class="num">${at}</td><td class="num">${dur}</td>
      <td><span class="r ${r}">${I(r === "ok" ? "i-check" : "i-alert", "xs")}<span>${res}</span></span></td></tr>`).join("");
    $("#dwFoot").innerHTML = { failed: `<button class="btn lg pri brand">${I("i-retry", "sm")}重试失败的运行</button><button class="btn lg">转交人工处理</button>`,
      wait: `<button class="btn lg pri">${I("i-check", "sm")}确认通过</button><button class="btn lg">${I("i-return", "sm")}打回</button>`,
      blocked: `<button class="btn lg pri">确认范围，继续</button><button class="btn lg">取消任务</button>`,
      queued: `<button class="btn lg pri">改派到在线的运行时</button><button class="btn lg">取消运行</button>` }[t.state]
      || `<a class="link" href="#" onclick="return false">打开任务${I("i-external", "sm")}</a>`;
    document.body.classList.add("open");
    $("#drawer").setAttribute("aria-hidden", "false");
    const hint = $("#hint"); if (hint) hint.remove();
  };
  const close = () => { document.body.classList.remove("open"); $("#drawer").setAttribute("aria-hidden", "true"); };
  // 折叠列的开合：点竖条展开；点列头的收起按钮折回。
  // 绑在 #view-flow 上：窄屏时两张横条里的卡片和按钮也要能点，它们不在 #board 里面。
  $("#view-flow").addEventListener("click", (e) => {
  const open = e.target.closest("[data-open-col]");
  if (open) { openedCols.add(open.dataset.openCol); renderBoard(); apply(); return; }
  const fold = e.target.closest("[data-fold-col]");
  if (fold) { openedCols.delete(fold.dataset.foldCol); expandedCols.delete(fold.dataset.foldCol); renderBoard(); apply(); return; }
  const more = e.target.closest(".morebtn");
    if (more) {
      const k = more.dataset.col;
      expandedCols.has(k) ? expandedCols.delete(k) : expandedCols.add(k);
      renderBoard();
      apply();
      return;
    }
    const el = e.target.closest(".card");
    if (!el || e.target.closest(".btn")) return;
    document.querySelectorAll(".card.sel").forEach((c) => c.classList.remove("sel"));
    el.classList.add("sel");
    openTask(TASKS.find((t) => t.id === el.dataset.id));
  });
  $("#view-flow").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("card")) { e.preventDefault(); e.target.click(); }
  });
  $("#dwClose").addEventListener("click", close);
  $("#scrim").addEventListener("click", close);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

  // Deep links for screenshots and sharing: #list, #stats, #detail.
  const hash = location.hash.replace("#", "");
  if (hash === "list" || hash === "stats") setTab(hash);
  if (hash === "detail") { document.body.classList.add("nonotes"); $("#noteToggle").setAttribute("aria-pressed", "false"); openTask(TASKS.find((t) => t.relay)); }
})();
// ---------- 截断提示（全局） ----------
// 规则照平台的 TruncatedTooltip：只在文字真的被截断时才弹；悬浮 500ms 后出现；
// 刚关掉一个提示的 400ms 内，下一个不等；键盘聚焦同样触发。实现期换成那个组件。
const TT_DELAY = 500, TT_FAST = 400;
const ttBox = document.createElement("div");
ttBox.id = "tt-box"; ttBox.setAttribute("role", "tooltip");
document.body.appendChild(ttBox);
let ttTimer = null, ttLastClosed = 0, ttShownFor = null;
const isCut = (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
const ttPlace = (el) => {
const r = el.getBoundingClientRect(), b = ttBox.getBoundingClientRect();
let top = r.top - b.height - 4;
if (top < 6) top = r.bottom + 4;
let left = Math.min(Math.max(6, r.left + r.width / 2 - b.width / 2), window.innerWidth - b.width - 6);
ttBox.style.top = `${Math.round(top)}px`; ttBox.style.left = `${Math.round(left)}px`;
};
const ttShow = (el) => {
if (!isCut(el)) return;
clearTimeout(ttTimer);
ttBox.textContent = el.dataset.tt;
ttBox.classList.add("on");
ttShownFor = el;
ttPlace(el);
};
const ttHide = () => {
clearTimeout(ttTimer);
if (ttBox.classList.contains("on")) ttLastClosed = Date.now();
ttBox.classList.remove("on");
ttShownFor = null;
};
const ttArm = (el) => {
clearTimeout(ttTimer);
const wait = Date.now() - ttLastClosed < TT_FAST ? 0 : TT_DELAY;
ttTimer = setTimeout(() => ttShow(el), wait);
};
// 委托到 document：之后动态插入的元素也适用，不用每次重渲染后重新绑定。
document.addEventListener("pointerover", (e) => {
const el = e.target.closest?.("[data-tt]");
if (!el || el === ttShownFor) return;
if (ttShownFor) ttHide();
ttArm(el);
});
document.addEventListener("pointerout", (e) => {
const el = e.target.closest?.("[data-tt]");
if (el && !el.contains(e.relatedTarget)) ttHide();
});
document.addEventListener("focusin", (e) => { const el = e.target.closest?.("[data-tt]"); if (el) ttShow(el); });
document.addEventListener("focusout", () => ttHide());
document.addEventListener("keydown", (e) => { if (e.key === "Escape") ttHide(); });
window.addEventListener("scroll", () => ttHide(), true);
window.addEventListener("resize", () => {
  ttHide();
  // 窗口跨过 1600 的临界点时，在「九列一行」和「七列加上下两条横条」之间切换。
  if (window.boardLayout !== window.boardLayoutNow?.()) window.renderBoardLayout?.();
});
window.syncTooltips = () => { if (ttShownFor && !document.body.contains(ttShownFor)) ttHide(); };

// 工作面板：默认收成图标条。悬浮自动滑出；点侧边的小把手可以固定展开或收回（键盘也能用）。
(() => {
  const side = document.querySelector(".side"), grip = document.getElementById("sideGrip");
  if (!side || !grip) return;
  grip.addEventListener("click", () => {
    const open = side.classList.toggle("open");
    grip.setAttribute("aria-expanded", String(open));
    grip.setAttribute("aria-label", open ? "收起工作面板" : "展开工作面板");
    grip.title = open ? "收起工作面板" : "展开工作面板";
  });
})();
