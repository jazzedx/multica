  const AGENTS = {
    leader: { n: "Vertex Harness", e: "🦉" }, req: { n: "需求分析智能体", e: "🦊" }, design: { n: "方案设计智能体", e: "🐯" },
    dev: { n: "开发管理智能体", e: "🐼" }, audit: { n: "代码审计智能体", e: "🦁" }, test: { n: "测试验收智能体", e: "🧠" },
    merge: { n: "代码合并智能体", e: "🤖" }, sync: { n: "代码同步智能体", e: "🌙" }, chief: { n: "Vertex", e: "🦄" },
  };
  // Requester handles are fictional stand-ins; the shapes of the tasks follow real usage.
  const PEOPLE = { me: "zhouyu", wl: "wanglin", ch: "chenhao", lg: "ligang", zl: "zhaolei", zq: "zhangqi", zj: "zhujun", jq: "jiaqi" };
  // 八道工序，顺序照小队协议。进度条和详情抽屉的步骤条用它。
  const STAGES = [["req", "需求"], ["design", "方案"], ["dev", "开发"], ["test", "验收"], ["audit", "审计"], ["merge", "合入"], ["sync", "同步"]];
  const STAGE_ACTOR = { req: "req", design: "design", dev: "dev", test: "test", audit: "audit", merge: "merge", sync: "sync" };
  const SRC = { chat: ["i-message", "来源：聊天请求"], manual: ["i-clipboard", "来源：手动建单"], auto: ["i-zap", "来源：自动化"] };
  const STATE = {
    running: { cls: "is-running", icon: "i-loader", filter: "running", text: "运行中" },
    queued: { cls: "is-queued", icon: "i-clock", filter: "queued", text: "排队中" },
    wait: { cls: "is-wait", icon: "i-user-check", filter: "confirm", text: "等人确认" },
    failed: { cls: "is-failed", icon: "i-alert", filter: "failed", text: "运行失败" },
    blocked: { cls: "is-blocked", icon: "i-ban", filter: "blocked", text: "阻塞" },
    idle: { cls: "is-idle", icon: "i-hand", text: "等待交接" },
    backlog: { cls: "is-backlog", icon: "i-inbox", text: "候选池" },
    // 只在列表页出现：已交付的历史任务不进看板的九列。
    done: { cls: "is-done", icon: "i-check", text: "已交付" },
  };
  // 列 = 任务状态 = 工作流的一列，顺序照小队协议「路由与确认」表。两端的固定列（待办、已完成、已取消）
  // 由平台自动加，这里不画。`status` 是状态键，`handler` 是这列的处理人。
  const COLS = [
  { key: "inbox", status: "backlog", name: "待受理", owners: ["leader"], age: "最久未排期 2 天", pinned: true },
  { key: "req", status: "req_analysis", name: "需求分析", owners: ["req"], age: "最久停留 3 小时" },
  { key: "design", status: "solution_design", name: "方案设计", owners: ["design"], age: "最久停留 2 天 23 小时", late: true },
  { key: "dev", status: "development", name: "开发", owners: ["dev"], age: "最久停留 2 小时" },
  { key: "test", status: "acceptance", name: "验收", owners: ["test"], age: "失败后已等 1 小时" },
  { key: "audit", status: "code_audit", name: "审计", owners: ["audit"], age: "按需 · 默认跳过", optional: true },
  { key: "merge", status: "gitea_merge", name: "Gitea 合入", owners: ["merge"], age: "最久停留 4 小时" },
  { key: "sync", status: "gitlab_sync", name: "GitLab 同步", owners: ["sync"], age: "排队最久 2 小时 10 分" },
  { key: "confirm", status: "in_review", name: "待人确认", owners: ["@human"], ownerText: "请求人 · 队长收集确认", age: "最久已等 2 天 22 小时", late: true, pinned: true },
  ];

  const TASKS = [
    { id: "VTX-30", col: "inbox", title: "工作区日报 2026-12-07", src: "auto", requester: "me", tags: ["例行"], state: "failed",
      baton: "运行失败 · agent_error.unknown", sub: "同一自动化已连续 3 天失败（含 VTX-29、VTX-28）", acts: ["重试"], kind: "例行", foot: "例行 · 每日 09:00", wait: "6 小时", runs: "3 次失败", needsMe: true },
    { id: "VTX-32", col: "inbox", title: "转换组件：DXF 读取最小闭环", src: "manual", requester: "zl", tags: ["迭代 2"], state: "backlog",
      baton: "候选池 · 未排期", sub: "进下一个迭代的排期评审", kind: "工序", step: { done: 0 }, wait: "1 天", runs: "0 次" },
    { id: "VTX-33", col: "inbox", title: "约束求解：草图约束最小用例", src: "manual", requester: "zj", tags: ["迭代 2"], state: "backlog",
      baton: "候选池 · 未排期", sub: "进下一个迭代的排期评审", kind: "工序", step: { done: 0 }, wait: "2 天", runs: "0 次" },

    { id: "VTX-34", col: "req", title: "提取接口对接：拿到特征树与参数", src: "manual", requester: "jq", tags: ["迭代 1"], state: "running", agent: "req",
      baton: "需求分析智能体 · 运行中 12 分钟", sub: "最后工具：读取接口文档", kind: "工序", step: { done: 0, marks: { 0: "cur" } }, wait: "12 分钟", runs: "1 次进行中" },
    { id: "VTX-35", col: "design", title: "中间表示定义（特征 / 参数 / 约束）", src: "manual", requester: "jq", tags: ["迭代 1"], state: "idle", agent: "design",
    baton: "方案设计完成 · 队长在收方案确认", sub: "已等 6 小时", kind: "工序", step: { done: 1, marks: { 1: "done" } }, wait: "6 小时", runs: "3 次 · 58 分钟" },
    { id: "VTX-14", col: "design", title: "插件二开流水线迁移方案", src: "manual", requester: "lg", tags: ["插件二开"], state: "blocked", agent: "design",
    baton: "阻塞 · 方案已出，迁移范围待确认", sub: "等 ligang 确认 · 2 天 23 小时", lateSub: true, kind: "工序", step: { done: 1, marks: { 1: "wait" } }, wait: "2 天 23 小时", runs: "4 次 · 27 分钟" },

    { id: "VTX-36", col: "dev", title: "读取器跑通：读入首批带参样本", src: "manual", requester: "zl", tags: ["迭代 1"], goal: true, state: "running", agent: "dev",
    baton: "开发管理智能体 · 运行中 23 分钟", sub: "最后工具：运行回归", kind: "工序", step: { done: 2, marks: { 2: "cur" } }, wait: "23 分钟", runs: "4 次 · 1 小时 12 分", demo: [3, 4] },
    { id: "VTX-37", col: "dev", title: "号池看板接入统一网关", src: "manual", requester: "zq", tags: ["迭代 1"], state: "idle", agent: "dev",
    baton: "开发完成 · 队长在收验收确认", sub: "已等 2 小时 · 确认后进验收", kind: "工序", step: { done: 2, marks: { 2: "done" } }, wait: "2 小时", runs: "5 次 · 3 小时 5 分" },
    { id: "VTX-38", col: "test", title: "转换最小产线：回归集 v0", src: "manual", requester: "zl", tags: ["迭代 1"], goal: true, state: "failed", agent: "test",
    baton: "测试验收智能体 · 运行失败", sub: "回归 2/37 未通过 · 1 小时前", acts: ["查看报告"], kind: "工序", step: { done: 3, marks: { 3: "fail" } }, wait: "1 小时", runs: "4 次 · 3 小时 15 分", relay: true },
    { id: "VTX-39", col: "audit", title: "Gitea → GitLab 双向同步：失败重试", src: "manual", requester: "wl", tags: ["迭代 1"], state: "running", agent: "audit",
    baton: "代码审计智能体 · 运行中 4 分钟", sub: "已检查 6/14 个文件 · 本次选择了审计", kind: "工序", step: { done: 4, marks: { 4: "cur" } }, wait: "4 分钟", runs: "2 次 · 9 分钟" },

    { id: "VTX-12", col: "confirm", title: "验证内网 ONES 连通性并概括目标页面内容", src: "chat", requester: "me", tags: ["ONES"], state: "wait",
      baton: "等 zhouyu 验收", sub: "结果已就绪 · 2 天 22 小时", lateSub: true, acts: ["确认", "打回"], kind: "问答", foot: "单次问答 · 不走工序", wait: "2 天 22 小时", runs: "8 次 · 27 分钟", needsMe: true, demo: [5] },
    { id: "VTX-26", col: "confirm", title: "对比 Gitea 与 GitLab 项目清单并分析双向同步可行性", src: "chat", requester: "wl", tags: ["平台"], state: "wait",
      baton: "等 wanglin 确认", sub: "结果已就绪 · 2 天 19 小时", lateSub: true, kind: "问答", foot: "单次问答 · 不走工序", wait: "2 天 19 小时", runs: "2 次 · 7 分钟" },
    { id: "VTX-27", col: "confirm", title: "验证公司内网 ONES Wiki 连通性并概括指定页面", src: "chat", requester: "wl", tags: ["ONES"], state: "wait",
      baton: "等 wanglin 确认", sub: "结果已就绪 · 2 天 19 小时", lateSub: true, kind: "问答", foot: "单次问答 · 不走工序", wait: "2 天 19 小时", runs: "2 次 · 3 分钟" },
    { id: "VTX-31", col: "confirm", title: "分析参数化建模代码，输出提速优化点清单", src: "chat", requester: "ch", tags: ["转换"], prio: true, state: "wait", agent: "design",
    baton: "等 chenhao 确认方案", sub: "方案设计智能体已交付 · 确认后进开发", kind: "工序", step: { done: 1, marks: { 1: "wait" } }, wait: "1 小时", runs: "2 次 · 34 分钟" },

    { id: "VTX-40", col: "merge", title: "合入 Gitea PR #7：中间表示序列化", src: "manual", requester: "jq", tags: ["转换"], state: "running", agent: "merge",
    baton: "代码合并智能体 · 运行中 3 分钟", sub: "最后工具：检查评审状态 · 跳过审计", kind: "工序", step: { done: 3, marks: { 5: "cur" } }, wait: "3 分钟", runs: "7 次 · 4 小时" },
    { id: "VTX-41", col: "sync", title: "同步 Gitea PR #12 到 GitLab", src: "manual", requester: "wl", tags: ["平台"], state: "queued", agent: "sync",
    baton: "排队中 · 已等 2 小时 10 分", sub: "运行时离线 · 50 分钟后过期", lateSub: true, kind: "工序", step: { done: 5, marks: { 6: "q" } }, wait: "2 小时 10 分", runs: "1 次排队中" },
  ];

  // 列表页专用的补充示例：已交付和更早的历史任务。只进列表，不进看板的九列，看板只画未交付的。
  const LIST_EXTRA = [
    ["VTX-23", "done", "Gitea 合入", "同步 Gitea PR #3", "me", "今天", "3 次 · 18 分钟"],
    ["VTX-11", "done", "GitLab 同步", "验证内网 ONES 连通性", "wl", "12-04", "2 次 · 5 分钟"],
    ["VTX-25", "done", "验收", "查询本人的 ONES 工作项", "me", "12-04", "1 次 · 4 分钟"],
    ["VTX-24", "done", "验收", "分析 Gitea 上有哪些项目", "wl", "12-04", "3 次 · 22 分钟"],
    ["VTX-20", "done", "待人确认", "分析 gitea 和 gitlab 上 vertex 项目的差异", "wl", "12-03", "2 次 · 9 分钟"],
    ["VTX-29", "failed", "待受理", "工作区日报 2026-12-06", "me", "12-06", "3 次失败"],
    ["VTX-28", "failed", "待受理", "工作区日报 2026-12-05", "me", "12-05", "3 次失败"],
    ["VTX-22", "done", "Gitea 合入", "中间表示序列化：接口定义", "jq", "12-03", "6 次 · 1 小时 5 分"],
    ["VTX-21", "done", "方案设计", "插件二开：最小可用示例", "lg", "12-02", "4 次 · 48 分钟"],
    ["VTX-19", "done", "验收", "约束求解：求解器接入验证", "zj", "12-02", "3 次 · 31 分钟"],
    ["VTX-18", "done", "GitLab 同步", "号池看板：首轮同步", "zq", "12-01", "2 次 · 12 分钟"],
    ["VTX-17", "done", "验收", "转换组件：DXF 写出冒烟", "zl", "12-01", "5 次 · 44 分钟"],
    ["VTX-16", "done", "开发", "提取接口：特征读取", "jq", "12-01", "7 次 · 2 小时 3 分"],
    ["VTX-15", "done", "待人确认", "确认求解器选型", "zj", "11-30", "2 次 · 16 分钟"],
    ["VTX-13", "done", "Gitea 合入", "约束数据结构", "zl", "11-29", "4 次 · 39 分钟"],
    ["VTX-10", "done", "GitLab 同步", "首轮 DevOps 任务核验", "wl", "11-28", "3 次 · 27 分钟"],
    ["VTX-09", "done", "验收", "读取器：错误码清单", "zl", "11-27", "2 次 · 11 分钟"],
    ["VTX-08", "done", "方案设计", "参数化建模：提速方向", "ch", "11-26", "3 次 · 52 分钟"],
  ].map(([id, state, stage, title, requester, when, runs]) => ({
    id, state, stage, requester, title, runs, wait: state === "failed" ? "3 天" : "—", kind: "问答",
    baton: state === "failed" ? "运行失败 · agent_error.unknown" : state === "wait" ? "等确认" : "已交付",
    listOnly: true,
  }));
  const LIST_TASKS = TASKS.concat(LIST_EXTRA);

  // 头像不用表情符号：取智能体名里最有辨识度的一个字，按角色固定色相；实现期换 @multica/ui/icons 的角色图标。
  const GLYPH = { leader: "队", req: "需", design: "案", dev: "开", audit: "审", test: "验", merge: "合", sync: "同", chief: "总" };
  const HUE = { leader: 255, req: 25, design: 30, dev: 130, audit: 45, test: 200, merge: 280, sync: 230, chief: 255 };
  const A = (k) => `<span class="av" style="--h:${HUE[k] ?? 0}" title="${AGENTS[k].n}">${GLYPH[k] ?? AGENTS[k].n.slice(0, 1)}</span>`;
  const P = (k) => `<span class="av p" title="${PEOPLE[k]}">${PEOPLE[k][0]}</span>`;
  const I = (id, cls = "sm") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
