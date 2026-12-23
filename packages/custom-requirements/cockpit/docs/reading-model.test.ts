// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  artifactReadingProgress,
  buildArtifactReadingSections,
  sectionIdForTitle,
  shouldShowArtifactToc,
  summarizeTurnForTimeline,
} from "./reading-model";

describe("MULT-190 reading model", () => {
  it("extracts real markdown sections in order with levels, line indexes and snippets", () => {
    const content = [
      "- 项目：项目一",
      "",
      "## 正文",
      "",
      "## 第一章 背景",
      "背景说明。",
      "第二行说明。",
      "",
      "### 1.1 业务规则",
      "- 规则一：导出上限 5000 行",
      "",
      "## 第二章 验收",
      "验收说明。",
    ].join("\n");

    const sections = buildArtifactReadingSections(content);
    expect(sections.map((section) => section.title)).toEqual([
      "第一章 背景",
      "1.1 业务规则",
      "第二章 验收",
    ]);
    expect(sections.map((section) => section.level)).toEqual([2, 3, 2]);
    expect(sections.map((section) => section.lineIndex)).toEqual([4, 8, 11]);
    expect(sections[0]!.snippet).toBe("背景说明。");
    expect(new Set(sections.map((section) => section.id)).size).toBe(3);
  });

  it("ignores headings inside fenced code blocks, comments and the 正文 marker", () => {
    const content = [
      "<!-- # 注释里的标题 -->",
      "## 正文",
      "```md",
      "## 代码块里的示例标题",
      "```",
      "~~~",
      "### 另一个代码块标题",
      "~~~",
      "## 真实章节",
      "内容",
    ].join("\n");
    const sections = buildArtifactReadingSections(content);
    expect(sections.map((section) => section.title)).toEqual(["真实章节"]);
  });

  it("returns an empty directory when the artifact has no chapter structure", () => {
    expect(buildArtifactReadingSections("")).toEqual([]);
    expect(
      buildArtifactReadingSections(
        "- 编号：BIZ-001\n- 标题：门店补货流程\n- 内容：店长提交补货单\n",
      ),
    ).toEqual([]);
    expect(buildArtifactReadingSections("## 正文\n\n纯段落内容，没有二级标题。")).toEqual([]);
  });

  it("only shows the sticky directory for real multi-section artifacts", () => {
    const single = buildArtifactReadingSections("## 正文\n\n## 唯一章节\n内容");
    const multi = buildArtifactReadingSections("## 正文\n\n## 第一章\n内容\n## 第二章\n内容");
    expect(shouldShowArtifactToc([])).toBe(false);
    expect(shouldShowArtifactToc(single)).toBe(false);
    expect(shouldShowArtifactToc(multi)).toBe(true);
  });

  it("computes reading progress from the active section index", () => {
    expect(artifactReadingProgress(-1, 0)).toBe(0);
    expect(artifactReadingProgress(0, 1)).toBe(100);
    expect(artifactReadingProgress(0, 3)).toBe(0);
    expect(artifactReadingProgress(1, 3)).toBe(50);
    expect(artifactReadingProgress(2, 3)).toBe(100);
    expect(artifactReadingProgress(99, 3)).toBe(100);
    expect(artifactReadingProgress(-5, 3)).toBe(0);
  });

  it("builds a stable section id for a title", () => {
    expect(sectionIdForTitle("第一章 背景")).toBe(sectionIdForTitle("第一章 背景"));
    expect(sectionIdForTitle("第一章 背景")).not.toBe(sectionIdForTitle("第二章 验收"));
  });

  it("collapses conversation text into a single-line timeline summary", () => {
    expect(summarizeTurnForTimeline("  第一行\n\n第二行   第三行  ")).toBe("第一行 第二行 第三行");
    const long = "这是一段很长的对话内容".repeat(20);
    const summary = summarizeTurnForTimeline(long, 20);
    expect(summary.length).toBe(21);
    expect(summary.endsWith("…")).toBe(true);
  });
});
