import type { RequirementLevel } from "../model";
import { CHAIN_STAGES } from "../stage-chain/model";
import type {
  DocStatus,
  FeatureDevState,
  ManagementPhase,
  ManagementPhaseFilter,
  ManagementSource,
} from "./model";

const STAGE_TABS = {
  all: "全部",
  ...Object.fromEntries(CHAIN_STAGES.map((stage) => [stage.key, stage.label])),
} as Readonly<Record<ManagementPhaseFilter, string>>;

const STAGE_LABELS = Object.fromEntries(
  CHAIN_STAGES.map((stage) => [stage.key, stage.label]),
) as Readonly<Record<ManagementPhase, string>>;

const STAGE_HINTS = Object.fromEntries(
  CHAIN_STAGES.map((stage) => [stage.key, stage.defaultNextAction]),
) as Readonly<Record<ManagementPhase, string>>;

/**
 * Chinese copy for the requirement management page. Custom UI copy stays as
 * constants instead of an i18n namespace.
 */
export const MANAGEMENT_COPY = {
  pageTitle: "需求管理",
  pageHint:
    "按 Epic → Feature/Story → 研发 Issue 汇总需求：Epic 来自调研工作台，文档工作台产出 Feature/Story，研发工作台由 Feature/Story 创建研发 Issue。",
  createEpic: "新建 Epic",
  manualOpen: "手工录入 Epic",
  manualTitle: "手工录入 Epic",
  manualHint:
    "直接录入一条 Epic 需求；会自动带上「需求」标签、需求层级 L0（Epic）与「## 来源追溯」，创建后出现在当前列表与所选项目的调研工作台。",
  manualTitleLabel: "Epic 标题",
  manualTitlePlaceholder: "简要描述要交付的需求",
  manualDescriptionLabel: "需求描述",
  manualDescriptionPlaceholder: "补充背景、目标与范围（可选）",
  manualProjectLabel: "归属项目",
  manualProjectPlaceholder: "请选择归属项目",
  manualProjectRequired: "请选择归属项目，否则调研工作台无法展示该 Epic。",
  manualSourceLabel: "来源",
  manualPriorityLabel: "重要度",
  manualCancel: "取消",
  manualCreate: "创建 Epic",
  manualCreating: "正在创建…",
  manualTitleRequired: "请填写 Epic 标题。",
  manualLabelMissing: "工作区缺少「需求」标签，请先完成需求管理初始化后再录入。",
  manualCreateFailed: "Epic 录入失败：",
  manualCreated: (id: string) => `已录入 Epic ${id}`,
  openDevWorkbench: "进入研发工作台",
  openResearchWorkbench: "进入调研工作台",
  loading: "正在加载需求…",
  loadFailed: "需求加载失败，请稍后重试",
  devIssuesLoadFailed: "研发 Issue 加载失败，仅展示需求层级与文档状态。",
  retry: "重试",
  notSeededTitle: "尚未初始化需求管理",
  notSeededHint: "当前工作区缺少「需求」标签，请先完成需求管理初始化后再查看。",
  emptyTitle: "还没有 Epic 需求",
  emptyHint: "Epic 来自调研工作台（AI 提炼草稿确认或手工输入）。先在调研工作台产出一个 Epic，它会出现在这里。",
  noMatch: "没有符合条件的需求",
  clearFilters: "清空筛选",
  hiddenNotice: "该需求已被当前筛选隐藏，详情仍然保留。",
  pageTruncated: (shown: number, total: number) => `已加载 ${shown} 条需求，服务端共 ${total} 条`,
  statsLabel: "需求统计",
  stats: {
    pending: "待创建 Issue",
    devIssues: "研发 Issue",
    devBreakdown: (progress: number, done: number) => `（进行中 ${progress} · 已完成 ${done}）`,
    blocked: "阻塞",
  },

  tabs: STAGE_TABS,
  tabsLabel: "按链路阶段筛选需求",

  filtersLabel: "需求筛选",
  searchLabel: "搜索需求",
  searchPlaceholder: "搜索 Epic / Feature / Story / Issue 编号或标题",
  projectLabel: "项目",
  projectAll: "全部项目",
  sourceLabel: "来源",
  sourceAll: "全部来源",
  priorityLabel: "优先级",
  priorityAll: "全部优先级",
  blockedLabel: "仅看阻塞",

  sources: {
    research: "调研工作台",
    manual: "手工输入",
    docs: "文档工作台",
    dev: "研发直接输入",
    unknown: "未知来源",
  } as Readonly<Record<ManagementSource, string>>,

  phases: STAGE_LABELS,
  phaseHints: STAGE_HINTS,

  devStates: {
    needs_docs: "待 PRD/UED 完成",
    no_issue: "待创建研发 Issue",
    in_dev: "研发中",
    blocked: "阻塞",
    done: "已交付",
  } as Readonly<Record<FeatureDevState, string>>,

  docStatus: {
    none: "未开始",
    draft: "草稿",
    confirmed: "已确认",
  } as Readonly<Record<DocStatus, string>>,
  docLabels: {
    prd: "PRD",
    ued: "UED",
    contract: "契约",
  },

  columns: {
    requirement: "需求 / 层级",
    progress: "当前进展",
    devIssues: "研发 Issue",
    updated: "更新 / 操作",
  },

  levelBadge: {
    L0: "Epic",
    L1: "Feature/Story",
    L2: "Task",
  } as Readonly<Record<RequirementLevel, string>>,
  expandEpic: (id: string) => `展开 ${id} 的子需求`,
  collapseEpic: (id: string) => `收起 ${id} 的子需求`,
  childCount: (count: number) => `${count} 个子需求`,
  noChildren: "尚未拆分 Feature/Story",
  goDocsSplit: "去文档工作台拆分",
  createIssue: "创建 Issue",
  viewDocs: "文档",
  viewDev: "研发",
  noDevIssue: "尚未创建",
  devIssueProgress: (total: number) => `已创建 ${total} 个 Issue`,
  projectUnset: "未归属项目",
  dash: "—",
  blockedBadge: "阻塞",
  updatedLabel: "更新时间",
  updatedAt: (date: string) => `更新于 ${date}`,

  detail: {
    title: "需求详情",
    chainTitle: "链路",
    chain: {
      epic: "Epic（调研工作台）",
      docs: "PRD / UED（文档工作台）",
      features: "Feature / Story",
      devIssues: "研发 Issue",
    },
    chainFeatures: (count: number) => `已产出 ${count} 条`,
    chainDevIssues: (count: number) => `${count} 个`,
    chainDone: "已完成",
    chainCurrent: "进行中",
    chainPending: "待开始",
    parentEpic: "父 Epic",
    traceTitle: "来源追溯",
    traceFields: {
      source: "业务来源",
      materials: "素材",
      knowledge: "知识条目",
      stageDocs: "阶段文档",
      feedback: "外部反馈",
      directInputBy: "工程师直接输入",
      note: "备注",
    },
    traceEmpty: "暂无来源追溯",
    traceBack: "回调研工作台",
    docsTitle: "文档与门禁",
    prdRefs: "PRD 条目",
    prdRefsEmpty: "未关联 PRD 条目",
    devIssueTitle: "研发 Issue 与流水线",
    devIssueEmpty: "尚未创建研发 Issue",
    devIssueEmptyHint:
      "在研发工作台由该 Feature/Story 创建 Multica Issue，进入项目绑定的研发流水线。",
    devIssueNeedsDocs: "PRD / UED 尚未确认，完成后才能创建研发 Issue。",
    workflowUnset: "未绑定工作流",
    timelineTitle: "时间线",
    timelineCreated: "需求创建",
    timelineUpdated: "最近更新",
    timelineIssueUpdated: "最近研发 Issue 更新",
    openResearch: "打开调研工作台",
    openDocs: "进入文档工作台",
    openDev: "进入研发工作台",
    createIssue: "创建研发 Issue",
  },
} as const;
