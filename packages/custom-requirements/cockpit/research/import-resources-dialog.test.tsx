// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  createDoc: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
  },
}));

vi.mock("@multica/core/docs", () => ({
  useCreateDoc: () => ({ mutateAsync: mocks.createDoc }),
}));

import { RESEARCH_COPY } from "./copy";
import { ImportProjectResourcesDialog } from "./import-resources-dialog";
import { parseKnowledgeBase } from "./model";

const CATALOG = parseKnowledgeBase({
  project_id: "p1",
  project_name: "项目一",
  root_folder_title: "项目知识库",
  exists: true,
  tree: {
    root_folder: { id: "f-root", title: "项目知识库", exists: true },
    project_folder: { id: "f-project", title: "项目一 (p1)", parent_id: "f-root", exists: true },
    folders: {
      materials: { id: "f-materials", title: "01 原始素材", parent_id: "f-project", exists: true },
      knowledge: { id: "f-knowledge", title: "02 业务知识", parent_id: "f-project", exists: true },
      stages: { id: "f-stages", title: "03 阶段文档", parent_id: "f-project", exists: true },
      archive: { id: "f-archive", title: "04 复盘归档", parent_id: "f-project", exists: true },
    },
    index_doc: { id: "doc-index", title: "00 项目知识索引", revision: 1 },
  },
  materials: [
    {
      doc_id: "doc-mat-1",
      doc_title: "MAT-001 客户访谈",
      revision: 1,
      material_id: "MAT-001",
      name: "客户访谈",
      material_type: "访谈纪要",
      source: "客户现场",
      collected_at: "2026-12-01",
      related_requirements: [],
      status: "已处理",
      searchable_text: "客户希望支持导出。",
      attachments: [],
      issues: [],
    },
  ],
  knowledge: [],
})!;

function renderDialog(overrides: Partial<Parameters<typeof ImportProjectResourcesDialog>[0]> = {}) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    projectId: "p1",
    catalog: CATALOG,
    agentId: "agent-1",
    refreshKnowledgeBase: vi.fn(),
    onImported: vi.fn(),
    ...overrides,
  };
  render(<ImportProjectResourcesDialog {...props} />);
  return props;
}

