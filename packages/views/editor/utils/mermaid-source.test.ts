import { beforeAll, describe, expect, it } from "vitest";
import mermaid from "mermaid";
import { repairMermaidSource } from "./mermaid-source";

describe("repairMermaidSource", () => {
  it("quotes flowchart node labels that contain unquoted parentheses", () => {
    const source = [
      "flowchart TD",
      '  P --> Q[生成文档 + 生成报告(JSON/HTML)]',
      "  Q --> R",
    ].join("\n");

    expect(repairMermaidSource(source)).toBe(
      [
        "flowchart TD",
        '  P --> Q["生成文档 + 生成报告(JSON/HTML)"]',
        "  Q --> R",
      ].join("\n"),
    );
  });

  it.each([
    ["A[文本 (说明)] --> B", 'A["文本 (说明)"] --> B'],
    ["A{判断 (是/否)} --> B", 'A{"判断 (是/否)"} --> B'],
    ['A(步骤 (一)) --> B', 'A("步骤 (一)") --> B'],
    ['A([文本 (x)]) --> B', 'A(["文本 (x)"]) --> B'],
    ['A[[文本 (x)]] --> B', 'A[["文本 (x)"]] --> B'],
    ['A[(文本 (x))] --> B', 'A[("文本 (x)")] --> B'],
    ['A((文本 (x))) --> B', 'A(("文本 (x)")) --> B'],
    ['A{{文本 (x)}} --> B', 'A{{"文本 (x)"}} --> B'],
    ['A[/文本 (x)/] --> B', 'A[/"文本 (x)"/] --> B'],
    ['A>文本 (x)] --> B', 'A>"文本 (x)"] --> B'],
    ["A[文本[1]] --> B", 'A["文本[1]"] --> B'],
    ["A[文本 {x}] --> B", 'A["文本 {x}"] --> B'],
  ])("quotes shape label: %s", (input, expected) => {
    expect(repairMermaidSource(`flowchart LR\n  ${input}`)).toBe(
      `flowchart LR\n  ${expected}`,
    );
  });

  it("quotes edge labels that contain unquoted parentheses", () => {
    const source = "flowchart LR\n  A -->|通过 (是/否)| B";
    expect(repairMermaidSource(source)).toBe(
      'flowchart LR\n  A -->|"通过 (是/否)"| B',
    );
  });

  it("leaves already quoted labels and ordinary labels untouched", () => {
    const source = [
      "flowchart TD",
      '  A["文本 (说明)"] --> B[文本]',
      '  C["已有 (括号)"] --> D{判断}',
      "  E -->|是| F",
    ].join("\n");

    expect(repairMermaidSource(source)).toBe(source);
  });

  it("does not rewrite non-flowchart diagrams", () => {
    const source = [
      "sequenceDiagram",
      "  A->>B: 文本 (说明)",
      "  B-->>A: ok",
    ].join("\n");

    expect(repairMermaidSource(source)).toBe(source);
  });

  it("does not rewrite comments or subgraph declarations", () => {
    const source = [
      "flowchart TD",
      "  %% note (说明)",
      "  subgraph S[标题 (说明)]",
      "    A[文本 (说明)] --> B",
      "  end",
    ].join("\n");

    expect(repairMermaidSource(source)).toBe(
      [
        "flowchart TD",
        "  %% note (说明)",
        "  subgraph S[标题 (说明)]",
        '    A["文本 (说明)"] --> B',
        "  end",
      ].join("\n"),
    );
  });

  it("moves a leading xychart title before the diagram keyword to after it", () => {
    const source = [
      'title="本周截至各主要项目提交量与完成量"',
      "xychart-beta",
      '  x-axis ["cfypl2h", "江淮"]',
      '  y-axis "任务数" 0 --> 22',
      '  bar "提交" [20, 16]',
      '  bar "完成" [12, 4]',
    ].join("\n");

    expect(repairMermaidSource(source)).toBe(
      [
        "xychart-beta",
        '  title "本周截至各主要项目提交量与完成量"',
        '  x-axis ["cfypl2h", "江淮"]',
        '  y-axis "任务数" 0 --> 22',
        '  bar "提交" [20, 16]',
        '  bar "完成" [12, 4]',
      ].join("\n"),
    );
  });

  it("leaves valid xychart source untouched", () => {
    const source = [
      "xychart-beta",
      '  title "本周"',
      '  x-axis ["a", "b"]',
      '  y-axis "任务数" 0 --> 22',
      '  bar "提交" [20, 16]',
    ].join("\n");

    expect(repairMermaidSource(source)).toBe(source);
  });
});

describe("repaired sources parse with Mermaid", () => {
  beforeAll(() => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
    });
  });

  it.each([
    [
      "flowchart label parentheses",
      "flowchart TD\n  P --> Q[生成文档 + 生成报告(JSON/HTML)]\n  Q -->|通过 (是/否)| R",
    ],
    [
      "leading xychart title",
      'title="本周截至各主要项目提交量与完成量"\nxychart-beta\n  x-axis ["a", "b"]\n  y-axis "任务数" 0 --> 22\n  bar "提交" [20, 16]',
    ],
  ])("parses %s after repair", async (_name, source) => {
    await expect(mermaid.parse(repairMermaidSource(source))).resolves.toBeTruthy();
  });
});
