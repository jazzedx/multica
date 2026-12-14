/**
 * Workspace-level workbench entry copy. Chinese constants per the project
 * rule: fork UI copy does not take part in i18n.
 */
export const WORKBENCH_COPY = {
  loading: "正在打开九工位工作台…",
  loadFailed: "九工位工作台数据加载失败，请刷新后重试。",
  notSeeded: "当前工作区尚未播种九工位流水线，请先在项目管理中初始化。",
  noRoot: "九工位流水线已就绪，但还没有根需求项。创建后即可进入工作台。",
  start: "创建根需求项",
  createFailed: "创建失败：",
} as const;
