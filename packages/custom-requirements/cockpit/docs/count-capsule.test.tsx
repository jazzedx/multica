// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CountCapsule, CountGlossary } from "./count-capsule";

afterEach(cleanup);

describe("CountCapsule", () => {
  it("renders accessible count attributes and keeps the context selector", () => {
    const { container } = render(
      <CountCapsule
        capsuleAttr="context"
        capsuleKey="materials"
        scope="requirement"
        label="本需求素材"
        value={1}
        hint="来源追溯引用 1 份素材"
      />,
    );
    const capsule = container.querySelector('[data-context-capsule="materials"]') as HTMLElement;
    expect(capsule).toBeTruthy();
    expect(capsule.textContent).toBe("本需求素材 1");
    expect(capsule.getAttribute("data-count-scope")).toBe("requirement");
    expect(capsule.getAttribute("data-count-hint")).toBe("来源追溯引用 1 份素材");
    expect(capsule.getAttribute("title")).toBeNull();
    expect(capsule.getAttribute("aria-label")).toBe(
      "本需求素材 1。来源追溯引用 1 份素材",
    );
  });

  it("renders interactive workshop capsules with a mode badge and data-workshop-material-mode", () => {
    let clicks = 0;
    const { container } = render(
      <CountCapsule
        capsuleAttr="workshop"
        capsuleKey="materials"
        scope="project"
        label="已选素材"
        value="2/2"
        modeBadge="默认全选"
        materialMode="default_all"
        hint="默认全选项目全部原始素材"
        onClick={() => {
          clicks += 1;
        }}
      />,
    );
    const capsule = container.querySelector('[data-workshop-capsule="materials"]') as HTMLElement;
    expect(capsule.tagName).toBe("BUTTON");
    expect(capsule.getAttribute("data-workshop-material-mode")).toBe("default_all");
    expect(capsule.getAttribute("data-count-scope")).toBe("project");
    expect(capsule.textContent).toContain("已选素材 2/2");
    expect(capsule.textContent).toContain("默认全选");
    expect(capsule.getAttribute("aria-label")).toBe(
      "已选素材 2/2（默认全选）。默认全选项目全部原始素材",
    );
    fireEvent.click(capsule);
    expect(clicks).toBe(1);
  });

  it("shows the full hint in a tooltip on hover", async () => {
    const hint = "分母：项目可追加素材 1 份；分子：本次已勾选 0 份。";
    const { container } = render(
      <CountCapsule
        capsuleAttr="context"
        capsuleKey="selectedMaterials"
        scope="extra"
        label="追加素材"
        value="0/1"
        hint={hint}
      />,
    );
    const capsule = container.querySelector(
      '[data-context-capsule="selectedMaterials"]',
    ) as HTMLElement;
    fireEvent.pointerEnter(capsule, { pointerType: "mouse" });
    fireEvent.pointerMove(capsule, { pointerType: "mouse" });
    fireEvent.mouseEnter(capsule);
    fireEvent.mouseOver(capsule);
    fireEvent.focus(capsule);
    await waitFor(
      () => {
        expect(screen.getByText(hint)).toBeTruthy();
      },
      { timeout: 4000 },
    );
  });
});

describe("CountGlossary", () => {
  it("renders the glossary terms and scope comparison as collapsible details", () => {
    const { container } = render(<CountGlossary scope="both" />);
    const glossary = container.querySelector(
      '[data-count-glossary="both"]',
    ) as HTMLDetailsElement;
    expect(glossary.tagName).toBe("DETAILS");
    expect(glossary.open).toBe(false);
    const text = glossary.textContent ?? "";
    expect(text).toContain("口径说明");
    expect(text).toContain("原始素材");
    expect(text).toContain("处理状态=已处理 → 已确认");
    expect(text).toContain("业务知识");
    expect(text).toContain("已废弃单列");
    expect(text).toContain("未决 OQ");
    expect(text).toContain("本需求范围（专注审阅）");
    expect(text).toContain("项目 / 模板范围（文档工坊）");
    expect(text).toContain("最多 12 条");
  });
});
