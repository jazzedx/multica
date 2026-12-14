// 项目交付看板（计划层）：路线图、评审前要解决、本迭代必须看到的结果、里程碑、36 条计划任务的横道图、承接组汇总、候选池。
// 回答三件事：现在走到哪、本迭代评审能不能过、哪条计划任务有问题。
// 数据在 delivery-data.js。执行任务的接力详情复用任务看板的抽屉（window.openTaskDrawer，由 prototype.js 导出）。
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const I = (id, cls = "sm") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;

  // ---------- 日期 ----------
  // 起止日期写成「MM-DD」，属于哪一年由下面的月份表决定。
  const DAY = 86400000;
  // 月份按计划里的迭代顺序列出，年份从 PLAN.start 起推：月份数字比上一个小，就进了下一年。
  // 所以计划从哪个月开始、有几个迭代、跨不跨年，都由数据决定。
  // 月份表按计划里的迭代顺序生成，年份从 PLAN.start 起推：月份数字比上一个小，就进了下一年。
  // 每次渲染前重新生成（cal()），所以计划从哪个月开始、有几个迭代、跨不跨年，都由数据决定。
  let MONTHS = [], MLAB = [], N = 0, calKey = "";
  const cal = () => {
    const key = PLAN.start + "|" + PLAN.iterations.map((x) => x.month).join();
    if (key === calKey) return;
    calKey = key;
    const full = [];
    let y = Number(PLAN.start.slice(0, 4)), prev = 0;
    for (const x of PLAN.iterations) { const mm = Number(x.month.slice(5)); if (prev && mm < prev) y += 1; full.push(y + "-" + String(mm).padStart(2, "0")); prev = mm; }
    MONTHS = full;
    MLAB = MONTHS.map((m) => Number(m.slice(5)) + " 月");
    N = MONTHS.length;
  };
  const ymd = (md) => MONTHS.find((m) => m.slice(5) === md.slice(0, 2)) + "-" + md.slice(3);
  const dayNo = (md) => Date.parse(ymd(md) + "T00:00:00Z") / DAY;
  const mIdx = (md) => MONTHS.indexOf(ymd(md).slice(0, 7));
  const dim = (m) => { const [y, mo] = MONTHS[m].split("-").map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
  // 一个日期落在整条时间轴上的位置，0 到迭代数之间的小数：第几个月，加上月内第几天占当月的比例。
  const axis = (md) => mIdx(md) + (Number(md.slice(3)) - 1) / dim(mIdx(md));
  // 「今天」属于数据，每次用到时从数据里读，不在加载时固化。
  const TODAY = () => PLAN.today;
  const daysUntil = (md) => dayNo(md) - dayNo(TODAY());
  const mStart = (n) => dayNo(PLAN.iterations[n - 1].month.slice(5) + "-01");
  const mEnd = (n) => mStart(n) + dim(n - 1) - 1;
  // 迭代末最后两个工作日评审。示例里按月末倒数第二天当评审日。
  const reviewDay = (n) => PLAN.iterations[n - 1].month.slice(5) + "-" + String(dim(n - 1) - 1).padStart(2, "0");

  // ---------- 状态 ----------
  const ST = { done: ["已完成", "i-check"], prog: ["进行中", "i-loader"], risk: ["有风险", "i-alert"], todo: ["未开始", "i-clock"] };
  const RANK = { risk: 0, prog: 1, todo: 2, done: 3 };
  // 一组计划任务的状态：有风险 > 进行中 > 未开始 > 已完成。
  const rollup = (ts) => (ts.length ? ts.map((t) => t.st).sort((a, b) => RANK[a] - RANK[b])[0] : "todo");
  const O = (k) => (k ? `<span class="g-owner"><span class="av p" title="负责人（化名）">${k[0]}</span>${k}</span>` : `<span class="g-owner tbd">待定</span>`);
  const stepOf = (x) => (WORKFLOWS[x.wf].steps.find((s) => s[0] === x.wfStep) || [, x.wfStep])[1];
  const calm = () => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

  // ---------- 范围 ----------
  // 计划任务按起止日期落进迭代：和这个月有重叠就算这个迭代窗口内的。
  const inIter = (t, n) => dayNo(t.start) <= mEnd(n) && dayNo(t.end) >= mStart(n);
  const iterTasks = (n) => PLAN.tasks.filter((t) => inIter(t, n));
  const resTasks = (n, r) => PLAN.tasks.filter((t) => t.res.some(([i, x]) => i === n && x === r));
  // 每个里程碑统计截止日期落在它之前的计划任务：上一个里程碑之后，到这个里程碑为止。
  const msTasks = (i) => {
    const to = dayNo(PLAN.milestones[i].date.slice(5));
    const from = i ? dayNo(PLAN.milestones[i - 1].date.slice(5)) : -Infinity;
    return PLAN.tasks.filter((t) => dayNo(t.end) <= to && dayNo(t.end) > from);
  };
  const nextMs = PLAN.milestones.findIndex((m) => daysUntil(m.date.slice(5)) >= 0);

  let iter = 1, group = "all", riskOnly = false, scope = "iter", sortBy = "group", menuOpen = false;
  const opened = new Set();
  const groups = () => [...new Set(PLAN.tasks.map((t) => t.group))];
  const visible = () => PLAN.tasks.filter((t) => (scope === "all" || inIter(t, iter)) && (group === "all" || t.group === group) && (!riskOnly || t.st === "risk"));
  const root = $("#view-delivery");

  // ---------- 骨架（只搭一次） ----------
  const skeleton = () => {
    cal();
    root.innerHTML = `
    <header class="pagehead">
      <div class="ph-title"><h1>项目交付看板</h1><span class="cap">${PLAN.name} · ${MONTHS[0]} 至 ${MONTHS[N - 1]} · 计划任务 ${PLAN.tasks.length} 条</span></div>
      <div class="filters" aria-label="筛选">
        <div class="wf" id="dlvGroup">
          <button class="chip wfchip" id="dlvGroupChip" data-hot aria-haspopup="listbox" aria-expanded="false" aria-controls="dlvGroupMenu" title="按承接组筛选计划任务">承接组<b id="dlvGroupValue">全部</b>${I("i-chevron", "xs")}</button>
          <div class="wmenu" id="dlvGroupMenu" role="listbox" aria-label="承接组">
            <button role="option" data-group="all" data-hot aria-checked="true">全部承接组<span>${PLAN.tasks.length} 条计划任务</span></button>
            ${groups().map((g) => `<button role="option" data-group="${g}" data-hot aria-checked="false">${g}<span>${PLAN.tasks.filter((t) => t.group === g).length} 条计划任务</span></button>`).join("")}
          </div>
        </div>
        <button class="chip sw" id="dlvRisk" data-hot aria-pressed="false" title="只显示有风险的计划任务"><i></i>只看有风险</button>
      </div>
    </header>
    <div class="kpis-wrap ann" data-note="29"><div class="kpis" id="dlvKpis" role="list" aria-label="计划概况"></div></div>
    <section class="dlv-risk dfade ann" data-note="22" id="dlvRiskStrip" aria-label="评审前要解决"></section>

    <section class="panel road">
      <h3 class="ann tr" data-note="21"><span>路线图</span></h3>
      <p class="cap">七个迭代，一个月一个 · 点一格看那个迭代的结果和计划任务 · 菱形是里程碑，按日期落位</p>
      <div class="its dfade" id="dlvIts"></div>
      <p class="dlv-rule ann tr" data-note="27"><b>评审规则</b>${PLAN.rule}。</p>
    </section>

    <div class="dlv-two">
      <section class="panel dfade">
        <h3 class="ann tr" data-note="23"><span>本迭代必须看到的结果</span></h3>
        <p class="cap" id="dlvResCap"></p>
        <div class="reslist" id="dlvResults"></div>
      </section>
      <section class="panel dfade">
        <h3 class="ann tr" data-note="24"><span>里程碑</span></h3>
        <p class="cap">每个里程碑统计截止日期落在它之前的计划任务 · 里程碑是最晚时间</p>
        <div class="mslist" id="dlvMs"></div>
      </section>
    </div>

    <section class="panel dfade">
      <h3 class="ann tr" data-note="25"><span>计划任务</span>
        <span class="seg" role="group" aria-label="范围">
          <button class="seg-btn on" data-dscope="iter" data-hot aria-pressed="true" title="只看和当前迭代重叠的计划任务">本迭代</button>
          <button class="seg-btn" data-dscope="all" data-hot aria-pressed="false" title="36 条计划任务全部显示">全部 ${PLAN.tasks.length} 条</button>
        </span>
        <span class="seg" role="group" aria-label="排序">
          <button class="seg-btn on" data-sort="group" data-hot aria-pressed="true" title="按承接组分段">按承接组</button>
          <button class="seg-btn" data-sort="start" data-hot aria-pressed="false" title="按开始日期排">按起始日</button>
        </span>
      </h3>
      <p class="cap ann" data-note="26" id="dlvGanttCap"></p>
      <div class="gantt" id="dlvGantt" style="--span: 4"></div>
    </section>

    <details class="panel panel-fold dfade">
      <summary class="ann tr" data-note="28"><h3>按承接组</h3><span class="fold-hint">次级 · 默认收起</span></summary>
      <p class="cap" id="dlvGroupCap"></p>
      <table class="gsum" id="dlvGroups"></table>
    </details>
    <details class="panel panel-fold">
      <summary class="ann tr" data-note="27"><h3>候选池</h3><span class="fold-hint">次级 · 默认收起</span></summary>
      <p class="cap">计划正文里有、没排进 36 条的工作。新增需求只登记在这里，等下一次排期评审</p>
      <table class="pool" id="dlvPool"></table>
    </details>
    <div class="notes">
      <span><b>21</b>路线图：七个迭代一格一个，写主题和必须看到的结果；点一格切换下面的内容；菱形是里程碑，按日期落位</span>
      <span><b>22</b>评审前要解决：当前范围里有风险的计划任务和原因；点一条在横道图里定位</span>
      <span><b>23</b>必须看到的结果：迭代评审只认这几条；每条下面是支撑它的计划任务</span>
      <span><b>24</b>里程碑：统计截止日期落在它之前的计划任务；里程碑是最晚时间</span>
      <span><b>25</b>计划任务横道图：一条计划任务一行；条的位置是起止日期，颜色只表示状态</span>
      <span><b>26</b>执行任务：计划任务建成父任务后，这里列出它名下的执行任务，点一条打开接力详情；「未建单」是还没拆</span>
      <span><b>27</b>评审规则：未完成顺延，不从别的方向抽人；新增需求只进候选池</span>
      <span><b>28</b>数据缺口：计划任务还没建单，wiki 约定里程碑一评审通过后再拆 Story；Multica 没有计划结构，要靠父任务或与 ONES 同步（VERT-33045）；36 条里 15 条没写负责人</span>
      <span><b>29</b>概况：距下一个里程碑、距评审、结果达成数、有风险和未建单的计划任务</span>
    </div>`;
    $("#dlvPool").innerHTML = `<thead><tr><th>需求</th><th>来源</th><th>登记日</th><th>拟排入评审</th></tr></thead><tbody>${PLAN.pool.map((p) => `<tr><td>${p.name}</td><td class="dim">${p.from}</td><td class="num">${p.at}</td><td>${p.review}</td></tr>`).join("")}</tbody>`;
  };

  // ---------- 各区块 ----------
  const renderKpis = () => {
    const it = PLAN.iterations[iter - 1];
    const ts = iterTasks(iter);
    const resSt = it.results.map((_, r) => rollup(resTasks(iter, r)));
    const next = PLAN.milestones[nextMs < 0 ? PLAN.milestones.length - 1 : nextMs];
    const risks = ts.filter((t) => t.st === "risk").length;
    const K = [
      { lab: `距 ${next.id} · ${next.date.slice(5)}`, n: `${Math.max(0, daysUntil(next.date.slice(5)))} 天`, tip: `${next.id} ${next.name}：${next.accept}` },
      { lab: `距第 ${iter} 迭代评审`, n: `${Math.max(0, daysUntil(reviewDay(iter)))} 天`, tip: "评审在迭代末最后两个工作日；示例里按月末倒数第二天算" },
      { lab: "必须看到的结果已达成", n: `${resSt.filter((s) => s === "done").length} / ${it.results.length}`, warn: resSt.includes("risk"), tip: `有风险 ${resSt.filter((s) => s === "risk").length} 条，进行中 ${resSt.filter((s) => s === "prog").length} 条，未开始 ${resSt.filter((s) => s === "todo").length} 条` },
      { lab: "计划任务有风险", n: String(risks), warn: risks > 0, tip: "和当前迭代重叠的计划任务里，状态为有风险的数量" },
      { lab: "计划任务未建单", n: String(ts.filter((t) => !t.issues).length), tip: "还没有拆成执行任务（Multica 里还没有建成父任务）的计划任务" },
    ];
    $("#dlvKpis").innerHTML = K.map((k) => `<div class="kpi" role="listitem" tabindex="0" data-tt="${k.tip}"><span class="lab">${k.lab}</span><span class="n num ${k.warn ? "warn" : ""}">${k.n}</span></div>`).join("");
  };

  const renderRisk = () => {
    const ts = visible().filter((t) => t.st === "risk");
    const strip = $("#dlvRiskStrip");
    strip.classList.toggle("clear", !ts.length);
    strip.innerHTML = `<span class="rk-title">${I(ts.length ? "i-alert" : "i-check")}评审前要解决 ${ts.length ? `<b class="n num">${ts.length}</b>` : ""}</span>${ts.length
      ? ts.map((t) => `<button class="rk" data-locate="${t.id}" title="在计划任务表里定位这一条"><b>#${t.id}</b><span class="tt" tabindex="0" data-tt="${t.name}">${t.name}</span><span class="why tt" tabindex="0" data-tt="${t.why}">${t.why}</span></button>`).join("")
      : `<span class="none">${group !== "all" || riskOnly ? "当前筛选下没有有风险的计划任务" : "当前范围里没有有风险的计划任务"}</span>`}`;
  };

  const renderRoad = () => {
    $("#dlvIts").style.setProperty("--n", N);
    $("#dlvIts").innerHTML = PLAN.iterations.map((it, i) => {
      const n = i + 1;
      const sts = it.results.map((_, r) => rollup(resTasks(n, r)));
      return `<button class="it ${n === iter ? "on" : ""}" data-iter="${n}" data-hot aria-pressed="${n === iter}" title="第 ${n} 迭代：${it.theme}。点一下看这个迭代的结果和计划任务">
          <span class="it-month">${MLAB[i]}${MONTHS[i] === ymd(TODAY()).slice(0, 7) ? `<i class="now">今天</i>` : ""}</span>
          <span class="it-theme">${it.theme}</span>
          <span class="it-res">${it.results.map((name, r) => `<span class="rs ${sts[r]}">${I(ST[sts[r]][1], "xs")}${name}</span>`).join("")}</span>
        </button>`;
    }).join("") + `<div class="ms-axis" role="img" aria-label="里程碑：${PLAN.milestones.map((m) => `${m.id} ${m.date.slice(5)}`).join("，")}">${PLAN.milestones.map((m, i) => `<span class="ms ${i === nextMs ? "next" : ""}" style="left:${(axis(m.date.slice(5)) / N) * 100}%" title="${m.id} ${m.date.slice(5)} ${m.name}：${m.accept}"><i></i>${m.id} ${m.date.slice(5)}</span>`).join("")}</div>`;
  };

  const renderResults = () => {
    const it = PLAN.iterations[iter - 1];
    $("#dlvResCap").textContent = `第 ${iter} 迭代 · ${MLAB[iter - 1]} · ${it.theme}· 评审只判通过或不通过`;
    $("#dlvResults").innerHTML = it.results.map((name, r) => {
      const ts = resTasks(iter, r), s = rollup(ts);
      return `<section class="res ${s}">
        <h4>${I(ST[s][1])}<span class="tt" tabindex="0" data-tt="${name}">${name}</span><span class="rs-n num">${ts.filter((t) => t.st === "done").length} / ${ts.length} 条计划任务完成</span></h4>
        ${ts.map((t) => `<button class="res-task" data-locate="${t.id}" title="在计划任务表里定位这一条"><span class="id num">#${t.id}</span><span class="tt" tabindex="0" data-tt="${t.name}">${t.name}</span>${O(t.owner)}<span class="st">${ST[t.st][0]}</span></button>`).join("")}
      </section>`;
    }).join("");
  };

  const renderMs = () => {
    $("#dlvMs").innerHTML = PLAN.milestones.map((m, i) => {
      const ts = msTasks(i), s = rollup(ts);
      return `<div class="msrow ${s} ${i === nextMs ? "next" : ""}">
        <span class="dia" aria-hidden="true"></span>
        <div class="mm"><b>${m.id}<span class="num">${m.date.slice(5)}</span></b><span class="name">${m.name}</span><span class="acc tt" tabindex="0" data-tt="${m.accept}">${m.accept}</span></div>
        <span class="st" title="截止日期落在这个里程碑之前的 ${ts.length} 条计划任务：${ST[s][0]}">${ST[s][0]}<span class="num">${ts.length} 条</span></span>
      </div>`;
    }).join("");
  };

  const renderGantt = () => {
    const ts = visible();
    $("#dlvGanttCap").textContent = (scope === "iter" ? `和第 ${iter} 迭代重叠的 ${ts.length} 条` : `全部 ${ts.length} 条`) + (group !== "all" ? ` · ${group}` : "") + (riskOnly ? " · 只看有风险" : "") + ` · 共 ${PLAN.tasks.length} 条计划任务 · 负责人为化名`;
    // 时间轴的范围：显示的计划任务跨过的月份，至少三个月，并且包含当前迭代的月份。
    const lo = Math.min(iter - 1, ...ts.map((t) => mIdx(t.start)));
    const hi = Math.max(iter - 1, ...ts.map((t) => mIdx(t.end)));
    const span = Math.max(3, hi - lo + 1);
    const base = Math.min(lo, MONTHS.length - span);
    const pos = (md) => ((axis(md) - base) / span) * 100;
    const order = (a, b) => dayNo(a.start) - dayNo(b.start) || a.id - b.id;
    const row = (t) => {
      const s = t.st, open = opened.has(t.id);
      const links = (t.linked || []).map((id) => TASKS.find((x) => x.id === id)).filter(Boolean);
      const rest = t.issues - links.length;
      return `<div class="gline ${s}" data-row="${t.id}">
          <span class="g-id num">#${t.id}</span>
          <span class="g-name"><span class="tt" tabindex="0" data-tt="${t.name}">${t.name}</span>${t.why ? `<span class="why tt" tabindex="0" data-tt="${t.why}">${t.why}</span>` : ""}</span>
          ${O(t.owner)}
          <span class="g-group">${t.group}</span>
          <span class="g-dates num">${t.start} ~ ${t.end}</span>
          ${t.issues ? `<button class="g-issues" data-open="${t.id}" aria-expanded="${open}" title="展开这条计划任务名下的执行任务"><span class="num">${t.issues} 个</span>${I("i-chevron", "xs")}</button>` : `<span class="g-issues none" title="还没有拆成执行任务">未建单</span>`}
          <span class="g-state">${I(ST[s][1], "xs")}${ST[s][0]}</span>
          <span class="g-track">${mIdx(TODAY()) >= base && mIdx(TODAY()) < base + span ? `<i class="today" style="left:${pos(TODAY())}%" title="今天"></i>` : ""}<i class="bar" style="left:${pos(t.start)}%;width:${Math.max((pos(t.end) + 100 / span / dim(mIdx(t.end)) - pos(t.start)), 1.2)}%" title="${t.start} ~ ${t.end} · ${ST[s][0]}"></i></span>
        </div>${t.issues ? `<div class="gsub ${open ? "open" : ""}" data-sub="${t.id}"><div>
          ${links.map((x) => `<button class="lnk" data-task="${x.id}" title="打开接力详情"><span class="l1">${I(STATE[x.state].icon, "xs")}<span class="id num">${x.id}</span></span><span class="tt" tabindex="0" data-tt="${x.title}">${x.title}</span><span class="l3">${STATE[x.state].text} · ${stepOf(x)}</span></button>`).join("")}
          ${rest > 0 ? `<div class="more">另有 ${rest} 个执行任务不在示例数据里${t.done ? `，其中已完成 ${t.done} 个` : ""}</div>` : ""}
        </div></div>` : ""}`;
    };
    let rows;
    if (sortBy === "group") {
      rows = groups().map((g) => {
        const gt = ts.filter((t) => t.group === g).sort(order);
        if (!gt.length) return "";
        const risks = gt.filter((t) => t.st === "risk").length;
        return `<div class="ggrp"><span>${g}</span><span class="n num">${gt.length} 条</span>${risks ? `<span class="n late num">有风险 ${risks}</span>` : ""}</div>` + gt.map(row).join("");
      }).join("");
    } else {
      rows = ts.slice().sort(order).map(row).join("");
    }
    const months = Array.from({ length: span }, (_, i) => base + i);
    const head = `<div class="gh"><span>#</span><span>计划任务</span><span>负责人</span><span>承接组</span><span>起止</span><span class="num">执行任务</span><span>状态</span>
      <div class="gtrack-h"><div class="gmonths">${months.map((m) => `<span class="gm ${MONTHS[m] === ymd(TODAY()).slice(0, 7) ? "now" : ""}">${MLAB[m].replace(" ", "")}</span>`).join("")}</div>
        ${PLAN.milestones.filter((m) => { const a = axis(m.date.slice(5)); return a >= base && a < base + span; }).map((m) => `<span class="ms ${pos(m.date.slice(5)) > 78 ? "end" : ""}" style="left:${pos(m.date.slice(5))}%" title="${m.id} ${m.date.slice(5)} ${m.name}"><i></i>${m.id}</span>`).join("")}
      </div></div>`;
    $("#dlvGantt").style.setProperty("--span", span);
    $("#dlvGantt").innerHTML = head + (rows || `<div class="gempty">当前筛选下没有计划任务</div>`);
  };

  const renderGroups = () => {
    const ts = scope === "all" ? PLAN.tasks : iterTasks(iter);
    const c = (g, pred) => ts.filter((t) => t.group === g && pred(t)).length;
    const cell = (n) => `<td class="num">${n || "—"}</td>`;
    $("#dlvGroupCap").textContent = scope === "all" ? "全部 36 条计划任务" : `和第 ${iter} 迭代重叠的 ${ts.length} 条计划任务`;
    $("#dlvGroups").innerHTML = `<thead><tr><th>承接组</th><th class="num">计划任务</th><th class="num">已完成</th><th class="num">进行中</th><th class="num">有风险</th><th class="num">未开始</th><th class="num">未建单</th><th class="num">负责人待定</th></tr></thead><tbody>
      ${groups().map((g) => { const risks = c(g, (t) => t.st === "risk"); return `<tr><td>${g}</td>${cell(c(g, () => true))}${cell(c(g, (t) => t.st === "done"))}${cell(c(g, (t) => t.st === "prog"))}<td class="num ${risks ? "late" : ""}">${risks || "—"}</td>${cell(c(g, (t) => t.st === "todo"))}${cell(c(g, (t) => !t.issues))}${cell(c(g, (t) => !t.owner))}</tr>`; }).join("")}
    </tbody>`;
  };

  // ---------- 渲染与交互 ----------
  const paint = () => {
    cal();
    $$("#view-delivery .dfade").forEach((el) => el.classList.remove("out"));
    $("#dlvGroupValue").textContent = group === "all" ? "全部" : group;
    $$("#dlvGroupMenu [data-group]").forEach((b) => { const on = b.dataset.group === group; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
    $("#dlvRisk").classList.toggle("on", riskOnly);
    $("#dlvRisk").setAttribute("aria-pressed", String(riskOnly));
    $$("#view-delivery [data-dscope]").forEach((b) => { const on = b.dataset.dscope === scope; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    $$("#view-delivery [data-sort]").forEach((b) => { const on = b.dataset.sort === sortBy; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    renderKpis(); renderRisk(); renderRoad(); renderResults(); renderMs(); renderGantt(); renderGroups();
  };
  // 切换迭代或筛选：旧内容淡出 100 毫秒，新内容淡入 150 毫秒，和任务看板切换工作流一致。
  let timer = null;
  const rerender = () => {
    clearTimeout(timer);
    $$("#view-delivery .dfade").forEach((el) => el.classList.add("out"));
    timer = setTimeout(paint, 100);
  };
  // 定位一条计划任务：它不在当前范围里时先放开筛选，再滚动到那一行并高亮两秒。
  const locate = (id) => {
    const t = PLAN.tasks.find((x) => x.id === id);
    if (t && !visible().includes(t)) { scope = "all"; group = "all"; riskOnly = false; menuOpen = false; $("#dlvGroup").classList.remove("open"); }
    opened.add(id);
    clearTimeout(timer);
    paint();
    const row = root.querySelector(`[data-row="${id}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "center", behavior: calm() });
    root.querySelectorAll(".gline.sel").forEach((el) => el.classList.remove("sel"));
    row.classList.add("sel");
    setTimeout(() => row.classList.remove("sel"), 2000);
  };
  const syncMenu = () => { $("#dlvGroup").classList.toggle("open", menuOpen); $("#dlvGroupChip").setAttribute("aria-expanded", String(menuOpen)); };

  root.addEventListener("click", (e) => {
    const it = e.target.closest("[data-iter]");
    if (it) { const n = Number(it.dataset.iter); if (n !== iter) { iter = n; scope = "iter"; rerender(); } return; }
    if (e.target.closest("#dlvGroupChip")) { menuOpen = !menuOpen; syncMenu(); return; }
    const g = e.target.closest("#dlvGroupMenu [data-group]");
    if (g) { menuOpen = false; syncMenu(); if (g.dataset.group !== group) { group = g.dataset.group; rerender(); } return; }
    if (e.target.closest("#dlvRisk")) { riskOnly = !riskOnly; rerender(); return; }
    const sc = e.target.closest("[data-dscope]");
    if (sc) { if (sc.dataset.dscope !== scope) { scope = sc.dataset.dscope; rerender(); } return; }
    const so = e.target.closest("[data-sort]");
    if (so) { if (so.dataset.sort !== sortBy) { sortBy = so.dataset.sort; paint(); } return; }
    const op = e.target.closest("[data-open]");
    if (op) { const id = Number(op.dataset.open); if (opened.has(id)) opened.delete(id); else opened.add(id); renderGantt(); return; }
    const tk = e.target.closest("[data-task]");
    if (tk) { window.openTaskDrawer?.(TASKS.find((x) => x.id === tk.dataset.task)); return; }
    if (e.target.closest("[data-locate]")) locate(Number(e.target.closest("[data-locate]").dataset.locate));
  });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const el = e.target.closest(".res-task, .rk, .lnk, [data-open]");
    if (el && !el.matches("button")) { e.preventDefault(); el.click(); }
  });
  document.addEventListener("click", (e) => { if (menuOpen && !e.target.closest("#dlvGroup")) { menuOpen = false; syncMenu(); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && menuOpen) { menuOpen = false; syncMenu(); } });

  // 注册到侧栏的视图切换（pipeline.js 里的 registry）。第一次进入时才搭骨架。
  const enter = () => { if (!root.innerHTML) { skeleton(); paint(); } };
  const leave = () => {};
  const attach = () => {
    if (!window.boardViews) { setTimeout(attach, 0); return; }
    window.boardViews.delivery = { el: "#view-delivery", enter, leave };
    if (location.hash === "#delivery" && window.setView) window.setView("delivery");
  };
  attach();
})();
