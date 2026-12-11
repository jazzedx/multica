/**
 * Canvas copy. Chinese constants on purpose: the customization rules keep fork
 * UI out of the i18n namespaces, and the package's lint rule only allows text
 * through constants like these (`{CANVAS_COPY.x}`), never as JSX text.
 */
export const CANVAS_COPY = {
  title: "协作画布",
  subtitle: "只画这个任务上真实跑过的执行者，以及它当前所在列的处理者",
  loading: "正在加载协作数据",
  noIssue: "在左侧选择一个任务，查看谁在做什么",
  empty: "这个任务还没有执行记录，也没有可以交接的处理者",
  arrow: "→",
  colon: "：",
  lane: {
    current: "任务所在列",
  },
  handoff: "交接",
  rework: "返工",
  reworkCount: "{count} 次",
  action: {
    title: "当前动作",
    hint: "点击节点查看它的当前动作",
    none: "暂无动作记录",
    fromRun: "来自最近一次运行",
    fromComment: "来自任务评论",
  },
  /** What a participant is doing on this issue. */
  state: {
    running: "运行中",
    queued: "排队中",
    failed: "失败",
    cancelled: "已取消",
    completed: "已完成",
    waiting: "等待处理",
    idle: "尚未开始",
  },
  /** The squad's real-time judgement of a member, or workspace presence. */
  live: {
    working: "工作中",
    queued: "排队中",
    idle: "空闲",
    offline: "离线",
    unstable: "连接不稳定",
    archived: "已归档",
  },
} as const;
