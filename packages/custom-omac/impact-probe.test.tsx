// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OmacBridge } from "./bridge-client";
import { ImpactProbe } from "./impact-probe";

afterEach(() => {
  cleanup();
});

describe("ImpactProbe", () => {
  it("scans terms through the bridge and renders hits and services", async () => {
    const probeRepo = vi.fn().mockResolvedValue({
      terms: ["导出"],
      scannedFiles: 4,
      truncated: false,
      services: ["packages/app", "server"],
      hits: [
        {
          path: "packages/app/export.ts",
          score: 2,
          matches: [{ line: 3, text: "导出报表" }],
        },
      ],
    });
    const bridge = {
      probeRepo,
    } as unknown as OmacBridge;
    render(<ImpactProbe bridge={bridge} defaultTerms="导出" />);

    expect(screen.getByLabelText("探针术语（逗号或空白分隔）")).toHaveProperty("value", "导出");
    fireEvent.click(screen.getByRole("button", { name: "扫描仓库影响面" }));

    expect(await screen.findByText("packages/app/export.ts")).toBeTruthy();
    expect(screen.getByText("已扫描 4 个文件，命中 1 个")).toBeTruthy();
    expect(screen.getByText("涉及服务：packages/app、server")).toBeTruthy();
    expect(screen.getByText("L3: 导出报表")).toBeTruthy();
    expect(probeRepo).toHaveBeenCalledWith(["导出"]);
  });

  it("requires at least one probe term", () => {
    const bridge = { probeRepo: vi.fn() } as unknown as OmacBridge;
    render(<ImpactProbe bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "扫描仓库影响面" }));
    expect(screen.getByRole("alert").textContent).toContain("请至少输入一个探针术语");
    expect(bridge.probeRepo).not.toHaveBeenCalled();
  });
});
