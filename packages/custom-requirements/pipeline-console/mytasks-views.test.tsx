// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { loadDemoEnvelope } from "../server/pipeline-console/git";
import { PipelineConsolePage } from "./console-page";
import { CONSOLE_COPY } from "./copy";
import { buildConsoleHash, type SnapshotEnvelope } from "./model";

const demoEnvelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));

const apiMock = vi.hoisted(() => ({
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: apiMock.request },
}));

let envelope: SnapshotEnvelope = demoEnvelope;

function renderPage(props: Parameters<typeof PipelineConsolePage>[0] = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PipelineConsolePage {...props} />
    </QueryClientProvider>,
  );
}

function setHash(view: Parameters<typeof buildConsoleHash>[0]) {
  window.history.replaceState(null, "", `/acme/cockpit/pipeline${buildConsoleHash(view)}`);
}

beforeEach(() => {
  envelope = demoEnvelope;
  apiMock.request.mockReset();
  apiMock.request.mockImplementation(async (url: unknown) => {
    if (String(url).includes("/pipeline-console/snapshot")) return envelope;
    return { available: false, code: "unexpected", message: "unexpected url" };
  });
  setHash({ view: "overview" });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("pipeline console research-view additions", () => {
  it("renders my tasks grouped by assignee with issue, station, wait, reason and next action", async () => {
    setHash({ view: "mytasks" });
    renderPage({ initialDemo: true });
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.myTasksTitle })).toBeTruthy();
    const groups = document.querySelectorAll("[data-assignee-group]");
    expect(groups.length).toBeGreaterThan(0);
    const tasks = document.querySelectorAll<HTMLElement>("[data-my-task-id]");
    expect(tasks.length).toBeGreaterThan(0);
    const blocked = [...tasks].find((task) => task.textContent?.includes("MULT-201"));
    expect(blocked).toBeTruthy();
    if (!blocked) return;
    expect(blocked.textContent).toContain(`${CONSOLE_COPY.myTasksStation}：`);
    expect(blocked.textContent).toContain("已等待");
    expect(blocked.textContent).toContain(CONSOLE_COPY.myTasksNextAction);
    expect(within(blocked).getByRole("link", { name: CONSOLE_COPY.myTasksOpenIssue }).getAttribute("href")).toContain(
      "/acme/issues/MULT-201",
    );

    fireEvent.click(within(blocked).getByRole("button", { name: CONSOLE_COPY.myTasksOpenRun }));
    expect(window.location.hash).toContain("view=run");
    expect(window.location.hash).toContain("run=run-m1-196");
    expect(await screen.findByText("工位工作包")).toBeTruthy();
  });

  it("shows an explicit empty state when there are no pending my tasks", async () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    envelope = {
      available: true,
      snapshot: { ...demoEnvelope.snapshot, my_tasks: [] },
    };
    setHash({ view: "mytasks" });
    renderPage({ initialDemo: true });
    expect(await screen.findByText(CONSOLE_COPY.myTasksEmptyTitle)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.myTasksEmptyHint)).toBeTruthy();
  });

  it("keeps the explicit unavailable error state when live data cannot be read", async () => {
    envelope = { available: false, code: "state_branch_missing", message: "状态分支不可读" };
    setHash({ view: "mytasks" });
    renderPage();
    expect(await screen.findByText(CONSOLE_COPY.unavailableTitle)).toBeTruthy();
    expect(screen.getByText("状态分支不可读")).toBeTruthy();
  });

  it("renders the station work package on the node detail panel", async () => {
    setHash({
      view: "run",
      run: "run-m1-196",
      node: "01a29313-8f27-7566-8f67-69fa04edf11d",
      tab: "dag",
    });
    renderPage({ initialDemo: true });
    const heading = await screen.findByText("目标与验收标准");
    const panel = heading.closest('[data-work-package="true"]') as HTMLElement | null;
    expect(panel).toBeTruthy();
    if (!panel) return;
    expect(panel.textContent).toContain("上游输入");
    expect(panel.textContent).toContain("输出要求与必需证据");
    expect(panel.textContent).toContain("代码仓库与任务分支");
    expect(panel.textContent).toContain("允许路径白名单");
    expect(panel.textContent).toContain("下一步具体动作");
    expect(panel.textContent).toContain("人工门禁与签认状态");
    expect(panel.textContent).toContain("ps-harness-platform");
    expect(panel.textContent).toContain("pipeline/run-m1-196");
    expect(panel.textContent).toContain("packages/**");
    expect(panel.textContent).toContain("stdout_hash");
  });

  it("groups run evidence by station and expands implementation, gate and review details", async () => {
    setHash({ view: "run", run: "run-m1-196", tab: "evidence" });
    renderPage({ initialDemo: true });
    expect(await screen.findByText(CONSOLE_COPY.evidenceFilesTitle)).toBeTruthy();
    expect(document.querySelectorAll("[data-evidence-group]").length).toBeGreaterThan(0);
    const rows = document.querySelectorAll("details[data-evidence-row]");
    expect(rows.length).toBe(14);

    const impl = document.querySelector<HTMLElement>(
      'details[data-evidence-row="evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/1.json"]',
    );
    expect(impl).toBeTruthy();
    expect(impl?.textContent).toContain("变更文件");
    expect(impl?.textContent).toContain("git diff --check");
    expect(impl?.textContent).toContain("本地复现命令");

    const gate = document.querySelector<HTMLElement>(
      'details[data-evidence-row="evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json"]',
    );
    expect(gate?.textContent).toContain("门禁逐项检查");
    expect(gate?.textContent).toContain("修复提示：");

    const review = document.querySelector<HTMLElement>(
      'details[data-evidence-row="evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/2.json"]',
    );
    expect(review?.textContent).toContain("评审 findings 清单");
    expect(review?.textContent).toContain("major");
  });

  it("shows expanded structured sections in the evidence library detail panel", async () => {
    setHash({ view: "evidence" });
    renderPage({ initialDemo: true });
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.evidenceTitle })).toBeTruthy();
    expect(document.querySelectorAll("[data-evidence-id]")).toHaveLength(14);
    expect(document.querySelectorAll("tr[data-evidence-group]").length).toBeGreaterThan(0);

    const implRow = document.querySelector<HTMLElement>(
      '[data-evidence-id="evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/1.json"]',
    );
    expect(implRow).toBeTruthy();
    if (!implRow) return;
    fireEvent.click(implRow);
    const implSection = document.querySelector<HTMLElement>('[data-evidence-section="implementation"]');
    expect(implSection).toBeTruthy();
    expect(implSection?.textContent).toContain("变更文件");
    expect(implSection?.textContent).toContain("docs/branch-naming.md");
    expect(implSection?.textContent).toContain("git diff --check");
    expect(implSection?.textContent).toContain("exit 0");
    expect(implSection?.textContent).toContain("stdout_hash");
    expect(implSection?.textContent).toContain(CONSOLE_COPY.evidenceReproduce);

    const gateRow = document.querySelector<HTMLElement>(
      '[data-evidence-id="evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json"]',
    );
    expect(gateRow).toBeTruthy();
    if (!gateRow) return;
    fireEvent.click(gateRow);
    const gateSection = document.querySelector<HTMLElement>('[data-evidence-section="gate-checks"]');
    expect(gateSection).toBeTruthy();
    expect(gateSection?.textContent).toContain("independent_review");
    expect(gateSection?.textContent).toContain("修复提示：");

    const reviewRow = document.querySelector<HTMLElement>(
      '[data-evidence-id="evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/2.json"]',
    );
    expect(reviewRow).toBeTruthy();
    if (!reviewRow) return;
    fireEvent.click(reviewRow);
    const reviewSection = document.querySelector<HTMLElement>('[data-evidence-section="review-findings"]');
    expect(reviewSection).toBeTruthy();
    expect(reviewSection?.textContent).toContain("docs/branch-naming.md");
    expect(reviewSection?.textContent).toContain("major");
    expect(reviewSection?.textContent).toContain("待处理");
  });
});
