// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  DISPATCH_LIMITS,
  createDefaultFlow,
  createDispatchLedger,
  dispatchIssueDescription,
  dispatchKey,
  parseDispatchRecords,
  planDispatch,
  recordMarker,
  stepEntryCommand,
  validateDispatchCommand,
  type DispatchCommand,
  type DispatchContext,
  type DispatchLedgerEntry,
  type DispatchPlan,
  type TargetDirectory,
} from "./index";

const LEADER_ID = "agent-leader";

function entry(over: Partial<DispatchLedgerEntry> = {}): DispatchLedgerEntry {
  const { parent_issue_id, source_step, target, stage, start_mode, dispatch_key } = command();
  return { parent_issue_id, source_step, target, stage, start_mode, dispatch_key, ...over };
}

const directory: TargetDirectory = {
  members: [{ id: "member-u1" }, { id: "member-u2" }],
  agents: [
    { id: "agent-mika", name: "Mika", system_key: "mika", archived_at: null, runtime_bound: true },
    { id: LEADER_ID, name: "Leader", archived_at: null, runtime_bound: true },
    { id: "agent-pm", name: "ProductManager", archived_at: null, runtime_bound: true },
    { id: "agent-designer", name: "Designer", archived_at: null, runtime_bound: true },
    { id: "agent-archived", name: "Architect", archived_at: "2026-12-01T00:00:00Z", runtime_bound: true },
    { id: "agent-unbound", name: "Researcher", archived_at: null, runtime_bound: false },
  ],
  squads: [
    {
      id: "squad-dev",
      leader_id: LEADER_ID,
      archived_at: null,
      members: [{ member_type: "agent", member_id: LEADER_ID }],
    },
    { id: "squad-archived", leader_id: LEADER_ID, archived_at: "2026-12-01T00:00:00Z", members: [] },
    { id: "squad-orphan", leader_id: "agent-gone", archived_at: null, members: [] },
  ],
};

function setup(approvedGates: string[] = [], currentStep: string | null = "research") {
  const config = createDefaultFlow({
    member: { kind: "member", id: "member-u1" },
    prd: { kind: "agent", id: "agent-pm" },
    designer: { kind: "agent", id: "agent-designer" },
  });
  const context: DispatchContext = {
    config,
    currentStep,
    approvedGates,
    directory,
    ledger: createDispatchLedger(),
  };
  return { config, context };
}

function command(over: Partial<DispatchCommand> = {}): DispatchCommand {
  return {
    parent_issue_id: "issue-parent",
    source_step: "research",
    title: "整理客户访谈纪要",
    instructions: {
      inputs: "调研简报 Doc、访谈录音",
      scope: "仅整理 5 位客户的访谈",
      constraints: "",
      acceptance: "纪要覆盖全部访谈问题",
    },
    target: { kind: "agent", id: "agent-pm" },
    stage: 1,
    start_mode: "now",
    expected_outputs: ["访谈纪要"],
    dispatch_key: "research.agent-pm.notes",
    ...over,
  };
}

function plan(over: Partial<DispatchCommand> = {}, ctx?: DispatchContext): DispatchPlan {
  return planDispatch(command(over), ctx ?? setup().context);
}

function invalid(over: Partial<DispatchCommand>, field: string, ctx?: DispatchContext) {
  const result = plan(over, ctx);
  expect(result).toMatchObject({ ok: false, error: { code: "invalid_command", field } });
}

