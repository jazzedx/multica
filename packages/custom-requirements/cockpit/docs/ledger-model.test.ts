// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  WITHDRAWAL_WINDOW_MS,
  buildSignoffEntries,
  buildVersionEntries,
  deriveSignOffState,
  deriveWithdrawalWindow,
  type DocVersionLike,
} from "./ledger-model";
import type { InlineGateRecord } from "./inline-artifact-model";

function record(overrides: Partial<InlineGateRecord> & Pick<InlineGateRecord, "gateId">): InlineGateRecord {
  return {
    approvedAt: "2026-12-18T02:00:00Z",
    signer: "张三",
    result: "已通过",
    ...overrides,
  };
}

describe("MULT-187 artifact governance ledger model", () => {
  const versions: DocVersionLike[] = [
    {
      number: 1,
      message: "初始创建",
      action: "create",
      authorType: "member",
      authorId: "user-zhang",
      createdAt: "2026-12-18T00:00:00Z",
    },
    {
      number: 2,
      message: "AI 修订：定向修订 R-08",
      action: "edit",
      authorType: "agent",
      authorId: "agent-1",
      createdAt: "2026-12-18T02:00:00Z",
    },
    {
      number: 3,
      action: "restore",
      actionRef: 1,
      authorType: "member",
      authorId: "user-li",
      docThreadQuote: "把 R-08 改回 5000 行",
      createdAt: "2026-12-18T03:00:00Z",
    },
    {
      number: 4,
      action: "edit",
      authorType: "agent",
      authorId: "agent-2",
      createdAt: "2026-12-18T04:00:00Z",
    },
  ];

  it("builds version entries from real doc versions without inventing authors, basis or bindings", () => {
    const records: Partial<Record<"gate_3", InlineGateRecord>> = {
      gate_3: record({
        gateId: "gate_3",
        documents: [{ kind: "PRD", docId: "doc-prd", title: "REQ-0241 PRD", revision: 2 }],
      }),
    };
    const entries = buildVersionEntries({
      versions,
      currentRevision: 4,
      docId: "doc-prd",
      records,
    });
    expect(entries.map((entry) => entry.number)).toEqual([4, 3, 2, 1]);
    expect(entries[0]).toMatchObject({
      number: 4,
      isCurrent: true,
      action: "edit",
      actionLabel: "编辑",
      authorLabel: "AI 代理（agent-2）",
      summary: "编辑保存",
      basis: [],
      boundSignoffs: [],
    });
    expect(entries[1]).toMatchObject({
      number: 3,
      isCurrent: false,
      action: "restore",
      actionLabel: "恢复",
      authorLabel: "项目成员（user-li）",
      summary: "恢复自 v1",
    });
    expect(entries[1]?.basis).toEqual(["恢复自 v1", "来源讨论：把 R-08 改回 5000 行"]);
    expect(entries[2]).toMatchObject({
      number: 2,
      summary: "AI 修订：定向修订 R-08",
      authorLabel: "AI 代理（agent-1）",
      boundSignoffs: [{ gateId: "gate_3", gateCode: "PRD" }],
    });
    expect(entries[3]).toMatchObject({
      number: 1,
      authorLabel: "项目成员（user-zhang）",
      summary: "初始创建",
    });
  });

  it("reports an unknown author instead of fabricating one when version actor fields are missing", () => {
    const entries = buildVersionEntries({
      versions: [{ number: 1, action: "edit", message: "保存" }],
      currentRevision: 1,
      docId: "doc-prd",
    });
    expect(entries[0]?.authorLabel).toBe("操作者未记录");
    expect(entries[0]?.basis).toEqual([]);
  });

  it("resolves member and agent names through the workspace directory for new and historical versions", () => {
    const resolveAuthorName = (type: string, id: string): string | null => {
      if (type === "agent" && id === "agent-2") return "Architect";
      if (type === "member" && id === "user-li") return "李四";
      return null;
    };
    const entries = buildVersionEntries({
      versions: [
        {
          number: 2,
          action: "edit",
          authorType: "agent",
          authorId: "agent-2",
          createdAt: "2026-12-18T02:00:00Z",
        },
        {
          number: 1,
          action: "create",
          authorType: "member",
          authorId: "user-li",
          createdAt: "2026-12-18T01:00:00Z",
        },
        {
          number: 0,
          action: "edit",
          authorType: "agent",
          authorId: "deleted-agent",
        },
      ],
      currentRevision: 2,
      docId: "doc-prd",
      resolveAuthorName,
    });
    expect(entries[0]?.authorLabel).toBe("Agent：Architect");
    expect(entries[1]?.authorLabel).toBe("成员：李四");
    expect(
      buildVersionEntries({
        versions: [
          {
            number: 1,
            action: "edit",
            authorType: "agent",
            authorId: "deleted-agent",
          },
        ],
        currentRevision: 1,
        docId: "doc-prd",
        resolveAuthorName,
      })[0]?.authorLabel,
    ).toBe("AI 代理（deleted-agent）");
  });

  it("builds signoff entries with real signer, risks, handling and document version bindings", () => {
    const records: Partial<Record<"gate_2" | "gate_3" | "gate_4", InlineGateRecord>> = {
      gate_2: record({ gateId: "gate_2", signer: "张三", approvedAt: "2026-12-18T01:00:00Z" }),
      gate_3: record({
        gateId: "gate_3",
        signer: "李四",
        approvedAt: "2026-12-18T02:00:00Z",
        result: "记录 2 项风险并通过",
        risks: ["BIZ-001 待确认", "OQ-001 未决"],
        documents: [
          { kind: "PRD", docId: "doc-prd", title: "REQ-0241 PRD", revision: 2 },
          { kind: "UED", docId: "doc-ued", title: "REQ-0241 UED", revision: 1 },
        ],
      }),
    };
    const entries = buildSignoffEntries({
      records,
      approvedGates: ["gate_2", "gate_3"],
      nextGate: "gate_4",
      docId: "doc-prd",
    });
    expect(entries.map((entry) => [entry.gateId, entry.state])).toEqual([
      ["gate_2", "signed"],
      ["gate_3", "signed"],
      ["gate_4", "awaiting-human"],
      ["gate_5", "locked"],
    ]);
    const gate3 = entries[1]!;
    expect(gate3).toMatchObject({
      gateCode: "PRD",
      signer: "李四",
      approvedAt: "2026-12-18T02:00:00Z",
      result: "记录 2 项风险并通过",
      risks: ["BIZ-001 待确认", "OQ-001 未决"],
      handling: "risks-recorded",
      matchedBinding: { kind: "PRD", docId: "doc-prd", title: "REQ-0241 PRD", revision: 2 },
      locateVersion: 2,
      recordSynced: true,
    });
    expect(gate3.documents).toHaveLength(2);
    const gate2 = entries[0]!;
    expect(gate2.matchedBinding).toBeNull();
    expect(gate2.locateVersion).toBeNull();
    expect(gate2.documents).toEqual([]);
    const gate4 = entries[2]!;
    expect(gate4).toMatchObject({ signer: null, approvedAt: null, risks: [], handling: null });
  });

  it("does not invent a signer when an approved gate marker has no synced record yet", () => {
    const entries = buildSignoffEntries({
      records: {},
      approvedGates: ["gate_2"],
      nextGate: "gate_3",
      docId: "doc-prd",
    });
    expect(entries[0]).toMatchObject({
      gateId: "gate_2",
      state: "signed",
      signer: null,
      recordSynced: false,
      result: null,
    });
  });

  it("derives explicit AI-cannot-sign states and disables signing without a human member", () => {
    expect(
      deriveSignOffState({
        gateId: null,
        gateStatus: "ready",
        approvedGates: [],
        nextGate: "gate_2",
      }),
    ).toMatchObject({ kind: "no-gate", canSign: false, disabledReason: null });
    expect(
      deriveSignOffState({
        gateId: "gate_2",
        gateStatus: "loading",
        approvedGates: [],
        nextGate: "gate_2",
      }),
    ).toMatchObject({ kind: "loading", canSign: false });
    expect(
      deriveSignOffState({
        gateId: "gate_2",
        gateStatus: "forbidden",
        approvedGates: [],
        nextGate: "gate_2",
      }),
    ).toEqual({ kind: "unavailable", canSign: false, disabledReason: "member-required" });
    expect(
      deriveSignOffState({
        gateId: "gate_2",
        gateStatus: "error",
        approvedGates: [],
        nextGate: "gate_2",
      }),
    ).toEqual({ kind: "unavailable", canSign: false, disabledReason: "gate-unavailable" });
    expect(
      deriveSignOffState({
        gateId: "gate_3",
        gateStatus: "ready",
        approvedGates: ["gate_2"],
        nextGate: "gate_3",
        humanActorAvailable: true,
      }),
    ).toEqual({ kind: "awaiting-human", canSign: true, disabledReason: null });
    expect(
      deriveSignOffState({
        gateId: "gate_3",
        gateStatus: "ready",
        approvedGates: ["gate_2"],
        nextGate: "gate_3",
        humanActorAvailable: false,
      }),
    ).toEqual({ kind: "awaiting-human", canSign: false, disabledReason: "member-required" });
    expect(
      deriveSignOffState({
        gateId: "gate_3",
        gateStatus: "ready",
        approvedGates: ["gate_2"],
        nextGate: "gate_3",
        humanActorAvailable: true,
        busy: true,
      }),
    ).toEqual({ kind: "awaiting-human", canSign: false, disabledReason: "not-ready" });
    expect(
      deriveSignOffState({
        gateId: "gate_3",
        gateStatus: "ready",
        approvedGates: ["gate_2", "gate_3"],
        nextGate: "gate_4",
      }),
    ).toEqual({ kind: "signed", canSign: false, disabledReason: null });
    expect(
      deriveSignOffState({
        gateId: "gate_4",
        gateStatus: "ready",
        approvedGates: ["gate_2"],
        nextGate: "gate_3",
      }),
    ).toEqual({ kind: "locked", canSign: false, disabledReason: "not-ready" });
  });

  it("derives a bounded post-approval withdrawal window bound to the latest signed revision", () => {
    const signedAt = "2026-12-18T02:00:00Z";
    const signedMs = Date.parse(signedAt);
    const records: Partial<Record<"gate_3", InlineGateRecord>> = {
      gate_3: record({
        gateId: "gate_3",
        approvedAt: signedAt,
        documents: [
          { kind: "PRD", docId: "doc-prd", title: "REQ-0241 PRD", revision: 3 },
          { kind: "UED", docId: "doc-ued", title: "REQ-0241 UED", revision: 1 },
        ],
      }),
    };
    const docVersions: DocVersionLike[] = [
      { number: 3, action: "edit" },
      { number: 2, action: "edit" },
      { number: 1, action: "create" },
    ];
    const open = deriveWithdrawalWindow({
      records,
      docId: "doc-prd",
      versions: docVersions,
      now: signedMs + 5 * 60 * 1000,
    });
    expect(open).toMatchObject({
      state: "open",
      gateId: "gate_3",
      gateCode: "PRD",
      signedAt,
      boundRevision: 3,
      targetVersion: 2,
      expiresAt: new Date(signedMs + WITHDRAWAL_WINDOW_MS).toISOString(),
    });
    const closed = deriveWithdrawalWindow({
      records,
      docId: "doc-prd",
      versions: docVersions,
      now: signedMs + WITHDRAWAL_WINDOW_MS + 1,
    });
    expect(closed).toMatchObject({ state: "closed", targetVersion: 2 });
    const otherDoc = deriveWithdrawalWindow({
      records,
      docId: "doc-ued",
      versions: [{ number: 1, action: "create" }],
      now: signedMs + 1000,
    });
    expect(otherDoc).toMatchObject({
      state: "closed",
      gateId: "gate_3",
      boundRevision: 1,
      targetVersion: null,
    });
    const idle = deriveWithdrawalWindow({
      records: {},
      docId: "doc-prd",
      versions: docVersions,
      now: signedMs + 1000,
    });
    expect(idle).toMatchObject({
      state: "idle",
      gateId: null,
      gateCode: null,
      boundRevision: null,
      targetVersion: null,
    });
  });
});
