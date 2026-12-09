import { describe, expect, it } from "vitest";
import {
  DEFAULT_FLOW_STEPS,
  defaultFlow,
  flowConfigComment,
  parseFlowConfig,
  parseGateDecisions,
} from "./config";
import type { CollabDirectory } from "./types";

const directory: CollabDirectory = {
  agents: [
    { id: "a-mika", name: "Mika" },
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
  ],
  members: [{ id: "u1", name: "张三" }],
  squads: [
    {
      id: "sq-mika",
      name: "Mika 小队",
      leaderId: "a-mika",
      members: [{ kind: "agent", id: "a-mika", role: "Leader" }],
    },
    {
      id: "sq-a",
      name: "需求小队",
      leaderId: "a-lead",
      members: [
        { kind: "agent", id: "a-prd", role: "PRD" },
        { kind: "member", id: "u1", role: "调研" },
      ],
    },
  ],
};

describe("默认流程", () => {
  it("主链依次是 客户调研、材料确认、PRD 草案、交互草案", () => {
    expect(DEFAULT_FLOW_STEPS.map((step) => step.title)).toEqual([
      "客户调研",
      "材料确认",
      "PRD 草案",
      "交互草案",
    ]);
  });

  it("材料确认是门禁步骤，其余是工作步骤", () => {
    expect(DEFAULT_FLOW_STEPS.map((step) => step.kind)).toEqual([
      "work",
      "gate",
      "work",
      "work",
    ]);
  });

  it("默认 Squad 取第一个 Leader 不是 Mika 的小队", () => {
    const flow = defaultFlow(directory);
    const squadSteps = flow.steps.filter((step) => step.handler?.kind === "squad");
    expect(squadSteps.map((step) => step.handler?.id)).toEqual(["sq-a", "sq-a"]);
  });

  it("客户调研默认由人员处理，不绑定任何智能体", () => {
    const flow = defaultFlow(directory);
    expect(flow.steps[0]!.handler).toBeNull();
    expect(flow.steps[0]!.handler?.kind).not.toBe("agent");
  });

  it("显示名不叫 Mika 的产品智能体同样不会被默认选用", () => {
    const renamed: CollabDirectory = {
      ...directory,
      agents: [{ id: "a-mika", name: "小助手", systemKey: "mika" }, ...directory.agents],
      squads: [directory.squads[0]!],
    };
    const flow = defaultFlow(renamed);
    expect(flow.steps.every((step) => step.handler === null)).toBe(true);
  });

  it("工作区没有可用小队时步骤保持待配置", () => {
    const flow = defaultFlow({ ...directory, squads: [directory.squads[0]!] });
    expect(flow.steps.every((step) => step.handler === null)).toBe(true);
  });
});

describe("配置标记", () => {
  it("写出的评论可以原样解析回来", () => {
    const flow = defaultFlow(directory);
    const comment = flowConfigComment(flow);
    expect(comment).toContain("collab:config");
    expect(parseFlowConfig([comment])?.steps).toEqual(flow.steps);
  });

  it("配置评论不包含智能体 mention，保存配置不会触发运行", () => {
    const comment = flowConfigComment(defaultFlow(directory));
    expect(comment).not.toContain("mention://agent/");
    expect(comment).not.toContain("mention://issue/");
  });

  it("多条配置评论以最后一条为准", () => {
    const older = flowConfigComment(defaultFlow(directory));
    const edited = defaultFlow(directory);
    edited.steps[0]!.handler = { kind: "member", id: "u1", name: "张三" };
    const newer = flowConfigComment(edited);
    expect(parseFlowConfig([older, newer])?.steps[0]!.handler?.id).toBe("u1");
    expect(parseFlowConfig([newer, older])?.steps[0]!.handler).toBeNull();
  });

  it("损坏或未知的步骤被丢弃，不抛异常", () => {
    expect(parseFlowConfig(["<!-- collab:config v=1 %E0%A4%A -->"])).toBeNull();
    expect(
      parseFlowConfig(['<!-- collab:config v=1 {"steps":[{"id":"x"}]} -->'])?.steps ?? [],
    ).toEqual([]);
    expect(parseFlowConfig(["随便一段话"])).toBeNull();
  });
});

describe("门禁决定标记", () => {
  it("解析通过、退回与备注，后写的决定覆盖先写的", () => {
    const decisions = parseGateDecisions([
      "<!-- collab:gate gate=materials decision=approve -->\n材料齐全",
      "<!-- collab:gate gate=materials decision=return -->\n缺少访谈纪要",
    ]);
    expect(decisions.materials?.decision).toBe("return");
    expect(decisions.materials?.note).toBe("缺少访谈纪要");
  });

  it("未知门禁或不合法的决定被忽略", () => {
    const decisions = parseGateDecisions([
      "<!-- collab:gate gate=nope decision=approve -->",
      "<!-- collab:gate gate=materials decision=maybe -->",
    ]);
    expect(decisions).toEqual({});
  });

  it("标记正文为空时备注为空字符串", () => {
    const decisions = parseGateDecisions(["<!-- collab:gate gate=materials decision=approve -->"]);
    expect(decisions.materials?.note).toBe("");
  });
});
