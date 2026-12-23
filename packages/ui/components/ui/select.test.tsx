/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

const items = [
  { value: "short", label: "无" },
  { value: "long", label: "Multica 快速修复" },
];

function renderSelect(width?: "anchor" | "content") {
  return render(
    <Select items={items} value="short">
      <SelectTrigger aria-label="Project">
        <SelectValue />
      </SelectTrigger>
      <SelectContent width={width}>
        {items.map(({ value, label }) => (
          <SelectItem key={value} value={value}>
            <span className="min-w-0 truncate" title={label}>
              {label}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>,
  );
}

afterEach(cleanup);

describe("Select", () => {
  it("marks the selected item with the selected surface and keeps it on focus", async () => {
    renderSelect();
    fireEvent.click(screen.getByRole("combobox", { name: "Project" }));
    const selected = await screen.findByRole("option", { name: "无" });
    expect(selected).toHaveAttribute("data-selected");
    expect(selected).toHaveClass("data-selected:bg-surface-selected");
    expect(selected).toHaveClass("data-selected:focus:bg-surface-selected");
    const other = screen.getByRole("option", { name: "Multica 快速修复" });
    expect(other).not.toHaveAttribute("data-selected");
  });

  it("sizes the list to its trigger by default and to its labels when asked", async () => {
    renderSelect();
    fireEvent.click(screen.getByRole("combobox", { name: "Project" }));
    await screen.findByRole("option", { name: "无" });
    const anchor = document.querySelector("[data-slot='select-content']");
    expect(anchor).toHaveClass("w-(--anchor-width)");
    expect(anchor).not.toHaveClass("w-auto");
    cleanup();

    renderSelect("content");
    fireEvent.click(screen.getByRole("combobox", { name: "Project" }));
    await screen.findByRole("option", { name: "无" });
    const content = document.querySelector("[data-slot='select-content']");
    expect(content).toHaveClass("w-auto", "min-w-(--anchor-width)");
    expect(content).toHaveClass("max-w-[min(24rem,calc(var(--available-width)-1rem))]");
  });
});