describe("ImportProjectResourcesDialog", () => {
  beforeEach(() => {
    mocks.request.mockReset();
    mocks.createDoc.mockReset();
    mocks.createDoc.mockResolvedValue({ id: "doc-new", title: "MAT-002 规则文档", revision: 1 });
  });

  afterEach(() => {
    cleanup();
  });

  it("lists project resources and disables scanning when none are bound", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/projects/p1/resources") return { resources: [] };
      throw new Error(`unexpected request ${path}`);
    });
    renderDialog();

    await screen.findByRole("dialog", { name: RESEARCH_COPY.importResourceTitle });
    await waitFor(() => expect(document.querySelector("[data-import-no-resources]")).toBeTruthy());
    expect(screen.getByText(RESEARCH_COPY.importResourceNoResources)).toBeTruthy();
    expect((screen.getByRole("button", { name: RESEARCH_COPY.importResourceScan }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("shows repo and local directory resources with a retryable load error", async () => {
    let fail = true;
    mocks.request.mockImplementation(async (path: string) => {
      if (path !== "/api/projects/p1/resources") throw new Error(`unexpected request ${path}`);
      if (fail) {
        fail = false;
        throw new Error("boom");
      }
      return {
        resources: [
          {
            id: "r-1",
            resource_type: "github_repo",
            label: "主仓库",
            resource_ref: { url: "https://github.com/acme/app.git", ref: "main" },
          },
          {
            id: "r-2",
            resource_type: "local_directory",
            label: "",
            resource_ref: { local_path: "D:/work/app", label: "本地工作区", execution_mode: "in_place" },
          },
        ],
      };
    });
    renderDialog();

    await screen.findByText(`${RESEARCH_COPY.importResourceLoadResourcesFailed}boom`);
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.importResourceRetry }));

    await screen.findByText("主仓库");
    expect(screen.getByText("https://github.com/acme/app.git @ main")).toBeTruthy();
    expect(screen.getByText("本地工作区")).toBeTruthy();
    expect(screen.getByText("D:/work/app")).toBeTruthy();
    expect(screen.getAllByText(RESEARCH_COPY.importResourceSourceKindRepo)).toHaveLength(1);
    expect(screen.getAllByText(RESEARCH_COPY.importResourceSourceKindLocal)).toHaveLength(1);
  });

  it("scans the project resources, writes only the selected candidates as MAT materials and closes", async () => {
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/projects/p1/resources") {
        return {
          resources: [
            {
              id: "r-1",
              resource_type: "github_repo",
              label: "主仓库",
              resource_ref: { url: "https://github.com/acme/app.git", ref: "main" },
            },
          ],
        };
      }
      if (path === "/api/workbench/assistant" && init?.method === "POST") {
        const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
        expect(body).toMatchObject({
          projectId: "p1",
          intent: "import_resources",
          message: "只看 docs/",
          agentId: "agent-1",
        });
        return {
          available: true,
          reply: "找到 2 份可导入素材",
          materials: [
            { path: "docs/rules.md", title: "规则文档", materialType: "规则表或表格", content: "规则正文" },
            { path: "docs/readme.md", title: "项目说明", materialType: "项目背景", content: "说明正文" },
          ],
        };
      }
      throw new Error(`unexpected request ${path}`);
    });
    const props = renderDialog();

    await screen.findByText("主仓库");
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.importResourceScopeLabel), {
      target: { value: "只看 docs/" },
    });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.importResourceScan }));

    await screen.findByText("找到 2 份可导入素材");
    expect(screen.getByText(RESEARCH_COPY.importResourceCandidatesTitle(2))).toBeTruthy();
    expect(screen.getByRole("button", { name: RESEARCH_COPY.importResourceWrite(2) })).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: RESEARCH_COPY.importResourceCandidateSelect("项目说明") }));
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.importResourceWrite(1) }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    expect(mocks.createDoc).toHaveBeenCalledWith({
      title: "MAT-002 规则文档",
      content: expect.stringContaining(RESEARCH_COPY.importResourceSource("docs/rules.md")),
      folderId: "f-materials",
      message: RESEARCH_COPY.importResourceMaterialMessage,
    });
    expect(mocks.createDoc.mock.calls[0]?.[0]?.content).toContain("规则正文");
    expect(props.refreshKnowledgeBase).toHaveBeenCalledTimes(1);
    expect(props.onImported).toHaveBeenCalledWith(RESEARCH_COPY.importResourceDone("MAT-002"));
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  });

  it("surfaces an unavailable scan reply as an alert without showing candidates", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/projects/p1/resources") {
        return {
          resources: [
            {
              id: "r-2",
              resource_type: "local_directory",
              label: "本地工作区",
              resource_ref: { local_path: "D:/work/app", execution_mode: "in_place" },
            },
          ],
        };
      }
      if (path === "/api/workbench/assistant") {
        return { available: false, reason: "助手运行时版本过旧" };
      }
      throw new Error(`unexpected request ${path}`);
    });
    renderDialog();

    await screen.findByText("本地工作区");
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.importResourceScan }));

    await screen.findByText("助手运行时版本过旧");
    expect(document.querySelector("[data-import-result]")).toBeNull();
    expect(mocks.createDoc).not.toHaveBeenCalled();
  });

  it("keeps written materials on a partial write failure and refreshes the knowledge base", async () => {
    mocks.createDoc
      .mockResolvedValueOnce({ id: "doc-new", title: "MAT-002 规则文档", revision: 1 })
      .mockRejectedValueOnce(new Error("doc write failed"));
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/projects/p1/resources") {
        return {
          resources: [
            {
              id: "r-1",
              resource_type: "github_repo",
              label: "主仓库",
              resource_ref: { url: "https://github.com/acme/app.git" },
            },
          ],
        };
      }
      if (path === "/api/workbench/assistant") {
        return {
          available: true,
          reply: "找到 2 份可导入素材",
          materials: [
            { path: "docs/rules.md", title: "规则文档", materialType: "规则表或表格", content: "规则正文" },
            { path: "docs/readme.md", title: "项目说明", materialType: "项目背景", content: "说明正文" },
          ],
        };
      }
      throw new Error(`unexpected request ${path}`);
    });
    const props = renderDialog();

    await screen.findByText("主仓库");
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.importResourceScan }));
    await screen.findByText("找到 2 份可导入素材");
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.importResourceWrite(2) }));

    await screen.findByText(`${RESEARCH_COPY.importResourceFailed}doc write failed`);
    expect(mocks.createDoc).toHaveBeenCalledTimes(2);
    expect(props.refreshKnowledgeBase).toHaveBeenCalledTimes(1);
    expect(props.onImported).not.toHaveBeenCalled();
    expect(props.onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
