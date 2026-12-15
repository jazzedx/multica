(() => {
  "use strict";
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const waitHours = (s) => {
    let h = 0;
    for (const [, n, unit] of s.matchAll(/(\d+)\s*(天|小时|分)/g)) {
      h += unit === "天" ? n * 24 : unit === "分" ? n / 60 : +n;
    }
    return h;
  };
  // 停留超过这个小时数算「超过 2 天无进展」。
  const STALE_H = 48;
  // 小时数写成「X 天 Y 小时 Z 分」；不足 48 小时的只写小时和分（「30 小时」比「1 天 6 小时」直观），尾数舍去。
  const hms = (h) => { let m = Math.round(h * 60); const over = m >= 2880; const d = over ? Math.floor(m / 1440) : 0; m -= d * 1440; const hh = Math.floor(m / 60); m -= hh * 60; return ((d ? `${d} 天 ` : "") + (hh ? `${hh} 小时 ` : "") + (m ? `${m} 分` : "")).trim() || "0 分"; };
  // 概况的格子窄：超过两天的省掉「分」。
  const hmsShort = (h) => (h >= 48 ? hms(h).replace(/ \d+ 分$/, "") : hms(h));

  // ---------- 范围：工作流 ----------
  // 工作流由项目决定，是统计的第一层范围：选了某条流程，下面的表按它的步骤分行；选「全部」时按状态类别汇总。
  // 阶段看板和任务列表不在这里：平台的项目看板随工作流配置显示各列，「全部任务」里有列表。
  const SCOPES = { harness: WORKFLOWS.harness.name, default: WORKFLOWS.default.name, all: "全部工作流" };
  const isDoneStep = (k) => k === "done";
  const isNotStarted = (k) => k === "backlog" || k === "todo";
  let scope = "harness";
  const stepName = (wf, key) => (WORKFLOWS[wf].steps.find((s) => s[0] === key) || [, key])[1];
  // 统计表的一行：一条流程的一个步骤，或者一个状态类别。
  const statRows = () => scope === "all"
    ? [["未开始", isNotStarted], ["已开始", (k) => !isDoneStep(k) && !isNotStarted(k)], ["已完成", isDoneStep]].map(([name, pred]) => ({ key: name, name, handler: null, pred, done: name === "已完成" }))
    : WORKFLOWS[scope].steps.map(([key, name, handler]) => ({ key, name, handler, pred: null, done: isDoneStep(key) }));
  const rowTasks = (row) => TASKS.filter((x) => (row.pred ? row.pred(x.wfStep) : x.wf === scope && x.wfStep === row.key));
  const inScope = (x) => scope === "all" || x.wf === scope;

  let wfOpen = false;
  const renderWf = () => {
    $("#wfValue").textContent = SCOPES[scope];
    $$("#wfMenu [data-scope]").forEach((b) => { const on = b.dataset.scope === scope; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
    $("#wfChip").setAttribute("aria-expanded", String(wfOpen));
    $("#wf").classList.toggle("open", wfOpen);
  };
  // 切换范围：旧内容淡出 100 毫秒，新内容淡入 150 毫秒。容器保留在原位，高度随新内容变化。
  let fadeTimer = null;
  const renderAll = () => {
    clearTimeout(fadeTimer);
    $$(".fade").forEach((el) => el.classList.add("out"));
    fadeTimer = setTimeout(() => {
      renderWf(); renderKpis(); renderFlow(); renderHeat(); renderReqTable();
      $$(".fade").forEach((el) => el.classList.remove("out"));
    }, 100);
  };
  $("#wfChip").addEventListener("click", (e) => { e.stopPropagation(); wfOpen = !wfOpen; renderWf(); });
  $("#wfMenu").addEventListener("click", (e) => {
    const b = e.target.closest("[data-scope]");
    if (!b) return;
    wfOpen = false;
    if (b.dataset.scope === scope) { renderWf(); return; }
    scope = b.dataset.scope;
    renderAll();
  });
  document.addEventListener("click", (e) => { if (wfOpen && !e.target.closest("#wf")) { wfOpen = false; renderWf(); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && wfOpen) { wfOpen = false; renderWf(); } });

  // ---------- 概况 ----------
  const renderKpis = () => {
    // 「在制」= 所选范围里已经开始、还没完成的任务。待规划的候选池不算。
    const work = TASKS.filter((t) => inScope(t) && !isDoneStep(t.wfStep) && t.wfStep !== "backlog");
    const agent = sum(work.map((t) => t.dwell[0]));
    const total = sum(work.map((t) => sum(t.dwell)));
    const done7 = scope === "all" ? sum(Object.keys(FLOW).map((k) => sum(FLOW[k].done))) : sum(FLOW[scope].done);
    const stale = work.filter((t) => waitHours(t.wait) >= STALE_H).length;
    const K = [
      { lab: "在制任务", n: String(work.length), tip: "所选范围里已经开始、还没完成的任务；不含待规划的候选池" },
      { lab: "工作占比", n: total ? Math.round((agent / total) * 100) + "%" : "—", tip: "智能体工作的时长，占在制任务已用时长的比例" },
      { lab: "平均已用时长", n: work.length ? hmsShort(total / work.length) : "—", tip: "在制任务从受理至今的平均时长" },
      { lab: "近 7 天完成", n: String(done7), tip: "近 7 天进入「已完成」的任务数" },
      { lab: "超过 2 天无进展", n: String(stale), warn: stale > 0, tip: "在制任务里等待或停留超过 2 天的数量" },
    ];
    $("#kpis").innerHTML = K.map((k) => `<div class="kpi" role="listitem" tabindex="0" data-tt="${k.tip}"><span class="lab">${k.lab}</span><span class="n num ${k.warn ? "warn" : ""}">${k.n}</span></div>`).join("");
  };

  // ---------- 工序停留 ----------
  const SPLIT = { w: "智能体工作", h: "等人确认", m: "等运行时", q: "排队" };
  const dash = `<span class="handler none">—</span>`;
  const handlerHtml = (h) => h === "@human" ? `<span class="av h">${I("i-user", "xs")}</span>请求人确认` : h ? `${A(h)}${AGENTS[h].n}` : `<span class="handler none">不交接</span>`;
  const renderFlow = () => {
    const W = scope === "all" ? null : WORKFLOWS[scope];
    $("#flowCap").textContent = W
      ? `${W.name} · ${W.steps.length} 个步骤 · 时长取停在这一步的任务的平均值`
      : "全部工作流 · 按状态类别汇总";
    $("#flowRows").innerHTML = statRows().map((row) => {
      const ts = rowTasks(row);
      const wip = ts.length;
      const avg = wip ? [0, 1, 2, 3].map((i) => sum(ts.map((t) => t.dwell[i])) / wip) : null;
      const max = wip ? Math.max(...ts.map((t) => sum(t.dwell))) : null;
      const stale = ts.filter((t) => waitHours(t.wait) >= STALE_H).length;
      const returns = sum(ts.map((t) => t.returns || 0));
      const total = avg ? sum(avg) : 0;
      const seg = avg ? ["w", "h", "m", "q"].map((k, i) => (avg[i] ? `<i class="${k}" style="width:${(avg[i] / total) * 100}%" title="${SPLIT[k]} ${hms(avg[i])}"></i>` : "")).join("") : "";
      const done7 = scope === "all" ? sum(Object.keys(FLOW).map((k) => sum(FLOW[k].done))) : sum(FLOW[scope].done);
      return `<tr>
        <td><span class="stepname">${row.done ? I("i-check", "xs") : ""}${row.name}</span><div class="handler">${row.done || row.pred ? dash : handlerHtml(row.handler)}</div></td>
        <td class="num">${wip}</td>
        <td>${row.done ? `<span>近 7 天完成 <b class="num">${done7}</b> 个</span>` : avg ? `<span class="split" role="img" aria-label="平均停留构成：${["w", "h", "m", "q"].map((k, i) => `${SPLIT[k]} ${hms(avg[i])}`).join("，")}">${seg}</span>` : dash}</td>
        <td class="num">${row.done || !avg ? "—" : hmsShort(total)}</td>
        <td class="num">${row.done || max == null ? "—" : hmsShort(max)}</td>
        <td class="num">${row.done || !wip ? "—" : returns || "—"}</td>
        <td class="num ${stale ? "late" : ""}">${row.done || !wip ? "—" : stale || "—"}</td>
      </tr>`;
    }).join("");
  };

  // ---------- 工序积压 ----------
  // 行是工序，列是最近 7 天；每格是当天结束时停在这道工序的任务数。「已完成」一行是当天完成的数量。
  const heatRows = () => {
    if (scope !== "all") return WORKFLOWS[scope].steps.map(([key, name]) => ({ name, done: isDoneStep(key), v: FLOW[scope][key] }));
    const cats = [["未开始", isNotStarted], ["已开始", (k) => !isDoneStep(k) && !isNotStarted(k)], ["已完成", isDoneStep]];
    return cats.map(([name, pred]) => ({ name, done: name === "已完成", v: DAYS7.map((_, d) => sum(Object.keys(WORKFLOWS).flatMap((k) => WORKFLOWS[k].steps.filter(([key]) => pred(key)).map(([key]) => FLOW[k][key][d])))) }));
  };
  const renderHeat = () => {
    const rows = heatRows();
    const last = DAYS7.length - 1;
    const max = Math.max(1, ...rows.filter((r) => !r.done).flatMap((r) => r.v));
    $("#heat").innerHTML = `<div class="hlab" aria-hidden="true"></div>` + DAYS7.map((d, i) => `<div class="hday">${i === last ? "今天" : d}</div>`).join("")
      + rows.map((r) => `<div class="hlab tt" tabindex="0" data-tt="${r.name}">${r.name}</div>` + r.v.map((v, i) => {
        const label = `${r.name} · ${DAYS7[i]}：${r.done ? "完成 " + v + " 个" : v + " 个任务停在这一步"}`;
        return `<div class="cell ${r.done ? "done" : v ? "" : "zero"} ${i === last ? "today" : ""}" style="--v:${v && !r.done ? (0.1 + 0.6 * (v / max)).toFixed(2) : 0}" tabindex="0" role="img" aria-label="${label}" title="${label}">${v}</div>`;
      }).join("")).join("");
  };

  // ---------- 每日运行（全部任务，不随工作流变化） ----------
  const DAYS = [["12-01", 51, 13], ["12-02", 4, 0], ["12-03", 81, 1], ["12-04", 110, 5], ["12-05", 1, 1], ["12-06", 1, 1], ["12-07", 16, 3]];
  const maxDay = Math.max(...DAYS.map((d) => d[1] + d[2]));
  $("#days").innerHTML = DAYS.map(([l, ok, bad]) => `
    <div class="d" title="${l}：完成 ${ok}，失败 ${bad}">
      <span class="v">${ok + bad}</span>
      <span class="bar"><i class="bad" style="height:${(bad / maxDay) * 210}px"></i><i class="ok" style="height:${(ok / maxDay) * 210}px"></i></span>
      <span class="l">${l}</span>
    </div>`).join("");

  // ---------- 需求时长分析 ----------
  // 每个需求 = 一个父任务；下面是它名下所有执行任务的运行和等待之和。四段：w 智能体工作（运行开始到完成的累加，剔除队长调度）、
  // h 等人确认（停在等人确认的时长）、m 等运行时（运行创建到开始）、q 排队。数据来自每次运行的创建/开始/完成三个时间和状态变更记录。
  const REQS = [
    { id: "VTX-14", wf: "harness", title: "插件二开流水线迁移方案", w: 1.6, h: 69.5, m: 0.3, q: 0.1, returns: 2, now: "方案设计 · 等 ligang 确认范围" },
    { id: "VTX-38", wf: "harness", title: "转换最小产线：回归集 v0", w: 3.25, h: 5.25, m: 21.2, q: 0.3, returns: 1, now: "测试验收 · 回归 2 项未通过" },
    { id: "VTX-12", wf: "default", title: "验证内网 ONES 连通性并概括目标页面内容", w: 0.45, h: 70.8, m: 0.1, q: 0, returns: 0, now: "审核中 · 结果已就绪" },
    { id: "VTX-36", wf: "harness", title: "读取器跑通：读入首批带参样本", w: 0.32, h: 0, m: 0, q: 0.07, returns: 0, now: "开发管理 · 运行中" },
    { id: "VTX-41", wf: "default", title: "同步 Gitea PR #12 到 GitLab", w: 0.1, h: 0, m: 0, q: 2.2, returns: 0, now: "进行中 · 排队中" },
  ];
  // 每个需求属于哪个承接组（项目）、哪个迭代（标签）、哪个请求人。三种粒度都从同一份数据分组求和，所以各粒度之间的数字能互相对上。
  // 真实实现里这几个字段来自任务的项目、标签和 requester。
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
    const reqs = REQS.filter((r) => scope === "all" || r.wf === scope);
    const parts = (r) => [r.w, r.h, r.m, r.q];
    // 「已用」统一取四段之和，不另外手写，这样各粒度之间能对得上。
    if (statsGroup === "req") return reqs.map((r) => ({ ...r, dwell: parts(r), name: r.title, elapsed: hms(sum(parts(r))), open: r.id }));
    const by = new Map();
    for (const r of reqs) {
      const k = OF[r.id.replace("-", "_")]?.[statsGroup] ?? "未分组";
      const g = by.get(k) || { id: null, name: k, dwell: [0, 0, 0, 0], returns: 0, count: 0, members: [] };
      g.dwell = g.dwell.map((x, i) => x + parts(r)[i]);
      g.returns += r.returns;
      g.count++;
      g.members.push(r);
      by.set(k, g);
    }
    // 按组汇总时「已用」不显示合计（几个需求是并行的，时长相加没有意义），显示平均每个需求用了多久。
    // 当前状态取组内工作占比最低的那条需求；点这一行打开的也是它。
    return [...by.values()].map((g) => {
      const worst = g.members.slice().sort((a, b) => a.w / sum(parts(a)) - b.w / sum(parts(b)))[0];
      return { ...g, elapsed: hmsShort(sum(g.dwell) / g.count), now: worst.now, open: worst.id, verdict: `共 ${g.count} ${GROUPS[statsGroup].extra} · 最长 ${hms(Math.max(...g.members.map((r) => sum(parts(r)))))}` };
    });
  };
  const renderReqTable = () => {
    const G = GROUPS[statsGroup];
    $("#reqTitle").textContent = G.title;
    $("#reqCap").textContent = G.cap + (scope === "all" ? "" : " · " + SCOPES[scope]);
    $("#reqCol0").textContent = G.col0;
    $("#reqCol2").textContent = G.col2;
    $("#reqCol5").textContent = G.col5;
    const rows = statsRows();
    $("#reqRows").innerHTML = rows.length ? rows.map((r) => {
      const total = sum(r.dwell);
      const pct = Math.round((r.dwell[0] / total) * 100);
      const seg = (v, cls) => (v ? `<i class="${cls}" style="width:${(v / total) * 100}%" title="${SPLIT[cls]} ${hms(v)}"></i>` : "");
      const tone = pct < 5 ? "late" : pct < 25 ? "" : "good";
      return `<tr data-hot data-open="${r.open}" tabindex="0" title="打开这条需求的接力详情">
        <td>${r.id ? `<span class="id">${r.id}</span>` : ""}<span class="tt" tabindex="0" data-tt="${r.name}" style="max-width:300px">${r.name}</span></td>
        <td><span class="split" role="img" aria-label="时长构成：${["w", "h", "m", "q"].map((k, i) => `${SPLIT[k]} ${hms(r.dwell[i])}`).join("，")}">${seg(r.dwell[0], "w")}${seg(r.dwell[1], "h")}${seg(r.dwell[2], "m")}${seg(r.dwell[3], "q")}</span></td>
        <td class="num">${r.elapsed}</td>
        <td class="num ${tone}">${pct}%</td>
        <td class="num">${r.returns || "—"}</td>
        <td><span class="tt" tabindex="0" data-tt="${r.now}" style="max-width:240px">${r.now}</span>${statsGroup === "req" ? "" : `<div class="verdict">${r.verdict}</div>`}</td>
      </tr>`;
    }).join("") : `<tr><td colspan="6" class="empty" style="text-align:center;color:var(--muted)">所选工作流里没有在统计的需求</td></tr>`;
  };
  $(".seg").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-group]");
    if (!btn || btn.dataset.group === statsGroup) return;
    statsGroup = btn.dataset.group;
    $$(".seg-btn").forEach((b) => { const on = b === btn; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    renderReqTable();
  });
  $("#view-stats-table")?.remove();
  $(".reqs").addEventListener("click", (e) => {
    if (e.target.closest(".btn")) return;
    const hit = e.target.closest("[data-open]");
    if (hit) openTask(TASKS.find((t) => t.id === hit.dataset.open));
  });
  $(".reqs").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-open]")) { e.preventDefault(); e.target.click(); }
  });

  // ---------- 需要我处理（薄层） ----------
  // 三类：等我确认 = 我是请求人且任务在等人；艾特我的 = 有人在任务里艾特我；失败或阻塞 = 我是请求人且运行失败或阻塞。
  // 一个任务只归一类。默认收起，只看数字；点某一类的数字筛选并展开清单，再点一次取消。
  const MINE = [
    { key: "confirm", icon: "i-user-check", label: "等我确认", tone: "amber" },
    { key: "mention", icon: "i-message", label: "艾特我的", tone: "" },
    { key: "failed", icon: "i-alert", label: "失败或阻塞", tone: "red" },
  ];
  const mineType = (t) => (t.state === "wait" && t.requester === "me" ? "confirm" : t.mention ? "mention" : ["failed", "blocked"].includes(t.state) && t.requester === "me" ? "failed" : null);
  const nameOf = (k) => (AGENTS[k] ? AGENTS[k].n : PEOPLE[k] || k);
  let mineFilter = null, mineOpen = false;
  const renderMine = () => {
    const all = TASKS.map((t) => ({ t, type: mineType(t) })).filter((x) => x.type);
    $("#mineCells").innerHTML = MINE.map((m) => `<button class="mcell ${m.tone}" data-mine="${m.key}" data-hot aria-pressed="${mineFilter === m.key}" title="只看「${m.label}」的任务，再点一次取消">${I(m.icon)}<span class="lab">${m.label}</span><span class="n num">${all.filter((x) => x.type === m.key).length}</span></button>`).join("");
    // 右侧是全部任务的概况：不是我名下的等待与失败也写出来，用来看问题的规模。
    const waits = TASKS.filter((t) => t.state === "wait");
    const failed = TASKS.filter((t) => t.state === "failed");
    const blocked = TASKS.filter((t) => t.state === "blocked");
    const longest = waits.map((t) => t.wait).sort((a, b) => waitHours(b) - waitHours(a))[0];
    $("#mineCtx").innerHTML = `<span>全部任务中：等人确认 <b>${waits.length}</b> · 运行失败 <b>${failed.length}</b> · 阻塞 <b>${blocked.length}</b></span>${longest ? `<span class="late">最久已等 ${longest}</span>` : ""}<a class="link" href="#" onclick="return false">在项目看板中查看${I("i-external", "xs")}</a>`;
    const rows = all.filter((x) => !mineFilter || x.type === mineFilter).sort((a, b) => waitHours(b.t.wait) - waitHours(a.t.wait));
    $("#mineRows").innerHTML = rows.length ? rows.map(({ t, type }) => {
      const st = STATE[t.state];
      const late = waitHours(t.wait) >= STALE_H;
      const why = type === "mention" ? `${nameOf(t.mention.by)}：${t.mention.text}` : t.baton.replace(" · ", "：");
      const acts = t.acts || (type === "mention" ? ["回复"] : []);
      return `<div class="mrow" role="button" tabindex="0" data-id="${t.id}" data-hot aria-label="${t.id} ${t.title}，打开接力详情">
          <span class="mtype ${type}">${MINE.find((m) => m.key === type).label}</span>
          <span class="mmain"><span class="l1"><span class="id">${t.id}</span><span class="tt" tabindex="0" data-tt="${t.title}">${t.title}</span></span><span class="l2 ${late ? "late" : ""}">${I(st.icon, "xs")}<span class="tt" tabindex="0" data-tt="${why}">${why}</span></span></span>
          <span class="mstep"><b>${WORKFLOWS[t.wf].short} · ${stepName(t.wf, t.wfStep)}</b><span class="${late ? "late" : ""}">已等 ${t.wait}</span></span>
          <span class="acts">${acts.map((a, i) => `<button class="btn ${i === 0 && a === "确认" ? "pri" : ""}">${a}</button>`).join("")}</span>
        </div>`;
    }).join("") : `<div class="mempty">没有这一类的任务</div>`;
    $("#mine").classList.toggle("open", mineOpen);
    $("#mineToggle").setAttribute("aria-expanded", String(mineOpen));
    $("#mineToggle .mt-label").textContent = mineOpen ? "收起" : `展开 ${all.length} 条`;
  };
  $("#mine").addEventListener("click", (e) => {
    const cell = e.target.closest("[data-mine]");
    if (cell) { mineFilter = mineFilter === cell.dataset.mine ? null : cell.dataset.mine; if (mineFilter) mineOpen = true; renderMine(); return; }
    if (e.target.closest("#mineToggle")) { mineOpen = !mineOpen; renderMine(); return; }
    if (e.target.closest(".btn")) return; // 行内的「确认」「打回」「重试」「回复」：原型里不执行动作
    const row = e.target.closest(".mrow");
    if (row) openTask(TASKS.find((t) => t.id === row.dataset.id));
  });
  $("#mine").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("mrow")) { e.preventDefault(); e.target.click(); }
  });

  // ---------- hotspots & hint ----------
  let hot = true;
  const syncHot = () => {
    document.body.classList.toggle("hotspots", hot);
    $("#hotToggle").setAttribute("aria-pressed", String(hot));
  };
  $("#hotToggle").addEventListener("click", () => { hot = !hot; syncHot(); });
  syncHot();
  $("#hintClose").addEventListener("click", () => $("#hint").remove());
  $("#noteToggle").addEventListener("click", (e) => {
    const on = document.body.classList.toggle("nonotes");
    e.currentTarget.setAttribute("aria-pressed", String(!on));
  });

  // ---------- drawer ----------
  const RELAY = {
    VTX_38: {
      steps: [["done", "18 分钟"], ["done", "41 分钟"], ["done", "2 小时 10 分"], ["fail", "2 项回归未通过"], ["skip", "本次未选审计"], ["todo", "未开始"]],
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

  const ISSUE_PRIORITY_LABEL = { urgent: "紧急", high: "高", medium: "中", low: "低", none: "无优先级" };
  const taskPriority = (t) => t.priority || (t.prio ? "high" : "none");

  const openTask = (t) => {
    if (!t) return;
    const st = STATE[t.state];
    const tone = { failed: "red", blocked: "amber", wait: "amber", running: "blue", queued: "blue" }[t.state] || "gray";
    const full = t.relay ? RELAY[t.id.replace("-", "_")] : null;
    const pri = taskPriority(t);
    $("#dwState").className = `state ${tone}`;
    $("#dwState").innerHTML = `${I(st.icon, "xs")}${st.text}`;
    const dwPrio = $("#dwPrio");
    if (dwPrio) {
      dwPrio.hidden = pri === "none";
      dwPrio.className = `prio pri-${pri}`;
      dwPrio.textContent = ISSUE_PRIORITY_LABEL[pri] || pri;
    }
    $("#dwId").textContent = t.id;
    $("#dwTitle").textContent = t.title;
    $("#dwTags").innerHTML = t.tags.map((x) => `<span class="tag">${x}</span>`).join("") + (t.goal ? `<span class="tag">迭代目标</span>` : "") + `<span class="tag">${WORKFLOWS[t.wf].short} · ${stepName(t.wf, t.wfStep)}</span>`;
    $("#dwReq").innerHTML = `${P(t.requester)}请求人 ${PEOPLE[t.requester]}`;
    $("#dwGoal").hidden = !t.goal;
    const marks = t.step?.marks || {};
    const marksOf = [], notesOf = [];
    STAGES.forEach(([k, name], i) => {
      marksOf[i] = full ? full.steps[i][0] : !t.step ? "todo" : marks[i] === "skip" ? "skip" : marks[i] === "cur" ? "cur" : marks[i] === "wait" ? "wait" : marks[i] === "fail" ? "fail" : i < t.step.done ? "done" : "todo";
      notesOf[i] = full ? full.steps[i][1] : !t.step ? "未开始" : marks[i] === "skip" ? "本次未选" : marks[i] === "cur" ? "进行中" : marks[i] === "wait" ? "等人确认" : marks[i] === "fail" ? "失败" : i < t.step.done ? "已完成" : "未开始";
    });
    // 上面一条进度线，只画点和连接线；下面一张清单写全工序名、处理人和结果。
    $("#dwSteps").innerHTML = marksOf.map((m) => `<li class="${m}"><i></i></li>`).join("");
    $("#dwStepList").innerHTML = STAGES.map(([k, name], i) => `<li class="${marksOf[i]}"><i></i><b>${name}</b><span>${AGENTS[STAGE_ACTOR[k]].n}</span><span class="result">${notesOf[i]}</span></li>`).join("");
    ["dwSplit", "dwTimeline", "dwRuns"].forEach((id) => { $("#" + id).hidden = !full; });
    $("#dwOnly").hidden = !!full;
    if (full) $("#dwRunRows").innerHTML = full.rows.map(([who, at, dur, r, res]) => `
      <tr><td><span class="who">${who[0] === "@" ? P(who.slice(1)) + PEOPLE[who.slice(1)] : A(who) + AGENTS[who].n}</span></td><td class="num">${at}</td><td class="num">${dur}</td>
      <td><span class="r ${r}">${I(r === "ok" ? "i-check" : "i-alert", "xs")}<span>${res}</span></span></td></tr>`).join("");
    const relayLead = `<button type="button" class="btn lg pri">${I("i-users", "sm")}接力</button>`;
    const stateFoot = { failed: `<button class="btn lg brand">${I("i-retry", "sm")}重试失败的运行</button><button class="btn lg">转交人工处理</button>`,
      wait: `<button class="btn lg">${I("i-check", "sm")}确认通过</button><button class="btn lg">${I("i-return", "sm")}打回</button>`,
      blocked: `<button class="btn lg">确认范围，继续</button><button class="btn lg">取消任务</button>`,
      queued: `<button class="btn lg">改派到在线的运行时</button><button class="btn lg">取消运行</button>` }[t.state]
      || `<a class="link" href="#" onclick="return false">在 Multica 打开 Issue${I("i-external", "sm")}</a>`;
    $("#dwFoot").innerHTML = `${relayLead}${stateFoot}`;
    document.body.classList.add("open");
    $("#drawer").setAttribute("aria-hidden", "false");
    const hint = $("#hint"); if (hint) hint.remove();
  };
  const close = () => { document.body.classList.remove("open"); $("#drawer").setAttribute("aria-hidden", "true"); };
  // 项目交付看板从计划任务名下的执行任务打开同一个抽屉。
  window.openTaskDrawer = openTask;
  $("#dwClose").addEventListener("click", close);
  $("#scrim").addEventListener("click", close);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

  // ---------- 首次渲染与深链接（截图和分享用）：#mine 展开薄层，#all 选全部工作流，#detail 打开 VTX-38 的接力详情 ----------
  const hash = location.hash.replace("#", "");
  if (hash === "all") scope = "all";
  renderWf(); renderKpis(); renderFlow(); renderHeat(); renderReqTable();
  if (hash === "mine") { mineOpen = true; }
  renderMine();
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
window.addEventListener("resize", () => ttHide());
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
