import { describe, expect, it } from "vitest";
import {
  g8UncoveredGWTProblems,
  gwtsForTask,
  parseGWTEntries,
  taskTraceProblems,
  uncoveredGWTList,
} from "./gwt-model";

const PRD = `## REQ-001 列表导出

### GWT-001 仅导出已审批订单
- Given：订单已审批
- When：用户点击导出
- Then：导出文件仅包含已审批订单

### GWT-002 空结果提示
- Given：筛选结果为空
- When：用户点击导出
- Then：提示无可导出数据

### REQ-002 导出审批
- GWT-003：Given 导出任务已提交 When 审批人拒绝 Then 导出任务取消
`;

describe("GWT acceptance traceability", () => {
  it("parses block and inline Given-When-Then entries", () => {
    const entries = parseGWTEntries(PRD);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ id: "GWT-001", reqId: "REQ-001", then: "导出文件仅包含已审批订单" });
    expect(entries[2]).toMatchObject({ id: "GWT-003", reqId: "REQ-002", when: "审批人拒绝" });
  });

  it("validates L2 task card references and contract version", () => {
    const entries = parseGWTEntries(PRD);
    const valid = [
      { issueId: "t1", title: "导出筛选任务", level: "L2", gwtRefs: ["GWT-001"], contractVersion: "contract@1" },
    ];
    expect(taskTraceProblems({ tasks: valid, entries, contractVersion: "contract@1" })).toEqual([]);
    const problems = taskTraceProblems({
      tasks: [
        { issueId: "t1", title: "导出筛选任务", level: "L2", gwtRefs: [], contractVersion: "contract@0" },
        { issueId: "t2", title: "审批联动", level: "L2", gwtRefs: ["GWT-999"], contractVersion: "contract@1" },
      ],
      entries,
      contractVersion: "contract@1",
    });
    const joined = problems.join("|");
    expect(joined).toContain("缺少承接的 L1 GWT");
    expect(joined).toContain("不存在的 GWT");
    expect(joined).toContain("契约版本");
  });

  it("lists uncovered GWTs before G8 and resolves task lookup", () => {
    const entries = parseGWTEntries(PRD);
    const tasks = [
      { issueId: "t1", title: "导出筛选任务", level: "L2", gwtRefs: ["GWT-001"], contractVersion: "contract@1" },
    ];
    expect(uncoveredGWTList(entries, tasks)).toEqual(["GWT-002", "GWT-003"]);
    expect(g8UncoveredGWTProblems(entries, tasks)).toEqual([
      "未覆盖 GWT 条目：GWT-002",
      "未覆盖 GWT 条目：GWT-003",
    ]);
    expect(gwtsForTask(tasks[0]!, entries).map((entry) => entry.id)).toEqual(["GWT-001"]);
  });
});