describe("the unified dispatch parameters", () => {
  it("accepts a well-formed command", () => {
    expect(validateDispatchCommand(command())).toEqual([]);
    const result = plan();
    expect(result.ok).toBe(true);
  });

  it("rejects an empty parent, step or title", () => {
    invalid({ parent_issue_id: "" }, "parent_issue_id");
    invalid({ parent_issue_id: "  " }, "parent_issue_id");
    invalid({ source_step: "" }, "source_step");
    invalid({ title: "   " }, "title");
  });

  it("rejects a title or key past the contract limit", () => {
    invalid({ title: "x".repeat(DISPATCH_LIMITS.title + 1) }, "title");
    invalid({ dispatch_key: "k".repeat(DISPATCH_LIMITS.dispatchKey + 1) }, "dispatch_key");
  });

  it("rejects incomplete instructions", () => {
    invalid({ instructions: { inputs: "", scope: "s", constraints: "", acceptance: "a" } }, "instructions.inputs");
    invalid({ instructions: { inputs: "i", scope: " ", constraints: "", acceptance: "a" } }, "instructions.scope");
    invalid({ instructions: { inputs: "i", scope: "s", constraints: "", acceptance: "" } }, "instructions.acceptance");
    // Constraints are the one optional section.
    expect(validateDispatchCommand(command({ instructions: { inputs: "i", scope: "s", constraints: "", acceptance: "a" } }))).toEqual([]);
  });

  it("rejects a malformed target", () => {
    invalid({ target: { kind: "bot", id: "x" } as unknown as DispatchCommand["target"] }, "target.kind");
    invalid({ target: { kind: "agent", id: "" } }, "target.id");
    invalid({ target: undefined as unknown as DispatchCommand["target"] }, "target");
  });

  it("rejects a stage that is not a positive integer", () => {
    for (const stage of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      invalid({ stage }, "stage");
    }
    expect(validateDispatchCommand(command({ stage: 3 }))).toEqual([]);
  });

  it("rejects anything but now / backlog", () => {
    invalid({ start_mode: "later" as DispatchCommand["start_mode"] }, "start_mode");
    expect(validateDispatchCommand(command({ start_mode: "backlog" }))).toEqual([]);
  });

  it("rejects a dispatch without expected outputs or with a blank one", () => {
    invalid({ expected_outputs: [] }, "expected_outputs");
    invalid({ expected_outputs: [" "] }, "expected_outputs[0]");
  });

  it("rejects a key the record marker cannot carry", () => {
    invalid({ dispatch_key: "" }, "dispatch_key");
    invalid({ dispatch_key: "has space" }, "dispatch_key");
    invalid({ dispatch_key: "-leading" }, "dispatch_key");
    invalid({ dispatch_key: "含中文" }, "dispatch_key");
  });
});

describe("source_step", () => {
  it("rejects a step the flow does not have", () => {
    expect(plan({ source_step: "ui_final" })).toMatchObject({ ok: false, error: { code: "unknown_step" } });
  });

  it("rejects a request left over from a step the root issue has left", () => {
    const { context } = setup(["materials"], "prd");
    expect(plan({}, context)).toMatchObject({ ok: false, error: { code: "stale_step" } });
    expect(plan({ source_step: "prd" }, context).ok).toBe(true);
  });

  it("rejects a request made before the root issue entered any step", () => {
    expect(plan({}, setup([], null).context)).toMatchObject({ ok: false, error: { code: "stale_step" } });
  });

  it("holds a step behind an unapproved gate, and releases it once approved", () => {
    const locked = setup([], "prd");
    expect(plan({ source_step: "prd" }, locked.context)).toMatchObject({ ok: false, error: { code: "gate_locked" } });
    const open = setup(["materials"], "prd");
    expect(plan({ source_step: "prd" }, open.context).ok).toBe(true);
  });
});

describe("target", () => {
  it("rejects a member, agent or squad the workspace does not have", () => {
    expect(plan({ target: { kind: "member", id: "member-x" } })).toMatchObject({ ok: false, error: { code: "invalid_target" } });
    expect(plan({ target: { kind: "agent", id: "agent-x" } })).toMatchObject({ ok: false, error: { code: "invalid_target" } });
    expect(plan({ target: { kind: "squad", id: "squad-x" } })).toMatchObject({ ok: false, error: { code: "invalid_target" } });
  });

  it("rejects an archived agent or squad, and a squad whose leader is gone", () => {
    expect(plan({ target: { kind: "agent", id: "agent-archived" } })).toMatchObject({ ok: false, error: { code: "invalid_target" } });
    expect(plan({ target: { kind: "squad", id: "squad-archived" } })).toMatchObject({ ok: false, error: { code: "invalid_target" } });
    expect(plan({ target: { kind: "squad", id: "squad-orphan" } })).toMatchObject({ ok: false, error: { code: "invalid_target" } });
  });

  it("rejects an agent with no runtime when it should start now, but lets it wait in the backlog", () => {
    expect(plan({ target: { kind: "agent", id: "agent-unbound" } })).toMatchObject({ ok: false, error: { code: "invalid_target" } });
    expect(plan({ target: { kind: "agent", id: "agent-unbound" }, start_mode: "backlog" }).ok).toBe(true);
  });

  it("does not depend on the step's configured handler: any valid target can be dispatched", () => {
    // Research is a member step by default; a leader may still hand a helper a sub-task.
    expect(plan({ target: { kind: "agent", id: "agent-designer" } }).ok).toBe(true);
  });
});

