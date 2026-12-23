import { describe, expect, it } from "vitest";
import {
  requirementSnapshot,
  type ContractRecord,
  type OmacRequirementContext,
} from "@multica/custom-omac/model";
import type { Requirement } from "../delivery-control/model";
import {
  COCKPIT_VIEW_PREF_KEY,
  cockpitPath,
  cockpitVersionBadge,
  linkedBlueprintSignals,
  linkedContractsForRequirement,
  readViewPreference,
  requirementChangePartLabel,
  requirementChangeSummary,
  requirementDeliveryEvidence,
  requirementProgress,
  requirementRefs,
  retroArchiveStateFromComments,
  viewFromParam,
  writeViewPreference,
} from "./model";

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

function requirement(overrides: Partial<Requirement>): Requirement {
  return {
    id: "REQ-0241",
    issueId: "issue-uuid-1",
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "clarifying",
    openQuestions: 1,
    slices: { done: 0, total: 0 },
    todos: [],
    ...overrides,
  };
}

describe("cockpit view preference", () => {
  it("reads only known view params", () => {
    expect(viewFromParam("business")).toBe("business");
    expect(viewFromParam("engineering")).toBe("engineering");
    expect(viewFromParam("other")).toBeNull();
    expect(viewFromParam(null)).toBeNull();
  });

  it("reads and writes the stored cabin preference", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
    };
    expect(readViewPreference(storage)).toBe("business");
    writeViewPreference("engineering", storage);
    expect(data.get(COCKPIT_VIEW_PREF_KEY)).toBe("engineering");
    expect(readViewPreference(storage)).toBe("engineering");
  });

  it("falls back when storage throws or holds an unknown value", () => {
    expect(
      readViewPreference({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBe("business");
    expect(readViewPreference({ getItem: () => "bogus" })).toBe("business");
    expect(() =>
      writeViewPreference("business", {
        setItem: () => {
          throw new Error("blocked");
        },
      }),
    ).not.toThrow();
  });

  it("builds the cockpit URL with the view and optional requirement", () => {
    expect(cockpitPath("/acme/cockpit", "", "business", null)).toBe("/acme/cockpit?view=business");
    expect(cockpitPath("/acme/cockpit", "#top", "engineering", "REQ-0241")).toBe(
      "/acme/cockpit?view=engineering&req=REQ-0241#top",
    );
  });
});

describe("requirement to blueprint association", () => {
  it("collects the distinct identifier and UUID references", () => {
    expect(requirementRefs(requirement({}))).toEqual(["req-0241", "issue-uuid-1"]);
    expect(requirementRefs(requirement({ issueId: undefined }))).toEqual(["req-0241"]);
  });

  it("matches contracts by parentIssueId against either reference, newest first", () => {
    const contracts = [
      contract({ id: "by-identifier", parentIssueId: " req-0241 ", version: 2, createdAt: 20 }),
      contract({ id: "by-uuid", parentIssueId: "ISSUE-UUID-1", version: 3, createdAt: 30 }),
      contract({ id: "other", parentIssueId: "REQ-9999", version: 9, createdAt: 99 }),
    ];
    const linked = linkedContractsForRequirement(requirement({}), contracts);
    expect(linked.map((entry) => entry.id)).toEqual(["by-uuid", "by-identifier"]);
    expect(linkedContractsForRequirement(null, contracts)).toEqual([]);
    expect(
      linkedContractsForRequirement(requirement({ id: "", issueId: undefined }), contracts),
    ).toEqual([]);
  });

  it("builds the version badge from the latest linked blueprint", () => {
    const badge = cockpitVersionBadge(requirement({}), [
      contract({ id: "old", parentIssueId: "REQ-0241", version: 1, createdAt: 10 }),
      contract({ id: "new", parentIssueId: "issue-uuid-1", version: 3, createdAt: 30 }),
    ]);
    expect(badge).toMatchObject({
      specLabel: "Spec 待澄清",
      blueprintLabel: "蓝图 v3",
      linked: true,
      version: 3,
      contractId: "new",
    });

    expect(
      cockpitVersionBadge(requirement({ specStatus: "draft" }), [
        contract({ id: "unrelated", parentIssueId: "REQ-9999" }),
      ]),
    ).toMatchObject({
      specLabel: "Spec 草稿",
      blueprintLabel: "蓝图未关联",
      linked: false,
    });
    expect(cockpitVersionBadge(null, [])).toBeNull();
  });
});

describe("aggregated requirement progress and blueprint signals", () => {
  function task(
    id: string,
    stage: "spec" | "ready" | "exec" | "review" | "merge",
  ): ContractRecord["tasks"][number] {
    return {
      id,
      title: id,
      role: "Worker",
      deps: [],
      stage,
      acceptance: [],
      logs: [],
    };
  }

  it("combines child issue slices with linked contract tasks", () => {
    const contracts = [
      contract({
        id: "linked",
        parentIssueId: "REQ-0241",
        tasks: [task("TASK-1", "merge"), task("TASK-2", "exec")],
      }),
      contract({
        id: "unrelated",
        parentIssueId: "REQ-9999",
        tasks: [task("TASK-1", "merge"), task("TASK-2", "merge")],
      }),
    ];

    expect(requirementProgress(requirement({ slices: { done: 1, total: 3 } }), contracts)).toEqual({
      percent: 40,
      done: 2,
      total: 5,
      issueDone: 1,
      issueTotal: 3,
      taskDone: 1,
      taskTotal: 2,
    });
    expect(requirementProgress(requirement({ slices: { done: 2, total: 2 } }), [
      contract({ id: "linked", parentIssueId: "issue-uuid-1", tasks: [task("TASK-1", "merge")] }),
    ])).toMatchObject({ percent: 100, done: 3, total: 3 });
    expect(requirementProgress(requirement({ slices: { done: 0, total: 0 } }), [])).toBeNull();
    expect(requirementProgress(null, contracts)).toBeNull();
  });

  it("reads open questions and conflicts from linked contracts, newest first", () => {
    const contracts = [
      contract({
        id: "older",
        parentIssueId: "REQ-0241",
        version: 1,
        createdAt: 10,
        openQuestions: [
          { id: "Q-1", question: "旧问题", blocking: false, assumption: "默认", owner: "产品" },
        ],
        conflicts: [
          { id: "C-1", term: "旧术语", conflict: "旧冲突", blocking: false, resolution: "已处理" },
        ],
      }),
      contract({
        id: "newer",
        parentIssueId: "issue-uuid-1",
        version: 2,
        createdAt: 20,
        openQuestions: [
          { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "" },
        ],
        conflicts: [
          { id: "C-1", term: "订单", conflict: "与术语表不一致", blocking: true, resolution: "" },
        ],
      }),
      contract({
        id: "unrelated",
        parentIssueId: "REQ-9999",
        version: 3,
        createdAt: 30,
        openQuestions: [
          { id: "Q-1", question: "无关问题", blocking: true, assumption: "", owner: "" },
        ],
      }),
    ];

    const signals = linkedBlueprintSignals(requirement({}), contracts);
    expect(signals.questions).toEqual([
      {
        contractId: "newer",
        version: 2,
        id: "Q-1",
        question: "支付方式？",
        blocking: true,
        assumption: "",
        owner: "",
      },
      {
        contractId: "older",
        version: 1,
        id: "Q-1",
        question: "旧问题",
        blocking: false,
        assumption: "默认",
        owner: "产品",
      },
    ]);
    expect(signals.conflicts.map((item) => `${item.contractId}:${item.term}`)).toEqual([
      "newer:订单",
      "older:旧术语",
    ]);
    expect(linkedBlueprintSignals(null, contracts)).toEqual({ questions: [], conflicts: [] });
  });
});

describe("delivery evidence, change summary and retro confirmations", () => {
  function taskWithEvidence(evidence: string): ContractRecord["tasks"][number] {
    return {
      id: "TASK-1",
      title: "实现同步",
      role: "Worker",
      deps: [],
      stage: "merge",
      acceptance: [{ text: "验收证据", status: "passed", evidence }],
      logs: [],
    };
  }

  it("collects video, sandbox and plain links from linked contract acceptance evidence", () => {
    const contracts = [
      contract({
        id: "linked",
        parentIssueId: "REQ-0241",
        version: 2,
        tasks: [
          taskWithEvidence(
            "录屏 https://cdn.example.com/demo.mp4 预览 https://preview.example.com/sandbox/app 文档 https://docs.example.com/spec",
          ),
          {
            id: "TASK-2",
            title: "验证同步",
            role: "Reviewer",
            deps: [],
            stage: "review",
            acceptance: [
              { text: "重复链接", status: "passed", evidence: "https://cdn.example.com/demo.mp4" },
              { text: "无证据", status: "pending" },
            ],
            logs: [],
          },
        ],
      }),
      contract({
        id: "unrelated",
        parentIssueId: "REQ-9999",
        tasks: [taskWithEvidence("https://other.example.com/other")],
      }),
    ];

    const evidence = requirementDeliveryEvidence(requirement({}), contracts);
    expect(evidence.items.map((item) => `${item.taskId}:${item.link.kind}:${item.link.url}`)).toEqual([
      "TASK-1:video:https://cdn.example.com/demo.mp4",
      "TASK-1:sandbox:https://preview.example.com/sandbox/app",
      "TASK-1:link:https://docs.example.com/spec",
      "TASK-2:video:https://cdn.example.com/demo.mp4",
    ]);
    expect(evidence.items.filter((item) => item.taskId === "TASK-1").every(
      (item) => item.criterion === "验收证据",
    )).toBe(true);
    expect(evidence).toMatchObject({ video: 2, sandbox: 1, link: 1 });
    expect(requirementDeliveryEvidence(null, contracts).items).toEqual([]);
  });

  it("summarizes changed-unacknowledged linked contracts and maps the changed parts", () => {
    const sourceContext: OmacRequirementContext = {
      id: "REQ-0241",
      issueId: "issue-uuid-1",
      title: "跨端消息已读同步",
      issueContent: "原描述",
      prdContent: "# PRD v1",
      openQuestions: [{ question: "支付方式？", blocking: true }],
    };
    const currentContext: OmacRequirementContext = {
      ...sourceContext,
      issueContent: "新描述",
      prdContent: "# PRD v2",
      openQuestions: [{ question: "支付方式？", blocking: false }],
    };
    const contracts = [
      contract({
        id: "linked",
        parentIssueId: "REQ-0241",
        version: 2,
        sourceRequirement: requirementSnapshot(sourceContext),
        tasks: [
          { id: "TASK-1", title: "已合并", role: "Worker", deps: [], stage: "merge", acceptance: [], logs: [] },
          { id: "TASK-2", title: "执行中", role: "Worker", deps: [], stage: "exec", acceptance: [], logs: [] },
        ],
      }),
      contract({
        id: "no-source",
        parentIssueId: "REQ-0241",
        version: 1,
        tasks: [],
      }),
    ];

    const changed = requirementChangeSummary(requirement({}), contracts, currentContext);
    expect(changed.pending).toBe(true);
    expect(changed.changedContracts).toBe(1);
    expect(changed.parts).toEqual(["issue", "prd", "questions"]);
    expect(changed.parts.map(requirementChangePartLabel)).toEqual([
      "需求 Issue 正文",
      "PRD 文档",
      "开放问题",
    ]);
    expect(changed.affectedTaskIds).toEqual(["TASK-2"]);
    expect(requirementChangeSummary(requirement({}), contracts, sourceContext).pending).toBe(false);
    expect(requirementChangeSummary(requirement({}), contracts, null).pending).toBe(false);
    expect(requirementChangeSummary(null, contracts, currentContext).pending).toBe(false);
  });

  it("derives dual archive confirmations from root timeline gate markers", () => {
    const comment = (content: string, created_at = "2026-12-16T08:00:00Z") => ({
      content,
      created_at,
    });
    expect(retroArchiveStateFromComments([])).toMatchObject({
      confirmations: { business: false, engineering: false, complete: false },
      ready: false,
    });
    expect(
      retroArchiveStateFromComments([
        comment("/note\n<!-- pipeline:gate gate=archive_confirm_business -->\n\n业务确认归档已通过。"),
      ]),
    ).toMatchObject({
      confirmations: { business: true, engineering: false, complete: false },
      ready: false,
      approvedGates: ["archive_confirm_business"],
    });
    expect(
      retroArchiveStateFromComments([
        comment("<!-- pipeline:gate gate=gate_8 -->", "2026-12-16T08:00:00Z"),
        comment("<!-- pipeline:gate gate=archive_confirm_engineering -->", "2026-12-16T08:01:00Z"),
      ]),
    ).toMatchObject({
      confirmations: { business: true, engineering: true, complete: true },
      ready: true,
    });
  });
});
