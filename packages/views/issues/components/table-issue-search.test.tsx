/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { IssueSearchField } from "./issue-search-field";

describe("IssueSearchField", () => {
  it("forwards typing and exposes an accessible clear action", () => {
    const onChange = vi.fn();
    const view = render(
      <IssueSearchField
        value=""
        onChange={onChange}
        placeholder="Search title, description or ID…"
        clearLabel="Clear search"
      />,
    );

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "MUL-4797" },
    });
    expect(onChange).toHaveBeenLastCalledWith("MUL-4797");

    view.rerender(
      <IssueSearchField
        value="MUL-4797"
        onChange={onChange}
        placeholder="Search title, description or ID…"
        clearLabel="Clear search"
      />,
    );
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape", isComposing: true });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(onChange).toHaveBeenLastCalledWith("");
    onChange.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onChange).toHaveBeenLastCalledWith("");
  });
});