describe("start_mode, target kind and Stage decide the effect", () => {
  function effect(over: Partial<DispatchCommand>) {
    const result = plan(over);
    if (!result.ok) throw new Error(result.error.message);
    return result.effect;
  }

  it("assigns a member and never starts a run", () => {
    expect(effect({ target: { kind: "member", id: "member-u2" } })).toEqual({
      issueStatus: "todo",
      assignee: { kind: "member", id: "member-u2" },
      startsRun: false,
      runner: null,
    });
    expect(effect({ target: { kind: "member", id: "member-u2" }, start_mode: "backlog" })).toMatchObject({
      issueStatus: "backlog",
      startsRun: false,
    });
  });

  it("starts an agent now and parks it in the backlog", () => {
    expect(effect({})).toEqual({
      issueStatus: "todo",
      assignee: { kind: "agent", id: "agent-pm" },
      startsRun: true,
      runner: "agent",
    });
    expect(effect({ start_mode: "backlog" })).toEqual({
      issueStatus: "backlog",
      assignee: { kind: "agent", id: "agent-pm" },
      startsRun: false,
      runner: null,
    });
  });

  it("starts only the squad leader, and only now", () => {
    expect(effect({ target: { kind: "squad", id: "squad-dev" } })).toEqual({
      issueStatus: "todo",
      assignee: { kind: "squad", id: "squad-dev" },
      startsRun: true,
      runner: "squad_leader",
    });
    expect(effect({ target: { kind: "squad", id: "squad-dev" }, start_mode: "backlog" })).toEqual({
      issueStatus: "backlog",
      assignee: { kind: "squad", id: "squad-dev" },
      startsRun: false,
      runner: null,
    });
  });

  it("keeps the stage on the planned command", () => {
    const result = plan({ stage: 2 });
    expect(result.ok && result.command.stage).toBe(2);
  });

  it("trims the text it hands to the platform", () => {
    const result = plan({ title: "  纪要  ", instructions: { inputs: " i ", scope: " s ", constraints: "", acceptance: " a " } });
    expect(result.ok && result.command.title).toBe("纪要");
    expect(result.ok && result.command.instructions).toEqual({ inputs: "i", scope: "s", constraints: "", acceptance: "a" });
  });
});

describe("dispatch_key", () => {
  it("derives a stable, marker-safe key from the step, the target and a purpose", () => {
    const key = dispatchKey({ sourceStep: "prd", target: { kind: "agent", id: "agent-pm" }, purpose: "PRD 草案" });
    expect(key).toBe("prd.agent-agent-pm.prd");
    expect(dispatchKey({ sourceStep: "prd", target: { kind: "agent", id: "agent-pm" }, purpose: "PRD 草案" })).toBe(key);
    expect(validateDispatchCommand(command({ dispatch_key: key }))).toEqual([]);
  });

  it("tells two purposes of the same step and target apart", () => {
    const first = dispatchKey({ sourceStep: "prd", target: { kind: "agent", id: "agent-pm" }, purpose: "draft v1" });
    const second = dispatchKey({ sourceStep: "prd", target: { kind: "agent", id: "agent-pm" }, purpose: "rework v2" });
    expect(second).toBe("prd.agent-agent-pm.rework-v2");
    expect(first).not.toBe(second);
    expect(validateDispatchCommand(command({ source_step: "prd", dispatch_key: first }))).toEqual([]);
  });
});

describe("duplicate dispatch_key", () => {
  it("creates one plan for two clicks on the same dispatch", () => {
    const { context } = setup();
    expect(planDispatch(command(), context).ok).toBe(true);
    const again = planDispatch(command(), context);
    expect(again).toMatchObject({
      ok: false,
      error: { code: "duplicate_dispatch_key", existing: { child_issue_id: null, status: "accepted" } },
    });
    expect(context.ledger.list("issue-parent")).toHaveLength(1);
  });

  it("stays a duplicate after the child issue exists", () => {
    const { context } = setup();
    planDispatch(command(), context);
    context.ledger.settle("issue-parent", "research.agent-pm.notes", "created", "issue-child");
    const again = planDispatch(command(), context);
    expect(again).toMatchObject({
      ok: false,
      error: { code: "duplicate_dispatch_key", existing: { child_issue_id: "issue-child", status: "created" } },
    });
  });

  it("scopes the key to the parent issue", () => {
    const { context } = setup();
    planDispatch(command(), context);
    expect(planDispatch(command({ parent_issue_id: "issue-other" }), context).ok).toBe(true);
  });

  it("does not create anything for a request it rejects", () => {
    const { context } = setup();
    plan({ target: { kind: "agent", id: "agent-x" } }, context);
    expect(context.ledger.list("issue-parent")).toEqual([]);
  });
});

describe("unclear outcome", () => {
  it("refuses to plan again and asks for a reconciliation instead of a blind retry", () => {
    const { context } = setup();
    planDispatch(command(), context);
    context.ledger.settle("issue-parent", "research.agent-pm.notes", "unknown");

    const again = planDispatch(command(), context);
    expect(again).toMatchObject({
      ok: false,
      error: { code: "outcome_unknown", existing: { status: "unknown", child_issue_id: null } },
    });
    expect(context.ledger.list("issue-parent")).toHaveLength(1);
  });
});

