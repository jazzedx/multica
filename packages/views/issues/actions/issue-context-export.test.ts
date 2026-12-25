import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const exportIssueContextMock = vi.fn();
vi.mock("@multica/core/api", () => ({
  api: {
    exportIssueContext: (...args: unknown[]) => exportIssueContextMock(...args),
  },
}));

import { exportIssueContext } from "./issue-context-export";

describe("exportIssueContext", () => {
  const createObjectURL = vi.fn(() => "blob:context");
  const revokeObjectURL = vi.fn();
  let clicked: Array<{ download: string; href: string }>;

  beforeEach(() => {
    clicked = [];
    exportIssueContextMock.mockReset();
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const original = HTMLAnchorElement.prototype.click;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ download: this.download, href: this.href });
      original.call(this);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("downloads the markdown under the server-provided filename", async () => {
    exportIssueContextMock.mockResolvedValue({
      content: "# VTX-411 context\n",
      filename: "VTX-411-context.md",
    });

    const filename = await exportIssueContext("issue-1");

    expect(exportIssueContextMock).toHaveBeenCalledWith("issue-1");
    expect(filename).toBe("VTX-411-context.md");
    expect(clicked).toHaveLength(1);
    expect(clicked[0]?.download).toBe("VTX-411-context.md");
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  });

  it("propagates API failures so the caller can toast", async () => {
    exportIssueContextMock.mockRejectedValue(new Error("boom"));
    await expect(exportIssueContext("issue-1")).rejects.toThrow("boom");
    expect(clicked).toHaveLength(0);
  });
});
