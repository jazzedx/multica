// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ContractRecord } from "@multica/custom-omac/model";
import type { Requirement } from "../delivery-control/model";

type OmacConnection = "loading" | "connected" | "error";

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
  onChanged: () => void;
  onOpenEngineering: () => void;
  onOpenWorkbench?: (href: string | undefined) => void;
}

interface RetroProps {
  requirement: Requirement;
  contracts: readonly ContractRecord[];
  prd: { id: string; title: string; content: string } | null;
}

const mocks = vi.hoisted(() => ({
  requirements: [] as readonly Requirement[],
  loading: false,
  listError: false,
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  search: "",
  omac: {
    state: { contracts: [] as ContractRecord[] },
    setState: vi.fn(),
    connection: "connected" as OmacConnection,
    connectionError: null as string | null,
    reconnect: vi.fn(),
  },
  workspaceProps: null as WorkspaceProps | null,
  detailProps: null as DetailProps | null,
  retroProps: null as RetroProps | null,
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

vi.mock("../delivery-control/use-delivery-requirements", () => ({
  useDeliveryRequirements: () => ({
    requirements: mocks.requirements,
    isLoading: mocks.loading,
    isError: mocks.listError,
    refresh: mocks.refresh,
  }),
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
      <aside data-testid="requirement-detail" data-req={props.requirement.id}>
        <button type="button" onClick={props.onChanged}>刷新需求</button>
        <button type="button" onClick={props.onOpenEngineering}>在研发蓝图舱继续</button>
        <button
          type="button"
          onClick={() => props.onOpenWorkbench?.("/acme/requirements/collab/issue-uuid-1")}
        >
          前往工作台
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

import { COCKPIT_VIEW_PREF_KEY } from "./model";
import { CockpitPage } from "./cockpit-page";

const REQUIREMENTS: readonly Requirement[] = [
  {
    id: "REQ-0241",
    issueId: "issue-uuid-1",
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "clarifying",
    openQuestions: 1,
    slices: { done: 1, total: 3 },
    todos: [{ kind: "gate", text: "G1 材料确认" }],
    href: "/acme/requirements/collab/issue-uuid-1",
  },
  {
    id: "REQ-0235",
    issueId: "issue-uuid-2",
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
    title: "需求覆盖率统计接入",
    group: "milestone",
    statusKey: "archived",
    status: "已归档",
    priority: "必达",
    specStatus: "finalized",
    openQuestions: 0,
    slices: { done: 2, total: 2 },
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

beforeEach(() => {
  localStorage.clear();
  mocks.requirements = REQUIREMENTS;
  mocks.loading = false;
  mocks.listError = false;
  mocks.search = "";
  mocks.refresh.mockReset();
  mocks.push.mockReset();
  mocks.replace.mockReset();
  mocks.omac.state = { contracts: [] };
  mocks.omac.setState.mockReset();
  mocks.omac.connection = "connected";
  mocks.omac.connectionError = null;
  mocks.omac.reconnect.mockReset();
  mocks.workspaceProps = null;
  mocks.detailProps = null;
  mocks.retroProps = null;
  mocks.prd = { id: "doc-1", title: "已读同步 PRD", content: "# PRD" };
});

afterEach(() => {
  cleanup();
});

describe("CockpitPage", () => {
  it("renders the five-stage rail and the delivery projection in the business cabin", () => {
    render(<CockpitPage />);

    expect(screen.getByRole("button", { name: "业务需求舱" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "研发蓝图舱" }).getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelectorAll("[data-stage]")).toHaveLength(5);
    const stageCount = (key: string) =>
      document.querySelector(`[data-stage="${key}"]`)?.getAttribute("data-count");
    expect(stageCount("research")).toBe("1");
    expect(stageCount("analysis")).toBe("0");
    expect(stageCount("development")).toBe("1");
    expect(stageCount("release")).toBe("0");
    expect(stageCount("retro")).toBe("1");

    const business = screen.getByRole("region", { name: "业务需求舱" });
    expect(within(business).getByText("需求规格清单")).toBeTruthy();
    expect(within(business).getByText("REQ-0241")).toBeTruthy();
    expect(within(business).getByText("跨端消息已读同步")).toBeTruthy();
    expect(within(business).getByText("待澄清")).toBeTruthy();
    expect(within(business).getByText("1/3")).toBeTruthy();
    expect(within(business).getByText("1 项")).toBeTruthy();
    expect(within(business).getByText("调研")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "研发蓝图舱" })).toBeNull();
    expect(screen.getByText("未选择需求")).toBeTruthy();
    expect(screen.getByTestId("omac-workspace").closest("section")?.hasAttribute("hidden")).toBe(true);
  });

  it("switches cabin, persists the preference and updates the URL", () => {
    render(<CockpitPage />);

    fireEvent.click(screen.getByRole("button", { name: "研发蓝图舱" }));
    expect(screen.getByRole("button", { name: "研发蓝图舱" }).getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem(COCKPIT_VIEW_PREF_KEY)).toBe("engineering");
    expect(mocks.replace).toHaveBeenCalledWith("/acme/cockpit?view=engineering");
    expect(screen.getByTestId("omac-workspace")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "业务需求舱" })).toBeNull();
  });

  it("starts on the stored cabin preference", () => {
    localStorage.setItem(COCKPIT_VIEW_PREF_KEY, "engineering");
    render(<CockpitPage />);
    expect(screen.getByRole("button", { name: "研发蓝图舱" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("omac-workspace")).toBeTruthy();
  });

  it("reads the cabin and selected requirement from the URL and links the blueprint", () => {
    mocks.search = "?view=engineering&req=REQ-0241";
    mocks.omac.state = {
      contracts: [
        contract({ id: "id-link", parentIssueId: "REQ-0241", version: 2, createdAt: 20 }),
        contract({ id: "uuid-link", parentIssueId: "issue-uuid-1", version: 3, createdAt: 30 }),
      ],
    };
    render(<CockpitPage />);

    expect(screen.getByRole("button", { name: "研发蓝图舱" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Spec 待澄清 · 蓝图 v3")).toBeTruthy();
    expect(screen.getByText("已关联 2 份蓝图")).toBeTruthy();
    const workspace = screen.getByTestId("omac-workspace");
    expect(workspace.getAttribute("data-parent")).toBe("issue-uuid-1");
    expect(workspace.getAttribute("data-linked")).toBe("REQ-0241");
    expect(mocks.workspaceProps?.linkedRequirement).toEqual({
      id: "REQ-0241",
      label: "REQ-0241 跨端消息已读同步",
    });
    expect(mocks.workspaceProps?.requirementContext).toBe(mocks.requirementContext);
  });

  it("selects a requirement row, shows its spec badge and opens the collaboration workbench", () => {
    render(<CockpitPage />);

    fireEvent.click(screen.getByText("跨端消息已读同步"));
    expect(mocks.replace).toHaveBeenCalledWith("/acme/cockpit?view=business&req=REQ-0241");
    expect(screen.getByText("Spec 待澄清 · 蓝图未关联")).toBeTruthy();
    const row = document.querySelector('[data-requirement="REQ-0241"]') as HTMLElement;
    expect(row.getAttribute("data-selected")).toBe("true");

    mocks.replace.mockClear();
    fireEvent.click(within(row).getByRole("button", { name: "打开协同工作台" }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/requirements/collab/issue-uuid-1");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("shows per-requirement progress and hands the detail panel to the engineering cabin", () => {
    mocks.omac.state = {
      contracts: [
        contract({
          id: "linked",
          parentIssueId: "REQ-0241",
          version: 2,
          createdAt: 20,
          tasks: [
            {
              id: "TASK-1",
              title: "实现同步",
              role: "Worker",
              deps: [],
              stage: "merge",
              acceptance: [],
              logs: [],
            },
            {
              id: "TASK-2",
              title: "验证同步",
              role: "Reviewer",
              deps: ["TASK-1"],
              stage: "exec",
              acceptance: [],
              logs: [],
            },
          ],
        }),
      ],
    };
    render(<CockpitPage />);

    fireEvent.click(screen.getByText("跨端消息已读同步"));
    const row = document.querySelector('[data-requirement="REQ-0241"]') as HTMLElement;
    const progressCell = row.querySelector("[data-progress]");
    expect(progressCell?.getAttribute("data-progress")).toBe("40");
    expect(progressCell?.textContent).toBe("40%");

    expect(screen.getByTestId("requirement-detail").getAttribute("data-req")).toBe("REQ-0241");
    expect(mocks.detailProps?.requirement.id).toBe("REQ-0241");
    expect(mocks.detailProps?.contracts).toHaveLength(1);
    expect(mocks.detailProps?.prd).toEqual(mocks.prd);
    expect(mocks.detailProps?.requirementContext).toBe(mocks.requirementContext);
    expect(screen.getByTestId("omac-workspace").getAttribute("data-context")).toBe("REQ-0241");

    fireEvent.click(screen.getByRole("button", { name: "刷新需求" }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "前往工作台" }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/requirements/collab/issue-uuid-1");

    mocks.replace.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "在研发蓝图舱继续" }));
    expect(localStorage.getItem(COCKPIT_VIEW_PREF_KEY)).toBe("engineering");
    expect(mocks.replace).toHaveBeenCalledWith("/acme/cockpit?view=engineering&req=REQ-0241");
    expect(screen.getByRole("button", { name: "研发蓝图舱" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows a dash when a requirement has neither child slices nor linked contract tasks", () => {
    mocks.requirements = [{ ...REQUIREMENTS[0]!, slices: { done: 0, total: 0 }, todos: [] }];
    render(<CockpitPage />);

    const row = document.querySelector('[data-requirement="REQ-0241"]') as HTMLElement;
    const progressCell = row.querySelector("[data-progress]");
    expect(progressCell?.getAttribute("data-progress")).toBe("");
    expect(progressCell?.textContent).toBe("—");
  });

  it("shows loading, error and empty requirement states", () => {
    mocks.loading = true;
    render(<CockpitPage />);
    expect(screen.getByText("正在加载需求…")).toBeTruthy();
    cleanup();

    mocks.loading = false;
    mocks.listError = true;
    render(<CockpitPage />);
    expect(screen.getByText("需求加载失败，请稍后重试")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    cleanup();

    mocks.listError = false;
    mocks.requirements = [];
    render(<CockpitPage />);
    expect(screen.getByText("暂无需求")).toBeTruthy();
  });

  it("shows the spec-changed pill when a linked blueprint snapshot differs from live context", () => {
    mocks.omac.state = {
      contracts: [
        contract({
          id: "linked",
          parentIssueId: "REQ-0241",
          version: 2,
          createdAt: 20,
          sourceRequirement: {
            id: "REQ-0241",
            title: "跨端消息已读同步",
            issueHash: "old",
            prdHash: "old",
            questionsHash: "old",
            fingerprint: "old",
          },
        }),
      ],
    };
    render(<CockpitPage />);

    fireEvent.click(screen.getByText("跨端消息已读同步"));
    expect(screen.getByText("Spec 已变更 · 待研发确认")).toBeTruthy();
    expect(mocks.detailProps?.requirementContext).toBe(mocks.requirementContext);
  });

  it("renders the merged retro archive view for a requirement in the retro stage", () => {
    mocks.omac.state = {
      contracts: [
        contract({ id: "retro-contract", parentIssueId: "REQ-0221", version: 4, createdAt: 20 }),
      ],
    };
    render(<CockpitPage />);

    fireEvent.click(screen.getByText("需求覆盖率统计接入"));
    expect(screen.getByTestId("retro-archive").getAttribute("data-req")).toBe("REQ-0221");
    expect(mocks.retroProps?.requirement.id).toBe("REQ-0221");
    expect(mocks.retroProps?.contracts.map((entry) => entry.id)).toEqual(["retro-contract"]);
    expect(mocks.retroProps?.prd).toEqual(mocks.prd);
    expect(screen.queryByTestId("requirement-detail")).toBeTruthy();

    fireEvent.click(screen.getByText("跨端消息已读同步"));
    expect(screen.queryByTestId("retro-archive")).toBeNull();
  });

  it("shows the bridge disconnect with reconnect in the engineering cabin", () => {
    mocks.search = "?view=engineering";
    mocks.omac.connection = "error";
    mocks.omac.connectionError = "connection refused";
    render(<CockpitPage />);

    expect(screen.getByRole("alert").textContent).toContain("connection refused");
    expect(screen.getByText("Bridge 已断开")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
    expect(mocks.omac.reconnect).toHaveBeenCalledTimes(1);
  });
});
