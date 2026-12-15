  // 智能体头像不用表情符号：取角色名里最有辨识度的一个字，按角色固定色相；实现期换 @multica/ui/icons 的角色图标。
  const AGENTS = {
    leader: { n: "Vertex Harness" }, req: { n: "需求分析智能体" }, design: { n: "方案设计智能体" },
    dev: { n: "开发管理智能体" }, audit: { n: "代码审计智能体" }, test: { n: "测试验收智能体" },
    merge: { n: "代码合并智能体" }, chief: { n: "Vertex" },
  };
  // Requester handles are fictional stand-ins; the shapes of the tasks follow real usage.
  const PEOPLE = { me: "zhouyu", wl: "wanglin", ch: "chenhao", lg: "ligang", zl: "zhaolei", zq: "zhangqi", zj: "zhujun", jq: "jiaqi" };
  // 六道工序，顺序照线上「Harness 研发流程」。详情抽屉的步骤条和任务的进度标记用它。
  // 线上把「需求分析」交给方案设计智能体，所以 STAGE_ACTOR 里需求分析的处理人是 design。
  const STAGES = [["req", "需求分析"], ["design", "方案设计"], ["dev", "开发管理"], ["test", "测试验收"], ["audit", "代码审计"], ["merge", "代码合并"]];
  const STAGE_ACTOR = { req: "design", design: "design", dev: "dev", test: "test", audit: "audit", merge: "merge" };
  const STATE = {
    running: { cls: "is-running", icon: "i-loader", text: "运行中" },
    queued: { cls: "is-queued", icon: "i-clock", text: "排队中" },
    wait: { cls: "is-wait", icon: "i-user-check", text: "等人确认" },
    failed: { cls: "is-failed", icon: "i-alert", text: "运行失败" },
    blocked: { cls: "is-blocked", icon: "i-ban", text: "阻塞" },
    idle: { cls: "is-idle", icon: "i-hand", text: "等待交接" },
    backlog: { cls: "is-backlog", icon: "i-inbox", text: "候选池" },
    done: { cls: "is-done", icon: "i-check", text: "已交付" },
  };

  // 工作流由项目决定，步骤和处理人读自「设置 → 工作流」（2026-12-11 的线上设置）。
  // 第三个值是这一步的处理人：智能体的键，"@human" 表示交给人，null 表示不交接。
  const WORKFLOWS = {
    harness: {
      name: "Harness 研发流程", short: "Harness", used: "10 个步骤 · 1 个项目在用",
      steps: [["backlog", "待规划", null], ["todo", "待办", "leader"], ["req", "需求分析", "design"], ["design", "方案设计", "design"], ["dev", "开发管理", "dev"], ["test", "测试验收", "test"], ["audit", "代码审计", "audit"], ["review", "审核中", "@human"], ["merge", "代码合并", "merge"], ["done", "已完成", null]],
    },
    default: {
      name: "Default", short: "Default", used: "5 个步骤 · 没有项目的任务和 1 个项目",
      steps: [["backlog", "待规划", null], ["todo", "待办", null], ["prog", "进行中", null], ["review", "审核中", "@human"], ["done", "已完成", null]],
    },
  };

  // 每个任务带着它所在的工作流（wf）和步骤（wfStep）。
  // dwell 是从受理至今的四段小时数：智能体工作、等人确认、等运行时、排队。returns 是被打回的次数。
  // mention 是别人在任务里艾特我的一句话：by 是智能体的键或请求人的键，ago 是多久以前。
  // step（进度标记）只给详情抽屉用：done 是已完成的工序数，marks 是各工序的标记。
  const TASKS = [
    // ---- Default：问答、日报自动化和不属于研发流程的同步任务 ----
    { id: "VTX-30", wf: "default", wfStep: "prog", title: "工作区日报 2026-12-07", src: "auto", requester: "me", tags: ["例行"], state: "failed",
      baton: "运行失败 · agent_error.unknown", sub: "同一自动化已连续 3 天失败（含 VTX-29、VTX-28）", acts: ["重试"], kind: "例行", foot: "例行 · 每日 09:00", wait: "6 小时", runs: "3 次失败", needsMe: true, dwell: [0.3, 6, 0, 0.2], returns: 0 },
    { id: "VTX-32", wf: "default", wfStep: "backlog", title: "转换组件：DXF 读取最小闭环", src: "manual", requester: "zl", tags: ["迭代 2"], state: "backlog",
      baton: "候选池 · 未排期", sub: "进下一个迭代的排期评审", kind: "工序", wait: "1 天", runs: "0 次", dwell: [0, 0, 0, 24], returns: 0 },
    { id: "VTX-33", wf: "default", wfStep: "backlog", title: "约束求解：草图约束最小用例", src: "manual", requester: "zj", tags: ["迭代 2"], state: "backlog",
      baton: "候选池 · 未排期", sub: "进下一个迭代的排期评审", kind: "工序", wait: "2 天", runs: "0 次", dwell: [0, 0, 0, 48], returns: 0 },
    { id: "VTX-41", wf: "default", wfStep: "prog", title: "同步 Gitea PR #12 到 GitLab", src: "manual", requester: "wl", tags: ["平台"], state: "queued", agent: "merge",
      baton: "排队中 · 已等 2 小时 10 分", sub: "运行时离线 · 50 分钟后过期", lateSub: true, kind: "同步", wait: "2 小时 10 分", runs: "1 次排队中", dwell: [0.1, 0, 0, 2.2], returns: 0 },
    { id: "VTX-12", wf: "default", wfStep: "review", title: "验证内网 ONES 连通性并概括目标页面内容", src: "chat", requester: "me", tags: ["ONES"], state: "wait",
      baton: "等 zhouyu 验收", sub: "结果已就绪 · 2 天 22 小时", lateSub: true, acts: ["确认", "打回"], kind: "问答", foot: "单次问答 · 不走工序", wait: "2 天 22 小时", runs: "8 次 · 27 分钟", needsMe: true, demo: [5], dwell: [0.45, 70.8, 0.1, 0], returns: 0 },
    { id: "VTX-26", wf: "default", wfStep: "review", title: "对比 Gitea 与 GitLab 项目清单并分析双向同步可行性", src: "chat", requester: "wl", tags: ["平台"], state: "wait",
      baton: "等 wanglin 确认", sub: "结果已就绪 · 2 天 19 小时", lateSub: true, kind: "问答", foot: "单次问答 · 不走工序", wait: "2 天 19 小时", runs: "2 次 · 7 分钟", dwell: [0.3, 67, 0.1, 0], returns: 0 },
    { id: "VTX-27", wf: "default", wfStep: "review", title: "验证公司内网 ONES Wiki 连通性并概括指定页面", src: "chat", requester: "wl", tags: ["ONES"], state: "wait",
      baton: "等 wanglin 确认", sub: "结果已就绪 · 2 天 19 小时", lateSub: true, kind: "问答", foot: "单次问答 · 不走工序", wait: "2 天 19 小时", runs: "2 次 · 3 分钟", dwell: [0.2, 67, 0, 0], returns: 0 },

    // ---- Harness 研发流程 ----
    { id: "VTX-34", wf: "harness", wfStep: "req", title: "提取接口对接：拿到特征树与参数", src: "manual", requester: "jq", tags: ["迭代 1"], state: "running", agent: "design",
      baton: "方案设计智能体 · 运行中 12 分钟", sub: "最后工具：读取接口文档", kind: "工序", step: { done: 0, marks: { 0: "cur" } }, wait: "12 分钟", runs: "1 次进行中", dwell: [0.2, 0, 0, 0.1], returns: 0 },
    { id: "VTX-35", wf: "harness", wfStep: "design", title: "中间表示定义（特征 / 参数 / 约束）", src: "manual", requester: "jq", tags: ["迭代 1"], state: "idle", agent: "design",
      baton: "方案设计完成 · 队长在收方案确认", sub: "已等 6 小时", kind: "工序", step: { done: 1, marks: { 1: "wait" } }, wait: "6 小时", runs: "3 次 · 58 分钟", dwell: [2.1, 6, 0.3, 0.2], returns: 0,
      mention: { by: "design", text: "方案引用了你负责的接口约定，请确认是否沿用", ago: "6 小时" } },
    { id: "VTX-14", wf: "harness", wfStep: "design", title: "插件二开流水线迁移方案", src: "manual", requester: "lg", tags: ["插件二开"], state: "blocked", agent: "design",
      baton: "阻塞 · 方案已出，迁移范围待确认", sub: "等 ligang 确认 · 2 天 23 小时", lateSub: true, kind: "工序", step: { done: 1, marks: { 1: "wait" } }, wait: "2 天 23 小时", runs: "4 次 · 27 分钟", dwell: [1.6, 69.5, 0.3, 0.1], returns: 2,
      mention: { by: "leader", text: "迁移范围里的前端部分请你补充", ago: "1 天 4 小时" } },
    { id: "VTX-31", wf: "harness", wfStep: "design", title: "分析参数化建模代码，输出提速优化点清单", src: "chat", requester: "ch", tags: ["转换"], prio: true, state: "wait", agent: "design",
      baton: "等 chenhao 确认方案", sub: "方案设计智能体已交付 · 确认后进开发", kind: "工序", step: { done: 1, marks: { 1: "wait" } }, wait: "1 小时", runs: "2 次 · 34 分钟", dwell: [1.1, 1, 0.2, 0.1], returns: 0 },
    { id: "VTX-36", wf: "harness", wfStep: "dev", title: "读取器跑通：读入首批带参样本", src: "manual", requester: "zl", tags: ["迭代 1"], goal: true, state: "running", agent: "dev",
      baton: "开发管理智能体 · 运行中 23 分钟", sub: "最后工具：运行回归", kind: "工序", step: { done: 2, marks: { 2: "cur" } }, wait: "23 分钟", runs: "4 次 · 1 小时 12 分", demo: [3, 4], dwell: [0.32, 0, 0, 0.07], returns: 0 },
    { id: "VTX-38", wf: "harness", wfStep: "test", title: "转换最小产线：回归集 v0", src: "manual", requester: "zl", tags: ["迭代 1"], goal: true, state: "failed", agent: "test",
      baton: "测试验收智能体 · 运行失败", sub: "回归 2/37 未通过 · 1 小时前", acts: ["查看报告"], kind: "工序", step: { done: 3, marks: { 3: "fail" } }, wait: "1 小时", runs: "4 次 · 3 小时 15 分", relay: true, dwell: [3.25, 5.25, 21.2, 0.3], returns: 1,
      mention: { by: "test", text: "回归 2 项未通过，涉及预览页的厚度标注，请你看一下", ago: "1 小时" } },
    { id: "VTX-39", wf: "harness", wfStep: "audit", title: "Gitea → GitLab 双向同步：失败重试", src: "manual", requester: "wl", tags: ["迭代 1"], state: "running", agent: "audit",
      baton: "代码审计智能体 · 运行中 4 分钟", sub: "已检查 6/14 个文件 · 本次选择了审计", kind: "工序", step: { done: 4, marks: { 4: "cur" } }, wait: "4 分钟", runs: "2 次 · 9 分钟", dwell: [0.4, 0, 0, 0.05], returns: 0 },
    { id: "VTX-37", wf: "harness", wfStep: "review", title: "号池看板接入统一网关", src: "manual", requester: "zq", tags: ["迭代 1"], state: "wait",
      baton: "验收通过 · 等 zhangqi 确认合入", sub: "已等 2 小时 · 确认后进代码合并", kind: "工序", step: { done: 4, marks: { 4: "skip" } }, wait: "2 小时", runs: "5 次 · 3 小时 5 分", dwell: [4.8, 2, 0.5, 0.3], returns: 0 },
    { id: "VTX-40", wf: "harness", wfStep: "merge", title: "合入 Gitea PR #7：中间表示序列化", src: "manual", requester: "jq", tags: ["转换"], state: "running", agent: "merge",
      baton: "代码合并智能体 · 运行中 3 分钟", sub: "最后工具：检查评审状态 · 跳过审计", kind: "工序", step: { done: 3, marks: { 4: "skip", 5: "cur" } }, wait: "3 分钟", runs: "7 次 · 4 小时", dwell: [5.2, 0.5, 0.4, 0.3], returns: 1 },
  ];
  for (const t of TASKS) {
    if (!t.priority) t.priority = t.prio ? "high" : t.state === "backlog" ? "low" : "medium";
  }

  // 近 7 天（12-01 到 12-07）每天结束时，停在各道工序上的任务数。最后一列是今天，和 TASKS 对得上。
  // 「已完成」一行不是存量，是当天完成的数量。
  const DAYS7 = ["12-01", "12-02", "12-03", "12-04", "12-05", "12-06", "12-07"];
  const FLOW = {
    harness: {
      backlog: [3, 3, 4, 4, 4, 4, 0], todo: [1, 0, 2, 1, 0, 1, 0], req: [2, 1, 1, 0, 1, 1, 1], design: [1, 2, 3, 4, 4, 5, 3],
      dev: [2, 3, 2, 3, 4, 3, 1], test: [1, 1, 0, 2, 1, 2, 1], audit: [0, 1, 0, 0, 1, 0, 1], review: [4, 4, 5, 6, 6, 7, 1],
      merge: [1, 2, 1, 2, 1, 1, 1], done: [2, 2, 1, 0, 0, 0, 1],
    },
    default: {
      backlog: [2, 2, 2, 3, 3, 3, 2], todo: [0, 0, 1, 0, 0, 0, 0], prog: [1, 1, 2, 1, 2, 2, 2], review: [3, 3, 3, 4, 3, 3, 3], done: [1, 0, 0, 3, 0, 0, 0],
    },
  };

  const GLYPH = { leader: "队", req: "需", design: "案", dev: "开", audit: "审", test: "验", merge: "合", chief: "总" };
  const HUE = { leader: 255, req: 25, design: 30, dev: 130, audit: 45, test: 200, merge: 280, chief: 255 };
  const A = (k) => `<span class="av" style="--h:${HUE[k] ?? 0}" title="${AGENTS[k].n}">${GLYPH[k] ?? AGENTS[k].n.slice(0, 1)}</span>`;
  const P = (k) => `<span class="av p" title="${PEOPLE[k]}">${PEOPLE[k][0]}</span>`;
  const I = (id, cls = "sm") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
