// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import type { Requirement } from "../delivery-control/model";
import type { WorkbenchId } from "./workbench-model";

interface WorkspaceProps {
  state: { contracts: ContractRecord[] };
  onState: (state: { contracts: ContractRecord[] }) => void;
  initialParentIssueId?: string;
  requirementContext?: { id: string } | null;
  linkedRequirement?: { id: string; label: string } | null;
}

interface DetailProps {
  requirement: Requirement;
  contracts: readonly ContractRecord[];
  prd: { id: string; title: string; content: string } | null;
  requirementContext?: { id: string } | null;
  workbench: WorkbenchId;
  onChanged: () => void;
  onSwitchWorkbench?: (workbench: WorkbenchId) => void;
  onOpenWorkbench?: (href: string | undefined) => void;
}

interface RetroProps {
  requirement: Requirement;
  contracts: readonly ContractRecord[];
  prd: { id: string; title: string; content: string } | null;
}

interface DocsProps {
  wsId: string;
  project: Project;
  requirements: readonly Requirement[];
  selected: Requirement | null;
  initialView?: string | null;
  deliverableRequirementIds?: readonly string[];
  deliverablePendingRequirementIds?: readonly string[];
  prd: { id: string; title: string; content: string } | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  onOpenResearchWorkbench: (target: {
    entryId?: string | null;
    categoryKey?: string | null;
    zone?: string | null;
    intake?: "material" | null;
  }) => void;
}

interface ResearchProps {
  wsId: string;
  slug: string;
  project: Project;
  candidates: readonly Requirement[];
  selected: Requirement | null;
  onSelectRequirement: (id: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
}

interface DevProps {
  wsId: string;
  slug: string;
  project: Project;
  requirements: readonly Requirement[];
  projectRequirements?: readonly Requirement[];
  pendingAnalysis?: readonly Requirement[];
  selected: Requirement | null;
  contracts: readonly ContractRecord[];
  openDirectInput?: boolean;
  openIssues?: boolean;
}

const mocks = vi.hoisted(() => ({
  projects: [] as readonly Project[],
  requirements: [] as readonly Requirement[],
  loading: false,
  listError: false,
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  search: "",
  modalOpen: vi.fn(),
  deliveryProjectId: null as string | null | undefined,
  omac: {
    state: { contracts: [] as ContractRecord[] },
    setState: vi.fn(),
    connection: "connected" as "loading" | "connected" | "error",
    connectionError: null as string | null,
    reconnect: vi.fn(),
  },
  workspaceProps: null as WorkspaceProps | null,
  detailProps: null as DetailProps | null,
  retroProps: null as RetroProps | null,
  docsProps: null as DocsProps | null,
  researchProps: null as ResearchProps | null,
  devProps: null as DevProps | null,
  requirementContext: {
    id: "REQ-0241",
    issueId: "issue-uuid-1",
    title: "跨端消息已读同步",
    issueContent: "",
    prdContent: "",
    openQuestions: [{ question: "支付方式？", blocking: true }],
  },
  prd: {
    id: "doc-1",
    title: "已读同步 PRD",
    content: "# PRD",
  } as { id: string; title: string; content: string } | null,
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/modals", () => ({
  useModalStore: {
    getState: () => ({ open: mocks.modalOpen }),
  },
}));

// These shell fixtures render the cockpit signed out. The step card has
// separate tests with a viewer and a fully scoped API response.
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => null }));

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useRequiredWorkspaceSlug: () => "acme",
  };
});

vi.mock("@multica/core/projects/queries", () => ({
  projectListOptions: () => ({
    queryKey: ["test-projects", "ws-1"],
    queryFn: async () => mocks.projects,
  }),
}));

vi.mock("../delivery-control/use-delivery-requirements", () => ({
  useDeliveryRequirements: (projectId?: string | null) => {
    mocks.deliveryProjectId = projectId;
    return {
      requirements: mocks.requirements,
      isLoading: mocks.loading,
      isError: mocks.listError,
      refresh: mocks.refresh,
    };
  },
}));

