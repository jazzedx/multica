// 流水线看板的示例数据。
//
// 哪些是真实的、哪些是示意：
//   - 近 7 天（12-02 到 12-09）的三个合并请求、8 次提交、作者，是 2026-12-09 从线上读到的真实值。
//   - 近 30 天的其余部分按同样的节奏补足，是示意数据，用来展示页面的结构和表达方式。
//   - 作者账号是线上的真实账号名（vertex-agent、liaozijie、chenwei01）；没有用化名，因为这些都是代码里的署名。
//   - 仓库范围按 pipeline-board-data.zh.md 的决定：汇总只统计聚合仓；multica 单独一行；内网的归档仓不显示。
//
// 时间统一用 ISO 字符串，和 Gitea 接口返回的一致。看板按查看者的时区显示。

// 汇总只统计这一个仓库：产品代码的聚合仓，走流水线的 PR 都合到这里。
const PIPELINE_REPO = { owner: "Vertex-Harness", name: "ps-vertex-solution", label: "ps-vertex-solution" };

// 工具自身的开发。单独显示一行提交数，不并入产品产出。
const TOOL_REPOS = [{ owner: "Vertex-Harness", name: "multica", label: "multica", note: "工具自身的开发" }];

// 一个任务编号是否出现在 PR 的标题、正文或分支名里。出现在这三处之一，Webhook 就会把它关联到任务。
// 这是平台现有的规则（见 pipeline-board-data.zh.md 2.3）。
const TASK_ID = /VTX-\d+/i;

// 已合入的合并请求。waitHours 是「创建到合入」的时长，用来算平均合入用时。
// add / del 是这个合并请求的新增、删除行数（Gitea 接口的 additions / deletions）。只在清单的每一行显示，不汇总、不排名。
//
// 编号的约定：
//   #1 ～ #3   线上的真实编号（12-02、12-04 的三次合入），标题、作者、时间都是真实值。
//   #21 ～ #28 示意数据，按合入时间从早到晚递增。故意用大一点的号，和真实编号分开，一眼能看出哪些是示意。
const MERGED = [
  { number: 3, title: "VTX-17 【chore】部署配置开启执行器离线状态监测", author: "vertex-agent", branch: "chenwei01/fix-actor-status-monitor", createdAt: "2026-12-04T08:52:00+08:00", mergedAt: "2026-12-04T09:31:00+08:00", waitHours: 0.65, task: "VTX-17", byAgent: true, real: true, add: 4, del: 4 },
  { number: 2, title: "VERT-33019 【chore】新增 harness07 同步脚本（pnpm sync:harness07）", author: "liaozijie", branch: "chore/harness07-sync-script", createdAt: "2026-12-02T08:40:00+08:00", mergedAt: "2026-12-02T09:03:00+08:00", waitHours: 0.38, task: null, byAgent: false, real: true, add: 8719, del: 887, note: "标题里是 ONES 编号，关联不到任务" },
  { number: 1, title: "chore: 同步 ps-vertex-webs 至内网 main cdd42723（2026-12-02）", author: "liaozijie", branch: "sync/webs-20261202", createdAt: "2026-12-02T08:10:00+08:00", mergedAt: "2026-12-02T08:25:00+08:00", waitHours: 0.25, task: null, byAgent: false, real: true, add: 6217, del: 1830 },
  // ---- 以下为示意数据，补足近 30 天。按合入时间从早到晚。 ----
  { number: 21, title: "VTX-02 读取器跑通：读入首批带参样本", author: "vertex-agent", branch: "agent/VTX-02-reader", createdAt: "2026-11-11T13:40:00+08:00", mergedAt: "2026-11-12T10:25:00+08:00", waitHours: 20.75, task: "VTX-02", byAgent: true, add: 412, del: 38 },
  { number: 22, title: "VTX-03 参数化建模：提速优化点清单", author: "chenwei01", branch: "feat/param-speedup", createdAt: "2026-11-10T09:15:00+08:00", mergedAt: "2026-11-13T17:05:00+08:00", waitHours: 79.8, task: "VTX-03", byAgent: false, add: 268, del: 141 },
  { number: 23, title: "同步 ps-vertex-webs 至内网 main（2026-11-14）", author: "liaozijie", branch: "sync/webs-20261114", createdAt: "2026-11-14T08:05:00+08:00", mergedAt: "2026-11-14T08:30:00+08:00", waitHours: 0.4, task: null, byAgent: false, add: 5904, del: 1206 },
  { number: 24, title: "VTX-11 提取接口对接：拿到特征树与参数", author: "vertex-agent", branch: "agent/VTX-11-extract", createdAt: "2026-11-16T08:45:00+08:00", mergedAt: "2026-11-17T15:30:00+08:00", waitHours: 30.75, task: "VTX-11", byAgent: true, add: 736, del: 92 },
  { number: 25, title: "VTX-08 约束求解：草图约束最小用例", author: "vertex-agent", branch: "agent/VTX-08-sketch", createdAt: "2026-11-12T10:20:00+08:00", mergedAt: "2026-11-18T09:55:00+08:00", waitHours: 143.6, task: "VTX-08", byAgent: true, add: 1530, del: 404 },
  { number: 26, title: "VTX-19 中间表示定义（特征 / 参数 / 约束）", author: "chenwei01", branch: "feat/ir-definition", createdAt: "2026-11-20T14:00:00+08:00", mergedAt: "2026-11-24T10:40:00+08:00", waitHours: 92.7, task: "VTX-19", byAgent: false, add: 1184, del: 263 },
  { number: 27, title: "VTX-23 转换组件：DXF 读取最小闭环", author: "vertex-agent", branch: "agent/VTX-23-dxf", createdAt: "2026-11-25T09:30:00+08:00", mergedAt: "2026-11-26T11:10:00+08:00", waitHours: 25.7, task: "VTX-23", byAgent: true, add: 495, del: 61 },
  { number: 28, title: "VTX-26 号池看板接入统一网关", author: "vertex-agent", branch: "agent/VTX-26-gate", createdAt: "2026-11-28T10:05:00+08:00", mergedAt: "2026-11-30T16:20:00+08:00", waitHours: 54.25, task: "VTX-26", byAgent: true, add: 866, del: 178 },
];

