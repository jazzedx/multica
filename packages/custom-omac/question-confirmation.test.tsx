// @vitest-environment jsdom

import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QuestionConfirmation } from "./question-confirmation";
import type { GlossaryConflict, OpenQuestion } from "./model";

afterEach(() => {
  cleanup();
});

function ControlledConfirmation({
  initialQuestions = [],
  initialConflicts = [],
  lastChange,
}: {
  initialQuestions?: OpenQuestion[];
  initialConflicts?: GlossaryConflict[];
  lastChange?: (next: { openQuestions: OpenQuestion[]; conflicts: GlossaryConflict[] }) => void;
}) {
  const [openQuestions, setOpenQuestions] = useState(initialQuestions);
  const [conflicts, setConflicts] = useState(initialConflicts);
  return (
    <QuestionConfirmation
      openQuestions={openQuestions}
      conflicts={conflicts}
      onChange={(next) => {
        setOpenQuestions(next.openQuestions);
        setConflicts(next.conflicts);
        lastChange?.(next);
      }}
    />
  );
}

describe("QuestionConfirmation", () => {
  it("shows an inline empty state with add actions when there is nothing to confirm", () => {
    render(<ControlledConfirmation />);

    expect(screen.getByRole("region", { name: "待确认问题" })).toBeTruthy();
    expect(screen.getByText("暂无待确认的开放问题或术语冲突。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新增开放问题" }));
    expect(screen.getByLabelText("Q-1 问题")).toHaveProperty("value", "待确认问题");
  });

  it("confirms a blocking question by adopting its default assumption", () => {
    render(
      <ControlledConfirmation
        initialQuestions={[
          { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "产品" },
        ]}
      />,
    );

    const resolve = screen.getByRole("button", { name: "采用 Q-1 默认假设并解除阻塞" });
    expect(resolve).toHaveProperty("disabled", true);
    expect(screen.getByText("还有 1 个阻塞项，确认后即可解锁派发。")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Q-1 默认假设"), { target: { value: "支付宝" } });
    expect(resolve).toHaveProperty("disabled", false);
    fireEvent.click(resolve);

    expect(screen.getByRole("checkbox", { name: "Q-1 阻塞派发" }).getAttribute("aria-checked"))
      .toBe("false");
    expect(screen.queryByRole("button", { name: "采用 Q-1 默认假设并解除阻塞" })).toBeNull();
    expect(screen.getByText("阻塞项已全部处理，可以锁定派发。")).toBeTruthy();
  });

  it("adds, edits and removes open questions and glossary conflicts", () => {
    const changes: Array<{ openQuestions: OpenQuestion[]; conflicts: GlossaryConflict[] }> = [];
    render(<ControlledConfirmation lastChange={(next) => { changes.push(next); }} />);

    fireEvent.click(screen.getByRole("button", { name: "新增开放问题" }));
    expect(screen.getByLabelText("Q-1 问题")).toHaveProperty("value", "待确认问题");
    fireEvent.change(screen.getByLabelText("Q-1 问题"), { target: { value: "支付方式？" } });
    fireEvent.change(screen.getByLabelText("Q-1 默认假设"), { target: { value: "支付宝" } });
    fireEvent.change(screen.getByLabelText("Q-1 拍板人"), { target: { value: "产品" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Q-1 阻塞派发" }));
    expect(changes.at(-1)?.openQuestions[0]).toMatchObject({
      id: "Q-1",
      question: "支付方式？",
      assumption: "支付宝",
      owner: "产品",
      blocking: false,
    });

    fireEvent.click(screen.getByRole("button", { name: "新增术语冲突" }));
    fireEvent.change(screen.getByLabelText("C-1 术语"), { target: { value: "订单" } });
    fireEvent.change(screen.getByLabelText("C-1 冲突描述"), { target: { value: "与 GLOSSARY 冲突" } });
    fireEvent.change(screen.getByLabelText("C-1 处理结论"), { target: { value: "按术语表" } });
    expect(changes.at(-1)?.conflicts[0]).toMatchObject({
      id: "C-1",
      term: "订单",
      conflict: "与 GLOSSARY 冲突",
      resolution: "按术语表",
      blocking: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "删除术语冲突 C-1" }));
    expect(changes.at(-1)?.conflicts).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "删除开放问题 Q-1" }));
    expect(changes.at(-1)?.openQuestions).toEqual([]);
  });
});
