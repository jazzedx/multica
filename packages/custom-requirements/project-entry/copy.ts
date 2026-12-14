/**
 * The launch entry's copy. Like the rest of this package it does not take part
 * in i18n (project rule), so the Chinese strings live here as constants.
 */
export const PIPELINE_ENTRY_COPY = {
  launch: "启动需求流水线",
  launching: "正在启动…",
  loading: "正在确认…",
  failed: "启动失败：",
  rootsFailed: "无法确认是否已有根需求项：",
  workflowsFailed: "无法确认项目工作流：",
  projectFailed: "项目尚未加载，无法启动需求流水线。",
  separator: "：",
} as const;