// 未合入的合并请求，按创建时间从早到晚。这是流水线看板上唯一「需要有人行动」的部分。
// #31 ～ #34 是示意数据。
const OPEN = [
  { number: 31, title: "fix: 号池看板偶发空白", author: "chenwei01", branch: "fix/pool-blank", createdAt: "2026-12-05T11:00:00+08:00", task: null, byAgent: false, state: "open", blocked: null, add: 36, del: 12 },
  { number: 32, title: "VTX-38 转换最小产线：回归集 v0", author: "vertex-agent", branch: "agent/VTX-38-regress", createdAt: "2026-12-07T13:52:00+08:00", task: "VTX-38", byAgent: true, state: "open", blocked: "回归 2/37 未通过", add: 207, del: 95 },
  { number: 33, title: "VTX-40 合入 Gitea PR #7：中间表示序列化", author: "vertex-agent", branch: "agent/VTX-40-ir", createdAt: "2026-12-07T15:20:00+08:00", task: "VTX-40", byAgent: true, state: "open", blocked: "等评审通过", add: 642, del: 118 },
  { number: 34, title: "VTX-41 同步 Gitea PR #12 到 GitLab", author: "vertex-agent", branch: "agent/VTX-41-sync", createdAt: "2026-12-08T09:10:00+08:00", task: "VTX-41", byAgent: true, state: "open", blocked: "运行时离线，排队中", add: 3110, del: 842 },
];

