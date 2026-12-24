// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  parseKnowledgeBaseChanges,
  renderKnowledgeEntry,
  upsertKnowledgeEntry,
  type KnowledgeEntryDraft,
} from "./model";

const draft: KnowledgeEntryDraft = {
  id: "BP-003",
  title: "订单审核",
  content: "客服在 30 分钟内完成审核并回复客户。",
  source: "MAT-001",
  relatedRequirements: [],
  status: "待确认",
  secondaryType: "系统",
  flowStage: "as-is",
  keyPoints: ["线索 30 分钟未跟进自动回收", "回收前需短信提醒"],
  details: "审核入口在 [[客服工作台]]。\n超时后由 [[异常处理规则]] 兜底。",
  evidenceRefs: ["mat-001#p-09", "MAT-002#p-03"],
  owner: "王敏（客服组长）",
  updatedAt: "2026-12-24T12:40:00Z",
  changeLog: [
    { at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容、要点" },
    { at: "2026-12-23T09:00:00Z", actor: "ai-assistant", action: "新增", summary: "全部字段" },
  ],
};

describe("knowledge entry rendering with the wiki fields", () => {
  it("writes the new fields in the documented order and round-trips through upsert", () => {
    const rendered = renderKnowledgeEntry(draft);
    const lines = rendered.split("\n");
    expect(lines[0]).toBe("### BP-003 订单审核");
    const order = lines.map((line) => line.split("：")[0]);
    expect(order.indexOf("- 二级类型")).toBeLessThan(order.indexOf("- 来源"));
    expect(order.indexOf("- 二级类型")).toBeLessThan(order.indexOf("- 流程阶段"));
    expect(order.indexOf("- 流程阶段")).toBeLessThan(order.indexOf("- 要点"));
    expect(order.indexOf("- 要点")).toBeLessThan(order.indexOf("- 详细说明"));
    expect(order.indexOf("- 详细说明")).toBeLessThan(order.indexOf("- 证据引用"));
    expect(order.indexOf("- 证据引用")).toBeLessThan(order.indexOf("- 负责人"));
    expect(order.indexOf("- 负责人")).toBeLessThan(order.indexOf("- 更新时间"));
    expect(order.indexOf("- 更新时间")).toBeLessThan(order.indexOf("- 来源"));
    expect(order.indexOf("- 状态")).toBeLessThan(order.indexOf("- 变更记录"));

    expect(rendered).toContain("- 流程阶段：AS-IS\n");
    expect(rendered).toContain("  - 2026-12-24T12:40:00Z · xuhaibo · 修改 · 内容、要点\n");
    expect(rendered).toContain("- 详细说明：审核入口在 [[客服工作台]]。\n  超时后由 [[异常处理规则]] 兜底。\n");

    const doc = "# 业务流程\n\n" + rendered + "\n";
    const updated = upsertKnowledgeEntry(doc, draft);
    expect(updated).toBe(doc);
  });

  it("does not emit new lines for entries without the new fields", () => {
    const legacy = renderKnowledgeEntry({
      id: "BR-001",
      title: "退款规则",
      content: "7 天内可退款",
      source: "MAT-001",
      relatedRequirements: [],
      status: "待确认",
    });
    expect(legacy).not.toContain("二级类型");
    expect(legacy).not.toContain("变更记录");
    expect(legacy.endsWith("- 状态：待确认")).toBe(true);
  });
});

describe("knowledge entry parsing of the wiki fields", () => {
  it("reads snake_case new fields and skips malformed change records", () => {
    const parsed = parseKnowledgeBaseChanges({
      project_id: "p1",
      entries: {
        "BP-003": {
          change: "unchanged",
          doc_id: "d",
          revision: 1,
          version_number: 1,
          previous_version: 0,
          changed_fields: [],
          previous: {
            id: "BP-003",
            title: "订单审核",
            content: "内容",
            source: "MAT-001",
            related_requirements: [],
            status: "待确认",
            secondary_type: "系统",
            flow_stage: "AS-IS",
            key_points: ["要点一"],
            details: "详细",
            evidence_refs: ["MAT-001#p-09"],
            owner: "王敏",
            updated_at: "2026-12-24T12:40:00Z",
            change_log: [
              { at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容" },
              "not-an-object",
              { at: "", actor: "", action: "", summary: "" },
            ],
          },
        },
      },
    });
    const previous = parsed?.entries["BP-003"]?.previous;
    expect(previous?.secondaryType).toBe("系统");
    expect(previous?.flowStage).toBe("AS-IS");
    expect(previous?.keyPoints).toEqual(["要点一"]);
    expect(previous?.details).toBe("详细");
    expect(previous?.evidenceRefs).toEqual(["MAT-001#p-09"]);
    expect(previous?.owner).toBe("王敏");
    expect(previous?.updatedAt).toBe("2026-12-24T12:40:00Z");
    expect(previous?.changeLog).toEqual([
      { at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容" },
    ]);
  });
});