vi.mock("@multica/views/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/views/navigation")>();
  return {
    ...actual,
    useOptionalNavigation: () => ({
      push: mocks.push,
      replace: mocks.replace,
      pathname: "/acme/cockpit",
      searchParams: new URLSearchParams(mocks.search),
      hash: "",
    }),
  };
});

vi.mock("@multica/custom-omac", () => ({
  OmacBridgeClient: class {},
  useOmacBridgeState: () => mocks.omac,
  OmacWorkspace: (props: WorkspaceProps) => {
    mocks.workspaceProps = props;
    return (
      <div
        data-testid="omac-workspace"
        data-parent={props.initialParentIssueId ?? ""}
        data-context={props.requirementContext?.id ?? ""}
        data-linked={props.linkedRequirement?.id ?? ""}
      />
    );
  },
}));

vi.mock("./use-requirement-context", () => ({
  useRequirementContext: (requirement: Requirement | null) => ({
    context: requirement ? mocks.requirementContext : null,
    prd: requirement ? mocks.prd : null,
    loading: false,
  }),
}));

vi.mock("./requirement-detail", () => ({
  RequirementDetail: (props: DetailProps) => {
    mocks.detailProps = props;
    return (
      <aside
        data-testid="requirement-detail"
        data-req={props.requirement.id}
        data-workbench={props.workbench}
      >
        <button type="button" onClick={props.onChanged}>刷新需求</button>
        <button type="button" onClick={() => props.onSwitchWorkbench?.("dev")}>切换研发</button>
        <button
          type="button"
          onClick={() => props.onOpenWorkbench?.("/acme/requirements/collab/issue-uuid-1")}
        >
          打开门禁深链
        </button>
      </aside>
    );
  },
}));

vi.mock("./retro-archive", () => ({
  RetroArchivePanel: (props: RetroProps) => {
    mocks.retroProps = props;
    return <div data-testid="retro-archive" data-req={props.requirement.id} />;
  },
}));

vi.mock("./docs", () => ({
  DocsWorkbench: (props: DocsProps) => {
    mocks.docsProps = props;
    return (
      <div
        data-testid="docs-workbench"
        data-req={props.selected?.id ?? ""}
        data-initial-view={props.initialView ?? ""}
      >
        <button type="button" onClick={() => props.onSelectRequirement("REQ-0239")}>
          切换需求
        </button>
        <button
          type="button"
          onClick={() => props.onOpenWorkbench("/acme/requirements/collab/issue-uuid-1")}
        >
          打开门禁深链
        </button>
        <button type="button" onClick={props.onChanged}>
          刷新文档
        </button>
        <button
          type="button"
          onClick={() =>
            props.onOpenResearchWorkbench({ entryId: "BR-005", categoryKey: "business_rule" })
          }
        >
          去调研处理知识
        </button>
        <button
          type="button"
          onClick={() => props.onOpenResearchWorkbench({ zone: "output" })}
        >
          去调研新建候选需求
        </button>
        <button
          type="button"
          onClick={() =>
            props.onOpenResearchWorkbench({ zone: "materials", intake: "material" })
          }
        >
          去调研登记素材
        </button>
      </div>
    );
  },
}));

vi.mock("./research/research-workbench", () => ({
  ResearchWorkbench: (props: ResearchProps) => {
    mocks.researchProps = props;
    return (
      <div
        data-testid="research-workbench"
        data-project={props.project.id}
        data-candidates={props.candidates.map((row) => row.id).join(",")}
        data-selected={props.selected?.id ?? ""}
      />
    );
  },
}));

