import type { StageKey, StageState } from "./stage-model";

/**
 * Cockpit copy. Chinese constants on purpose: the customization rules keep
 * fork UI out of the i18n namespaces, and the package's lint rule only allows
 * text through constants like these (`{COCKPIT_COPY.x}`), never as JSX text.
 */
export const COCKPIT_COPY = {
  title: "研发流水线",
  loading: "正在加载流水线",
  loadError: "流水线数据加载失败",
  retry: "重试",
  separator: "·",
  noValue: "—",
  empty: {
    title: "这个工作区还没有研发流水线",
    body: "新建工作区时会自动播种五阶段研发流水线；老工作区需要先由管理员回填，回填后刷新本页即可看到。",
  },
  metrics: {
    active: "进行中任务",
    activeHint: "在流水线里、还没进入终列",
    aiRunning: "AI 执行中",
    aiRunningHint: "有智能体任务正在跑",
    waiting: "等待人类",
    waitingHint: "停在门禁列等人处理",
    deliveredToday: "今日已交付",
    deliveredTodayHint: "终列任务最后更新在今天",
    medianCycle: "中位周期",
    medianCycleHint: "已交付任务「最后更新时间 − 创建时间」的中位数；平台没有记录进入终列的时间，这里用最后更新时间近似",
    underMinute: "不足 1 分钟",
    unit: { day: "天", hour: "小时", minute: "分" },
  },
  stage: {
    title: "阶段",
    inFlight: "在跑",
    running: "阶段内进行中",
    waiting: "卡在门禁等人类",
    done: "已完成",
    idle: "未派发",
    selected: "选中任务所在阶段",
    names: {
      baseline: "确认基线",
      build: "AI 设计开发",
      verify: "独立验证与候选",
      acceptance: "人类业务验收",
      release: "发布与反馈",
    } satisfies Record<StageKey, string>,
  },
  queue: {
    title: "任务队列",
    subtitle: "按最近活动排序，只列出已经进入流水线阶段的任务",
    onlyMine: "只看我的待办",
    mineCount: "需要你处理",
    empty: "流水线里还没有任务",
    emptyMine: "没有需要你处理的任务",
    truncated: "只显示最近活动的 {shown} 条，共 {total} 条",
    aiRunning: "AI 执行中",
    selected: "已选中",
    openIssue: "打开任务详情",
  },
  approve: {
    title: "门禁审批",
    empty: "在左侧选择一个任务，查看它的阶段与门禁",
    notGate: "这个任务不在门禁列上，不需要审批",
    noNext: "这个门禁后面没有下一列，无法在这里流转",
    from: "当前列",
    to: "下一列",
    handler: "交给",
    unassigned: "未指派",
    action: "审批通过",
    pending: "正在流转",
    dialogTitle: "确认审批通过",
    dialogDescription: "任务会流转到下一列，并派发给该列的执行者",
    confirm: "确认流转",
    cancel: "取消",
    previewError: "读取流转预览失败",
    writeError: "流转失败，请重试",
    stopRuns: "同时停止上一阶段执行者还在跑的任务",
    brief: "下一阶段收到的指令",
    noBrief: "这一列没有额外指令",
  },
} as const;

export const STAGE_STATE_COPY: Record<StageState, string> = {
  running: COCKPIT_COPY.stage.running,
  waiting: COCKPIT_COPY.stage.waiting,
  done: COCKPIT_COPY.stage.done,
  idle: COCKPIT_COPY.stage.idle,
};
