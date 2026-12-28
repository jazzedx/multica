// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { OtherSessionArtifactPanel } from "./docs-other-session-panel";

afterEach(() => {
  cleanup();
});

describe("MULT-291 OtherSessionArtifactPanel", () => {
  it("describes the other-entry session and renders the summary with actions", () => {
    const onStartNew = vi.fn();
    const onConvert = vi.fn();
    const { container } = render(
      <OtherSessionArtifactPanel
        sessionId="s-1"
        sessionTitle="外部会话标题"
        messages={[
          { id: "m1", role: "user", content: "问一个问题" },
          { id: "m2", role: "assistant", content: "最近一条消息内容" },
        ]}
        onStartNew={onStartNew}
        onConvert={onConvert}
      />,
    );

    expect(container.querySelector("[data-other-session-panel]")).toBeTruthy();
    expect(
      container.querySelector("[data-other-session-panel]")?.getAttribute("data-other-session-id"),
    ).toBe("s-1");
    expect(container.querySelector("[data-other-session-title]")?.textContent).toBe("其他入口会话");
    expect(container.querySelector("[data-other-session-description]")?.textContent).toContain(
      "该会话来自全局聊天、悬浮聊天或其他工作台",
    );
    const summary = container.querySelector("[data-other-session-summary]")?.textContent ?? "";
    expect(summary).toContain("会话概要");
    expect(summary).toContain("外部会话标题");
    expect(summary).toContain("最近一条消息内容");
    expect(summary).toContain("共 2 条消息");
    expect(container.querySelector("[data-other-session-guidance]")?.textContent).toContain(
      "新开文档场景",
    );

    fireEvent.click(container.querySelector("[data-other-session-new]") as HTMLElement);
    expect(onStartNew).toHaveBeenCalledTimes(1);

    const converts = Array.from(
      container.querySelectorAll("[data-other-session-convert]"),
    ) as HTMLElement[];
    expect(converts.map((node) => node.getAttribute("data-other-session-convert"))).toEqual([
      "prd",
      "spec",
      "research",
      "meeting",
      "split",
    ]);
    expect(
      container.querySelector('[data-other-session-convert="meeting"]')?.textContent,
    ).toBe("转为「会议纪要」");
    fireEvent.click(container.querySelector('[data-other-session-convert="meeting"]') as HTMLElement);
    expect(onConvert).toHaveBeenCalledWith("meeting");
  });

  it("falls back to 未命名会话 / 暂无消息 and truncates a long last message preview", () => {
    const empty = render(
      <OtherSessionArtifactPanel
        sessionId="s-empty"
        sessionTitle={null}
        messages={[]}
        onStartNew={vi.fn()}
        onConvert={vi.fn()}
      />,
    );
    const emptySummary = empty.container.querySelector("[data-other-session-summary]")?.textContent;
    expect(emptySummary).toContain("未命名会话");
    expect(emptySummary).toContain("暂无消息");
    expect(emptySummary).toContain("共 0 条消息");
    empty.unmount();

    const longText = "很长的消息".repeat(40);
    const { container } = render(
      <OtherSessionArtifactPanel
        sessionId="s-long"
        sessionTitle="  "
        messages={[{ id: "m1", role: "assistant", content: longText }]}
        onStartNew={vi.fn()}
        onConvert={vi.fn()}
      />,
    );
    const summary = container.querySelector("[data-other-session-summary]")?.textContent ?? "";
    expect(summary).toContain(`共 1 条消息`);
    expect(summary).toContain("…");
    expect(summary).not.toContain(longText);
  });
});
