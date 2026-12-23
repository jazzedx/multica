/**
 * Every string the requirement start page shows. The customization does not
 * take part in i18n (project rule): the copy lives here as Chinese constants
 * so the components hold no literal text.
 */
export const PIPELINE_COPY = {
  start: {
    title: "启动需求",
    description:
      "填写主题与已知信息，页面会创建调研简报与需求项 Issue，并打开人机协同工作台；需求按工作区配置的自定义流水线推进。",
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
      materials: "访谈纪要、线上数据、竞品链接…… 工位1 的 Researcher 会先读这些材料",
    },
    submit: "创建并进入工作台",
    submitting: "正在创建…",
    notSeeded: "当前工作区尚未播种需求管理默认值（需求池 / 调研 / PRD 目录），无法创建需求项。",
    noPipeline:
      "当前工作区还没有可用的自定义流水线（非 Default 的工作流，且有项目绑定它），无法启动需求。",
    failed: "操作失败：",
  },
  priority: {
    urgent: "紧急",
    high: "高",
    medium: "中",
    low: "低",
    none: "无",
  },
} as const;
