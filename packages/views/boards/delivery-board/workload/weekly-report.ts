import type { WorkloadDetails, CostRow } from "./workload-details";
import { formatTokenCount } from "../../../common/format-token-count";
import type { WorkloadRow, WorkloadSummary } from "./workload-model";

/**
 * Builds the weekly report as one self-contained HTML document.
 *
 * The report is a deliverable that leaves the app — downloaded, forwarded,
 * printed — so it carries its own CSS, its own charts and no external
 * references: no CDN fonts, no remote images, no scripts. Everything is drawn
 * from the roster passed in; the only text it adds is the labels, so the same
 * builder serves every locale.
 *
 * Escaping is load-bearing. Member names are user-controlled and this document
 * is opened in a browser: every interpolated string goes through `escapeHtml`,
 * and the embedded JSON is not used at all (charts are rendered here as SVG),
 * so a name containing markup cannot break out.
 */

export interface WeeklyReportLabels {
  title: string;
  subtitle: string;
  generated: string;
  range: string;
  /** Table and chart headings. */
  outputByPerson: string;
  tokenShare: string;
  detail: string;
  highlights: string;
  noActivity: string;
  footer: string;
  member: string;
  created: string;
  done: string;
  completion: string;
  comments: string;
  runs: string;
  successRate: string;
  noResult: string;
  tokens: string;
  code: string;
  cost: string;
  // KPI tiles.
  kpiMembers: string;
  kpiCreated: string;
  kpiDone: string;
  kpiRuns: string;
  kpiTokens: string;
  kpiLines: string;
  // Status mix legend.
  statusDone: string;
  statusActive: string;
  statusClosed: string;
  other: string;
  statusTitle: string;
  // Delivery board and trend analysis sections.
  deliveryTitle: string;
  riskTitle: string;
  trendTitle: string;
  noProjects: string;
  noRisks: string;
  noChanges: string;
  project: string;
  owner: string;
  dueDate: string;
  progress: string;
  risk: string;
  blocked: string;
  overdue: string;
  dueSoon: string;
  failed: string;
  unplanned: string;
  finished: string;
  task: string;
  kind: string;
  priority: string;
  priorityScore: string;
  trendCreated: string;
  trendCompleted: string;
  trendReopened: string;
  trendBlocked: string;
  trendRemaining: string;
}

export interface WeeklyReportProjectRow {
  title: string;
  owner: string;
  dueDate: string;
  progress: string;
  risk: string;
}

export interface WeeklyReportRiskRow {
  identifier: string;
  title: string;
  project: string;
  owner: string;
  dueDate: string;
  kind: string;
  priority: string;
}

export interface WeeklyReportDelivery {
  projects: WeeklyReportProjectRow[];
  risks: WeeklyReportRiskRow[];
  blocked: number;
  overdue: number;
  dueSoon: number;
}

export interface WeeklyReportTrend {
  rows: Array<{
    label: string;
    created: number;
    completed: number;
    reopened: number;
    blocked: number;
    remaining: number;
    scoreCompleted: number;
  }>;
  changePoints: string[];
}

export interface WeeklyReportInput {
  workspaceName: string;
  rangeLabel: string;
  generatedAt: Date;
  cutoff: string;
  timeZone: string;
  details: WorkloadDetails;
  /** BCP-47 tag for the document; a report is forwarded out of the app, so it
   * declares the language it was written in. */
  lang?: string;
  rows: readonly WorkloadRow[];
  summary: WorkloadSummary;
  labels: WeeklyReportLabels;
  /** Delivery board data: projects, risks and their counts. */
  delivery?: WeeklyReportDelivery;
  /** Trend analysis buckets (weekly) and their change points. */
  trend?: WeeklyReportTrend;
}

const CHART_COLORS = ["#3b6fd8", "#1f8a70", "#c4841d", "#7a56b8", "#c45b78", "#5b7f95"];

