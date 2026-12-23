import { describe, expect, it, vi } from "vitest";
import {
  GUIDANCE_STEPS,
  TOUR_STORAGE_KEY,
  classifyEmptyState,
  contextualExamples,
  deriveGuidanceState,
  deriveNextAction,
  derivePrimaryAction,
  emptyStateCopy,
  humanizeRuleLabel,
  readTourSeen,
  starterCards,
  stepIndexForGate,
  termCopy,
  writeTourSeen,
  type TourStorage,
} from "./guidance-model";
import { DOCS_COPY } from "./copy";

describe("derivePrimaryAction", () => {
  it("有可续接会话时唯一主按钮为续接", () => {
    expect(
      derivePrimaryAction({ hasLastSession: true, hasRequirement: true }),
    ).toEqual({ id: "continue", label: DOCS_COPY.shell.continueOpen });
  });

  it("无需求时唯一主按钮为去调研工作台新建候选需求", () => {
    expect(
      derivePrimaryAction({ hasLastSession: false, hasRequirement: false }),
    ).toEqual({ id: "newRequirement", label: DOCS_COPY.shell.homePrimaryNewCandidate });
  });

  it("有需求但无续接会话时唯一主按钮为直接描述", () => {
    expect(
      derivePrimaryAction({ hasLastSession: false, hasRequirement: true }),
    ).toEqual({ id: "describe", label: DOCS_COPY.shell.primaryDescribe });
  });
});

function makeStorage(initial: string | null = null): TourStorage & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  if (initial !== null) data[TOUR_STORAGE_KEY] = initial;
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("humanizeRuleLabel", () => {
  it("把内部规则代号转成可读名称", () => {
    expect(humanizeRuleLabel("规则 R-08")).toBe("规则 8");
    expect(humanizeRuleLabel("R-8")).toBe("规则 8");
    expect(humanizeRuleLabel("规则 R003")).toBe("规则 3");
  });

  it("保留不含代号的文案原样", () => {
    expect(humanizeRuleLabel("验收标准必须可验证")).toBe("验收标准必须可验证");
  });
});

describe("stepIndexForGate", () => {
  it("G2–G5 映射到 1–4 步", () => {
    expect(stepIndexForGate("gate_2")).toBe(1);
    expect(stepIndexForGate("gate_3")).toBe(2);
    expect(stepIndexForGate("gate_4")).toBe(3);
    expect(stepIndexForGate("gate_5")).toBe(4);
  });

  it("没有下一门禁时是第 5 步汇总交付", () => {
    expect(stepIndexForGate(null)).toBe(5);
  });
});

describe("classifyEmptyState", () => {
  it("按原因区分三类空态", () => {
    expect(classifyEmptyState({ hasRequirement: false, hasArtifacts: false, hasPending: false })).toBe(
      "no-requirement",
    );
    expect(classifyEmptyState({ hasRequirement: true, hasArtifacts: false, hasPending: false })).toBe(
      "no-artifacts",
    );
    expect(classifyEmptyState({ hasRequirement: true, hasArtifacts: true, hasPending: false })).toBe(
      "no-pending",
    );
  });

  it("三者都有时没有空态", () => {
    expect(classifyEmptyState({ hasRequirement: true, hasArtifacts: true, hasPending: true })).toBe(
      "none",
    );
  });

  it("每类空态都有可点击的下一步文案", () => {
    for (const kind of ["no-requirement", "no-artifacts", "no-pending"] as const) {
      const copy = emptyStateCopy(kind);
      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.action.length).toBeGreaterThan(0);
    }
  });
});

describe("deriveGuidanceState", () => {
  it("5 步可读名称来自文案表，不包含 G2–G5 内部代号", () => {
    const state = deriveGuidanceState({
      currentGate: "gate_3",
      approvedGates: ["gate_2"],
      empty: "none",
    });
    expect(state.steps).toHaveLength(5);
    expect(state.steps.map((step) => step.title)).toEqual(DOCS_COPY.guidance.stepTitles);
    expect(state.steps.some((step) => step.title.includes("G2"))).toBe(false);
    expect(GUIDANCE_STEPS.map((step) => step.order)).toEqual([1, 2, 3, 4, 5]);
  });

  it("完成态完全来自真实已签认门禁，不造假", () => {
    const state = deriveGuidanceState({
      currentGate: "gate_3",
      approvedGates: ["gate_2"],
      empty: "none",
    });
    expect(state.steps[0]?.state).toBe("done");
    expect(state.steps[1]?.state).toBe("current");
    expect(state.steps[2]?.state).toBe("upcoming");
    expect(state.currentStep).toBe(2);
    expect(state.checklist.map((item) => item.done)).toEqual([true, false, false, false, false]);
  });

  it("全部通过时第 5 步汇总交付为当前步，清单全打勾", () => {
    const state = deriveGuidanceState({
      currentGate: null,
      approvedGates: ["gate_2", "gate_3", "gate_4", "gate_5"],
      empty: "none",
    });
    expect(state.steps[4]?.state).toBe("current");
    expect(state.checklist.every((item) => item.done)).toBe(true);
    expect(state.nextAction.id).toBe("review-artifact");
  });
});

