// 运维看板的页面逻辑。样式沿用 prototype.css，专用的几条写在下面的 <style> 里。
// 数据结构照平台的 sampleSchema，过滤逻辑是纯函数，落地时可以直接搬。
//
// 页面从上到下（值班的人加领导的视角）：
//   1 页头：标题、数据截至、同步状态
//   2 需要关注：异常清单，按严重程度排序。没有问题时这一块只剩一句「一切正常」
//   3 资源总览：每台服务器一张卡，CPU、内存、磁盘三根横条，超阈值的标色
//   点卡片打开右侧抽屉：全部挂载点、失败的服务（含折叠的系统服务）、端口、连接信息
(() => {
  const D = window.OPS_DATA;
  const $ = (s, r = document) => r.querySelector(s);
  const I = (id, cls = "sm") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;

  const css = `
  #view-ops, #view-ops > * { min-width: 0; max-width: 100%; }
  .ops-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-height: 50px; border-bottom: 1px solid var(--border); }
  .ops-title { font-size: 16px; line-height: 24px; font-weight: 600; color: var(--fg); }
  .ops-scope { font-size: 12px; line-height: 18px; color: var(--muted); }
  .ops-scope b { font-weight: 500; color: var(--fg); }
  /* 需要关注 */
  .ops-alerts { margin-top: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  .ops-alerts.has-bad { border-color: oklch(0.65 0.19 25 / .55); }
  .ops-alerts-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px 4px; }
  .ops-alerts-head h3 { margin: 0; font-size: 13px; line-height: 18px; font-weight: 600; }
  .ops-alerts-head .n { font: 600 13px/18px var(--mono); color: var(--muted); }
  .ops-alerts.has-bad .ops-alerts-head .n, .ops-alerts.has-bad .ops-alerts-head h3 { color: var(--destructive); }
  .ops-alerts.has-warn:not(.has-bad) .ops-alerts-head .n, .ops-alerts.has-warn:not(.has-bad) .ops-alerts-head h3 { color: var(--warning-ink); }
  .ops-allgood { display: flex; align-items: center; gap: 8px; padding: 14px 16px; font-size: 13px; line-height: 18px; color: var(--muted); }
  .ops-allgood .ic { color: oklch(0.55 0.14 150); }
  .ops-alert-list { list-style: none; margin: 0; padding: 0 0 6px; }
  .ops-alert { display: grid; grid-template-columns: 14px minmax(0, 1fr); align-items: baseline; column-gap: 12px; padding: 9px 16px; border-top: 1px solid var(--border); font-size: 13px; line-height: 20px; }
  .ops-alert:hover { background: var(--surface-hover); cursor: pointer; }
  .ops-alert .dot { width: 8px; height: 8px; border-radius: 50%; justify-self: center; }
  .ops-alert.bad .dot { background: var(--destructive); } .ops-alert.lost .dot { background: transparent; box-shadow: inset 0 0 0 2px var(--warning-ink); } .ops-alert.warn .dot { background: var(--warning-ink); }
  .ops-alert.lost .msg b { color: var(--warning-ink); } .ops-alert.warn .msg b { color: var(--warning-ink); }
  .ops-alert .item + .item::before { content: "·"; color: var(--faint); margin: 0 6px 0 3px; }
  .ops-alert .msg { min-width: 0; color: var(--fg); }
  .ops-alert .msg b { font-weight: 600; }
  .ops-alert .msg .why { color: var(--muted); margin-left: 6px; }
  /* 资源总览 */
  .ops-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
  .ops-card { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; text-align: left; transition: border-color .12s ease-out, background-color .12s ease-out; }
  .ops-card:hover { background: var(--surface-hover); }
  .ops-card.bad { border-color: oklch(0.65 0.19 25 / .55); }
  .ops-card.stale { border-style: dashed; }
  .ops-card-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .ops-card-top .nm { font-size: 13px; line-height: 18px; font-weight: 600; color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ops-card-top .rel { font-size: 12px; color: var(--muted); white-space: nowrap; }
  .ops-meter { display: grid; grid-template-columns: 64px minmax(0, 1fr) 40px; align-items: center; column-gap: 8px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .ops-meter .bar { position: relative; height: 6px; border-radius: 3px; background: var(--surface-hover); overflow: hidden; }
  .ops-meter .bar i { display: block; height: 100%; border-radius: 3px; background: oklch(0.70 0.11 255); transition: width .4s ease-out, background-color .4s ease-out; }
  .ops-meter .bar i.warn { background: var(--warning-ink); } .ops-meter .bar i.bad { background: var(--destructive); }
  .ops-meter .v { text-align: right; font-variant-numeric: tabular-nums; color: var(--fg); white-space: nowrap; }
  .ops-meter .v.warn { color: var(--warning-ink); font-weight: 600; } .ops-meter .v.bad { color: var(--destructive); font-weight: 600; }
  .ops-card-foot { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .ops-card-foot .bad { color: var(--destructive); }
  .ops-card-foot .stale-note { color: var(--warning-ink); }
  .ops-card-foot .sep { width: 3px; height: 3px; border-radius: 50%; background: var(--faint); align-self: center; }
  #view-ops[data-narrow="true"] .ops-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  #view-ops[data-narrower="true"] .ops-grid { grid-template-columns: 1fr; }
  /* 抽屉 */
  .ops-dw-body { flex: 1; overflow: auto; padding: 14px 20px 18px; display: flex; flex-direction: column; gap: 14px; }
  .ops-dw-body section h3 { margin: 0 0 8px; font-size: 13px; line-height: 18px; font-weight: 600; }
  .ops-kv { display: grid; grid-template-columns: 84px minmax(0, 1fr); row-gap: 6px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .ops-kv b { font-weight: 500; color: var(--fg); font-family: var(--mono); overflow-wrap: anywhere; }
  .ops-dw-body table.pl-table td { padding: 7px 12px; }
  .ops-fold { margin-top: 6px; }
  .ops-fold summary { cursor: pointer; font-size: 12px; line-height: 18px; color: var(--muted); list-style: none; }
  .ops-fold summary::-webkit-details-marker { display: none; }
  .ops-fold summary::before { content: "▸ "; } .ops-fold[open] summary::before { content: "▾ "; }
  .ops-fold ul { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .ops-fold li b { font-family: var(--mono); font-weight: 500; color: var(--fg); }
  /* 运维看板的抽屉：开关是 body.ops-open，和任务看板的 body.open 互不影响 */
  body.ops-open .ops-drawer { transform: none; }
  body.ops-open .ops-scrim { opacity: 1; pointer-events: auto; }
  body.ops-open .scrim { opacity: 0; pointer-events: none; }
  body.open .ops-drawer { transform: translateX(100%); }
  .ops-scrim { position: fixed; inset: 0; background: oklch(0.21 0.006 285.885 / .18); opacity: 0; pointer-events: none; transition: opacity .2s; z-index: 39; }
  .ops-drawer { z-index: 40; }
  @media (prefers-reduced-motion: reduce) { .ops-scrim, .ops-drawer { transition: none; } }
  `;
  const scrim = document.createElement("div"); scrim.className = "ops-scrim"; scrim.id = "opsScrim"; scrim.addEventListener("click", () => document.body.classList.remove("ops-open")); document.body.appendChild(scrim);
  const style = document.createElement("style");
  style.id = "ops-style";
  style.textContent = css;
  document.head.appendChild(style);

  // ---------- 过滤与判定（纯函数，落地时可搬） ----------
  const PUNCT = /[-_/]/g;
  const isPseudoMount = (m) => m.startsWith("/dev") || m.startsWith("/run") || m.startsWith("/sys") || m.startsWith("/proc") || m.startsWith("/snap") || m.includes("/docker/") || m.includes("/containerd/") || m.includes("/overlay");
  // 只留真实的挂载点：去掉 docker overlay、内存文件系统这类。
  const realMounts = (storage) => (storage || []).filter((s) => !isPseudoMount(s.mount));
  const isBusiness = (svcName) => D.OPS_BUSINESS_SERVICES.some((k) => svcName.toLowerCase().includes(k));
  const failed = (services) => (services || []).filter((s) => s.state === "failed");
  // 阈值：磁盘更严格，因为满了会直接导致写入失败。
  const TH = { cpu: { warn: 80, bad: 90 }, mem: { warn: 80, bad: 90 }, disk: { warn: 80, bad: 90 } };
  const level = (pct, th) => (pct == null ? "" : pct > th.bad ? "bad" : pct > th.warn ? "warn" : "");
  const pct = (u) => (u && u.total_bytes ? Math.round((u.used_bytes / u.total_bytes) * 100) : null);
  const gb = (bytes) => `${Math.round(bytes / 1024 ** 3)}G`;
  const ago = (iso, now) => { const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000)); return m < 1 ? "刚刚" : `${m} 分钟前`; };
  const REASONS = { connection_refused: "连接被拒绝", credential_key_unavailable: "凭证不可用", timeout: "连接超时", host_key_mismatch: "主机密钥不匹配", auth_failed: "认证失败", unreachable: "无法到达" };
  const reasonText = (r) => REASONS[r] || (r ? String(r).replace(/_/g, " ") : "原因未知");

  // 每台服务器的采样归一成：能不能用、哪些指标超阈值、哪些服务失败。
  const assess = (s, now) => {
    const sp = s.sample || {};
    const usable = sp.status === "available" || sp.status === "partial";
    const stale = sp.status === "stale";
    const mounts = realMounts(sp.storage);
    const memPct = pct(sp.memory);
    const cpuLv = level(sp.cpu_percent, TH.cpu), memLv = level(memPct, TH.mem);
    const disks = mounts.map((m) => ({ mount: m.mount, pct: pct(m), total: gb(m.total_bytes), lv: level(pct(m), TH.disk) }));
    const worstDisk = disks.reduce((a, d) => (a && a.pct >= d.pct ? a : d), null);
    const failedSvc = failed(sp.services);
    const bizFailed = failedSvc.filter((x) => isBusiness(x.name));
    const sysFailed = failedSvc.filter((x) => !isBusiness(x.name));
    // 严重程度：采样失败 > 业务服务失败 > 资源危险 > 资源注意 > 系统服务失败（仅记录）
    // 严重程度分三档：严重（采不到、业务服务失败、资源危险）> 失联（采不到最新数据，但还有旧的）> 注意（资源超 80%、显存紧张）。
    // 失联单独一档：一台看不见的机器比一台 CPU 85% 的机器更要紧，但它还没有确认出事，不算严重。
    const resLv = [cpuLv, memLv, worstDisk?.lv].includes("bad") ? "bad" : [cpuLv, memLv, worstDisk?.lv].includes("warn") ? "warn" : "";
    const sev = !usable && !stale ? "bad" : bizFailed.length ? "bad" : stale ? "lost" : resLv;
    return { ...s, sp, usable, stale, mounts, memPct, cpuLv, memLv, disks, worstDisk, failedSvc, bizFailed, sysFailed, sev, staleFor: stale ? ago(sp.last_success_at, now) : null };
  };

  // 异常清单：一台服务器可以贡献多条，每条一个原因。
  const alertsOf = (a) => {
    const out = [];
    if (!a.usable && !a.stale) out.push({ sev: "bad", server: a.name, what: "采样失败", why: reasonText(a.sp.reason) });
    if (a.stale) out.push({ sev: "lost", server: a.name, what: "采不到最新数据", why: `显示的是 ${a.staleFor}的，${reasonText(a.sp.reason)}` });
    for (const x of a.bizFailed) out.push({ sev: "bad", server: a.name, what: `业务服务失败`, why: x.name.replace(/\.service$/, "") });
    if (a.cpuLv) out.push({ sev: a.cpuLv, server: a.name, what: `CPU ${Math.round(a.sp.cpu_percent)}%`, why: a.cpuLv === "bad" ? "超过 90%" : "超过 80%" });
    if (a.memLv) out.push({ sev: a.memLv, server: a.name, what: `内存 ${a.memPct}%`, why: a.memLv === "bad" ? "超过 90%" : "超过 80%" });
    for (const d of a.disks) if (d.lv) out.push({ sev: d.lv, server: a.name, what: `磁盘 ${d.mount} ${d.pct}%`, why: `共 ${d.total}，${d.lv === "bad" ? "超过 90%" : "超过 80%"}` });
    if (a.sp.gpu && a.sp.gpu.memory_percent > 90) out.push({ sev: "warn", server: a.name, what: `显存 ${a.sp.gpu.memory_percent}%`, why: `${a.sp.gpu.used}/${a.sp.gpu.total} 块在用` });
    return out;
  };
  const RANK = { bad: 0, lost: 1, warn: 2, "": 3 };

  // ---------- 同步状态（和流水线看板同一套机制，60 秒周期） ----------
  const REFRESH_MS = 60000;
  const sync = { last: Date.now(), syncing: false, next: null };
  const NOW = () => new Date(D.OPS_NOW).getTime();
  const agoText = () => { const m = Math.floor((Date.now() - sync.last) / 60000); return m < 1 ? "刚刚更新" : `${m} 分钟前更新`; };
  const syncStatus = () => `<button class="pl-sync" id="opsSync" type="button" title="点一下立刻刷新。平台每 60 秒采样一次，页面每分钟读取一次。" aria-live="polite"><i class="pl-pulse" aria-hidden="true"></i><span id="opsSyncText">${agoText()}</span><span class="pl-count" id="opsSyncBar" aria-hidden="true"><i></i></span></button>`;
  const tickSync = () => {
    const text = $("#opsSyncText"), bar = $("#opsSyncBar i");
    if (text && bar) { if (!sync.syncing) text.textContent = agoText(); bar.style.width = `${Math.min(100, ((Date.now() - sync.last) / REFRESH_MS) * 100)}%`; }
  };
  const refresh = async () => {
    if (sync.syncing) return;
    clearTimeout(sync.next); sync.syncing = true;
    const el = $("#opsSync"); if (el) { el.classList.add("is-syncing"); el.setAttribute("aria-busy", "true"); const t = $("#opsSyncText"); if (t) t.textContent = "正在同步…"; }
    await new Promise((r) => setTimeout(r, 500 + Math.random() * 500));
    sync.syncing = false; sync.last = Date.now();
    const el2 = $("#opsSync"); if (el2) { el2.classList.remove("is-syncing"); el2.removeAttribute("aria-busy"); }
    tickSync();
    // 运维数据是「当前值」，一次刷新可能改任何一处，所以整页重画；数字变了才动由 CSS 过渡承担（横条的宽度有 .4s 过渡）。
    render(false);
    schedule();
  };
  const schedule = () => { clearTimeout(sync.next); sync.next = setTimeout(refresh, REFRESH_MS); };

  // ---------- 各块 ----------
  const head = () => `<header class="ops-head"><span class="ops-title">运维看板</span><span class="ops-scope">数据来自平台的采样器，每 60 秒一次；这是此刻的状态，不是趋势。<b>${D.OPS_SERVERS.length}</b> 台服务器</span>${syncStatus()}</header>`;

  // 一台机器一条，它的所有问题列在同一行；颜色由最严重的那条决定。否则一台出问题的机器会占掉半张清单。
  const alerts = (assessed) => {
    const rows = assessed.map((a) => ({ a, items: alertsOf(a) })).filter((r) => r.items.length).sort((x, y) => RANK[x.a.sev] - RANK[y.a.sev] || x.a.name.localeCompare(y.a.name));
    if (!rows.length) return `<section class="ops-alerts" aria-label="需要关注"><div class="ops-allgood">${I("i-check")}一切正常。${assessed.length} 台服务器都采到了数据，没有超阈值的资源，业务服务都在运行。</div></section>`;
    const bad = rows.filter((r) => r.a.sev === "bad").length, lost = rows.filter((r) => r.a.sev === "lost").length, warn = rows.length - bad - lost;
    const count = [bad && `${bad} 台严重`, lost && `${lost} 台失联`, warn && `${warn} 台注意`].filter(Boolean).join("，");
    return `<section class="ops-alerts ${bad || lost ? "has-bad" : "has-warn"}" aria-label="需要关注">
      <div class="ops-alerts-head"><h3>需要关注</h3><span class="n">${count}</span></div>
      <ul class="ops-alert-list">${rows.map(({ a, items }) => `<li class="ops-alert ${a.sev}" data-server="${a.name}" tabindex="0"><span class="dot"></span><span class="msg"><b>${a.name}</b>${items.map((it) => ` <span class="item">${it.what}<span class="why">${it.why}</span></span>`).join("")}</span></li>`).join("")}</ul>
    </section>`;
  };

  const meter = (label, value, lv, text) => `<div class="ops-meter"><span>${label}</span><span class="bar"><i class="${lv}" style="width:${Math.min(100, value ?? 0)}%"></i></span><span class="v ${lv}">${text}</span></div>`;

  const card = (a) => {
    const show = a.usable || a.stale;
    const foot = [];
    if (a.sp.gpu) foot.push(`GPU ${a.sp.gpu.used}/${a.sp.gpu.total} 块`);
    if (a.sp.ports) foot.push(`${a.sp.ports.length} 个端口`);
    if (a.stale) foot.push(`<span class="stale-note">数据是 ${a.staleFor}的</span>`);
    if (!show) foot.push(`<span class="bad">${reasonText(a.sp.reason)}</span>`);
    else if (a.bizFailed.length) foot.push(`<span class="bad">${a.bizFailed.length} 个业务服务失败</span>`);
    else foot.push("业务服务正常");
    const footHtml = foot.map((f) => `<span>${f}</span>`).join('<i class="sep" aria-hidden="true"></i>');
    return `<button class="ops-card ${a.sev} ${a.stale ? "stale" : ""}" data-server="${a.name}" aria-label="${a.name}">
      <div class="ops-card-top"><span class="nm">${a.name}</span>${a.relay ? '<span class="rel">经中转</span>' : ""}</div>
      ${show ? meter("CPU", a.sp.cpu_percent, a.cpuLv, a.sp.cpu_percent == null ? "—" : `${Math.round(a.sp.cpu_percent)}%`) + meter("内存", a.memPct, a.memLv, a.memPct == null ? "—" : `${a.memPct}%`) + (a.worstDisk ? meter(a.worstDisk.mount === "/" ? "根分区" : a.worstDisk.mount, a.worstDisk.pct, a.worstDisk.lv, `${a.worstDisk.pct}%`) : "") : `<div class="ops-meter" style="color:var(--destructive)">采不到数据：${reasonText(a.sp.reason)}</div>`}
      <div class="ops-card-foot">${footHtml}</div>
    </button>`;
  };

  // ---------- 抽屉 ----------
  // 运维看板自己的抽屉（#opsDrawer），开关是 body.ops-open。不复用任务看板的抽屉容器：
  // 那个容器里有哪些固定区块是任务看板的事，往里塞服务器内容得逐个隐藏，脆得很。
  const closeDrawer = () => { document.body.classList.remove("ops-open"); $("#opsDrawer")?.setAttribute("aria-hidden", "true"); };
  const openServer = (a) => {
    const sp = a.sp;
    const stateCls = a.sev === "bad" ? "red" : a.sev === "lost" || a.sev === "warn" ? "amber" : "gray";
    const stateTxt = a.sev === "bad" ? "需要处理" : a.sev === "lost" ? "失联" : a.sev === "warn" ? "需要注意" : "正常";
    const kv = [["采样状态", sp.status === "available" ? "正常" : sp.status === "partial" ? "部分采到" : sp.status === "stale" ? `数据过期（${a.staleFor}）` : "采不到"], ["采样时间", new Date(sp.sampled_at).toLocaleString("zh-CN", { hour12: false })], ["连接", `${a.relay ? "SSH，经中转" : "SSH"}`]];
    if (sp.cores) kv.push(["CPU", `${sp.cpu_percent?.toFixed(1) ?? "—"}%，${sp.cores} 核`]); else if (sp.cpu_percent != null) kv.push(["CPU", `${sp.cpu_percent.toFixed(1)}%`]);
    if (sp.load_average) kv.push(["负载", `${sp.load_average.one} / ${sp.load_average.five} / ${sp.load_average.fifteen}`]);
    if (sp.memory) kv.push(["内存", `${gb(sp.memory.used_bytes)} / ${gb(sp.memory.total_bytes)}（${a.memPct}%）`]);
    if (sp.gpu) kv.push(["GPU", `${sp.gpu.used}/${sp.gpu.total} 块在用，显存 ${sp.gpu.memory_percent}%`]);
    const disks = a.mounts.map((m) => { const p = pct(m); return `<tr><td style="font-family:var(--mono)">${m.mount === "/" ? "根分区 /" : m.mount}</td><td class="num">${gb(m.used_bytes)} / ${gb(m.total_bytes)}</td><td class="num ${level(p, TH.disk) === "bad" ? "warn" : ""}">${p == null ? "—" : `${p}%`}</td></tr>`; }).join("");
    const biz = (sp.services || []).filter((x) => isBusiness(x.name));
    const bizRows = biz.map((x) => `<tr><td style="font-family:var(--mono)">${x.name.replace(/\.service$/, "")}</td><td class="num ${x.state === "failed" ? "warn" : ""}">${x.state === "active" ? "运行中" : x.state === "failed" ? "失败" : x.state}</td></tr>`).join("");
    $("#opsDwBody").innerHTML = `
      <div>
        <div class="dw-top"><span class="state ${stateCls}">${I(a.sev ? "i-alert" : "i-check", "xs")}${stateTxt}</span><span class="id">服务器</span><span class="tags">${a.relay ? '<span class="tag">经中转</span>' : ""}${sp.gpu ? `<span class="tag">${sp.gpu.total} 块 GPU</span>` : ""}</span><button class="close" id="opsDwClose" title="关闭" aria-label="关闭"><svg class="ic"><use href="#i-x"/></svg></button></div>
        <h2>${a.name}</h2>
        <div class="dw-meta"><span>${I("i-server", "xs")}采样于 ${new Date(sp.sampled_at).toLocaleTimeString("zh-CN", { hour12: false })}</span>${a.stale ? `<span>${I("i-clock", "xs")}最后一次成功采样是 ${a.staleFor}</span>` : ""}</div>
      </div>
      <section><h3>概况</h3><div class="ops-kv">${kv.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join("")}</div></section>
      ${a.mounts.length ? `<section><h3>磁盘</h3><table class="pl-table"><thead><tr><th>挂载点</th><th class="num">已用 / 总量</th><th class="num">使用率</th></tr></thead><tbody>${disks}</tbody></table></section>` : ""}
      ${bizRows ? `<section><h3>业务服务</h3><table class="pl-table"><thead><tr><th>服务</th><th class="num">状态</th></tr></thead><tbody>${bizRows}</tbody></table></section>` : ""}
      ${a.sysFailed.length ? `<section><details class="ops-fold"><summary>${a.sysFailed.length} 个系统服务失败（不影响业务）</summary><ul>${a.sysFailed.map((x) => `<li><b>${x.name}</b></li>`).join("")}</ul></details></section>` : ""}
      ${(!a.usable || a.stale) && sp.reason ? `<section><h3>${a.stale ? "这次采不到的原因" : "采不到的原因"}</h3><p class="cap" style="margin:0;font-size:12px;line-height:18px;color:var(--muted)">${reasonText(sp.reason)}。${a.stale ? `页面上的数据是 ${a.staleFor}最后一次成功采样的。` : ""}检查这台机器的 SSH 是否可达、登记的凭证是否有效。</p></section>` : ""}
      ${sp.ports?.length ? `<section><h3>端口</h3><p class="cap" style="margin:0;font-size:12px;line-height:18px;color:var(--muted)">${sp.ports.map((p) => p.port).sort((x, y) => x - y).join("、")}</p></section>` : ""}`;
    $("#opsDwFoot").innerHTML = `<a class="link" href="#" onclick="return false">在「服务器」中打开${I("i-external")}</a>`;
    $("#opsDwClose").addEventListener("click", closeDrawer);
    $("#opsDrawer").setAttribute("aria-hidden", "false");
    document.body.classList.add("ops-open");
  };
  // ---------- 渲染 ----------
  const render = (skeletonFirst = true) => {
    const now = NOW();
    const assessed = D.OPS_SERVERS.map((s) => assess(s, now));
    const sorted = assessed.slice().sort((a, b) => RANK[a.sev ?? "ok"] - RANK[b.sev ?? "ok"] || a.name.localeCompare(b.name));
    $("#view-ops").innerHTML = `${head()}${alerts(assessed)}<div class="ops-grid" aria-label="资源总览">${sorted.map(card).join("")}</div>
      <p class="pl-foot">数据来自平台的采样器：每 60 秒通过 SSH 对工作区登记的服务器采一次样，只保留最新一次，所以没有趋势。示例数据里四台服务器的名称、资源和失败的服务是 2026-12-09 从线上读到的真实值，<b>dev-gpu-box-01</b> 和 <b>edge-relay-02</b> 是示意，用来展示异常态。<b>系统服务失败不计入需要关注</b>：三台机器的 cloud-init 系列是云主机初始化的残留，不影响业务。</p>`;
    applyWidth();
  };

  const applyWidth = () => { const el = $("#view-ops"); if (!el) return; el.dataset.narrow = String(window.innerWidth < 1440); el.dataset.narrower = String(window.innerWidth < 1100); };
  window.addEventListener("resize", applyWidth);
  applyWidth();

  $("#view-ops").addEventListener("click", (e) => {
    if (e.target.closest("#opsSync")) { refresh(); return; }
    const hit = e.target.closest("[data-server]");
    if (hit) { const a = assess(D.OPS_SERVERS.find((s) => s.name === hit.dataset.server), NOW()); if (a) openServer(a); }
  });
  $("#view-ops").addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-server]")) { e.preventDefault(); e.target.click(); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("ops-open")) closeDrawer(); });
  setInterval(tickSync, 1000);

  // 注册进通用的视图切换器（见 pipeline.js 末尾的 views）。
  let first = true;
  const enter = () => { if (first) { first = false; } render(); schedule(); };
  const leave = () => { clearTimeout(sync.next); sync.next = null; closeDrawer(); document.body.classList.remove("open"); };
  window.boardViews.ops = { el: "#view-ops", enter, leave };
  if (location.hash === "#ops") window.setView("ops");
})();
