/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

  it("sizes the panel to the trigger by default", async () => {
    render(
      <BoardSelect
        value=""
        ariaLabel="Project"
        onChange={vi.fn()}
        options={[
          { value: "", label: "All projects" },
          { value: "p-1", label: "A very long project name that would not fit the trigger" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Project" }));
    const listbox = await screen.findByRole("listbox");
    const panel = listbox.closest("[data-slot='select-content']");
    expect(panel).not.toBeNull();
    expect(panel?.className).not.toContain("w-max");
  });

  it("can widen the panel to fit long option labels up to the available width", async () => {
    render(
      <BoardSelect
        value=""
        ariaLabel="Workspace"
        matchTriggerWidth={false}
        onChange={vi.fn()}
        options={[
          { value: "", label: "All" },
          { value: "ws-1", label: "IntePLM-v20产品 (5)" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Workspace" }));
    const listbox = await screen.findByRole("listbox");
    const panel = listbox.closest("[data-slot='select-content']");
    expect(panel).not.toBeNull();
    expect(panel?.className).toContain("w-max");
    expect(panel?.className).toContain("min-w-(--anchor-width)");
    expect(panel?.className).toContain("max-w-(--available-width)");
  });
});
