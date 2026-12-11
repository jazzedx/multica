/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({
  useBoardsT: () => ({
    t: (selector: (o: { pipeline: Record<string, string> }) => string) =>
      selector({ pipeline: { all_repos: "All repositories", repo_label: "Repository" } }),
  }),
}));

import { PipelineRepositorySelect } from "./pipeline-repository-select";

afterEach(cleanup);

const repos = [
  { id: "r1", name: "Vertex-Harness/multica" },
  { id: "r2", name: "yf25006/ps-vertex-solution" },
] as never;

describe("PipelineRepositorySelect", () => {
  it("opens the menu below the trigger instead of covering it", async () => {
    render(<PipelineRepositorySelect readyRepos={repos} value={null} onChange={() => {}} />);

    await userEvent.click(screen.getByRole("combobox", { name: "Repository" }));

    await screen.findByRole("listbox");
    const popup = document.querySelector('[data-slot="select-content"]') as HTMLElement;
    expect(popup).not.toBeNull();
    expect(popup).toHaveAttribute("data-align-trigger", "false");
    expect(popup).toHaveAttribute("data-side", "bottom");
  });

  it("gives the trigger a fixed, roomy width so long repo names have room", () => {
    render(<PipelineRepositorySelect readyRepos={repos} value={null} onChange={() => {}} />);

    const trigger = screen.getByRole("combobox", { name: "Repository" });
    expect(trigger).toHaveClass("w-[17rem]");
    expect(trigger).toHaveClass("max-w-full");
  });

  it("truncates long repo names in the menu instead of overflowing the panel", async () => {
    render(<PipelineRepositorySelect readyRepos={repos} value={null} onChange={() => {}} />);

    await userEvent.click(screen.getByRole("combobox", { name: "Repository" }));
    const option = await screen.findByRole("option", { name: "yf25006/ps-vertex-solution" });

    const label = within(option).getByText("yf25006/ps-vertex-solution");
    expect(label).toHaveClass("truncate");
    expect(label).toHaveClass("min-w-0");
  });

  it("truncates the selected value in the closed trigger", () => {
    render(
      <PipelineRepositorySelect readyRepos={repos} value="r2" onChange={() => {}} />,
    );

    const trigger = screen.getByRole("combobox", { name: "Repository" });
    const label = within(trigger).getByText("yf25006/ps-vertex-solution");
    expect(label).toHaveClass("truncate");
  });
});
