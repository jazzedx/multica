// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FlowConfig } from "./contract";
import { createDefaultFlow } from "./template";
import { stepEntryCommand } from "./dispatch";
import { gateReturnCommand, resolveGatekeeper, returnRounds } from "./materials";

function config(handlers: { research?: boolean } = { research: true }): FlowConfig {
  return createDefaultFlow({
    member: handlers.research === false ? undefined : { kind: "member", id: "u1" },
    prd: { kind: "agent", id: "a-prd" },
    designer: { kind: "agent", id: "a-design" },
  });
}

const MEMBERS = [
  { id: "m-lead", name: "李负责人", userId: "user-lead" },
  { id: "m-creator", name: "张创建人", userId: "user-creator" },
  { id: "m-member", name: "王成员", userId: "user-member" },
];

function project(patch: Record<string, unknown> = {}) {
  return {
    lead_type: "member" as const,
    lead_id: "user-lead",
    creator_type: "member" as const,
    creator_id: "user-creator",
    ...patch,
  };
}

describe("把关人回退顺序", () => {
  it("项目有人员负责人时，负责人把关", () => {
    const gatekeeper = resolveGatekeeper({
      project: project(),
      projectMemberUserIds: ["user-creator", "user-member"],
      members: MEMBERS,
    });
    expect(gatekeeper).toEqual({ memberId: "m-lead", name: "李负责人", origin: "lead" });
  });

  it("负责人是智能体时跳到创建人", () => {
    const gatekeeper = resolveGatekeeper({
      project: project({ lead_type: "agent", lead_id: "a-lead" }),
      projectMemberUserIds: ["user-creator", "user-member"],
      members: MEMBERS,
    });
    expect(gatekeeper).toMatchObject({ memberId: "m-creator", origin: "creator" });
  });

  it("负责人不在工作区时同样退到创建人", () => {
    const gatekeeper = resolveGatekeeper({
      project: project({ lead_id: "user-gone" }),
      projectMemberUserIds: ["user-creator"],
      members: MEMBERS,
    });
    expect(gatekeeper?.origin).toBe("creator");
  });

  it("负责人与创建人都不是可指派人员时，取项目成员里的第一个", () => {
    const gatekeeper = resolveGatekeeper({
      project: project({ lead_type: null, lead_id: null, creator_type: "agent", creator_id: "a-creator" }),
      projectMemberUserIds: ["user-gone", "user-member", "user-creator"],
      members: MEMBERS,
    });
    expect(gatekeeper).toEqual({ memberId: "m-member", name: "王成员", origin: "member" });
  });

  it("项目不存在或没有可指派成员时不臆造把关人", () => {
    expect(resolveGatekeeper({ project: null, projectMemberUserIds: ["user-lead"], members: MEMBERS })).toBeNull();
    expect(
      resolveGatekeeper({
        project: project({ lead_type: null, lead_id: null, creator_type: null, creator_id: null }),
        projectMemberUserIds: [],
        members: MEMBERS,
      }),
    ).toBeNull();
    expect(
      resolveGatekeeper({
        project: project({ lead_type: "member", lead_id: "user-lead" }),
        projectMemberUserIds: [],
        members: [],
      }),
    ).toBeNull();
  });
});

describe("退回产生新一轮派单", () => {
  const base = {
    config: config(),
    gateId: "materials",
    parentIssueId: "root-uuid",
    briefTitle: "客户访谈简报",
    note: "缺少访谈对象名单",
  };

  it("退回命令仍派给被退回步骤的执行者，并带退回原因", () => {
    const command = gateReturnCommand({ ...base, round: 1 });
    expect(command).toMatchObject({
      parent_issue_id: "root-uuid",
      source_step: "research",
      target: { kind: "member", id: "u1" },
      start_mode: "now",
      expected_outputs: ["调研纪要", "原始材料"],
    });
    expect(command?.instructions.constraints).toContain("退回原因：缺少访谈对象名单");
  });

  it("退回返工也带上简报链接与已上传材料", () => {
    const command = gateReturnCommand({
      ...base,
      briefDocId: "doc-1",
      materials: [{ id: "att-1", title: "访谈纪要.md", href: "/api/attachments/att-1/download" }],
      round: 1,
    });
    expect(command?.instructions.inputs).toContain("[客户访谈简报](mention://doc/doc-1)");
    expect(command?.instructions.inputs).toContain("[访谈纪要.md](/api/attachments/att-1/download)");
  });

  it("第一次退回用新的 dispatch_key，而不是原来的进入步骤 key", () => {
    const entry = stepEntryCommand(base.config, "research", {
      parentIssueId: "root-uuid",
      instructions: { inputs: "x", scope: "y", constraints: "", acceptance: "z" },
    });
    const command = gateReturnCommand({ ...base, round: 1 });
    expect(command?.dispatch_key).toBe("research.member-u1.rework1");
    expect(command?.dispatch_key).not.toBe(entry?.dispatch_key);
  });

  it("再次退回换下一轮 key，同一轮重复提交仍是同一个 key", () => {
    expect(gateReturnCommand({ ...base, round: 2 })?.dispatch_key).toBe("research.member-u1.rework2");
    expect(gateReturnCommand({ ...base, round: 1 })?.dispatch_key).toBe(
      gateReturnCommand({ ...base, round: 1 })?.dispatch_key,
    );
  });

  it("被退回步骤没有执行者或门禁不存在时不生成命令", () => {
    expect(gateReturnCommand({ ...base, config: config({ research: false }), round: 1 })).toBeNull();
    expect(gateReturnCommand({ ...base, gateId: "unknown", round: 1 })).toBeNull();
  });

  it("rounds 按已记录的退回次数计数，忽略其他门禁的退回", () => {
    const facts = {
      returns: [
        { fromStep: "prd", toStep: "research" },
        { fromStep: "ui_draft", toStep: "research" },
        { fromStep: "ui_final", toStep: "prd" },
      ],
    };
    expect(returnRounds(facts, "materials", base.config)).toBe(2);
    expect(returnRounds({ returns: [] }, "materials", base.config)).toBe(0);
    expect(returnRounds(facts, "unknown", base.config)).toBe(0);
  });
});