vi.mock("./dev/dev-workbench", () => ({
  DevWorkbench: (props: DevProps) => {
    mocks.devProps = props;
    return (
      <div
        data-testid="dev-workbench"
        data-project={props.project.id}
        data-requirements={props.requirements.map((row) => row.id).join(",")}
        data-selected={props.selected?.id ?? ""}
        data-open-direct-input={props.openDirectInput ? "true" : "false"}
      />
    );
  },
}));

vi.mock("./dev/api", () => ({
  REQUIREMENT_GATE_ENDPOINT: "/api/requirements/gate",
  REQUIREMENT_DIRECT_INPUT_ENDPOINT: "/api/requirements/direct",
  approveRequirementGate: vi.fn(),
  createDirectRequirement: vi.fn(),
  gateErrorMessage: vi.fn(),
  parseGateDecisionResponse: vi.fn(),
  setRequirementProperty: vi.fn(),
}));

import { COCKPIT_COPY } from "./copy";
import { CockpitPage } from "./cockpit-page";
import { cockpitProjectPrefKey } from "./workbench-model";

function project(overrides: Partial<Project>): Project {
  return {
    id: "p1",
    workspace_id: "ws-1",
    title: "项目一",
    visibility: "workspace",
    description: null,
    icon: null,
    status: "planned",
    priority: "none",
    lead_type: null,
    lead_id: null,
    start_date: null,
    due_date: null,
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    issue_count: 0,
    done_count: 0,
    resource_count: 0,
    ...overrides,
  };
}

const PROJECTS: readonly Project[] = [
  project({ id: "p1", title: "项目一" }),
  project({ id: "p2", title: "项目二" }),
];

const REQUIREMENTS: readonly Requirement[] = [
  {
    id: "REQ-0241",
    issueId: "issue-uuid-1",
    projectId: "p1",
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "clarifying",
    openQuestions: 1,
    slices: { done: 1, total: 3 },
    todos: [{ kind: "gate", text: "材料确认" }],
    href: "/acme/requirements/collab/issue-uuid-1",
  },
  {
    id: "REQ-0239",
    issueId: "issue-uuid-9",
    projectId: "p1",
    title: "PRD 规则矩阵",
    group: "ai",
    statusKey: "station_3",
    status: "PRD 定稿",
    priority: "期望",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 1, total: 2 },
    todos: [],
    href: "/acme/requirements/collab/issue-uuid-9",
  },
  {
    id: "REQ-0235",
    issueId: "issue-uuid-2",
    projectId: "p1",
    title: "需求池字段与看板筛选对齐",
    group: "ai",
    statusKey: "station_7",
    status: "开发",
    priority: "期望",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 2, total: 2 },
    todos: [],
    href: "/acme/requirements/collab/issue-uuid-2",
  },
  {
    id: "REQ-0221",
    issueId: "issue-uuid-3",
    projectId: "p1",
    title: "需求覆盖率统计接入",
    group: "milestone",
    statusKey: "archived",
    status: "已归档",
    priority: "必达",
    specStatus: "finalized",
    openQuestions: 0,
    slices: { done: 2, total: 2 },
    todos: [],
    href: "/acme/requirements/collab/issue-uuid-3",
  },
  {
    id: "REQ-0300",
    issueId: "issue-uuid-30",
    projectId: "p2",
    title: "另一个项目的候选需求",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "可选",
    specStatus: "missing",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
  },
];

function contract(overrides: Partial<ContractRecord>): ContractRecord {
  return {
    id: "contract-1",
    version: 1,
    wish: "实现需求",
    attachments: [],
    createdAt: 1,
    contractPath: "/tmp/contract.json",
    execution: "not_configured",
    sync: "disabled",
    tasks: [],
    ...overrides,
  };
}

