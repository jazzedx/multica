// 项目交付看板 v4：交付总表 · 进展=关联任务工作流工序 · 列头筛选 · AI 风险评估模态入库。
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const I = (id, cls = "sm") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
  const SYNC = typeof DELIVERY_SYNC !== "undefined" ? DELIVERY_SYNC : {};
  const assessments =
    typeof DELIVERY_ASSESSMENTS !== "undefined" ? { ...DELIVERY_ASSESSMENTS } : {};

  const catName = (id) => PLAN.categories.find((c) => c.id === id)?.name || "—";
  const rowById = (id) => PLAN.rows.find((r) => r.id === id);
  const PICK = typeof DELIVERY_PICK !== "undefined" ? DELIVERY_PICK : { ones: [], multica: [] };
  const DLV_COLS = 9;
  // 原型演示身份；产线取 workspace membership.role + 当前用户 id
  const VIEWER_WORKSPACE_ROLE = "member";
  const VIEWER_USER_ID = "liaozijie";
  const PROJECTS = typeof DELIVERY_PROJECTS !== "undefined" ? DELIVERY_PROJECTS : {};
  const PROJECT_STATUS_LABEL = {
    planned: "计划中",
    in_progress: "进行中",
    paused: "已暂停",
    completed: "已完成",
    cancelled: "已取消",
  };
  const PROJECT_PRIORITY_LABEL = { urgent: "紧急", high: "高", medium: "中", low: "低", none: "无优先级" };
  const PROJECT_VISIBILITY_LABEL = { workspace: "整个工作区", private: "私有" };
  const ISSUE_PRIORITY_LABEL = { urgent: "紧急", high: "高", medium: "中", low: "低", none: "无优先级" };
  const expanded = new Set();
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;");

  const wfKeyOf = (task) => (task?.wf && WORKFLOWS[task.wf] ? task.wf : "default");
  const stepOf = (wfKey, wfStep) => (WORKFLOWS[wfKey].steps.find((s) => s[0] === wfStep) || [, wfStep])[1];

  const taskForRow = (row) => {
    const tid = row.linkTaskId || row.primaryExec?.[0];
    return typeof TASKS !== "undefined" && tid ? TASKS.find((t) => t.id === tid) : null;
  };

  const SESSION_OVERRIDES =
    typeof DELIVERY_SESSION_OVERRIDES !== "undefined" ? DELIVERY_SESSION_OVERRIDES : {};

  const sessionsForRow = (row) => {
    const ids = row.sessionIds?.length ? row.sessionIds : [...(row.primaryExec || [])];
    if (typeof TASKS === "undefined" || !ids.length) return [];
    const ovs = SESSION_OVERRIDES[row.id];
    return ids
      .map((id) => {
        const t = TASKS.find((x) => x.id === id);
        if (!t) return null;
        const o = ovs?.[id];
        return o ? { ...t, ...o } : t;
      })
      .filter(Boolean);
  };

  const taskPriority = (t) => t.priority || (t.prio ? "high" : "none");

  const issueStatusCategory = (t) => {
    if (t.state === "done") return "completed";
    if (t.state === "backlog") return "unstarted";
    if (t.state === "cancelled") return "cancelled";
    return "started";
  };

  /** 对齐 ProjectProgress：cancelled 不计入 scope；percent = floor(completed/scope) */
  const progressFromSessions = (sessions) => {
    const active = sessions.filter((t) => issueStatusCategory(t) !== "cancelled");
    let completed = 0;
    let started = 0;
    let unstarted = 0;
    for (const t of active) {
      const cat = issueStatusCategory(t);
      if (cat === "completed") completed += 1;
      else if (cat === "unstarted") unstarted += 1;
      else started += 1;
    }
    const scope = active.length;
    const cancelled = sessions.length - active.length;
    const percent = scope > 0 ? Math.floor((completed * 100) / scope) : 0;
    return { unit: "issues", scope, completed, started, unstarted, cancelled, percent };
  };

  const projectForRow = (row) => {
    const sessions = sessionsForRow(row);
    const progress = progressFromSessions(sessions);
    const base = row.multicaProjectId ? PROJECTS[row.multicaProjectId] : null;
    if (base) {
      return {
        ...base,
        title: row.title || base.title,
        progress,
        issue_count: progress.scope || base.issue_count,
      };
    }
    if (!sessions.length) return null;
    return {
      id: row.multicaProjectId || `row-${row.id}`,
      title: row.title,
      status: "in_progress",
      priority: "none",
      visibility: "workspace",
      lead_type: null,
      lead_id: row.owner?.split(/[、,，/]/)[0]?.trim() || null,
      start_date: null,
      due_date: null,
      workflow_id: row.projectWorkflow || "default",
      workflow_name: WORKFLOWS[row.projectWorkflow || "default"]?.name || "Default",
      progress,
      progress_history: [],
    };
  };

  const progressTone = (row, progress) => {
    if (!progress?.scope) return "todo";
    if (progress.percent >= 100) return "done";
    if (sessionsForRow(row).some((t) => t.state === "failed" || t.state === "blocked")) return "risk";
    return "prog";
  };

  const projectProgressActive = (progress) =>
    Boolean(progress?.scope && progress.percent < 100 && progress.started > 0);

  const progressBarHtml = (progress, { compact = false, active = false } = {}) => {
    if (!progress.scope) return `<div class="dlv-mp-bar empty${compact ? " compact" : ""}"></div>`;
    if (compact) {
      const pct = Math.min(100, Math.max(0, progress.percent));
      const live = active && pct < 100;
      const barCls = `dlv-mp-bar compact${live ? " is-active" : ""}`;
      if (pct >= 100) {
        return `<div class="${barCls}" role="img" aria-label="已完成 100%"><i class="fill done-full" style="width:100%"></i></div>`;
      }
      return `<div class="${barCls}" role="img" aria-label="已完成 ${pct}%${live ? "，有任务进行中" : ""}"><i class="fill prog" style="width:${pct}%"></i></div>`;
    }
    const share = (n) => `${(n / progress.scope) * 100}%`;
    return `<div class="dlv-mp-bar" role="img" aria-label="已完成 ${progress.completed}，进行中 ${progress.started}，未开始 ${progress.unstarted}">
      <i class="done" style="width:${share(progress.completed)}"></i>
      <i class="started" style="width:${share(progress.started)}"></i>
    </div>`;
  };

  const progressLegendHtml = (progress) =>
    `<span class="dlv-mp-leg"><i class="done"></i>已完成 <b class="num">${progress.completed}</b></span>
     <span class="dlv-mp-leg"><i class="started"></i>进行中 <b class="num">${progress.started}</b></span>
     <span class="dlv-mp-leg"><i class="unstarted"></i>未开始 <b class="num">${progress.unstarted}</b></span>`;

  const progressSummaryHtml = (progress, { compact = false } = {}) => {
    const inFlight = projectProgressActive(progress);
    if (!progress.scope) {
      return `<div class="dlv-mp empty"><span class="dlv-mp-pct num">0%</span><span class="dlv-mp-cap dim">无任务</span>${progressBarHtml(progress, { compact })}</div>`;
    }
    const cap = compact
      ? `已完成 ${progress.completed}/${progress.scope}`
      : `${progress.scope} 个任务中已完成 ${progress.completed} 个`;
    return `<div class="dlv-mp${compact ? " compact" : ""}${inFlight && compact ? " dlv-mp--step-live" : ""}">
      <div class="dlv-mp-sum">
        <span class="dlv-mp-pct num">${progress.percent}%</span>
        <span class="dlv-mp-cap">${cap}</span>
      </div>
      ${progressBarHtml(progress, { compact, active: inFlight })}
      ${compact ? "" : `<div class="dlv-mp-legs">${progressLegendHtml(progress)}</div>`}
    </div>`;
  };

  const progressSparkline = (history) => {
    if (!history?.length || history.length < 2) return "";
    const max = Math.max(...history.map((p) => p.scope), 1);
    const pts = history.map((p, i) => {
      const x = ((i / (history.length - 1)) * 100).toFixed(1);
      const y = (100 - (p.completed / max) * 80 - 10).toFixed(1);
      return `${x},${y}`;
    });
    return `<svg class="dlv-mp-chart" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon class="fill" points="0,100 ${pts.join(" ")} 100,100"/></svg>`;
  };

  const rowOwnerIds = (row) =>
    String(row.owner || "")
      .split(/[、,，/]/)
      .map((s) => s.trim())
      .filter(Boolean);

  /** 原型：workspace admin/owner 或交付行负责人可编辑扩展字段；其余成员与访客只读（规格见 collab-board-redesign.zh.md） */
  const canEditDeliveryRow = (row) => {
    if (VIEWER_WORKSPACE_ROLE === "guest") return false;
    if (VIEWER_WORKSPACE_ROLE === "owner" || VIEWER_WORKSPACE_ROLE === "admin") return true;
    return rowOwnerIds(row).includes(VIEWER_USER_ID);
  };

  const editDeliveryDeniedReason = (row) => {
    if (canEditDeliveryRow(row)) return "";
    if (VIEWER_WORKSPACE_ROLE === "guest") return "访客只读，无法编辑交付扩展";
    return "仅交付行负责人或工作区管理员可编辑";
  };

  const editRowActionHtml = (row, editing) => {
    const label = editing ? "编辑中" : "编辑";
    const reason = editDeliveryDeniedReason(row);
    if (reason) {
      return `<div class="dlv-act"><span class="dlv-tip" data-tip="${esc(reason)}" title="${esc(reason)}"><button type="button" class="btn dlv-edit-btn is-locked" disabled aria-label="编辑不可用：${esc(reason)}">${I("i-lock", "xs")}<span>${label}</span></button></span></div>`;
    }
    return `<div class="dlv-act"><button type="button" class="btn primary dlv-edit-btn" data-row-edit="${row.id}" data-hot aria-label="${label} ${row.title}" aria-pressed="${editing}">${I("i-pencil", "xs")}<span>${label}</span></button></div>`;
  };

  const sessionStepPct = (task) => {
    const wfKey = wfKeyOf(task);
    const steps = WORKFLOWS[wfKey].steps;
    if (task.wfStep === "done") return 100;
    const i = steps.findIndex((s) => s[0] === task.wfStep);
    if (i < 0) return 0;
    return Math.round(((i + 1) / steps.length) * 100);
  };

  const taskStepProgCell = (t) => {
    const wfKey = wfKeyOf(t);
    const pct = sessionStepPct(t);
    const stepLabel = stepOf(wfKey, t.wfStep);
    const inFlight = t.state === "running" && pct < 100;
    const bar =
      pct >= 100
        ? `<div class="dlv-mp-bar compact task-step" role="img" aria-label="工序已完成"><i class="fill done-full" style="width:100%"></i></div>`
        : `<div class="dlv-mp-bar compact task-step${inFlight ? " is-active" : ""}" role="img" aria-label="工序进度 ${pct}%${inFlight ? "，进行中" : ""}"><i class="fill prog" style="width:${pct}%"></i></div>`;
    const wrapCls = inFlight ? " dlv-mp--step-live" : "";
    return `<div class="dlv-mp compact sess-step${wrapCls}"><div class="dlv-mp-sum"><span class="dlv-mp-pct num">${pct}%</span><span class="dlv-mp-cap">${esc(stepLabel)}</span></div>${bar}</div>`;
  };

  const sessRowTr = (t, isLast) => {
    const st = STATE[t.state] || { text: "—", icon: "i-dot" };
    const assignee = t.agent ? AGENTS[t.agent]?.n : PEOPLE[t.requester] || t.requester;
    return `<tr class="dlv-sess-tr dlv-sess-row${isLast ? " dlv-sess-last" : ""}" role="button" tabindex="0" data-sess-id="${t.id}" data-hot aria-label="${esc(t.id)} ${esc(t.title)}，打开会话抽屉">
      <td class="col-exp dlv-sess-gutter" aria-hidden="true"></td>
      <td class="dlv-title dlv-sess-title-cell"><div class="dlv-sess-line1"><span class="num">${t.id}</span> ${esc(t.title)}</div><div class="dlv-sess-line2"><span class="dlv-sess-st st-${t.state}">${st.text}</span></div></td>
      <td class="dlv-sess-owner">${esc(assignee)}</td>
      <td class="num">${esc(t.wait)}</td>
      <td class="dim" aria-hidden="true">—</td>
      <td class="dim" aria-hidden="true">—</td>
      <td class="dim" aria-hidden="true">—</td>
      <td class="dlv-cell-prog dlv-sess-prog-cell">${taskStepProgCell(t)}</td>
      <td class="col-act"></td>
    </tr>`;
  };

  const sessionDrillRow = (row) => {
    const sessions = sessionsForRow(row);
    if (!sessions.length) {
      return `<tr class="dlv-subtr" data-sess-for="${row.id}"><td colspan="${DLV_COLS}" class="mempty">此交付包尚未绑定 Multica 项目任务。</td></tr>`;
    }
    return sessions.map((t, i) => sessRowTr(t, i === sessions.length - 1)).join("");
  };

  const wfStepOptions = (task) => {
    const wfKey = task ? wfKeyOf(task) : "default";
    const steps = WORKFLOWS[wfKey].steps;
    const cur = task?.wfStep || steps[0][0];
    return { wfKey, html: steps.map(([k, n]) => `<option value="${k}" ${k === cur ? "selected" : ""}>${n}</option>`).join("") };
  };

  const ruleRisk = (row) => {
    const reasons = [];
    const today = Date.parse(`2026-${PLAN.today}T00:00:00Z`);
    const start = Date.parse(`2026-${row.planStart.slice(0, 2)}-${row.planStart.slice(3)}T00:00:00Z`);
    const end = Date.parse(`2026-${row.planEnd.slice(0, 2)}-${row.planEnd.slice(3)}T00:00:00Z`);
    if (start <= today && !sessionsForRow(row).length) reasons.push("已到计划开始日，项目尚无任务");
    const pr = projectForRow(row)?.progress;
    if (end < today && pr?.percent !== 100 && (pr?.scope || 0) > 0) reasons.push("已过计划完成日");
    if (row.riskManual && row.riskNote) reasons.push(row.riskNote);
    const sessions = sessionsForRow(row);
    if (sessions.some((t) => t.state === "failed" || t.state === "blocked")) {
      reasons.push("项目内有失败或阻塞的工作会话");
    }
    return reasons;
  };

  let inlineEditId = null;
  let importOpen = false;
  let assessRow = null;
  let assessOpen = false;
  let categoryFilter = "all";
  let ownerFilter = "all";
  let filterMenuOpen = null;
  let psizeMenuOpen = false;
  let page = 1;
  let pageSize = 20;
  const PAGE_SIZES = [10, 20, 50];
  const draftById = {};

  const tablePagerSequence = (cur, pageCount) => {
    if (pageCount <= 1) return [1];
    if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
    const raw = [1, "...", cur - 1, cur, cur + 1, "...", pageCount];
    const out = [];
    for (const item of raw) {
      if (item === "...") {
        if (out[out.length - 1] !== "ellipsis") out.push("ellipsis");
        continue;
      }
      const n = item;
      if (n < 1 || n > pageCount) continue;
      if (out[out.length - 1] === n) continue;
      out.push(n);
    }
    return out;
  };
  const root = $("#view-delivery");

  const DLV_COLGROUP = `<colgroup>
    <col class="col-exp" /><col class="col-title" /><col class="col-owner" />
    <col class="col-plan" /><col class="col-out" /><col class="col-to" /><col class="col-grp" />
    <col class="col-prog" /><col class="col-act" />
  </colgroup>`;

  const uniqueOwners = () =>
    [
      ...new Set(
        PLAN.rows.flatMap((r) =>
          String(r.owner || "")
            .split(/[、,，/]/)
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ),
    ].sort();

  const ownerMatches = (row, filter) => {
    if (filter === "all") return true;
    return String(row.owner || "")
      .split(/[、,，/]/)
      .map((s) => s.trim())
      .includes(filter);
  };

  const renderTableHead = () => {
    const head = $("#dlvThead");
    if (!head) return;
    head.innerHTML = `<tr>
      <th scope="col" class="col-exp" aria-label="展开"></th>
      <th scope="col">项目标题</th>
      <th scope="col">负责人</th>
      <th scope="col">计划起止</th>
      <th scope="col">交付产物</th>
      <th scope="col">交付对象</th>
      <th scope="col">分组</th>
      <th scope="col">项目进展</th>
      <th scope="col" class="col-act-h">操作</th>
    </tr>`;
  };

  const pageRows = () => {
    const all = visibleRows();
    const pageCount = Math.max(1, Math.ceil(all.length / pageSize));
    if (page > pageCount) page = pageCount;
    if (page < 1) page = 1;
    const start = (page - 1) * pageSize;
    return { all, pageCount, rows: all.slice(start, start + pageSize) };
  };

  const renderPager = () => {
    const el = $("#dlvPager");
    if (!el) return;
    const { all, pageCount } = pageRows();
    const seq = tablePagerSequence(page, pageCount);
    const sizeOpts = PAGE_SIZES.map(
      (n) => `<button type="button" class="${n === pageSize ? "on" : ""}" data-dlv-psize="${n}">${n}</button>`,
    ).join("");
    el.innerHTML = `
      <p class="dlv-pager-total">共 <b class="num">${all.length}</b> 条</p>
      <div class="dlv-pager-actions">
        <div class="dlv-pager-size wf ${psizeMenuOpen ? "open" : ""}">
          <span class="dlv-pager-lab">每页</span>
          <button type="button" class="chip wfchip dlv-psize-btn" data-dlv-psize-open aria-haspopup="listbox"><span class="num">${pageSize}</span>${I("i-chevron", "xs")}</button>
          <div class="wmenu dlv-psize-menu" ${psizeMenuOpen ? "" : "hidden"}>${sizeOpts}</div>
        </div>
        <nav class="dlv-pager-nav" aria-label="交付总表分页">
          <button type="button" class="btn dlv-page-btn dlv-page-prev" data-dlv-page-prev ${page <= 1 ? "disabled" : ""} aria-label="上一页">${I("i-chevron", "xs")}</button>
          ${seq
            .map((item) =>
              item === "ellipsis"
                ? `<span class="dlv-page-gap">…</span>`
                : `<button type="button" class="btn dlv-page-num ${item === page ? "on" : ""}" data-dlv-page="${item}">${item}</button>`,
            )
            .join("")}
          <button type="button" class="btn dlv-page-btn dlv-page-next" data-dlv-page-next ${page >= pageCount ? "disabled" : ""} aria-label="下一页">${I("i-chevron", "xs")}</button>
        </nav>
      </div>`;
  };

  const progTag = (prog) => `<span class="dlv-tag dlv-tag--${prog.tone}">${esc(prog.label)}</span>`;
  const riskTag = (risk) => {
    const tone = risk.tone || "empty";
    return `<span class="dlv-tag dlv-tag--${tone}">${esc(risk.short)}</span>`;
  };

  const groupFilterLabel = () => (categoryFilter === "all" ? "全部" : catName(categoryFilter));
  const ownerFilterLabel = () => (ownerFilter === "all" ? "全部" : ownerFilter);

  const linkOnesCell = (row) => `<td class="num col-ones">${row.linkOnes || row.ones || "—"}</td>`;
  const linkMulCell = (row) => `<td class="num col-mul">${row.multicaIssue || "—"}</td>`;

  const pickMenu = (kind, options, getVal, getLabel, getSub, current, linkTaskId = "") => {
    const cur = options.find((o) => getVal(o) === current);
    const btn = cur ? getLabel(cur) : kind === "ones" ? "选择 ONES 编号" : "选择 Multica 任务号";
    const taskHidden = kind === "multica" ? cur?.taskId || linkTaskId : "";
    return `<div class="dlv-pick wf" data-dlv-pick data-pick-kind="${kind}">
      <button type="button" class="dlv-pick-btn" aria-haspopup="listbox">${esc(btn)}</button>
      <input type="hidden" name="${kind === "ones" ? "linkOnes" : "multicaIssue"}" value="${esc(current || "")}" />
      ${kind === "multica" ? `<input type="hidden" name="linkTaskId" value="${esc(taskHidden)}" />` : ""}
      <div class="wmenu dlv-pmenu" role="listbox" hidden>
        <label class="dlv-psearch">${I("i-search", "xs")}<input type="search" placeholder="搜索编号或标题" data-pick-filter autocomplete="off" /></label>
        <div class="dlv-popts">${options
          .map(
            (o) =>
              `<button type="button" data-pick-val="${esc(getVal(o))}" data-pick-label="${esc(getLabel(o))}"${o.taskId ? ` data-pick-task="${esc(o.taskId)}"` : ""} data-pick-q="${esc(`${getVal(o)} ${getLabel(o)} ${getSub?.(o) || ""}`)}"><b class="num">${esc(getLabel(o))}</b><span>${esc(getSub?.(o) || "")}</span></button>`,
          )
          .join("")}</div>
      </div>
    </div>`;
  };

  const visibleRows = () => {
    let list = PLAN.rows.filter((r) => categoryFilter === "all" || r.categoryId === categoryFilter);
    list = list.filter((r) => ownerMatches(r, ownerFilter));
    return list;
  };

  const wfDrop = typeof wfDropdown === "function" ? wfDropdown : () => "";

  const deliveryFiltersHtml = () => {
    const catMenu = `<button type="button" role="option" data-cat="all" data-hot>全部</button>${PLAN.categories.map((c) => `<button type="button" role="option" data-cat="${c.id}" data-hot>${c.name}</button>`).join("")}`;
    const ownMenu = `<button type="button" role="option" data-owner="all" data-hot>全部</button>${uniqueOwners().map((o) => `<button type="button" role="option" data-owner="${esc(o)}" data-hot>${esc(o)}</button>`).join("")}`;
    return `${wfDrop({ id: "dlvGroupFilter", chipId: "dlvGroupChip", valueId: "dlvGroupValue", menuId: "dlvGroupMenu", prefix: "分组", value: "全部", menuHtml: catMenu, align: "left", title: "按 Vertex 交付分组筛选" })}
      ${wfDrop({ id: "dlvOwnerFilter", chipId: "dlvOwnerChip", valueId: "dlvOwnerValue", menuId: "dlvOwnerMenu", prefix: "负责人", value: "全部", menuHtml: ownMenu, align: "left", title: "按负责人筛选" })}`;
  };

  const skeleton = () => {
    root.innerHTML = `
    <header class="pagehead">
      <div class="ph-title"><h1>项目交付看板</h1><span class="cap">${PLAN.workspace} · ${PLAN.name}</span></div>
      <div class="filters dlv-filters" id="dlvFiltersBar" aria-label="筛选">${deliveryFiltersHtml()}</div>
    </header>
    <div id="dlvOverview"></div>
    <div class="dlv-dialog-wrap" id="dlvImport" hidden><div class="dlv-dialog" role="dialog"><header class="dlv-dialog-head"><h2>从 ONES 导入底稿</h2><button type="button" class="btn" id="dlvImportClose" data-hot>关闭</button></header><div id="dlvImportBody"></div><footer class="dlv-dialog-foot"><button class="btn" id="dlvImportCancel" data-hot>取消</button><button class="btn primary" id="dlvImportRun" data-hot>导入</button></footer></div></div>
    <div class="dlv-dialog-wrap" id="dlvAssess" hidden><div class="dlv-dialog dlv-dialog-wide" role="dialog" aria-labelledby="dlvAssessTitle"><header class="dlv-dialog-head"><h2 id="dlvAssessTitle">AI 风险评估报告</h2><button type="button" class="btn" id="dlvAssessClose" data-hot>关闭</button></header><div class="dlv-dialog-body" id="dlvAssessBody"></div><footer class="dlv-dialog-foot"><button type="button" class="btn primary" id="dlvAssessClose2" data-hot>知道了</button></footer></div></div>`;
    skeletonOverview();
    renderImportBody();
  };

  const skeletonOverview = () => {
    $("#dlvOverview").innerHTML = `
    <div class="kpis-wrap"><div class="kpis" id="dlvKpis"></div></div>
    <section class="panel dfade">
      <div class="dlv-table-toolbar">
        <h3 class="ann tr" data-note="25"><span>交付总表</span></h3>
      </div>
      <div class="dlv-table-wrap"><table class="dlv-table" id="dlvTable">${DLV_COLGROUP}<thead id="dlvThead"></thead><tbody id="dlvTbody"></tbody></table></div>
      <div id="dlvPager" class="dlv-pager dlv-table-foot" role="navigation" aria-label="交付总表分页"></div>
    </section>`;
  };

  const rowDraft = (row) => {
    const d = draftById[row.id];
    if (d) return d;
    return {
      title: row.title,
      categoryId: row.categoryId,
      linkOnes: row.linkOnes || "",
      multicaIssue: row.multicaIssue || "",
      linkTaskId: row.linkTaskId || row.primaryExec?.[0] || "",
      deliveryArtifact: row.deliveryArtifact || "",
      deliveryTarget: row.deliveryTarget || "",
    };
  };

  const inlineEditPanel = (row) => {
    const d = rowDraft(row);
    const catOpts = PLAN.categories.map((c) => `<option value="${c.id}" ${c.id === d.categoryId ? "selected" : ""}>${c.name}</option>`).join("");
    return `<tr class="dlv-edit-tr" data-edit-for="${row.id}"><td colspan="${DLV_COLS}">
      <form class="dlv-inline-edit" data-inline-form="${row.id}" aria-label="编辑交付行 ${row.title}">
        <div class="dlv-inline-head"><strong>编辑交付扩展</strong></div>
        <div class="dlv-inline-grid">
          <label class="dlv-field span-2"><span class="dlv-lab">项目标题 <b class="req">*</b></span><input class="dlv-inp" name="title" value="${esc(d.title)}" required /></label>
          <label class="dlv-field"><span class="dlv-lab">分组</span><select class="dlv-inp" name="categoryId">${catOpts}</select></label>
          <label class="dlv-field span-2"><span class="dlv-lab">交付产物</span><input class="dlv-inp" name="deliveryArtifact" value="${esc(d.deliveryArtifact)}" placeholder="可交付物名称或范围" /></label>
          <label class="dlv-field span-2"><span class="dlv-lab">交付对象</span><input class="dlv-inp" name="deliveryTarget" value="${esc(d.deliveryTarget)}" placeholder="客户 / 内部团队 / 角色" /></label>
        </div>
        <div class="dlv-inline-actions">
          <button type="button" class="btn primary" data-inline-save="${row.id}" data-hot>保存</button>
          <button type="button" class="btn" data-inline-cancel data-hot>取消</button>
        </div>
      </form>
    </td></tr>`;
  };

  const riskLabel = (id) => {
    const a = assessments[id];
    if (!a) {
      const rr = ruleRisk(rowById(id));
      return rr.length ? { short: "规则命中", tone: "warn", tip: rr[0] } : { short: "—", tone: "", tip: "未评估" };
    }
    return { short: a.level, tone: a.level === "高" ? "risk" : "warn", tip: a.summary };
  };

  const renderTable = () => {
    renderTableHead();
    const body = $("#dlvTbody");
    if (!body) return;
    body.innerHTML = pageRows().rows
      .map((row) => {
        const project = projectForRow(row);
        const progress = project?.progress || progressFromSessions(sessionsForRow(row));
        const editing = inlineEditId === row.id;
        const isOpen = expanded.has(row.id);
        const editAct = editRowActionHtml(row, editing);
        return `<tr class="dlv-tr ${editing ? "is-editing" : ""} ${isOpen ? "is-open" : ""}" data-rowid="${row.id}" data-hot tabindex="0" aria-expanded="${isOpen}">
          <td class="col-exp"><span class="dlv-exp-ic ${isOpen ? "open" : ""}" aria-hidden="true">${I("i-chevron", "xs")}</span></td>
          <td class="dlv-title">${row.title}</td>
          <td>${row.owner || "—"}</td>
          <td class="num">${row.planStart} ~ ${row.planEnd}</td>
          <td class="dlv-out">${row.deliveryArtifact || "—"}</td>
          <td class="dlv-to">${row.deliveryTarget || "—"}</td>
          <td>${catName(row.categoryId)}</td>
          <td class="dlv-cell-prog">${progressSummaryHtml(progress, { compact: true })}</td>
          <td class="col-act" data-row-actions>${editAct}</td>
        </tr>${editing ? inlineEditPanel(row) : ""}${isOpen ? sessionDrillRow(row) : ""}`;
      })
      .join("");
    bindInlinePicks();
  };

  const closeAllPicks = (except) => {
    $$(".dlv-pick.open", root).forEach((el) => {
      if (el !== except) {
        el.classList.remove("open");
        el.querySelector(".dlv-pmenu")?.setAttribute("hidden", "");
      }
    });
  };

  const refreshInlineWfStep = (form, taskId) => {
    const task = taskId && TASKS?.find((t) => t.id === taskId);
    const { wfKey, html } = wfStepOptions(task);
    const sel = form.querySelector('[name="wfStep"]');
    if (sel) sel.innerHTML = html;
    const hint = form.querySelector("[data-wf-hint]");
    if (hint) hint.textContent = `${WORKFLOWS[wfKey].name}${task ? ` · ${task.id}` : ""}`;
  };

  const bindInlinePicks = () => {
    $$("[data-pick-filter]", root).forEach((inp) => {
      inp.oninput = () => {
        const q = inp.value.trim().toLowerCase();
        const opts = inp.closest(".dlv-pmenu")?.querySelectorAll("[data-pick-val]");
        opts?.forEach((b) => {
          const hay = (b.dataset.pickQ || "").toLowerCase();
          b.hidden = q.length > 0 && !hay.includes(q);
        });
      };
    });
  };

  const renderKpis = () => {
    const rows = visibleRows();
    const risky = rows.filter((r) => ruleRisk(r).length > 0).length;
    const blocked = rows.filter((r) => progressTone(r, projectForRow(r)?.progress) === "risk").length;
    const unlinked = rows.filter((r) => !sessionsForRow(r).length).length;
    const overdue = rows.filter((r) => {
      const end = Date.parse(`2026-${r.planEnd.slice(0, 2)}-${r.planEnd.slice(3)}T00:00:00Z`);
      const today = Date.parse(`2026-${PLAN.today}T00:00:00Z`);
      const pr = projectForRow(r)?.progress;
      return end < today && pr?.percent !== 100;
    }).length;
    $("#dlvKpis").innerHTML = [
      { lab: "交付行", n: String(rows.length) },
      { lab: "需关注（有风险）", n: String(risky), warn: risky > 0 },
      { lab: "进展阻塞/失败", n: String(blocked), warn: blocked > 0, tip: "项目内会话处于阻塞或运行失败" },
      { lab: "未关联任务", n: String(unlinked), warn: unlinked > 0, tip: "尚无工作会话（未绑 Multica 项目/执行）" },
      { lab: "计划已逾期", n: String(overdue), warn: overdue > 0, tip: "已过计划完成日且未交付" },
    ]
      .map((k) => `<div class="kpi" data-tt="${k.tip || ""}"><span class="lab">${k.lab}</span><span class="n num ${k.warn ? "warn" : ""}">${k.n}</span></div>`)
      .join("");
  };

  const mockAssess = (row) => {
    const tone = progressTone(row, projectForRow(row)?.progress);
    const rr = ruleRisk(row);
    const level = rr.length > 1 || tone === "risk" ? "高" : rr.length ? "中" : "低";
    return {
      level,
      summary: level === "低" ? "当前无显著阻塞，可按计划推进" : rr[0] || `${projectForRow(row)?.progress?.percent ?? 0}%`,
      reasons: rr.length ? rr : ["执行任务状态正常"],
      evidence: sessionsForRow(row)
        .slice(0, 6)
        .map((t) => ({ kind: "task", id: t.id, note: `${t.title} · ${STATE[t.state].text}` })),
      forecast: row.planEnd,
      at: `2026-${PLAN.today} ${new Date().getHours()}:${String(new Date().getMinutes()).padStart(2, "0")}`,
      by: "开发管理智能体",
    };
  };

  const renderAssessModal = (id) => {
    const row = rowById(id);
    const a = assessments[id];
    if (!row || !a) return;
    $("#dlvAssessTitle").textContent = `AI 风险评估 · ${row.title}`;
    $("#dlvAssessBody").innerHTML = `
      <p class="cap">由工作区智能体生成，已入库；再次点击「AI 评估风险」将覆盖本条记录（原型示意）。</p>
      <table class="gsum"><tbody>
        <tr><td>风险等级</td><td class="dlv-risk risk"><b>${a.level}</b></td></tr>
        <tr><td>摘要</td><td>${a.summary}</td></tr>
        <tr><td>预测完成</td><td class="num">${a.forecast}</td></tr>
        <tr><td>评估时间</td><td class="num">${a.at}</td></tr>
        <tr><td>评估方</td><td>${a.by}</td></tr>
      </tbody></table>
      <h4 class="dlv-subhd">原因</h4><ul>${a.reasons.map((r) => `<li>${r}</li>`).join("")}</ul>
      <h4 class="dlv-subhd">依据</h4><ul>${(a.evidence || []).map((e) => `<li><button type="button" class="linkish" data-task="${e.id}" data-hot>${e.id}</button> ${e.note}</li>`).join("") || "<li>无关联执行任务</li>"}</ul>`;
  };

  const applyInlineSave = (id) => {
    const form = root.querySelector(`[data-inline-form="${id}"]`);
    const row = rowById(id);
    if (!form || !row) return;
    const fd = new FormData(form);
    const title = String(fd.get("title") || "").trim();
    if (!title) return;
    row.title = title;
    row.categoryId = fd.get("categoryId") || row.categoryId;
    row.deliveryArtifact = String(fd.get("deliveryArtifact") || "").trim();
    row.deliveryTarget = String(fd.get("deliveryTarget") || "").trim();
    delete draftById[id];
    inlineEditId = null;
  };

  const renderImportBody = () => {
    const p = SYNC.wizardPreview || {};
    $("#dlvImportBody").innerHTML = `<p class="cap">导入后请在总表补全<b>分组</b>与交付扩展字段；Multica 项目在工单侧绑定。</p><table class="gsum"><tr><td>新建</td><td class="num">${p.create}</td></tr></table>`;
  };

  const syncDialogs = () => {
    $("#dlvImport").hidden = !importOpen;
    $("#dlvAssess").hidden = !assessOpen;
    document.body.classList.toggle("dlv-import-open", importOpen || assessOpen);
  };

  const closeFilterMenus = () => {
    filterMenuOpen = null;
    $("#dlvGroupFilter")?.classList.remove("open");
    $("#dlvOwnerFilter")?.classList.remove("open");
  };

  const syncFiltersBar = () => {
    const gv = $("#dlvGroupValue");
    if (gv) gv.textContent = groupFilterLabel();
    const ov = $("#dlvOwnerValue");
    if (ov) ov.textContent = ownerFilterLabel();
    $$("#dlvGroupMenu [data-cat]").forEach((b) => b.classList.toggle("on", b.dataset.cat === categoryFilter));
    $$("#dlvOwnerMenu [data-owner]").forEach((b) => b.classList.toggle("on", b.dataset.owner === ownerFilter));
    const gOpen = filterMenuOpen === "group";
    const oOpen = filterMenuOpen === "owner";
    $("#dlvGroupFilter")?.classList.toggle("open", gOpen);
    $("#dlvOwnerFilter")?.classList.toggle("open", oOpen);
    $("#dlvGroupChip")?.setAttribute("aria-expanded", String(gOpen));
    $("#dlvOwnerChip")?.setAttribute("aria-expanded", String(oOpen));
  };

  const paintOverview = () => {
    syncFiltersBar();
    renderKpis();
    renderPager();
    renderTable();
  };

  root.addEventListener("click", (e) => {
    const pickBtn = e.target.closest(".dlv-pick-btn");
    if (pickBtn) {
      e.stopPropagation();
      const wrap = pickBtn.closest(".dlv-pick");
      const open = !wrap.classList.contains("open");
      closeAllPicks(open ? wrap : null);
      wrap.classList.toggle("open", open);
      const menu = wrap.querySelector(".dlv-pmenu");
      if (menu) {
        if (open) {
          menu.removeAttribute("hidden");
          menu.querySelector("[data-pick-filter]")?.focus();
        } else menu.setAttribute("hidden", "");
      }
      return;
    }
    const pickOpt = e.target.closest(".dlv-popts [data-pick-val]");
    if (pickOpt) {
      e.stopPropagation();
      const wrap = pickOpt.closest(".dlv-pick");
      const hid = wrap.querySelector('input[type="hidden"][name="linkOnes"], input[type="hidden"][name="multicaIssue"]');
      if (hid) hid.value = pickOpt.dataset.pickVal;
      wrap.querySelector(".dlv-pick-btn").textContent = pickOpt.dataset.pickLabel;
      if (wrap.dataset.pickKind === "multica") {
        const tid = pickOpt.dataset.pickTask || "";
        const taskInp = wrap.querySelector('input[name="linkTaskId"]');
        if (taskInp) taskInp.value = tid;
        const form = wrap.closest("form");
        if (form) refreshInlineWfStep(form, tid);
      }
      wrap.classList.remove("open");
      wrap.querySelector(".dlv-pmenu")?.setAttribute("hidden", "");
      return;
    }
    if (!e.target.closest(".dlv-pick")) closeAllPicks();

    if (e.target.closest("[data-open-import]")) {
      importOpen = true;
      syncDialogs();
      return;
    }
    if (e.target.closest("#dlvImportClose,#dlvImportCancel,#dlvImportRun")) {
      importOpen = false;
      syncDialogs();
      return;
    }
    if (e.target.closest("#dlvAssessClose,#dlvAssessClose2")) {
      assessOpen = false;
      syncDialogs();
      return;
    }
    const cancel = e.target.closest("[data-inline-cancel]");
    if (cancel) {
      const id = inlineEditId;
      if (id) delete draftById[id];
      inlineEditId = null;
      renderTable();
      return;
    }
    const save = e.target.closest("[data-inline-save]");
    if (save) {
      applyInlineSave(Number(save.dataset.inlineSave));
      paintOverview();
      return;
    }
    const re = e.target.closest("[data-row-edit]");
    if (re) {
      e.stopPropagation();
      const id = Number(re.dataset.rowEdit);
      if (!canEditDeliveryRow(rowById(id))) return;
      inlineEditId = inlineEditId === id ? null : id;
      renderTable();
      const inp = root.querySelector(`[data-inline-form="${id}"] input[name="title"]`);
      inp?.focus();
      return;
    }

    const as = e.target.closest("[data-assess]");
    if (as) {
      e.stopPropagation();
      const id = Number(as.dataset.assess);
      assessments[id] = mockAssess(rowById(id));
      assessRow = id;
      renderAssessModal(id);
      assessOpen = true;
      syncDialogs();
      paintOverview();
      return;
    }
    if (e.target.closest("[data-task]")) {
      e.stopPropagation();
      const id = e.target.closest("[data-task]").dataset.task;
      window.openTaskDrawer?.(TASKS.find((x) => x.id === id));
      return;
    }
    const sess = e.target.closest("tr.dlv-sess-row");
    if (sess && !e.target.closest(".btn")) {
      window.openTaskDrawer?.(TASKS.find((x) => x.id === sess.dataset.sessId));
      return;
    }
    const dlvTr = e.target.closest("tr.dlv-tr");
    if (
      dlvTr &&
      !e.target.closest("[data-row-actions], button, a, input, select, textarea, .dlv-pick, .dlv-link")
    ) {
      const id = Number(dlvTr.dataset.rowid);
      if (inlineEditId === id) return;
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      renderTable();
      return;
    }
    if (e.target.closest("[data-dlv-psize-open]")) {
      e.stopPropagation();
      psizeMenuOpen = !psizeMenuOpen;
      closeFilterMenus();
      renderPager();
      return;
    }
    const psz = e.target.closest("[data-dlv-psize]");
    if (psz) {
      pageSize = Number(psz.dataset.dlvPsize);
      page = 1;
      psizeMenuOpen = false;
      paintOverview();
      return;
    }
    if (e.target.closest("[data-dlv-page-prev]")) {
      if (page > 1) {
        page -= 1;
        paintOverview();
      }
      return;
    }
    if (e.target.closest("[data-dlv-page-next]")) {
      const { pageCount } = pageRows();
      if (page < pageCount) {
        page += 1;
        paintOverview();
      }
      return;
    }
    const pg = e.target.closest("[data-dlv-page]");
    if (pg) {
      page = Number(pg.dataset.dlvPage);
      paintOverview();
      return;
    }

    if (e.target.closest("#dlvGroupChip")) {
      e.stopPropagation();
      psizeMenuOpen = false;
      filterMenuOpen = filterMenuOpen === "group" ? null : "group";
      syncFiltersBar();
      renderTableHead();
      return;
    }
    if (e.target.closest("#dlvOwnerChip")) {
      e.stopPropagation();
      psizeMenuOpen = false;
      filterMenuOpen = filterMenuOpen === "owner" ? null : "owner";
      syncFiltersBar();
      renderTableHead();
      return;
    }
    const c = e.target.closest("#dlvGroupMenu [data-cat]");
    if (c) {
      categoryFilter = c.dataset.cat;
      page = 1;
      closeFilterMenus();
      paintOverview();
      return;
    }
    const ow = e.target.closest("#dlvOwnerMenu [data-owner]");
    if (ow) {
      ownerFilter = ow.dataset.owner;
      page = 1;
      closeFilterMenus();
      paintOverview();
      return;
    }
    if (!e.target.closest("#dlvFiltersBar")) closeFilterMenus();
    if (!e.target.closest(".dlv-pager-size") && psizeMenuOpen) {
      psizeMenuOpen = false;
      renderPager();
    }
  });

  root.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.closest("tr.dlv-tr")) {
      e.preventDefault();
      e.target.closest("tr.dlv-tr").click();
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && e.target.closest("tr.dlv-sess-row")) {
      e.preventDefault();
      e.target.closest("tr.dlv-sess-row").click();
      return;
    }
    if (e.key === "Escape") {
      if (inlineEditId) {
        delete draftById[inlineEditId];
        inlineEditId = null;
        renderTable();
      }
      closeFilterMenus();
      psizeMenuOpen = false;
      importOpen = false;
      assessOpen = false;
      syncDialogs();
      renderPager();
    }
  });

  const enter = () => {
    if (!root.innerHTML) {
      skeleton();
      paintOverview();
    }
  };
  const attach = () => {
    if (!window.boardViews) return setTimeout(attach, 0);
    window.boardViews.delivery = { el: "#view-delivery", enter, leave: () => {} };
    if (location.hash === "#delivery" && window.setView) window.setView("delivery");
  };
  attach();
})();