describe("DispatchLedger", () => {
  it("refuses to reserve a key twice", () => {
    const ledger = createDispatchLedger();
    const record = ledger.reserve(entry());
    expect(record.status).toBe("accepted");
    expect(() => ledger.reserve(record)).toThrow(/dispatch_key/);
  });

  it("settles a record and rehydrates from persisted ones", () => {
    const persisted = [{ ...entry(), status: "created" as const, child_issue_id: "issue-child" }];
    const ledger = createDispatchLedger(persisted);
    expect(ledger.lookup("issue-parent", "research.agent-pm.notes")).toMatchObject({ status: "created", child_issue_id: "issue-child" });
    expect(ledger.lookup("issue-other", "research.agent-pm.notes")).toBeUndefined();

    ledger.settle("issue-parent", "research.agent-pm.notes", "created", "issue-child-2");
    expect(ledger.lookup("issue-parent", "research.agent-pm.notes")?.child_issue_id).toBe("issue-child-2");
    expect(() => ledger.settle("issue-parent", "nope", "created", "x")).toThrow(/nope/);
  });
});

describe("record marker", () => {
  it("round-trips the parent + child + dispatch_key association through text", () => {
    const { context } = setup();
    planDispatch(command({ target: { kind: "squad", id: "squad-dev" }, stage: 2, start_mode: "backlog" }), context);
    const record = context.ledger.settle("issue-parent", "research.agent-pm.notes", "created", "issue-child");
    const text = `## 子任务\n\n${recordMarker(record)}\n正文`;

    const [parsed, ...rest] = parseDispatchRecords([text]);
    expect(rest).toEqual([]);
    expect(parsed).toEqual({
      dispatch_key: "research.agent-pm.notes",
      parent_issue_id: "issue-parent",
      child_issue_id: "issue-child",
      source_step: "research",
      target: { kind: "squad", id: "squad-dev" },
      stage: 2,
      start_mode: "backlog",
      status: "created",
    });
  });

  it("reads several records across several texts and skips other markers", () => {
    const { context } = setup();
    planDispatch(command(), context);
    const accepted = context.ledger.lookup("issue-parent", "research.agent-pm.notes")!;
    const other = { ...accepted, dispatch_key: "prd.agent-pm.draft", source_step: "prd", child_issue_id: "issue-2", status: "created" as const };

    const records = parseDispatchRecords([
      `<!-- pipeline:dispatch stage=research -->\n${recordMarker(accepted)}`,
      recordMarker(other),
    ]);
    expect(records.map((record) => [record.dispatch_key, record.child_issue_id, record.status])).toEqual([
      ["research.agent-pm.notes", null, "accepted"],
      ["prd.agent-pm.draft", "issue-2", "created"],
    ]);
  });
});

describe("stepEntryCommand", () => {
  const instructions = { inputs: "调研纪要", scope: "PRD 草案", constraints: "", acceptance: "覆盖全部需求点" };

  it("hands a step to its configured handler as one stage-1 sub-task", () => {
    const command = stepEntryCommand(setup().config, "prd", { parentIssueId: "issue-parent", instructions });

    expect(command).toMatchObject({
      parent_issue_id: "issue-parent",
      source_step: "prd",
      title: "PRD 草案",
      target: { kind: "agent", id: "agent-pm" },
      stage: 1,
      start_mode: "now",
      expected_outputs: ["PRD 草案 Doc"],
      dispatch_key: "prd.agent-agent-pm.enter",
    });
    expect(validateDispatchCommand(command!)).toEqual([]);
  });

  it("builds no command for a step without a handler", () => {
    const config = createDefaultFlow();
    expect(stepEntryCommand(config, "prd", { parentIssueId: "issue-parent", instructions })).toBeNull();
    expect(stepEntryCommand(config, "nope", { parentIssueId: "issue-parent", instructions })).toBeNull();
  });
});

describe("dispatchIssueDescription", () => {
  it("carries the association and the four instruction sections", () => {
    const { context } = setup();
    const result = planDispatch(command(), context);
    const text = dispatchIssueDescription(result.ok ? result.command : command());
    const lines = text.split("\n");

    expect(lines[0]).toMatch(/^<!-- collab:dispatch key=research\.agent-pm\.notes /);
    expect(text).toContain("## 输入\n\n调研简报 Doc、访谈录音");
    expect(text).toContain("## 范围\n\n仅整理 5 位客户的访谈");
    expect(text).toContain("## 约束\n\n（无）");
    expect(text).toContain("## 验收标准\n\n- 纪要覆盖全部访谈问题");
    expect(text).toContain("## 期望产出\n\n- 访谈纪要");
    expect(parseDispatchRecords([text])[0]).toMatchObject({ dispatch_key: "research.agent-pm.notes", parent_issue_id: "issue-parent" });
  });
});
