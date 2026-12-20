/** The customization does not take part in i18n (project rule). */
export const FLOWPILOT_COPY = {
  title: "流水线护栏",
  invalidResponse: "护栏状态返回内容无法识别",
  labelsTitle: "标签",
  milestone: (name: string) => `Milestone：${name}`,
  labelNames: {
    needs_ui: "needs-ui",
    needs_db_migration: "needs-db-migration",
    biz_approved: "biz-approved",
    need_human_help: "need-human-help",
  },
  labels: {
    needs_ui: "需要 UED",
    needs_db_migration: "需要 SQL 迁移",
    biz_approved: "业务已审核",
    need_human_help: "需要人工介入",
  },
  breakerTitle: "打回熔断",
  breakerCount: (returns: number, limit: number) => `Code Review 退回 ${returns} / ${limit}`,
  breakerOk: (remaining: number) => `还可打回 ${remaining} 次`,
  breakerTripped: "已达上限，Issue 已挂 need-human-help，等待人工介入",
  acceptanceTitle: "业务验收包",
  acceptanceMissing: "QA 尚未输出业务验收包",
  acceptanceComplete: "验收包齐备",
  acceptanceIncomplete: "验收包缺少字段",
  requirement: "关联需求",
  branch: "测试分支",
  previewUrl: "预览地址",
  summary: "变更摘要",
  evidenceTitle: "验证证据",
  evidenceChecked: "已核验",
  evidenceUnchecked: "未核验",
  guide: "操作指引",
  batchTitle: "Milestone 批次",
  batchStates: {
    waiting: "等待批次内其余任务就绪",
    ready: "整批已就绪，可统一合入 main",
    released: "整批已上线",
  },
  batchProgress: (ready: number, total: number) => `就绪 ${ready} / ${total}`,
  batchWaitingTitle: "尚未就绪",
  wakeupsTitle: "唤醒规则",
  wakeupStatuses: {
    active: "已生效",
    missing: "待补齐",
    label_missing: "工作区缺少标签",
    agent_missing: "工作区缺少 Agent",
  },
  sync: "补齐护栏",
  syncing: "处理中…",
  syncResult: (created: number, attached: boolean) => {
    const parts: string[] = [];
    if (created > 0) parts.push(`新建 ${created} 条唤醒规则`);
    if (attached) parts.push("已挂 need-human-help");
    return parts.length > 0 ? `护栏已更新：${parts.join("，")}` : "护栏已是最新";
  },
  syncErrors: "部分规则未创建",
};