function renderPage(workbench?: WorkbenchId) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CockpitPage workbench={workbench} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  mocks.projects = PROJECTS;
  mocks.requirements = REQUIREMENTS;
  mocks.loading = false;
  mocks.listError = false;
  mocks.search = "?project=p1";
  mocks.refresh.mockReset();
  mocks.push.mockReset();
  mocks.replace.mockReset();
  mocks.modalOpen.mockReset();
  mocks.deliveryProjectId = undefined;
  mocks.omac.state = { contracts: [] };
  mocks.omac.setState.mockReset();
  mocks.omac.connection = "connected";
  mocks.omac.connectionError = null;
  mocks.omac.reconnect.mockReset();
  mocks.workspaceProps = null;
  mocks.detailProps = null;
  mocks.retroProps = null;
  mocks.docsProps = null;
  mocks.researchProps = null;
  mocks.devProps = null;
  mocks.prd = { id: "doc-1", title: "已读同步 PRD", content: "# PRD" };
});

afterEach(() => {
  cleanup();
});

describe("CockpitPage workbench shell", () => {
  it("renders the shared header and research workbench without the five-stage track", async () => {
    renderPage();

    const region = await screen.findByRole("region", { name: "调研工作台" });
    expect(screen.getByRole("button", { name: /调研工作台/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /文档工作台/ }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: /研发工作台/ }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: /调研工作台/ }).getAttribute("data-count")).toBe("1");
    expect(screen.getByRole("button", { name: /文档工作台/ }).getAttribute("data-count")).toBe("2");
    expect(screen.getByRole("button", { name: /研发工作台/ }).getAttribute("data-count")).toBe("2");

    const projectSelect = screen.getByLabelText("项目选择器") as HTMLSelectElement;
    expect(projectSelect.value).toBe("p1");
    expect(Array.from(projectSelect.options).map((option) => option.textContent)).toEqual([
      "选择项目",
      "项目一",
      "项目二",
    ]);
    const requirementSelect = screen.getByLabelText("需求选择器") as HTMLSelectElement;
    expect(Array.from(requirementSelect.options).map((option) => option.textContent)).toEqual([
      "选择需求",
      "REQ-0241 跨端消息已读同步",
    ]);

    expect(screen.queryByRole("region", { name: "五阶段进度" })).toBeNull();

    const research = within(region).getByTestId("research-workbench");
    expect(research.getAttribute("data-project")).toBe("p1");
    expect(research.getAttribute("data-candidates")).toBe("REQ-0241");
    expect(research.getAttribute("data-selected")).toBe("");
    expect(mocks.researchProps?.slug).toBe("acme");
    expect(mocks.researchProps?.project.id).toBe("p1");
    expect(mocks.deliveryProjectId).toBe("p1");
    await waitFor(() =>
      expect(localStorage.getItem(cockpitProjectPrefKey("ws-1"))).toBe("p1"),
    );
  });

  it("switches workbench while preserving ?project= and ?req=", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage();
    await screen.findByRole("region", { name: "调研工作台" });

    fireEvent.click(screen.getByRole("button", { name: /文档工作台/ }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/docs?project=p1&req=REQ-0241");

    fireEvent.click(screen.getByRole("button", { name: /研发工作台/ }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/dev?project=p1&req=REQ-0241");
  });

  it("slices the same project pool by workbench and passes the workbench to detail", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("docs");

    const docs = await screen.findByRole("region", { name: "文档工作台" });
    expect(await within(docs).findByTestId("docs-workbench")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "五阶段进度" })).toBeNull();
    expect(mocks.docsProps?.project.id).toBe("p1");
    expect(mocks.docsProps?.requirements.map((row) => row.id)).toEqual(["REQ-0241", "REQ-0239"]);
    expect(mocks.docsProps?.selected?.id).toBe("REQ-0241");
    expect(mocks.docsProps?.prd?.id).toBe("doc-1");
    expect(docs.querySelectorAll("[data-requirement]")).toHaveLength(0);
    expect((screen.getByLabelText("需求选择器") as HTMLSelectElement).options).toHaveLength(3);
    expect(mocks.detailProps).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "切换需求" }));
    expect(mocks.replace).toHaveBeenCalledWith("/acme/cockpit/docs?project=p1&req=REQ-0239");
    fireEvent.click(screen.getByRole("button", { name: "打开门禁深链" }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/requirements/collab/issue-uuid-1");
    fireEvent.click(screen.getByRole("button", { name: "刷新文档" }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    cleanup();

    mocks.search = "?project=p1&req=REQ-0235";
    renderPage("dev");
    const dev = await screen.findByRole("region", { name: "研发工作台" });
    const devWorkbench = within(dev).getByTestId("dev-workbench");
    expect(devWorkbench.getAttribute("data-project")).toBe("p1");
    expect(devWorkbench.getAttribute("data-requirements")).toContain("REQ-0235");
    expect(devWorkbench.getAttribute("data-requirements")).toContain("REQ-0221");
    expect(devWorkbench.getAttribute("data-selected")).toBe("REQ-0235");
    expect(mocks.devProps?.project.id).toBe("p1");
    expect(mocks.devProps?.selected?.id).toBe("REQ-0235");
  });

  it.each([
    ["?project=p1&req=REQ-0241&docsView=review", "review"],
    ["?project=p1&req=REQ-0241&docsView=%20REVIEW%20", "review"],
    ["?project=p1&req=REQ-0241&docsView=bogus", null],
    ["?project=p1&req=REQ-0241", null],
  ])("parses docsView from %s into initialView=%s", async (search, expected) => {
    mocks.search = search;
    renderPage("docs");
    expect(await screen.findByTestId("docs-workbench")).toBeTruthy();
    expect(mocks.docsProps?.initialView).toBe(expected);
  });

  it("shows the select-project empty state without mounting workbench content", async () => {
    mocks.search = "";
    renderPage();

    expect(await screen.findByText(COCKPIT_COPY.projectSelectTitle)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "调研工作台" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByTestId("requirement-detail")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("restores the last accessible project into the URL and waits before mounting content", async () => {
    localStorage.setItem(cockpitProjectPrefKey("ws-1"), "p1");
    mocks.search = "";
    renderPage();

    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/acme/cockpit/research?project=p1"),
    );
    expect(screen.queryByRole("region", { name: "调研工作台" })).toBeNull();
  });

  it("passes a valid docsView to the docs workbench and drops invalid values", async () => {
    mocks.search = "?project=p1&req=REQ-0241&docsView=Review";
    renderPage("docs");
    await screen.findByTestId("docs-workbench");
    expect(mocks.docsProps?.initialView).toBe("review");
    cleanup();

    mocks.search = "?project=p1&req=REQ-0241&docsView=gallery";
    renderPage("docs");
    await screen.findByTestId("docs-workbench");
    expect(mocks.docsProps?.initialView).toBeNull();
  });

  it("parses reqPending as a subset of reqs for the docs workbench", async () => {
    mocks.search = "?project=p1&req=REQ-0241&scenario=prd&reqs=REQ-0241,REQ-0239&reqPending=req-0239,REQ-9999";
    renderPage("docs");
    await screen.findByTestId("docs-workbench");
    expect(mocks.docsProps?.deliverableRequirementIds).toEqual(["REQ-0241", "REQ-0239"]);
    expect(mocks.docsProps?.deliverablePendingRequirementIds).toEqual(["REQ-0239"]);
  });

  it("preserves docsView when restoring the last accessible project into the URL", async () => {
    localStorage.setItem(cockpitProjectPrefKey("ws-1"), "p1");
    mocks.search = "?req=REQ-0241&docsView=review";
    renderPage("docs");
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith(
        "/acme/cockpit/docs?project=p1&req=REQ-0241&docsView=review",
      ),
    );
  });

  it("offers project creation when no projects are visible", async () => {
    mocks.projects = [];
    mocks.search = "";
    renderPage();

    expect(await screen.findByText(COCKPIT_COPY.noProjectsTitle)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "调研工作台" })).toBeNull();
    expect((screen.getByLabelText("项目选择器") as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: COCKPIT_COPY.createProject }));
    expect(mocks.modalOpen).toHaveBeenCalledWith("create-project");
  });

  it("does not mount content for an inaccessible or private project param", async () => {
    mocks.search = "?project=p-private";
    renderPage();

    expect(await screen.findByText(COCKPIT_COPY.projectUnavailableTitle)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "调研工作台" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    const options = Array.from(
      (screen.getByLabelText("项目选择器") as HTMLSelectElement).options,
    ).map((option) => option.textContent);
    expect(options).not.toContain("私有项目");
    expect(screen.queryByText("私有项目")).toBeNull();
  });

  it("shows guided empty states per workbench when the project has no data", async () => {
    mocks.requirements = [];
    renderPage("research");
    expect(await screen.findByTestId("research-workbench")).toBeTruthy();
    expect(mocks.researchProps?.candidates).toEqual([]);
    expect(screen.queryByRole("region", { name: "五阶段进度" })).toBeNull();
    expect(screen.queryByLabelText("需求选择器")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    cleanup();

    renderPage("docs");
    expect(await screen.findByTestId("docs-workbench")).toBeTruthy();
    expect(mocks.docsProps?.requirements).toEqual([]);
    expect(screen.queryByText(COCKPIT_COPY.docsEmptyTitle)).toBeNull();
    cleanup();

    renderPage("dev");
    const dev = await screen.findByRole("region", { name: "研发工作台" });
    expect(within(dev).getByTestId("dev-workbench")).toBeTruthy();
    expect(mocks.devProps?.requirements).toEqual([]);
  });

  it("shows a slice-empty state when the project has data in other slices", async () => {
    mocks.requirements = REQUIREMENTS.filter((row) => row.id === "REQ-0241").map(
      (row): Requirement => ({ ...row, workbenchSlices: ["research"] }),
    );
    renderPage("dev");
    expect(await screen.findByText(COCKPIT_COPY.sliceEmptyTitle)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: COCKPIT_COPY.sliceGoWorkbench(COCKPIT_COPY.workbenchLabels.research, 1),
      }),
    );
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/research?project=p1");
    expect(
      screen.queryByRole("button", {
        name: COCKPIT_COPY.sliceGoWorkbench(COCKPIT_COPY.workbenchLabels.docs, 1),
      }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: COCKPIT_COPY.sliceDirectInputAction }));
    expect(await screen.findByTestId("dev-workbench")).toBeTruthy();
    expect(mocks.devProps?.openDirectInput).toBe(true);
  });

  it("MULT-256: mounts the dev workbench with pending analysis rows when only docs-slice requirements exist", async () => {
    mocks.requirements = REQUIREMENTS.filter((row) => row.id === "REQ-0241");
    renderPage("dev");
    const dev = await screen.findByRole("region", { name: "研发工作台" });
    expect(within(dev).getByTestId("dev-workbench")).toBeTruthy();
    expect(screen.queryByText(COCKPIT_COPY.sliceEmptyTitle)).toBeNull();
    expect(mocks.devProps?.requirements).toEqual([]);
    expect(mocks.devProps?.pendingAnalysis?.map((row) => row.id)).toEqual(["REQ-0241"]);
  });

  it("MULT-256: passes only docs-slice requirements as pending analysis while keeping the dev selector unchanged", async () => {
    renderPage("dev");
    const dev = await screen.findByRole("region", { name: "研发工作台" });
    expect(within(dev).getByTestId("dev-workbench")).toBeTruthy();
    expect(mocks.devProps?.pendingAnalysis?.map((row) => row.id)).toEqual([
      "REQ-0241",
      "REQ-0239",
    ]);
    expect(mocks.devProps?.requirements.map((row) => row.id)).toEqual(["REQ-0235", "REQ-0221"]);
    const selector = screen.getByLabelText("需求选择器") as HTMLSelectElement;
    expect(Array.from(selector.options).map((option) => option.textContent)).toEqual([
      "选择需求",
      "REQ-0235 需求池字段与看板筛选对齐",
      "REQ-0221 需求覆盖率统计接入",
    ]);
  });

  it("keeps a selected requirement outside the current slice visible in the header selector", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("dev");
    await screen.findByRole("region", { name: "研发工作台" });

    const selector = screen.getByLabelText("需求选择器") as HTMLSelectElement;
    expect(selector.value).toBe("REQ-0241");
    expect(Array.from(selector.options).map((option) => option.textContent)).toEqual([
      "选择需求",
      "REQ-0235 需求池字段与看板筛选对齐",
      "REQ-0221 需求覆盖率统计接入",
      "REQ-0241 跨端消息已读同步（其他切片）",
    ]);
  });

  it("mounts the dev workbench for a selected requirement outside the dev slice", async () => {
    mocks.requirements = REQUIREMENTS.filter((row) => row.id === "REQ-0241");
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("dev");
    const dev = await screen.findByRole("region", { name: "研发工作台" });
    expect(within(dev).getByTestId("dev-workbench")).toBeTruthy();
    expect(screen.queryByText(COCKPIT_COPY.sliceEmptyTitle)).toBeNull();
    expect(mocks.devProps?.selected?.id).toBe("REQ-0241");
    const selector = screen.getByLabelText("需求选择器") as HTMLSelectElement;
    expect(selector.value).toBe("REQ-0241");
    expect(Array.from(selector.options).map((option) => option.textContent)).toContain(
      "REQ-0241 跨端消息已读同步（其他切片）",
    );
  });

  it("updates project and requirement selection through the URL", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage();
    await screen.findByRole("region", { name: "调研工作台" });

    fireEvent.change(screen.getByLabelText("项目选择器"), { target: { value: "p2" } });
    expect(mocks.replace).toHaveBeenCalledWith("/acme/cockpit/research?project=p2");

    mocks.replace.mockClear();
    fireEvent.change(screen.getByLabelText("需求选择器"), { target: { value: "REQ-0241" } });
    expect(mocks.replace).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=REQ-0241",
    );
  });

  it("keeps retro sign-off in the dev workbench and only offers a read-only jump elsewhere", async () => {
    mocks.search = "?project=p1&req=REQ-0221";
    renderPage("research");
    await screen.findByRole("region", { name: "调研工作台" });
    expect(screen.getByRole("region", { name: COCKPIT_COPY.retroReadonlyTitle })).toBeTruthy();
    expect(screen.queryByTestId("retro-archive")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: COCKPIT_COPY.retroGoDev }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/dev?project=p1&req=REQ-0221");
    cleanup();

    mocks.search = "?project=p1&req=REQ-0221";
    mocks.omac.state = {
      contracts: [contract({ id: "retro-contract", parentIssueId: "REQ-0221", version: 4, createdAt: 20 })],
    };
    renderPage("dev");
    await screen.findByRole("region", { name: "研发工作台" });
    expect(screen.queryByRole("region", { name: COCKPIT_COPY.retroReadonlyTitle })).toBeNull();
    const dev = await screen.findByRole("region", { name: "研发工作台" });
    expect(within(dev).getByTestId("dev-workbench")).toBeTruthy();
    expect(mocks.devProps?.selected?.id).toBe("REQ-0221");
    expect(mocks.devProps?.contracts.map((entry) => entry.id)).toEqual(["retro-contract"]);
  });

  it("renders requirement loading and error states with retry", async () => {
    mocks.loading = true;
    renderPage();
    expect(await screen.findByText(COCKPIT_COPY.loadingRequirements)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    cleanup();

    mocks.loading = false;
    mocks.listError = true;
    renderPage();
    expect(await screen.findByText(COCKPIT_COPY.loadRequirementsFailed)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: COCKPIT_COPY.retry }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("passes the project and selected requirement into the dev workbench", async () => {
    mocks.search = "?project=p1&req=REQ-0235";
    renderPage("dev");
    await screen.findByRole("region", { name: "研发工作台" });

    expect(mocks.devProps?.wsId).toBe("ws-1");
    expect(mocks.devProps?.slug).toBe("acme");
    expect(mocks.devProps?.project.id).toBe("p1");
    expect(mocks.devProps?.selected?.id).toBe("REQ-0235");
  });

  it("lets research and docs own their scrolling inside a bounded area", async () => {
    renderPage("research");
    const research = await screen.findByRole("region", { name: "调研工作台" });
    expect(research.className).toContain("overflow-hidden");
    expect(research.className).not.toContain("overflow-y-auto");
    cleanup();

    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("docs");
    const docs = await screen.findByRole("region", { name: "文档工作台" });
    expect(docs.className).toContain("overflow-hidden");
    expect(docs.className).not.toContain("overflow-y-auto");
  });

  it("does not render a separate assistant config entry in the cockpit header", async () => {
    renderPage();
    await screen.findByRole("region", { name: "调研工作台" });
    expect(screen.queryByRole("button", { name: "助手配置" })).toBeNull();
    expect(mocks.push).not.toHaveBeenCalledWith("/acme/cockpit/assistants");
  });

  it("opens the research workbench deep link for knowledge/OQ entries from the docs workbench", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("docs");
    await screen.findByRole("region", { name: "文档工作台" });
    fireEvent.click(screen.getByRole("button", { name: "去调研处理知识" }));
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=REQ-0241&entry=BR-005&category=business_rule",
    );
  });

  it("opens the research workbench output zone for new candidates from the docs workbench", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("docs");
    await screen.findByRole("region", { name: "文档工作台" });
    fireEvent.click(screen.getByRole("button", { name: "去调研新建候选需求" }));
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=REQ-0241&zone=output",
    );
  });

  it("passes the one-shot material intake hand-off into the research workbench URL", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("docs");
    await screen.findByRole("region", { name: "文档工作台" });
    fireEvent.click(screen.getByRole("button", { name: "去调研新建候选需求" }));
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=REQ-0241&zone=output",
    );
    fireEvent.click(screen.getByRole("button", { name: "去调研登记素材" }));
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/acme/cockpit/research?project=p1&req=REQ-0241&zone=materials&intake=material",
    );
  });

  it("opens the requirement management ledger from the cockpit header", async () => {
    renderPage("research");
    await screen.findByRole("region", { name: "调研工作台" });
    const button = screen.getByRole("button", { name: COCKPIT_COPY.requirementsManagement });
    expect(button.getAttribute("title")).toBe("项目需求池：管理全部需求（新建、筛选、查看详情）");
    fireEvent.click(button);
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/requirements");
  });

  it("carries intake=material when the docs workbench hands off material intake", async () => {
    mocks.search = "?project=p1&req=REQ-0241";
    renderPage("docs");
    await screen.findByRole("region", { name: "文档工作台" });
    mocks.docsProps?.onOpenResearchWorkbench({ zone: "materials", intake: "material" });
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=REQ-0241&zone=materials&intake=material",
    );
  });

  it("passes the whole project pool and the issues zone deep link into the dev workbench", async () => {
    mocks.requirements = REQUIREMENTS.filter((row) => row.id === "REQ-0241");
    mocks.search = "?project=p1&zone=issues";
    renderPage("dev");

    expect(await screen.findByTestId("dev-workbench")).toBeTruthy();
    expect(screen.queryByText(COCKPIT_COPY.sliceEmptyTitle)).toBeNull();
    expect(mocks.devProps?.openIssues).toBe(true);
    expect(mocks.devProps?.requirements).toEqual([]);
    expect(mocks.devProps?.projectRequirements?.map((row) => row.id)).toEqual(["REQ-0241"]);
  });
});
