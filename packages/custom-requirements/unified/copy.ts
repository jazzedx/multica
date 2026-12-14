/**
 * Chinese copy for the unified pipeline page. Custom UI copy stays as
 * constants instead of an i18n namespace.
 */
export const UNIFIED_COPY = {
  loading: "正在读取统一研发流水线…",
  loadFailed: "统一研发流水线读取失败",
  notSeeded: "当前工作区还没有统一研发流水线。",
  gate: "人工门禁",
  agent: "智能体执行",
  emptyBlock: "这一块还没有列。",
  columnCount: (count: number) => `${count} 列`,
} as const;