/** The palette cycles; the fallback keeps the type `string` under noUncheckedIndexedAccess. */
function colorAt(index: number): string {
  return CHART_COLORS[index % CHART_COLORS.length] ?? "#5b7f95";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function percent(value: number | null): string {
  return value === null ? "—" : `${value}%`;
}

function number(value: number): string {
  return value.toLocaleString("en-US");
}

/** A fixed-width horizontal bar: `done` filled, `rest` muted. */
function bar(done: number, rest: number, max: number, color: string): string {
  const width = 220;
  const total = max > 0 ? max : 1;
  const doneWidth = Math.round((done / total) * width);
  const restWidth = Math.round((Math.max(0, rest) / total) * width);
  return `<svg class="bar" viewBox="0 0 ${width} 12" width="${width}" height="12" role="presentation">
    <rect x="0" y="0" width="${Math.max(0, Math.min(width, doneWidth + restWidth))}" height="12" rx="6" fill="#eceef2"/>
    <rect x="0" y="0" width="${Math.max(done > 0 ? 2 : 0, Math.min(width, doneWidth))}" height="12" rx="6" fill="${color}"/>
  </svg>`;
}

function donut(parts: Array<{ value: number; color: string }>, size = 132): string {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  const r = 46;
  const c = 2 * Math.PI * r;
  if (total <= 0) {
    return `<svg viewBox="0 0 120 120" width="${size}" height="${size}" role="presentation">
      <circle cx="60" cy="60" r="${r}" fill="none" stroke="#eceef2" stroke-width="14"/>
    </svg>`;
  }
  let cursor = 0;
  const slices = parts
    .filter((part) => part.value > 0)
    .map((part) => {
      const length = (part.value / total) * c;
      const slice = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${part.color}" stroke-width="14"
        stroke-dasharray="${length} ${c - length}" stroke-dashoffset="${-cursor}" transform="rotate(-90 60 60)"/>`;
      cursor += length;
      return slice;
    })
    .join("");
  return `<svg viewBox="0 0 120 120" width="${size}" height="${size}" role="presentation">
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="#eceef2" stroke-width="14"/>
    ${slices}
  </svg>`;
}

export function buildWeeklyReportHtml(input: WeeklyReportInput): string {
  const { labels, details, summary, rows, workspaceName, rangeLabel, generatedAt } = input;
  const lang = input.lang ?? "zh-CN";
  // The table is the whole roster; a report that silently drops the quiet rows
  // hides the fact that half the team drove nothing.
  const ranked = [...rows].sort((a, b) => b.issues_created - a.issues_created || b.tokens - a.tokens);
  const peakCreated = Math.max(1, ...ranked.map((row) => row.issues_created));
  const topTokens = rows.filter((row) => row.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  const tokenTotal = topTokens.reduce((sum, row) => sum + row.tokens, 0);
  const tokenSlices = topTokens.slice(0, 5).map((row, index) => ({
    value: row.tokens,
    color: colorAt(index),
  }));
  const otherTokens = topTokens.slice(5).reduce((sum, row) => sum + row.tokens, 0);
  if (otherTokens > 0) tokenSlices.push({ value: otherTokens, color: colorAt(5) });
  const closed = Math.max(0, summary.issues_created - summary.issues_done - summary.issues_active);
  const statusParts = [
    { value: summary.issues_done, color: "#1f8a70", label: labels.statusDone },
    { value: summary.issues_active, color: "#3b6fd8", label: labels.statusActive },
    { value: closed, color: "#c3c8d1", label: labels.statusClosed },
  ];
  const codeVisible = rows.some((row) => row.lines > 0);


  const kpis = [
    { label: labels.kpiMembers, value: `${summary.activeMembers} / ${summary.members}`, hint: "" },
    { label: labels.kpiCreated, value: number(summary.issues_created), hint: `${labels.completion} ${percent(summary.completion)}` },
    { label: labels.kpiDone, value: summary.issues_completed === undefined ? "—" : number(summary.issues_completed), hint: "" },
    { label: labels.kpiRuns, value: number(summary.runs), hint: `${labels.successRate} ${summary.success === null ? labels.noResult : percent(summary.success)}` },
    { label: labels.kpiTokens, value: formatTokenCount(summary.tokens), hint: `${labels.cost} ${details.amount}` },
    { label: labels.kpiLines, value: codeVisible ? number(summary.lines) : "—", hint: "" },
  ];

  const kpiHtml = kpis
    .map(
      (kpi) => `<div class="kpi">
        <div class="kpi-label">${escapeHtml(kpi.label)}</div>
        <div class="kpi-value">${escapeHtml(kpi.value)}</div>
        ${kpi.hint ? `<div class="kpi-hint">${escapeHtml(kpi.hint)}</div>` : ""}
      </div>`,
    )
    .join("");

  const barsHtml = ranked
    .filter((row) => row.issues_created > 0)
    .slice(0, 8)
    .map(
      (row) => `<div class="row">
        <div class="row-name" title="${escapeHtml(row.name)}">${escapeHtml(row.name)}</div>
        ${bar(row.issues_done, row.issues_active, peakCreated, "#1f8a70")}
        <div class="row-value">${number(row.issues_created)}</div>
      </div>`,
    )
    .join("");

  const legendHtml = statusParts
    .map(
      (part) => `<li><span class="dot" style="background:${part.color}"></span>
        <span class="legend-label">${escapeHtml(part.label)}</span>
        <span class="legend-value">${number(part.value)}</span></li>`,
    )
    .join("");

  const tokenLegend = [
    ...topTokens.slice(0, 5),
    ...(otherTokens > 0 ? [{ name: labels.other, tokens: otherTokens }] : []),
  ]
    .map(
      (row, index) => `<li><span class="dot" style="background:${colorAt(index)}"></span>
        <span class="legend-label">${escapeHtml(row.name)}</span>
        <span class="legend-value">${formatTokenCount(row.tokens)}</span></li>`,
    )
    .join("");

  const scoreVisible = rows.some((row) => (row.priorityScoreCompleted ?? 0) > 0 || (row.priorityScore ?? 0) > 0);
  const tableHead = [
    labels.member,
    labels.created,
    labels.kpiDone,
    labels.done,
    ...(scoreVisible ? [labels.priorityScore] : []),
    labels.completion,
    labels.comments,
    labels.runs,
    labels.successRate,
    labels.tokens,
    ...(codeVisible ? [labels.code] : []),
  ]
    .map((label) => `<th>${escapeHtml(label)}</th>`)
    .join("");

  const tableRows = ranked
    .map(
      (row) => `<tr>
        <td class="cell-member">
          <span class="member-name">${escapeHtml(row.name)}</span>
        </td>
        <td class="num">${number(row.issues_created)}</td>
        <td class="num">${row.issues_completed === undefined ? "—" : number(row.issues_completed)}</td>
        <td class="num">${number(row.issues_done)}</td>
        ${scoreVisible ? `<td class="num">${number(row.priorityScoreCompleted ?? 0)}</td>` : ""}
        <td class="num">${escapeHtml(percent(row.completion))}</td>
        <td class="num">${number(row.comments)}</td>
        <td class="num">${number(row.runs)}</td>
        <td class="num">${escapeHtml(row.success === null ? labels.noResult : percent(row.success))}</td>
        <td class="num">${formatTokenCount(row.tokens)}</td>
        ${codeVisible
          ? `<td class="num">${row.lines > 0 ? `+${number(row.additions)} / −${number(row.deletions)}` : "—"}</td>`
          : ""}
      </tr>`,
    )
    .join("");

  const highlights = rows.some((row) => row.active)
    ? `<ul class="highlights">${details.highlights.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ul>`
    : `<p class="muted">${escapeHtml(labels.noActivity)}</p>`;
  const costTable = (title: string, items: CostRow[]) => {
    if (!items.length) return "";
    const head = [title, ...details.headers].map((label) => `<th>${escapeHtml(label)}</th>`).join("");
    const body = items.map(({ name, values }) => `<tr>
      <th scope="row">${escapeHtml(name)}</th>
      ${values.map((value) => `<td class="num">${escapeHtml(value)}</td>`).join("")}
    </tr>`).join("");
    return `<div class="scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  };
  const delivery = input.delivery;
  const riskSection = delivery
    ? `<section>
    <h2>${escapeHtml(labels.riskTitle)} <span class="sub">${escapeHtml(labels.blocked.replace("{{count}}", number(delivery.blocked)))} · ${escapeHtml(labels.overdue)} ${number(delivery.overdue)} · ${escapeHtml(labels.dueSoon)} ${number(delivery.dueSoon)}</span></h2>
    ${delivery.risks.length === 0
      ? `<p class="muted">${escapeHtml(labels.noRisks)}</p>`
      : `<div class="scroll"><table>
          <thead><tr><th>${escapeHtml(labels.task)}</th><th>${escapeHtml(labels.project)}</th><th>${escapeHtml(labels.owner)}</th><th>${escapeHtml(labels.dueDate)}</th><th>${escapeHtml(labels.kind)}</th><th>${escapeHtml(labels.priority)}</th></tr></thead>
          <tbody>${delivery.risks.map((risk) => `<tr>
            <td><span class="member-name">${escapeHtml(risk.identifier)}</span> ${escapeHtml(risk.title)}</td>
            <td>${escapeHtml(risk.project)}</td>
            <td>${escapeHtml(risk.owner)}</td>
            <td class="num">${escapeHtml(risk.dueDate)}</td>
            <td>${escapeHtml(risk.kind)}</td>
            <td>${escapeHtml(risk.priority)}</td>
          </tr>`).join("")}</tbody>
        </table></div>`}
  </section>`
    : "";
  const deliverySection = delivery
    ? `<section>
    <h2>${escapeHtml(labels.deliveryTitle)}</h2>
    ${delivery.projects.length === 0
      ? `<p class="muted">${escapeHtml(labels.noProjects)}</p>`
      : `<div class="scroll"><table>
          <thead><tr><th>${escapeHtml(labels.project)}</th><th>${escapeHtml(labels.owner)}</th><th>${escapeHtml(labels.dueDate)}</th><th>${escapeHtml(labels.progress)}</th><th>${escapeHtml(labels.risk)}</th></tr></thead>
          <tbody>${delivery.projects.map((project) => `<tr>
            <td><span class="member-name">${escapeHtml(project.title)}</span></td>
            <td>${escapeHtml(project.owner)}</td>
            <td class="num">${escapeHtml(project.dueDate)}</td>
            <td class="num">${escapeHtml(project.progress)}</td>
            <td>${escapeHtml(project.risk)}</td>
          </tr>`).join("")}</tbody>
        </table></div>`}
  </section>`
    : "";
  const trend = input.trend;
  const trendSection = trend
    ? `<section>
    <h2>${escapeHtml(labels.trendTitle)}</h2>
    ${trend.rows.length === 0
      ? `<p class="muted">${escapeHtml(labels.noChanges)}</p>`
      : `<div class="scroll"><table>
          <thead><tr><th>${escapeHtml(labels.trendTitle)}</th><th class="num">${escapeHtml(labels.trendCreated)}</th><th class="num">${escapeHtml(labels.trendCompleted)}</th><th class="num">${escapeHtml(labels.trendReopened)}</th><th class="num">${escapeHtml(labels.trendBlocked)}</th><th class="num">${escapeHtml(labels.trendRemaining)}</th><th class="num">${escapeHtml(labels.priorityScore)}</th></tr></thead>
          <tbody>${trend.rows.map((row) => `<tr>
            <td>${escapeHtml(row.label)}</td>
            <td class="num">${number(row.created)}</td>
            <td class="num">${number(row.completed)}</td>
            <td class="num">${number(row.reopened)}</td>
            <td class="num">${number(row.blocked)}</td>
            <td class="num">${number(row.remaining)}</td>
            <td class="num">${number(row.scoreCompleted)}</td>
          </tr>`).join("")}</tbody>
        </table></div>`}
    ${trend.changePoints.length === 0
      ? `<p class="muted">${escapeHtml(labels.noChanges)}</p>`
      : `<ul class="highlights">${trend.changePoints.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ul>`}
  </section>`
    : "";
  const generatedLabel = generatedAt.toLocaleString(lang, {
    timeZone: input.timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(labels.title)} · ${escapeHtml(rangeLabel)}</title>
<style>
:root{
  --bg:#ffffff;--fg:#17181c;--muted:#6b6e76;--line:#e7e8ec;--soft:#f6f7f9;
  --accent:#1f8a70;--font-sans:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
}
*{box-sizing:border-box}
body{margin:0;background:var(--soft);color:var(--fg);font:14px/1.6 var(--font-sans);-webkit-font-smoothing:antialiased}
.page{max-width:920px;margin:0 auto;padding:40px 32px 56px;background:var(--bg);min-height:100vh}
header.report{padding-bottom:20px;border-bottom:2px solid var(--fg)}
.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
h1{margin:6px 0 4px;font-size:26px;letter-spacing:-.01em}
.meta{display:flex;flex-wrap:wrap;gap:6px 20px;font-size:12px;color:var(--muted)}
.kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:1px;margin:24px 0 28px;background:var(--line);border:1px solid var(--line);border-radius:10px;overflow:hidden}
.kpi{background:var(--bg);padding:14px 14px 12px}
.kpi-label{font-size:12px;color:var(--muted)}
.kpi-value{margin-top:4px;font-size:22px;font-weight:650;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.kpi-hint{margin-top:2px;font-size:11px;color:var(--muted)}
.grid{display:grid;grid-template-columns:1fr 320px;gap:28px;align-items:start}
h2{font-size:13px;font-weight:600;margin:0 0 14px;color:var(--fg)}
h2 .sub{font-weight:400;color:var(--muted);margin-left:6px;font-size:12px}
.rows{display:flex;flex-direction:column;gap:9px}
.row{display:grid;grid-template-columns:120px 220px 1fr;align-items:center;gap:10px}
.row-name{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row-value{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.bar{display:block}
.donut-wrap{display:flex;align-items:center;gap:16px}
ul.legend{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:7px;font-size:12px}
ul.legend li{display:grid;grid-template-columns:8px 1fr auto;align-items:center;gap:8px}
.dot{width:8px;height:8px;border-radius:50%;display:inline-block}
.legend-label{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.legend-value{font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;margin-top:8px;font-size:12.5px}
th{text-align:left;font-weight:600;color:var(--muted);font-size:11px;letter-spacing:.04em;text-transform:uppercase;padding:8px 10px;border-bottom:1px solid var(--line)}
td{padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
td.num{text-align:right;font-variant-numeric:tabular-nums}
th.num{text-align:right}
.cell-member{line-height:1.35}.cell-member span{display:block}
.member-name{font-weight:600}
tr.quiet td{color:var(--muted)}
ul.highlights{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}
ul.highlights li{display:grid;gap:2px;padding-left:12px;border-left:2px solid var(--accent)}
.muted{color:var(--muted)}
section{margin-top:30px}
footer{margin-top:36px;padding-top:14px;border-top:1px solid var(--line);font-size:11px;color:var(--muted)}
h1,th,.member-name{overflow-wrap:anywhere}
.scroll{max-width:100%;overflow:auto}.scroll+.scroll{margin-top:18px}
.scroll thead th:not(:first-child){text-align:right}
.scroll tbody th{color:var(--fg);text-transform:none;font-size:inherit;letter-spacing:normal}
.scroll tbody tr{break-inside:avoid}
.summary{margin:0 0 28px;background:var(--soft);padding:15px 18px;border-radius:10px}
.summary ul{gap:6px}.summary li{font-size:13px}
.kpis{grid-template-columns:repeat(6,minmax(0,1fr))}
.kpi{min-width:0;overflow-wrap:anywhere}.kpi-value{font-size:19px}
.grid{grid-template-columns:minmax(0,1fr) minmax(0,320px)}
.bar{max-width:100%}.legend{min-width:0;flex:1}.legend li{min-width:0}
@media (max-width:830px){
  .kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.grid{grid-template-columns:minmax(0,1fr)}
  .row{grid-template-columns:96px minmax(0,1fr) 40px}.page{padding:20px 16px}
  .scroll table{min-width:650px}.donut-wrap{gap:10px}
}
@media (max-width:470px){.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.kpi-value{font-size:18px}}
@media print{
  body{background:#fff}.page{padding:0;max-width:none;min-height:0}.summary,.grid{break-inside:avoid}
  .scroll{overflow:visible}.scroll table{min-width:0;font-size:10px}th,td{padding:5px 4px;overflow-wrap:anywhere}
  .grid{grid-template-columns:1fr 1fr}.row{grid-template-columns:80px minmax(0,1fr) 36px}
}
</style>
</head>
<body>
<div class="page">
  <header class="report">
    <div class="eyebrow">${escapeHtml(labels.subtitle)}</div>
    <h1>${escapeHtml(workspaceName)}</h1>
    <div class="meta">
      <span>${escapeHtml(labels.range)} · ${escapeHtml(rangeLabel)}</span>
      <span>${escapeHtml(input.cutoff)}</span>
      <span>${escapeHtml(labels.generated)} · ${escapeHtml(generatedLabel)}</span>
    </div>
  </header>

  <div class="kpis">${kpiHtml}</div>

  ${riskSection}

  <section class="summary">
    <h2>${escapeHtml(labels.highlights)}</h2>
    ${highlights}
  </section>

  ${deliverySection}
  ${trendSection}

  <div class="grid">
    <section style="margin-top:0">
      <h2>${escapeHtml(labels.outputByPerson)}</h2>
      <div class="rows">${barsHtml || `<p class="muted">${escapeHtml(labels.noActivity)}</p>`}</div>
    </section>
    <aside>
      <section style="margin-top:0">
        <h2>${escapeHtml(labels.statusTitle)}</h2>
        <div class="donut-wrap">
          ${donut(statusParts.map((part) => ({ value: part.value, color: part.color })))}
          <ul class="legend">${legendHtml}</ul>
        </div>
      </section>
      <section>
        <h2>${escapeHtml(labels.tokenShare)}</h2>
        <div class="donut-wrap">
          ${donut(tokenSlices)}
          <ul class="legend">${tokenLegend}</ul>
        </div>
      </section>
    </aside>
  </div>

  <section>
    <h2>${escapeHtml(details.title)} · ${escapeHtml(details.amount)}</h2>
    ${costTable(details.project, details.projectCosts)}
    ${costTable(details.member, details.memberCosts)}
    <p class="muted">${escapeHtml(details.hint)}</p>
  </section>

  <section>
    <h2>${escapeHtml(labels.detail)}</h2>
    <div class="scroll"><table>
      <thead><tr>${tableHead}</tr></thead>
      <tbody>${tableRows}</tbody>
    </table></div>
  </section>

  <footer>${escapeHtml(labels.footer)} · ${escapeHtml(labels.range)} ${escapeHtml(rangeLabel)} · ${escapeHtml(labels.tokens)} ${tokenTotal > 0 ? formatTokenCount(tokenTotal) : "—"}</footer>
</div>
</body>
</html>`;
}
