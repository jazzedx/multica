/**
 * Every string the pipeline pages show. The customization does not take part
 * in i18n (project rule): the copy lives here as Chinese constants so the
 * components hold no literal text.
 */
export const PIPELINE_COPY = {
  /** The full-width colon the labels are joined with. */
  separator: "：",
  /** Joins a gate's number and name, in gate titles and on the axis. */
  gateSeparator: " · ",
  hero: {
    badge: "智能体驱动 · 人工门禁",
    title: "需求流水线",
    subtitle: "调研 → PRD ∥ 交互草案 → UI 终稿 ∥ 4A 架构 → 特性拆分 → 需求拆解 → 覆盖率校验",
    description:
      "每个阶段由对应智能体产出产物，人工门禁把关；产物之间用 mention 互链，全程可追溯。",
  },
  diagram: {
    progress: "流水线进度",
    done: "已确认阶段",
    current: "当前阶段",
    allDone: "全部阶段已确认",
    executor: "执行",
    automatic: "平台自动校验",
    product: "产物",
    noProduct: "暂未登记",
    subIssues: "个子任务",
    features: "个一级特性",
    openProduct: "打开产物",
  },
  status: {
    pending: "未开始",
    dispatched: "已派发",
    delivered: "待门禁",
    approved: "已确认",
  },
  gate: {
    approved: "已通过",
    waiting: "待确认",
    locked: "未解锁",
  },
  action: {
    dispatch: "派发",
    sendBack: "退回重拆",
    sendBackNote: "退回意见",
    sendBackNotePlaceholder: "说明特性清单哪里不合格：粒度过粗、漏了场景、边界不清……",
    sendBackBlocked: "特性清单不合格：",
    dispatching: "派发中…",
    submitting: "提交中…",
    missingAgent: "工作区缺少智能体：",
    missingAgentHint: "，请指派后再派发（不会自动创建）",
    failed: "操作失败：",
  },
  start: {
    title: "启动需求流水线",
    description:
      "填写主题与已知信息，页面会创建调研简报与需求项 Issue，并把调研阶段派发给 Researcher。",
    fields: {
      title: "需求主题",
      targetUsers: "目标用户",
      scenario: "使用场景",
      source: "来源",
      priority: "优先级",
      targetVersion: "目标版本",
      materials: "人工材料",
    },
    placeholders: {
      title: "例如：导出报表",
      targetUsers: "例如：运营同学",
      scenario: "例如：每周一汇总上月数据",
      targetVersion: "例如：v2.4",
      materials: "访谈纪要、线上数据、竞品链接…… Researcher 会先读这些材料",
    },
    submit: "启动流水线",
    submitting: "正在创建…",
    notSeeded: "当前工作区尚未播种需求管理默认值（需求池 / 调研 / PRD 目录），无法启动流水线。",
    missingResearcher:
      "需求项与调研简报已创建，但工作区缺少 Researcher 智能体，调研阶段需要手动派发。",
    created: "流水线已启动",
    createdHint: "Researcher 已被触发，产出调研 Doc 后在需求项评论登记产物即可推进。",
    openPipeline: "打开流水线",
    openIssue: "打开需求项",
    openBrief: "打开调研简报",
  },
  priority: {
    urgent: "紧急",
    high: "高",
    medium: "中",
    low: "低",
    none: "无",
  },
  detail: {
    back: "返回启动页",
    requirement: "需求项",
    brief: "调研简报",
    products: "阶段产物",
    nextStep: "下一步",
    noNextStep: "五道门禁全部通过，覆盖率校验已收口。",
    features: {
      title: "特性清单",
      empty: "还没有一级特性子 Issue。",
      level: (depth: number) => `第 ${depth} 层`,
    },
    waiting: "等待智能体产出产物后，门禁按钮才会出现。",
    coverage: {
      title: "覆盖率校验",
      subIssues: "任务完成度",
      acceptance: "验收标准 ↔ 二级需求",
      requirementCoverage: "二级需求覆盖",
      allRequirementsCovered: "二级需求都已被验收标准覆盖。",
      noRequirements: "还没有二级需求：先在需求拆解阶段把特性拆成二级需求。",
      noPrd: "PRD 尚未登记，暂无验收标准可校验。",
      noCriteria: "PRD 里还没有验收标准清单。",
      done: "已完成",
      covered: "已覆盖",
      uncovered: "未覆盖",
      locate: "定位",
      progress: (done: number, total: number) => `${done} / ${total}`,
    },
  },
} as const;
