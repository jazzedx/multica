/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoardSelect } from "./board-select";

afterEach(cleanup);

describe("BoardSelect", () => {
  it("shows the empty-value option as the current choice", () => {
    render(
      <BoardSelect
        value=""
        ariaLabel="Project"
        label="Show"
        onChange={vi.fn()}
        options={[
          { value: "", label: "All projects" },
          { value: "p-1", label: "Delivery" },
        ]}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Project" });
    expect(trigger).toHaveTextContent("Show");
    expect(trigger).toHaveTextContent("All projects");
  });

  it("shows a regular option's label", () => {
    render(
      <BoardSelect
        value="p-1"
        ariaLabel="Project"
        onChange={vi.fn()}
        options={[
          { value: "", label: "All projects" },
          { value: "p-1", label: "Delivery" },
        ]}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Project" })).toHaveTextContent("Delivery");
  });
});