// 每天的提交与合入次数，近 30 天。格式：[日期, 提交总数, 合入数, { 作者: 当天提交数 }]。
// 12-02 之后是真实值（12-02 的 3 次提交、2 次合入都是 liaozijie；12-04 的 3 次提交里 1 次是合并提交）；
// 之前按节奏补足。每天各作者的提交数之和等于当天的提交总数，贡献表直接从这里算，不另外维护一份。
const DAILY = [
  ["11-10", 3, 0, { "chenwei01": 2, "vertex-agent": 1 }], ["11-11", 7, 0, { "vertex-agent": 6, "chenwei01": 1 }], ["11-12", 5, 1, { "vertex-agent": 4, "chenwei01": 1 }], ["11-13", 4, 1, { "chenwei01": 3, "vertex-agent": 1 }], ["11-14", 2, 1, { liaozijie: 2 }], ["11-15", 0, 0, {}], ["11-16", 0, 0, {}],
  ["11-17", 6, 1, { "vertex-agent": 5, liaozijie: 1 }], ["11-18", 5, 1, { "vertex-agent": 4, "chenwei01": 1 }], ["11-19", 0, 0, {}], ["11-20", 3, 0, { "chenwei01": 2, "vertex-agent": 1 }], ["11-21", 0, 0, {}], ["11-22", 0, 0, {}], ["11-23", 0, 0, {}],
  ["11-24", 4, 1, { "chenwei01": 2, "vertex-agent": 2 }], ["11-25", 5, 0, { "vertex-agent": 4, liaozijie: 1 }], ["11-26", 8, 1, { "vertex-agent": 6, "chenwei01": 2 }], ["11-27", 0, 0, {}], ["11-28", 0, 0, {}], ["11-29", 0, 0, {}], ["11-30", 6, 1, { "vertex-agent": 5, liaozijie: 1 }],
  ["12-01", 0, 0, {}], ["12-02", 3, 2, { liaozijie: 3 }], ["12-03", 2, 0, { "vertex-agent": 1, "chenwei01": 1 }], ["12-04", 3, 1, { liaozijie: 1, "chenwei01": 1, "vertex-agent": 1 }], ["12-05", 0, 0, {}], ["12-06", 0, 0, {}], ["12-07", 0, 0, {}], ["12-08", 0, 0, {}], ["12-09", 0, 0, {}],
];

// 作者的显示名。三个账号都是线上的真实署名；提交数和合入数从上面的每日数据和合并请求列表算出来，不在这里写。
const PIPELINE_PEOPLE = {
  "vertex-agent": { label: "代码合并智能体", isAgent: true },
  "chenwei01": { label: "陈伟", isAgent: false },
  "liaozijie": { label: "廖子杰", isAgent: false },
};

// 提交记录，只保留最近的一页用来看「异常大提交」。attribution 的三个取值见 pipeline-board-data.zh.md 2.1。
const RECENT_COMMITS = [
  { sha: "208852e", subject: "Merge pull request 'VTX-17 【chore】部署配置开启执行器离线状态监测' (#3)", author: "vertex-admin", committedAt: "2026-12-04T09:31:00+08:00", additions: 4, deletions: 4, attribution: "unattributed" },
  { sha: "6d88d26", subject: "VTX-17 【chore】部署配置开启执行器离线状态监测", author: "chenwei01", committedAt: "2026-12-04T09:10:00+08:00", additions: 4, deletions: 4, attribution: "unattributed", task: "VTX-17" },
  { sha: "2b0a9c1", subject: "VERT-33019 【chore】新增 harness07 同步脚本", author: "liaozijie", committedAt: "2026-12-02T08:55:00+08:00", additions: 8719, deletions: 887, attribution: "unattributed" },
  { sha: "cdd4272", subject: "chore: 同步 ps-vertex-webs 至内网 main", author: "liaozijie", committedAt: "2026-12-02T08:15:00+08:00", additions: 6217, deletions: 1830, attribution: "unattributed" },
];

// 工具仓库近 30 天的提交数。真实值：multica 近 7 天 100 次。
const TOOL_COMMITS_30D = 312;

// 迭代的起止。依赖 VERT-33046 定下迭代的用法，这里是示意。
const SPRINT = { name: "V100R001B110", start: "2026-12-01", end: "2026-12-31" };


// 上一个同样长度的周期里，已合入合并请求的平均合入用时（小时）。用来给「平均合入用时」加参照：
// 这个数是好是坏，要和上一周期比才看得出来。三个值都是示意，落地后由定时采集的历史数据算出来。
const PREV_AVG_WAIT = { "7d": 27.5, "30d": 52.2, sprint: 58 };

window.PIPELINE_DATA = { PIPELINE_REPO, TOOL_REPOS, TASK_ID, MERGED, OPEN, DAILY, PEOPLE: PIPELINE_PEOPLE, RECENT_COMMITS, TOOL_COMMITS_30D, SPRINT, PREV_AVG_WAIT };