describe("deriveNextAction", () => {
  it("空态时给出对应动作，但真实门禁签认优先，不被空态覆盖", () => {
    expect(deriveNextAction({ empty: "no-requirement", currentGate: null }).id).toBe(
      "select-requirement",
    );
    const noArtifactsAtGate = deriveNextAction({ empty: "no-artifacts", currentGate: "gate_2" });
    expect(noArtifactsAtGate.id).toBe("sign-gate");
    expect(noArtifactsAtGate.prerequisite).not.toBeNull();
    expect(deriveNextAction({ empty: "no-pending", currentGate: "gate_2" }).id).toBe("sign-gate");
    expect(deriveNextAction({ empty: "no-artifacts", currentGate: null }).id).toBe("generate-prd");
    expect(deriveNextAction({ empty: "no-pending", currentGate: null }).id).toBe("review-artifact");
  });

  it("非空态时只有一个主操作，并标明当前门禁", () => {
    const action = deriveNextAction({ empty: "none", currentGate: "gate_4" });
    expect(action.id).toBe("sign-gate");
    expect(action.label).toContain("设计确认");
    expect(action.enabled).toBe(true);
  });
});

describe("starterCards", () => {
  it("无历史会话时不出现点不了的继续卡片，有需求时给出选择需求和写非需求文档两条路径", () => {
    const cards = starterCards({ hasLastSession: false, hasRequirement: true });
    expect(cards.map((card) => card.id)).toEqual(["newRequirement", "otherDoc"]);
    expect(cards.every((card) => card.enabled)).toBe(true);
  });

  it("无需求时只剩写非需求文档入口，新建候选由主页唯一主按钮承担", () => {
    const cards = starterCards({ hasLastSession: false, hasRequirement: false });
    expect(cards.map((card) => card.id)).toEqual(["otherDoc"]);
    expect(cards.every((card) => card.enabled)).toBe(true);
  });

  it("有真实会话与需求时三张都可用", () => {
    const cards = starterCards({ hasLastSession: true, hasRequirement: true });
    expect(cards.map((card) => card.id)).toEqual(["continue", "newRequirement", "otherDoc"]);
    expect(cards.filter((card) => card.enabled)).toHaveLength(3);
  });
});

describe("contextualExamples", () => {
  it("示例是模板，填入真实需求名但不冒充历史记录", () => {
    const examples = contextualExamples("多镜头分镜");
    expect(examples[0]).toContain("多镜头分镜");
    expect(examples).toEqual(DOCS_COPY.guidance.composerExamples.map((text) => text.replace("{requirement}", "多镜头分镜")));
    expect(examples.some((text) => text.includes("{requirement}"))).toBe(false);
  });

  it("无需求名时回退到中性文案", () => {
    expect(contextualExamples(null)[0]).toContain("这个需求");
  });
});

describe("新手引导 shown 标记", () => {
  it("未看过时返回 false，看完后写入并可重看", () => {
    const storage = makeStorage();
    expect(readTourSeen(storage)).toBe(false);
    writeTourSeen(storage);
    expect(readTourSeen(storage)).toBe(true);
    expect(storage.data[TOUR_STORAGE_KEY]).toBe("1");
  });

  it("初次读取已有标记时返回 true", () => {
    expect(readTourSeen(makeStorage("1"))).toBe(true);
  });

  it("storage 不可用时不抛错、不阻断操作", () => {
    const throwing: TourStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readTourSeen(throwing)).toBe(false);
    expect(() => writeTourSeen(throwing)).not.toThrow();
    expect(readTourSeen(null)).toBe(false);
    expect(() => writeTourSeen(undefined)).not.toThrow();
  });
});

describe("术语解释", () => {
  it("所有核心术语都有就地解释且不悬空", () => {
    for (const key of ["gate", "oq", "fourA", "contract", "focusReview", "pending", "rule"] as const) {
      const term = termCopy(key);
      expect(term.title.length).toBeGreaterThan(0);
      expect(term.body.length).toBeGreaterThan(0);
    }
  });

  it("setItem 被调用时写入固定标记", () => {
    const storage = makeStorage();
    const spy = vi.spyOn(storage, "setItem");
    writeTourSeen(storage);
    expect(spy).toHaveBeenCalledWith(TOUR_STORAGE_KEY, "1");
  });
});
