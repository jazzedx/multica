import { describe, expect, it } from "vitest";
import {
  ANALYSIS_FENCE_LANGUAGE,
  analysisFingerprint,
  buildAnalysisRequest,
  formatAnalysisPackage,
  latestAnalysis,
  normalizeAnalysisPackage,
  parseAnalysisPackage,
  parseAnalysisPackages,
  stripAnalysisPackages,
  type AnalysisPackage,
} from "./mika-analysis";

const PKG: AnalysisPackage = {
  goal: "支持供应商资质线上审核",
  scope: ["供应商自助上传资质", "审核员在线复核"],
  exclusions: ["不对接工商外部 API"],
  deliverables: ["资质审核页面", "审核记录文档"],
  acceptance: ["上传后 1 个工作日内可复核", "退回原因必填"],
  openQuestions: ["黑名单是否一期接入"],
};

function replyWith(pkg: unknown, before = "我理解的需求分析如下。", after = "请确认以上理解。") {
  return `${before}\n\n\`\`\`analysis-package\n${JSON.stringify(pkg, null, 2)}\n\`\`\`\n\n${after}`;
}

describe("mika-analysis", () => {
  it("解析 Mika 回复中的 analysis-package 代码块", () => {
    const reply = `## 需求理解\n先对齐三个问题...\n\n\`\`\`${ANALYSIS_FENCE_LANGUAGE}\n${JSON.stringify(PKG)}\n\`\`\`\n\n请确认。`;
    expect(parseAnalysisPackage(reply)).toEqual(PKG);
    expect(parseAnalysisPackages(reply)).toEqual([PKG]);
  });

  it("接受带中文键与缺失列表的对象，但拒绝缺少目标或类型错误的对象", () => {
    const chinese = normalizeAnalysisPackage({
      目标: "缩短审核周期",
      范围: ["线上提交"],
      排除项: ["线下邮寄"],
      交付物: ["审核台"],
      验收标准: ["周期缩短到 1 天"],
      待确认项: ["是否需要短信通知"],
    });
    expect(chinese).toEqual({
      goal: "缩短审核周期",
      scope: ["线上提交"],
      exclusions: ["线下邮寄"],
      deliverables: ["审核台"],
      acceptance: ["周期缩短到 1 天"],
      openQuestions: ["是否需要短信通知"],
    });
    expect(normalizeAnalysisPackage({ goal: "", scope: [] })).toBeNull();
    expect(normalizeAnalysisPackage({ goal: "有目标", scope: "不是数组" })).toBeNull();
    expect(normalizeAnalysisPackage({ 目标: "只有目标" })).toEqual({
      goal: "只有目标",
      scope: [],
      exclusions: [],
      deliverables: [],
      acceptance: [],
      openQuestions: [],
    });
    expect(normalizeAnalysisPackage(null)).toBeNull();
  });

  it("回复里没有分析包或代码块不是合法 JSON 时返回 null，不伪造分析包", () => {
    expect(parseAnalysisPackage("好的，我先追问：这个需求的目标用户是谁？")).toBeNull();
    expect(parseAnalysisPackage("```analysis-package\n{not json}\n```")).toBeNull();
    expect(parseAnalysisPackage("```analysis-package\n{}\n```")).toBeNull();
    expect(parseAnalysisPackage('```json\n{"unrelated": true}\n```')).toBeNull();
  });

  it("多段回复里取最后一个合法分析包，并支持裸 json 代码块", () => {
    const first = { goal: "旧目标", scope: [] };
    const second = { goal: "新目标", scope: ["范围 A"] };
    const reply = [
      "初次分析：",
      "```analysis-package",
      JSON.stringify(first),
      "```",
      "根据你的补充修订如下：",
      "```json",
      JSON.stringify(second),
      "```",
    ].join("\n");
    expect(parseAnalysisPackage(reply)).toEqual({
      goal: "新目标",
      scope: ["范围 A"],
      exclusions: [],
      deliverables: [],
      acceptance: [],
      openQuestions: [],
    });
    expect(parseAnalysisPackages(reply)).toHaveLength(2);
  });

  it("展示给用户的文本去掉分析包代码块，但保留普通代码块与正文", () => {
    const reply = [
      "分析如下。",
      "```analysis-package",
      JSON.stringify(PKG),
      "```",
      "示例：",
      "```ts",
      "const a = 1;",
      "```",
      "请确认。",
    ].join("\n");
    const visible = stripAnalysisPackages(reply);
    expect(visible).not.toContain("analysis-package");
    expect(visible).not.toContain("供应商资质线上审核");
    expect(visible).toContain("const a = 1;");
    expect(visible).toContain("请确认。");
    expect(visible).toContain("分析如下。");
  });

  it("修订后的分析包指纹变化，同样的内容指纹稳定", () => {
    const revised: AnalysisPackage = { ...PKG, scope: [...PKG.scope, "审核结果回写"] };
    expect(analysisFingerprint(PKG)).toBe(analysisFingerprint({ ...PKG }));
    expect(analysisFingerprint(revised)).not.toBe(analysisFingerprint(PKG));
  });

  it("从对话历史里取最新一条助手回复的分析包", () => {
    const messages = [
      { id: "m1", role: "user", content: PKG.goal },
      { id: "m2", role: "assistant", content: replyWith({ goal: "第一版", scope: ["A"] }) },
      { id: "m3", role: "user", content: "再补充一点" },
      { id: "m4", role: "assistant", content: replyWith(PKG) },
      { id: "m5", role: "user", content: replyWith({ goal: "用户伪造的包", scope: [] }) },
    ];
    const finding = latestAnalysis(messages);
    expect(finding?.pkg).toEqual(PKG);
    expect(finding?.messageId).toBe("m4");
    expect(finding?.fingerprint).toBe(analysisFingerprint(PKG));
    expect(latestAnalysis([messages[0]!])).toBeNull();
  });

  it("分析请求包含真实需求正文、真实阶段与约定格式，且声明确认前不派发", () => {
    const prompt = buildAnalysisRequest({
      identifier: "MULT-144",
      title: "协同工作台改造",
      description: "下方整块是 Mika 聊天，顶部呈现阶段。",
      stages: [{ title: "需求澄清/拆分(UED按需)" }, { title: "开发方案设计" }],
    });
    expect(prompt).toContain("MULT-144");
    expect(prompt).toContain("协同工作台改造");
    expect(prompt).toContain("下方整块是 Mika 聊天，顶部呈现阶段。");
    expect(prompt).toContain("1. 需求澄清/拆分(UED按需)");
    expect(prompt).toContain("2. 开发方案设计");
    expect(prompt).toContain("analysis-package");
    expect(prompt).toContain("不要派发或执行任务");
    const emptyBody = buildAnalysisRequest({
      identifier: "MULT-1",
      title: "空正文",
      description: null,
      stages: [],
    });
    expect(emptyBody).toContain("需求正文为空");
    expect(emptyBody).toContain("暂无阶段");
  });

  it("格式化分析包时列出所有字段，空列表写未提及", () => {
    const markdown = formatAnalysisPackage(PKG);
    expect(markdown).toContain("### 目标\n支持供应商资质线上审核");
    expect(markdown).toContain("### 范围与边界\n- 供应商自助上传资质\n- 审核员在线复核");
    expect(markdown).toContain("### 排除项\n- 不对接工商外部 API");
    expect(markdown).toContain("### 验收标准\n- 上传后 1 个工作日内可复核");
    const sparse = formatAnalysisPackage({ ...PKG, exclusions: [], openQuestions: [] });
    expect(sparse).toContain("### 排除项\n- 未提及");
    expect(sparse).toContain("### 待确认项\n- 未提及");
  });
});
