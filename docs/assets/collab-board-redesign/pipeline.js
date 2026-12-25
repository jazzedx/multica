// 流水线看板的页面逻辑。样式沿用 prototype.css（规范见 collab-board-style-guide.zh.md），
// 这里只加流水线看板特有的几条，写在一个 <style> 里由脚本注入，免得把 prototype.css 越写越长。
//
// 页面从上到下（领导的视角：产出多少、合入顺不顺、谁贡献多）：
//   1 时间范围与仓库范围   2 汇总条   3 每日提交与合入   4 合入清单   5 贡献   6 未合入（唯一需要人行动的部分，放在最后）
(() => {
  const D = window.PIPELINE_DATA;
  const $ = (s, r = document) => r.querySelector(s);
  const I = (id, cls = "sm") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;

  // ---------- 只属于流水线看板的样式 ----------
  const css = `
  .pl-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-height: 50px; border-bottom: 1px solid var(--border); }
  .pl-title { font-size: 16px; line-height: 24px; font-weight: 600; color: var(--fg); }
  .pl-scope { font-size: 12px; color: var(--muted); }
  .pl-scope b { font-weight: 500; color: var(--fg); }
  /* 时间轴：预设按钮在上，轨道在下。轨道里每天一根细柱；迭代是浅色底，选中范围是深色盖。 */
  .pl-timeline { margin-top: 12px; padding: 10px 16px 8px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .pl-ranges { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface-hover); margin-left: 6px; }
  .pl-range { height: 24px; padding: 0 11px; border-radius: 7px; font-size: 12px; color: var(--muted); transition: background-color .1s ease-out, color .1s ease-out; }
  .pl-range:hover { color: var(--fg); }
  .pl-range.on { background: var(--surface); color: var(--fg); font-weight: 600; box-shadow: 0 1px 2px oklch(0 0 0 / .10); }
  .pl-kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); margin-top: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .pl-kpi { padding: 12px 16px; position: relative; min-width: 0; }
  .pl-kpi + .pl-kpi::before { content: ""; position: absolute; left: 0; top: 12px; bottom: 12px; width: 1px; background: var(--border); }
  .pl-kpi .lab { display: flex; align-items: center; gap: 6px; font-size: 13px; line-height: 18px; color: var(--muted); white-space: nowrap; }
  .pl-kpi .n { margin-top: 4px; font: 600 24px/30px var(--mono); color: var(--fg); }
  .pl-kpi .sub { font-size: 12px; line-height: 16px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pl-kpi.warn .n, .pl-kpi.warn .lab .ic { color: var(--warning-ink); }
  .pl-panel { margin-top: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .pl-panel > h3 { margin: 0; padding: 12px 16px 4px; font-size: 13px; line-height: 18px; font-weight: 600; }
  .pl-panel > .cap { margin: 0; padding: 0 16px 10px; font-size: 12px; line-height: 18px; color: var(--muted); }

  .pl-two .pl-panel { margin-top: 0; }
  .pl-chart { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); align-items: end; height: 168px; gap: 2px; padding: 6px 16px 6px; }
  .pl-chart .d { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 3px; height: 100%; min-width: 0; position: relative; }
  .pl-chart .bar { width: 62%; max-width: 22px; display: flex; flex-direction: column-reverse; border-radius: 4px 4px 0 0; overflow: hidden; background: oklch(0.70 0.11 255); flex: none; }
  .pl-chart .bar i { display: block; width: 100%; }
  .pl-chart .bar .m { background: oklch(0.50 0.14 255); }
  .pl-chart .bar.empty { background: transparent; border-bottom: 2px solid var(--border); border-radius: 0; }
  .pl-chart .x { font-size: 12px; line-height: 16px; height: 16px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; }
  .pl-chart .tip { position: absolute; bottom: calc(100% - 20px); left: 50%; transform: translateX(-50%); padding: 4px 8px; border-radius: 6px; background: oklch(0.24 0.01 260); color: oklch(0.98 0 0); font-size: 12px; line-height: 16px; white-space: nowrap; opacity: 0; pointer-events: none; transition: opacity .1s; z-index: 5; }
  .pl-chart .d:hover .tip { opacity: 1; }
  #view-pipeline { min-width: 0; max-width: 100%; }
  #view-pipeline > * { min-width: 0; max-width: 100%; }
  /* 悬停提示框挂在最右侧柱子上时会伸出页面，虽然透明也会把页面撑宽 */
  .pl-panel > .pl-chart, .pl-panel { overflow: hidden; }
  table.pl-table { width: 100%; border-collapse: collapse; }
  table.pl-table th { text-align: left; font-size: 12px; font-weight: 500; color: var(--muted); padding: 9px 12px; border-bottom: 1px solid var(--border); white-space: nowrap; }
  table.pl-table th:first-child, table.pl-table td:first-child { padding-left: 16px; }
  table.pl-table th:last-child, table.pl-table td:last-child { padding-right: 16px; }
  table.pl-table td { padding: 8px 12px; border-bottom: 1px solid var(--border); font-size: 13px; line-height: 18px; vertical-align: middle; }
  table.pl-table tbody tr:last-child td { border-bottom: 0; }
  table.pl-table tbody tr:hover td { background: var(--surface-hover); }
  table.pl-table .num { text-align: right; font-size: 13px; white-space: nowrap; }
  .nstr { font-family: var(--mono); font-variant-numeric: tabular-nums; }
  .pl-kpi .n .nstr { font-size: inherit; }
  .pl-add { color: oklch(0.52 0.15 150); }
  .pl-del { color: oklch(0.56 0.19 25); }
  .pl-two { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 12px; margin-top: 12px; }
  .pl-two .pl-panel { margin-top: 0; min-width: 0; }
  .pl-two .pl-panel:first-child { overflow-x: auto; }
  table.pl-table tr.is-hit td { background: var(--surface-selected); }
  table.pl-table .id { font-family: var(--mono); font-weight: 600; color: var(--fg); }
  table.pl-table .muted { color: var(--muted); }
  table.pl-table .warn { color: var(--warning-ink); font-weight: 600; }
  .pl-tag { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 999px; background: var(--surface-hover); color: var(--muted); font-size: 12px; line-height: 18px; white-space: nowrap; }
  .pl-tag.agent { background: var(--surface-hover); color: var(--muted); }
  .pl-tag.none { background: transparent; border: 1px dashed var(--border); }
  .pl-av { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 5px; font-size: 12px; font-weight: 600; background: var(--surface-hover); color: var(--muted); flex: none; }
  .pl-av.p { border-radius: 50%; }
  .pl-who { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
  .pl-block { font-size: 12px; line-height: 16px; color: var(--muted); }
  .pl-block::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--warning-ink); margin-right: 5px; vertical-align: 1px; }
  .pl-empty { padding: 28px 16px; text-align: center; font-size: 13px; color: var(--muted); }
  .pl-foot { margin-top: 12px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .pl-foot b { font-weight: 500; color: var(--fg); }
  .pl-demo-note { color: var(--warning-ink); }
  #view-pipeline[data-narrow="true"] .pl-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  #view-pipeline[data-narrow="true"] .pl-kpi:nth-child(4)::before { display: none; }
  #view-pipeline[data-narrow="true"] .pl-kpi:nth-child(n+4) { border-top: 1px solid var(--border); }
  #view-pipeline[data-narrow="true"] .pl-two { grid-template-columns: 1fr; }
  /* 合入用时的散点图 */

  .pl-hero { margin-top: 12px; }
  .pl-hero > h3 { margin: 0 0 2px; font-size: 13px; line-height: 18px; font-weight: 600; color: var(--fg); }
  .pl-hero > .cap { margin: 0 0 4px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .pl-scatter-wrap { padding: 0; overflow: hidden; }
  .pl-scatter { display: block; max-width: 100%; height: 190px; font-family: var(--font, inherit); }
  .pl-scatter .pl-grid { stroke: var(--border); stroke-width: 1; }
  .pl-scatter .pl-grid.thr { stroke: var(--warning-ink); stroke-dasharray: 3 3; }
  .pl-scatter .pl-ax { font-size: 12px; fill: var(--muted); font-variant-numeric: tabular-nums; }
  .pl-dot { cursor: pointer; outline: none; }
  .pl-dot circle { fill: oklch(0.50 0.14 255); stroke: var(--surface); stroke-width: 1.5; transition: r .12s ease-out, fill .12s ease-out, stroke .12s ease-out; }
  .pl-dot:not(.agent) circle { fill: var(--surface); stroke: oklch(0.50 0.14 255); }
  .pl-dot.slow circle { fill: var(--warning-ink); stroke: var(--surface); }
  .pl-dot.slow:not(.agent) circle { fill: var(--surface); stroke: var(--warning-ink); }
  .pl-dot:hover circle, .pl-dot:focus-visible circle, .pl-dot.is-hit circle { r: 8; stroke: var(--fg); stroke-width: 2; }
  .pl-dot.is-hit circle { r: 9; }
  .pl-scatter-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 6px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .pl-scatter-legend .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 5px; vertical-align: -1px; background: oklch(0.50 0.14 255); }
  .pl-scatter-legend .dot.slow { background: var(--warning-ink); }
  .pl-scatter-legend .dot.human { background: var(--surface); box-shadow: inset 0 0 0 1.5px oklch(0.50 0.14 255); }
  .pl-scatter-tip { margin-left: auto; }

  /* 同步状态：呼吸的点、倒计时线、点一下刷新 */
  .pl-sync { margin-left: auto; display: inline-flex; align-items: center; gap: 8px; height: 26px; padding: 0 10px 0 9px; border-radius: 13px; font-size: 12px; line-height: 18px; color: var(--muted); transition: background-color .12s ease-out; }
  .pl-sync:hover { background: var(--surface-hover); color: var(--fg); }
  .pl-pulse { position: relative; width: 8px; height: 8px; border-radius: 50%; background: oklch(0.62 0.15 150); flex: none; }
  .pl-pulse::after { content: ""; position: absolute; inset: -4px; border-radius: 50%; border: 1.5px solid oklch(0.62 0.15 150 / .55); animation: pl-breathe 3s ease-in-out infinite; }
  @keyframes pl-breathe { 0%, 100% { transform: scale(.6); opacity: .9; } 60% { transform: scale(1.25); opacity: 0; } }
  .pl-count { display: block; width: 40px; height: 2px; border-radius: 1px; background: var(--border); overflow: hidden; }
  .pl-count i { display: block; height: 100%; width: 0; background: var(--muted); transition: width 1s linear; }
  .pl-sync.is-syncing .pl-pulse { background: var(--brand); animation: pl-blink 1s ease-in-out infinite; }
  .pl-sync.is-syncing .pl-pulse::after, .pl-sync.is-syncing .pl-count { visibility: hidden; }
  @keyframes pl-blink { 50% { opacity: .35; } }
  /* 骨架 */
  .sk { position: relative; overflow: hidden; border-radius: 6px; background: var(--surface-hover); margin-top: 8px; }
  .sk::after { content: ""; position: absolute; inset: 0; transform: translateX(-100%); background: linear-gradient(90deg, transparent, oklch(1 0 0 / .65), transparent); animation: pl-sheen 1.4s ease-in-out infinite; }
  @keyframes pl-sheen { to { transform: translateX(100%); } }
  .sk.w40 { width: 40%; height: 18px; } .sk.w60 { width: 60%; height: 16px; } .sk.w20 { width: 20%; height: 20px; } .sk.h28 { width: 30%; height: 30px; }
  /* 有变化的数字：翻到新值并短暂亮一下 */
  .pl-kpi .n { transition: background-color .6s ease-out; border-radius: 4px; }
  .pl-kpi .n.bump { animation: pl-bump .9s ease-out; }
  @keyframes pl-bump { 0% { background: var(--warning-soft); transform: translateY(4px); opacity: .2; } 30% { transform: none; opacity: 1; } 100% { background: transparent; } }
  /* 新合入的提示 */
  .pl-toast { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: 60; padding: 8px 14px; border-radius: 10px; background: oklch(0.24 0.01 260); color: oklch(0.98 0 0); font-size: 13px; line-height: 18px; box-shadow: 0 6px 20px oklch(0 0 0 / .18); animation: pl-in .2s ease-out; pointer-events: none; }
  @keyframes pl-in { from { opacity: 0; transform: translate(-50%, -6px); } }
  /* 新合入的行：快速入场（150 毫秒，符合 motion.md），底色多留一会儿标记「这是新的」 */
  .pl-fresh { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 999px; background: var(--brand-soft); color: var(--brand-ink); font-size: 12px; line-height: 18px; vertical-align: 2px; }
  #view-pipeline tr.pl-enter { animation: pl-row-in .15s ease-out, pl-row-tint 2.5s ease-out; }
  @keyframes pl-row-in { from { opacity: 0; transform: translateY(-4px); } }
  @keyframes pl-row-tint { 0% { background: var(--warning-soft); } 100% { background: transparent; } }
  /* 系统开了「减少动态效果」：呼吸、倒计时、翻动都改成静止，只保留文字 */
  @media (prefers-reduced-motion: reduce) {
    .pl-pulse::after, .pl-sync.is-syncing .pl-pulse, .sk::after, .pl-kpi .n.bump, .pl-toast, #view-pipeline tr.pl-enter { animation: none !important; }
    .pl-count i, .pl-kpi .n { transition: none !important; }
  }
  `;
  const style = document.createElement("style");
  style.id = "pl-style";
  style.textContent = css;
  document.head.appendChild(style);

  // ---------- 工具 ----------
  const days = (iso) => new Date(iso);
  const hoursSince = (iso, now) => Math.max(0, (now - days(iso)) / 36e5);
  const hms = (h) => { let m = Math.round(h * 60); const over = m >= 2880; const d = over ? Math.floor(m / 1440) : 0; m -= d * 1440; const hh = Math.floor(m / 60); m -= hh * 60; return ((d ? `${d} 天 ` : "") + (hh ? `${hh} 小时 ` : "") + (m ? `${m} 分` : "")).trim() || "0 分"; };
  // 时长里的数字用等宽字体，汉字用普通字体。整段都用等宽字体会让汉字和数字之间出现大空隙。
  const hmsNum = (h) => hms(h).replace(/\d+/g, '<span class="nstr">$&</span>');
  const shortDate = (iso) => { const t = days(iso); return `${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
  const AV = { "vertex-agent": "智", "chenwei01": "陈", "liaozijie": "廖" };
  // 头像用中性灰：智能体是方形，人是圆形，和散点图的实心/空心同一个形状语言，不靠颜色区分身份。
  const av = (name) => { const isAgent = D.PEOPLE[name]?.isAgent; const ch = AV[name] || name.slice(0, 1); return `<span class="pl-av${isAgent ? "" : " p"}">${ch}</span>`; };
  const TAG_AGENT = " <span class=\"pl-tag agent\">智能体</span>";
  // 新合入的行在一小时内带一个会老化的标记：刚刚合入 → N 分钟前合入 → 悄悄消失。
  // 文字每分钟真的在变，列表因此有「活」的感觉；它动的是事实，不是装饰。落地后取合并事件的真实时间。
  const FRESH_MS = 60 * 60 * 1000;
  const arrivals = new Map();
  const freshPill = (n) => { const t = arrivals.get(n); if (t == null || Date.now() - t > FRESH_MS) return ""; const m = Math.floor((Date.now() - t) / 60000); return ` <span class="pl-fresh" data-arrived="${t}">${m < 1 ? "刚刚合入" : `${m} 分钟前合入`}</span>`; };
  const who = (name, withTag) => `<span class="pl-who">${av(name)}${name}${withTag ? TAG_AGENT : ""}</span>`;
  const PR_URL = (n) => `http://115.120.248.11:3300/${D.PIPELINE_REPO.owner}/${D.PIPELINE_REPO.name}/pulls/${n}`;

  // ---------- 时间范围 ----------
  // 近 7 天、近 30 天是按天算的；按迭代用迭代的起止（依赖 VERT-33046，这里是示意）。
  const RANGES = { "7d": { label: "近 7 天", days: 7 }, "30d": { label: "近 30 天", days: 30 }, sprint: { label: "按迭代", sprint: true } };
  let range = "30d";
  // 时间窗口按「自然日」算，而不是从此刻往回数 168 小时。
  // 往回数 168 小时会把两天前的合入漏在窗口外（例如 12-09 上午看「近 7 天」，12-02 上午的合入就算不进去）。
  const now = () => new Date("2026-12-09T10:30:00+08:00"); // 原型固定的「现在」，和示例数据对齐
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const windowOf = (r) => {
    const R = RANGES[r], end = now();
    if (R.sprint) return { start: new Date(`${D.SPRINT.start}T00:00:00+08:00`), end: new Date(`${D.SPRINT.end}T23:59:59+08:00`), label: `${D.SPRINT.name}`, partial: end < new Date(`${D.SPRINT.end}T23:59:59+08:00`) };
    // 含今天在内往前数 N 个自然日：今天和之前 N-1 天
    const start = startOfDay(end); start.setDate(start.getDate() - (R.days - 1));
    return { start, end, label: R.label, partial: false };
  };

  // ---------- 各块 ----------
  const inWindow = (iso, w) => { const t = days(iso); return t >= w.start && t <= w.end; };

  // 平均合入用时的参照：和上一个同样长度的周期比，快了还是慢了。没有上一周期的数据时只写「从创建到合入」。
  const waitRef = (avg) => {
    const prev = D.PREV_AVG_WAIT[range];
    if (!avg || prev == null) return "从创建到合入";
    const diff = Math.abs(prev - avg);
    return `从创建到合入 · 比上一周期${prev > avg ? "快" : prev < avg ? "慢" : "持平"}${prev === avg ? "" : ` ${hms(diff)}`}`;
  };

  const kpis = (w) => {
    const merged = D.MERGED.filter((m) => inWindow(m.mergedAt, w));
    const commits = D.DAILY.filter(([d]) => inWindow(`2026-${d}T12:00:00+08:00`, w)).reduce((s, [, c]) => s + c, 0);
    const avgWait = merged.length ? merged.reduce((s, m) => s + m.waitHours, 0) / merged.length : 0;
    const longestOpen = D.OPEN.length ? Math.max(...D.OPEN.map((o) => hoursSince(o.createdAt, w.end))) : 0;
    const unlinked = merged.filter((m) => !m.task).length;
    return [
      { lab: "提交", n: commits, sub: "聚合仓默认分支", ic: "i-branch" },
      { lab: "合入", n: merged.length, sub: `其中 ${merged.filter((m) => m.byAgent).length} 次由智能体发起`, ic: "i-git-pull" },
      { lab: "平均合入用时", n: hmsNum(avgWait), sub: waitRef(avgWait), ic: "i-clock" },
      { lab: "未合入", n: D.OPEN.length, sub: D.OPEN.length ? `最久已等 ${hmsNum(longestOpen)}` : "没有等待中的", ic: "i-hand", warn: D.OPEN.length > 0 },
      { lab: "未关联任务", n: unlinked, sub: unlinked ? "标题里没有任务编号" : "全部已关联", ic: "i-unlink", warn: unlinked > 0 },
    ];
  };

  const chart = (w) => {
    const rows = D.DAILY.filter(([d]) => inWindow(`2026-${d}T12:00:00+08:00`, w));
    const step = rows.length > 16 ? 5 : 1; // 30 天时每 5 天标一个日期，免得挤
    const max = Math.max(1, ...rows.map(([, c]) => c));
    // 一根柱子是一天的全部提交（绿），其中由合入产生的那部分叠在下面（蓝）。合入是提交的一部分，不是相加关系。
    const bars = rows.map(([d, c, m], i) => {
      const total = c, h = total ? Math.max(3, (total / max) * 112) : 0;
      return `
      <div class="d">
        <div class="tip">${d}：提交 ${c}，其中合入 ${m}</div>
        <span class="bar ${total ? "" : "empty"}" style="height:${h}px">${m ? `<i class="m" style="height:${Math.min(100, (m / total) * 100)}%"></i>` : ""}</span>
        <span class="x">${i % step === 0 || i === rows.length - 1 ? d : ""}</span>
      </div>`;
    }).join("");
    return `<div class="pl-chart" style="--n:${rows.length}">${bars}</div>`;
  };

  // 合入用时的散点图：横轴是 PR 创建的时间，纵轴是从创建到合入用了多久。一个点是一个 PR。
  // 它回答的是「合入顺不顺」：点越靠上，等得越久；超过 3 天的点用警示色。纵轴用对数刻度，
  // 因为 23 分钟和 6 天差了三个数量级，线性刻度会把短的全压在底线上。
  const SLOW_HOURS = 72;
  const scatter = (w) => {
    const rows = D.MERGED.filter((m) => inWindow(m.mergedAt, w)).sort((a, b) => days(a.createdAt) - days(b.createdAt));
    if (!rows.length) return `<div class="pl-empty">这段时间没有合入</div>`;
    // 画布宽度用容器的实际宽度，不用固定值再拉伸。拉伸（preserveAspectRatio="none"）会把文字和圆点一起拉扁，
    // 屏幕越宽拉得越扁。窗口大小变化时整个看板重画，见下面对 resize 的监听。
    const host = $("#view-pipeline .pl-scatter-host");
    const W = Math.max(320, Math.round(host ? host.clientWidth : 720)), H = 190, L = 44, R = 16, T = 14, B = 28; // 画布和四边留白
    const x0 = w.start.getTime(), x1 = w.end.getTime();
    const X = (t) => L + ((t - x0) / (x1 - x0)) * (W - L - R);
    // 纵轴：12 分钟到 10 天，对数刻度，上限固定。不跟着最大的点走——否则 3 天以上的点会被压在顶部一小条里，
    // 分不出谁等了 3 天、谁等了 6 天，而它们正是这张图要突出的。
    const lo = 0.2, hi = 240;
    const Y = (h) => T + (1 - (Math.log(Math.max(lo, Math.min(hi, h))) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (H - T - B);
    const ticks = [1, 6, 24, 72, 168];
    const tickLabel = (h) => (h < 24 ? `${h} 小时` : h === 72 ? "3 天" : h === 168 ? "7 天" : "1 天");
    // 横轴只标有限的几个日期：30 天时每 7 天一个，7 天时每天一个，否则标签会叠在一起。
    const dayTicks = (() => { const span = Math.round((x1 - x0) / 864e5); const step = span > 12 ? 7 : span > 3 ? 2 : 1; const out = []; for (const t = new Date(x0); t.getTime() <= x1; t.setDate(t.getDate() + step)) out.push(new Date(t)); return out; })();
    // 同一天里创建时间相近的几个 PR 会在横轴上叠在一起。按创建时间排序后，把时间相近的点在横向上错开一点。
    const spaced = rows.map((m, i) => { const t = days(m.createdAt).getTime(); let dx = 0; if (i > 0 && t - days(rows[i - 1].createdAt).getTime() < 36e5) dx = 9; return { m, t, dx }; });
    const pts = spaced.map(({ m, t, dx }) => {
      const slow = m.waitHours > SLOW_HOURS;
      return `<g class="pl-dot${slow ? " slow" : ""}${m.byAgent ? " agent" : ""}" data-pr="${m.number}" tabindex="0" role="button" aria-label="#${m.number} ${m.title}，合入用时 ${hms(m.waitHours)}">
        <title>#${m.number} ${m.title}\n合入用时 ${hms(m.waitHours)}${m.task ? `\n任务 ${m.task}` : "\n未关联任务"}</title>
        <circle cx="${(X(t) + dx).toFixed(1)}" cy="${Y(m.waitHours).toFixed(1)}" r="5" />
      </g>`;
    }).join("");
    const grid = ticks.map((h) => `<line x1="${L}" x2="${W - R}" y1="${Y(h).toFixed(1)}" y2="${Y(h).toFixed(1)}" class="pl-grid${h === SLOW_HOURS ? " thr" : ""}" /><text x="${L - 8}" y="${(Y(h) + 4).toFixed(1)}" class="pl-ax" text-anchor="end">${tickLabel(h)}</text>`).join("");
    const xax = dayTicks.map((d) => `<text x="${X(d.getTime()).toFixed(1)}" y="${H - 8}" class="pl-ax" text-anchor="${d.getTime() === x0 ? "start" : "middle"}">${shortDate(d)}</text>`).join("");
    const slowN = rows.filter((m) => m.waitHours > SLOW_HOURS).length;
    return `<div class="pl-scatter-wrap">
      <svg class="pl-scatter" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-label="合入用时，每个点是一个合并请求">${grid}${xax}${pts}</svg>
      <div class="pl-scatter-legend"><span><i class="dot"></i>智能体发起</span><span><i class="dot human"></i>人发起</span><span><i class="dot slow"></i>超过 3 天（${slowN} 个）</span><span class="pl-scatter-tip">点一个点，清单里对应的那一行会高亮</span></div>
    </div>`;
  };

  // 改动行数的写法：+新增 −删除，新增用绿、删除用红。千位加逗号。只在清单的每一行显示，不汇总、不排名。
  const fmtN = (n) => n.toLocaleString("en-US");
  const lines = (m) => `<span class="pl-add">+${fmtN(m.add)}</span> <span class="pl-del">−${fmtN(m.del)}</span>`;

  const mergedTable = (w) => {
    const rows = D.MERGED.filter((m) => inWindow(m.mergedAt, w)).sort((a, b) => days(b.mergedAt) - days(a.mergedAt));
    if (!rows.length) return `<div class="pl-empty">这段时间没有合入</div>`;
    return `<table class="pl-table">
      <thead><tr><th>合并请求</th><th>发起人</th><th class="num">改动</th><th class="num">合入用时</th><th>任务</th><th class="num">合入时间</th></tr></thead>
      <tbody>${rows.map((m) => `
        <tr data-pr="${m.number}">
          <td><span class="id">#${m.number}</span>${freshPill(m.number)} <span class="tt" tabindex="0" data-tt="${m.title}" style="display:inline-block;max-width:300px;vertical-align:bottom">${m.title}</span></td>
          <td>${who(m.author, m.byAgent)}</td>
          <td class="num">${lines(m)}</td>
          <td class="num ${m.waitHours > 72 ? "warn" : ""}">${hmsNum(m.waitHours)}</td>
          <td>${m.task ? `<span class="id">${m.task}</span>` : '<span class="pl-tag none" title="标题、正文、分支名里都没有 Multica 的任务编号，关联不到任务">未关联</span>'}</td>
          <td class="num muted">${shortDate(m.mergedAt)} <span class="nstr">${String(days(m.mergedAt).getHours()).padStart(2, "0")}:${String(days(m.mergedAt).getMinutes()).padStart(2, "0")}</span></td>
        </tr>`).join("")}
      </tbody></table>`;
  };

  // 贡献表从两处算出来：提交数来自每日数据里按作者的拆分，合入数来自合并请求列表。切换时间范围时跟着变。
  const contributors = (w) => {
    const commits = {};
    for (const [d, , , by] of D.DAILY) if (inWindow(`2026-${d}T12:00:00+08:00`, w)) for (const [a, n] of Object.entries(by)) commits[a] = (commits[a] || 0) + n;
    const merges = {};
    for (const m of D.MERGED) if (inWindow(m.mergedAt, w)) merges[m.author] = (merges[m.author] || 0) + 1;
    const authors = [...new Set([...Object.keys(commits), ...Object.keys(merges), ...Object.keys(D.PEOPLE)])];
    const rows = authors.map((a) => ({ author: a, commits: commits[a] || 0, merges: merges[a] || 0, ...(D.PEOPLE[a] || { label: "", isAgent: false }) })).filter((r) => r.commits || r.merges).sort((a, b) => b.commits - a.commits || b.merges - a.merges);
    const total = rows.reduce((s, r) => s + r.commits, 0);
    const agents = rows.filter((r) => r.isAgent).reduce((s, r) => s + r.commits, 0);
    return `<table class="pl-table">
      <thead><tr><th>作者</th><th class="num">提交</th><th class="num">合入</th></tr></thead>
      <tbody>${rows.map((r) => `
        <tr>
          <td>${who(r.author)} <span class="muted" style="font-size:12px">${r.label}</span></td>
          <td class="num"><span class="nstr">${r.commits}</span></td>
          <td class="num"><span class="nstr">${r.merges}</span></td>
        </tr>`).join("")}
      </tbody></table>
      <p class="cap" style="padding:8px 16px 12px;border-top:1px solid var(--border)">提交里智能体发起 <span class="nstr">${agents}</span> 次，占 <span class="nstr">${total ? Math.round((agents / total) * 100) : 0}%</span></p>`;
  };

  const openTable = () => {
    if (!D.OPEN.length) return `<div class="pl-empty">没有等待中的合并请求</div>`;
    const rows = D.OPEN.slice().sort((a, b) => hoursSince(b.createdAt, now()) - hoursSince(a.createdAt, now()));
    return `<table class="pl-table">
      <thead><tr><th>合并请求</th><th>发起人</th><th class="num">已等待</th><th>卡在</th><th>任务</th></tr></thead>
      <tbody>${rows.map((o) => `
        <tr>
          <td><span class="id">#${o.number}</span> <span class="tt" tabindex="0" data-tt="${o.title}" style="display:inline-block;max-width:380px;vertical-align:bottom">${o.title}</span></td>
          <td>${who(o.author, o.byAgent)}</td>
          <td class="num ${hoursSince(o.createdAt, now()) > 48 ? "warn" : ""}">${hmsNum(hoursSince(o.createdAt, now()))}</td>
          <td>${o.blocked ? `<span class="pl-block">${o.blocked}</span>` : '<span class="muted" style="font-size:12px">等评审</span>'}</td>
          <td>${o.task ? `<span class="id">${o.task}</span>` : '<span class="pl-tag none">未关联</span>'}</td>
        </tr>`).join("")}
      </tbody></table>`;
  };

  // ---------- 渲染 ----------
  // 页面最后一行的说明：这是什么数据、什么时候的、哪些是真的、完整的在哪看。
  const footNote = (w) => {
    const realN = D.MERGED.filter((m) => m.real && inWindow(m.mergedAt, w)).length;
    return `示例数据，数据截至 2026-12-09 10:30。其中 ${realN ? `<b>${realN}</b> 个合并请求（#1、#2、#3）、它们的行数和作者账号是当天从线上读到的真实值` : "当前时间段内没有来自线上的真实记录"}，其余按同样的形态补足。落地后这一行改为显示数据的最后同步时间，并给出跳转到代码托管平台的链接。<b>行数只在清单里逐行显示，不汇总、不排名</b>：近 7 天有一个仓库增加了一千多万行，是归档，不是产出。<br><span class="pl-demo-note">演示：页头右上角的同步状态每分钟刷新一次；为了演示数字变化时的效果，每隔两次刷新会让一条未合入的合并请求被合入。这不是真实数据。</span>`;
  };


  // ---------- 同步状态 ----------
  // 页头右侧的一小块，回答三个问题：这个页面是活的吗（呼吸的点）、上次是什么时候更新的、下一次等多久（倒计时线）。
  // 点它可以立刻刷新。这些动的只是状态指示器本身；数据没变时，汇总条的数字、图、清单都不动，
  // 这样用户不会误以为有新合入，同时知道页面在工作。
  const REFRESH_MS = 60000;
  const sync = { last: Date.now(), syncing: false, timer: null, next: null };
  const agoText = () => { const m = Math.floor((Date.now() - sync.last) / 60000); return m < 1 ? "刚刚更新" : `${m} 分钟前更新`; };
  const syncStatus = () => `<button class="pl-sync" id="plSync" type="button" title="点一下立刻刷新。平时每分钟自动刷新一次。" aria-live="polite">
      <i class="pl-pulse" aria-hidden="true"></i><span id="plSyncText">${agoText()}</span><span class="pl-count" id="plSyncBar" aria-hidden="true"><i></i></span>
    </button>`;
  // 把上次更新到现在的时间、到下一次刷新的进度写进状态里。每秒一次，不触发任何重画。
  const tickSync = () => {
    const text = $("#plSyncText"), bar = $("#plSyncBar i");
    if (text && bar) {
      if (!sync.syncing) text.textContent = agoText();
      bar.style.width = `${Math.min(100, ((Date.now() - sync.last) / REFRESH_MS) * 100)}%`;
    }
    document.querySelectorAll("#view-pipeline .pl-fresh").forEach((el) => {
      const age = Date.now() - Number(el.dataset.arrived);
      if (age > FRESH_MS) { el.remove(); return; }
      const m = Math.floor(age / 60000);
      el.textContent = m < 1 ? "刚刚合入" : `${m} 分钟前合入`;
    });
  };
  const refresh = async () => {
    if (sync.syncing) return; // 上一次还没结束，这一次不重复发起
    clearTimeout(sync.next);
    sync.syncing = true;
    const el = $("#plSync"); if (el) { el.classList.add("is-syncing"); el.setAttribute("aria-busy", "true"); const t = $("#plSyncText"); if (t) t.textContent = "正在同步…"; }
    await new Promise((r) => setTimeout(r, 500 + Math.random() * 500)); // 落地后这里是真正的请求
    const changed = simulateIncoming();
    sync.syncing = false; sync.last = Date.now();
    // 不整页重画，所以要把「正在同步…」的状态自己清掉，否则按钮会一直显示在同步。
    const el2 = $("#plSync"); if (el2) { el2.classList.remove("is-syncing"); el2.removeAttribute("aria-busy"); }
    tickSync();
    // 手动刷新和自动刷新走同一条路：只更新变了的内容，变了数字才动。整页重画只在切换时间范围、窗口变化时发生。
    updateKpis(changed);
    schedule();
  };
  const schedule = () => { clearTimeout(sync.next); sync.next = setTimeout(() => refresh(), REFRESH_MS); };

  // ---------- 骨架 ----------
  // 第一次打开时数字不应该一下子跳出来。先显示灰色的占位块，数据到了再填进去。
  const skeleton = () => `<header class="pl-head"><span class="pl-title">流水线看板</span></header>
    <section class="pl-kpis" aria-label="正在加载">${Array.from({ length: 5 }, () => `<div class="pl-kpi"><div class="sk w40"></div><div class="sk h28"></div><div class="sk w60"></div></div>`).join("")}</section>
    <section class="pl-panel"><div class="sk w20" style="margin:12px 16px 4px"></div><div class="sk" style="height:220px;margin:0 16px 16px"></div></section>`;

  // ---------- 演示用：模拟新数据到达 ----------
  // 原型里的数据是写死的。为了演示「有变化的数字才动」，每次刷新隔几次就让一条未合入的合并请求被合入。
  // 这是演示，不是真实数据；页尾的说明里写明了。
  let refreshCount = 0;
  const simulateIncoming = () => {
    refreshCount++;
    if (refreshCount % 3 !== 0 || !D.OPEN.length) return null;
    // 用页面固定的「现在」（见上面 now），不用浏览器的真实时间：示例数据都是相对那个时间写的，
    // 用真实时间会让新合入的这条落在统计窗口之外。
    const at = now().getTime();
    const m = D.OPEN.shift(); m.mergedAt = new Date(at).toISOString(); m.waitHours = (at - days(m.createdAt).getTime()) / 36e5; D.MERGED.unshift(m);
    arrivals.set(m.number, Date.now()); // 原型的「现在」是固定的，标记按真实时间老化，和右上角的同步状态一致
    return m.number;
  };

  // 自动刷新只更新汇总条里的数字和「未合入」那一块，不重画整页，避免闪烁。
  // 只有值变了的数字才动：翻到新值，并短暂地亮一下底色。
  const updateKpis = (incoming) => {
    const w = windowOf(range), k = kpis(w);
    const plain = (s) => String(s).replace(/<[^>]+>/g, "");
    document.querySelectorAll("#view-pipeline .pl-kpi").forEach((el, i) => {
      const nEl = el.querySelector(".n"), sEl = el.querySelector(".sub");
      const next = k[i];
      if (plain(nEl.innerHTML) !== plain(next.n)) { nEl.innerHTML = next.n; nEl.classList.remove("bump"); void nEl.offsetWidth; nEl.classList.add("bump"); }
      if (plain(sEl.innerHTML) !== plain(next.sub)) sEl.innerHTML = next.sub;
      el.classList.toggle("warn", !!next.warn); el.classList.toggle("bad", !!next.bad);
    });
    if (incoming) {
      const host = $(".pl-scatter-host"); if (host) host.innerHTML = scatter(w);
      const mergedPanel = [...document.querySelectorAll("#view-pipeline .pl-panel")].find((p) => p.querySelector("h3")?.textContent.trim() === "合入清单");
      if (mergedPanel) {
        const cap = mergedPanel.querySelector(".cap");
        mergedPanel.innerHTML = ""; mergedPanel.appendChild(cap); mergedPanel.insertAdjacentHTML("beforeend", mergedTable(w));
        mergedPanel.querySelector(`tr[data-pr="${incoming}"]`)?.classList.add("pl-enter");
      }
      const openPanel = [...document.querySelectorAll("#view-pipeline .pl-panel")].find((p) => p.querySelector("h3")?.textContent.trim() === "未合入");
      if (openPanel) { const cap = openPanel.querySelector(".cap"); openPanel.innerHTML = ""; openPanel.appendChild(cap); openPanel.insertAdjacentHTML("beforeend", openTable()); }
      const note = document.createElement("div"); note.className = "pl-toast"; note.textContent = `合并请求 #${incoming} 已合入`; $("#view-pipeline").prepend(note); setTimeout(() => note.remove(), 4000);
    }
  };

  const render = () => {
    const w = windowOf(range);
    const k = kpis(w);
    $("#view-pipeline").innerHTML = `
      <header class="pl-head">
        <span class="pl-title">流水线看板</span>
        <span class="pl-scope">统计范围：<b>${D.PIPELINE_REPO.label}</b>${D.TOOL_REPOS.map((t) => `　·　${t.label} <b>${D.TOOL_COMMITS_30D}</b> 次提交，不计入产出`).join("")}</span>
        <div class="pl-ranges" role="group" aria-label="时间范围">${Object.entries(RANGES).map(([id, r]) => `<button class="pl-range ${id === range ? "on" : ""}" data-range="${id}" aria-pressed="${id === range}">${r.label}</button>`).join("")}</div>
        ${syncStatus()}
      </header>
      <section class="pl-kpis" aria-label="汇总">
        ${k.map((x) => `<div class="pl-kpi ${x.warn ? "warn" : ""}"><div class="lab">${I(x.ic)}${x.lab}</div><div class="n">${x.n}</div><div class="sub">${x.sub}</div></div>`).join("")}
      </section>

      <section class="pl-hero">
        <h3>合入用时</h3>
        <p class="cap">${w.label}${w.partial ? "（进行中）" : ""}　从创建到合入，每个点是一个合并请求。点越靠上，等得越久。</p>
        <div class="pl-scatter-host"></div>
      </section>

      <section class="pl-panel">
        <h3>合入清单</h3>
        <p class="cap">按合入时间倒序。合入用时超过 3 天的标黄。</p>
        ${mergedTable(w)}
      </section>

      <div class="pl-two">
        <section class="pl-panel">
          <h3>每日提交与合入</h3>
          <p class="cap">提交 ${k[0].n}，合入 ${k[1].n}</p>
          ${chart(w)}
          <div class="legend" style="padding: 0 0 12px"><span><i style="background:oklch(0.70 0.11 255)"></i>提交</span><span><i style="background:oklch(0.50 0.14 255)"></i>合入</span></div>
        </section>
        <section class="pl-panel">
          <h3>贡献</h3>
          <p class="cap">按提交数排序。智能体和人分开标注。</p>
          ${contributors(w)}
        </section>
      </div>

      <section class="pl-panel">
        <h3>未合入</h3>
        <p class="cap">按已等待时长倒序。这一块需要有人处理。</p>
        ${openTable()}
      </section>

      <p class="pl-foot">${footNote(w)}</p>`;
    $("#view-pipeline .pl-scatter-host").innerHTML = scatter(w);
    window.syncTooltips?.();
  };

  $("#view-pipeline").addEventListener("click", (e) => {
    const b = e.target.closest("[data-range]");
    if (!b || b.dataset.range === range) return;
    range = b.dataset.range; render();
  });

  // 散点图和合入清单联动：点图上的一个点，清单里对应的那一行高亮并滚到可见；点清单的一行，图上对应的点放大。
  // 键盘也能操作：散点上的点可以聚焦，按回车等同于点击。
  const highlightPr = (num, from) => {
    const root = $("#view-pipeline");
    root.querySelectorAll(".is-hit").forEach((el) => el.classList.remove("is-hit"));
    if (num == null) return;
    const dot = root.querySelector(`.pl-dot[data-pr="${num}"]`), row = root.querySelector(`tr[data-pr="${num}"]`);
    if (dot) dot.classList.add("is-hit");
    if (row) {
      row.classList.add("is-hit");
      if (from === "chart") row.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  };
  $("#view-pipeline").addEventListener("click", (e) => {
    const dot = e.target.closest(".pl-dot");
    if (dot) { highlightPr(dot.dataset.pr, "chart"); return; }
    const row = e.target.closest("tr[data-pr]");
    if (row) highlightPr(row.dataset.pr, "table");
  });
  $("#view-pipeline").addEventListener("keydown", (e) => {
    const dot = e.target.closest(".pl-dot");
    if (dot && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); highlightPr(dot.dataset.pr, "chart"); }
  });

  const applyNarrow = () => { $("#view-pipeline").dataset.narrow = String(window.innerWidth < 1440); };
  // 窗口大小变化：跨窄屏档位时重排；散点图按实际宽度画，所以宽度一变就要重画。只在流水线看板显示时做。
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    applyNarrow();
    if ($("#view-pipeline").hidden) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(render, 120);
  });
  applyNarrow();

  // 进入流水线看板：先显示骨架，数据到了再填进去，然后启动每分钟的自动刷新。离开时停掉，不在后台空转。
  let first = true;
  const enter = () => {
    if (first) { $("#view-pipeline").innerHTML = skeleton(); setTimeout(() => { first = false; render(); schedule(); }, 650); }
    else { render(); schedule(); }
  };
  const leave = () => { clearTimeout(sync.next); sync.next = null; };
  // 侧栏的入口切换视图。任何带 data-view 的视图都能注册进来：registry[v] = { el, enter, leave }。
  // 切换时隐藏所有已注册的视图容器，再进入目标视图；离开的视图收到 leave()，用来停掉自己的定时器。
  // 任务看板没有注册项：它的页头、汇总条、页签都在 #view-task 里，直接显示这个容器。
  const views = {};
  views.pipeline = { el: "#view-pipeline", enter, leave };
  const setView = (v) => {
    const target = views[v];
    const task = !target;
    for (const [name, view] of Object.entries(views)) {
      const el = $(view.el); if (!el) continue;
      const show = name === v;
      if (el.hidden === show) { if (!show) view.leave?.(); }
      el.hidden = !show;
    }
    $("#view-task").hidden = !task;
    document.querySelectorAll('.pitem[data-view]').forEach((b) => { const on = b.dataset.view === v; b.classList.toggle("on", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    if (target) target.enter?.(); else for (const view of Object.values(views)) view.leave?.();
    // 详情抽屉、汇总条筛选属于任务看板，切走时收起。
    if (!task) document.body.classList.remove("open");
  };
  window.boardViews = views;
  document.querySelector(".side").addEventListener("click", (e) => {
    const b = e.target.closest("[data-view]");
    if (b) setView(b.dataset.view);
  });
  // 状态提示可以点：立刻刷新。整页重画会重建这个按钮，所以监听挂在容器上。
  $("#view-pipeline").addEventListener("click", (e) => { if (e.target.closest("#plSync")) refresh(); });
  // 每秒更新一次「几分钟前」和倒计时线。系统开了「减少动态效果」时，呼吸和倒计时由样式改成静止，文字照常更新。
  setInterval(tickSync, 1000);
  window.setView = setView;

  // 直达：#pipeline
  if (location.hash === "#pipeline") setView("pipeline");
})();
