// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  acceptMarker,
  enterStepMarker,
  readRootMarkers,
  recordReturnMarker,
  resolveReturnMarker,
} from "./markers";

describe("readRootMarkers", () => {
  it("读取不到标记时流程未开始", () => {
    expect(readRootMarkers([])).toEqual({
      currentStep: null,
      approvedGates: [],
      acceptedSteps: [],
      returns: [],
      artifacts: [],
    });
  });

  it("当前步骤取时间上最后一次进入的步骤", () => {
    const markers = readRootMarkers([
      { content: enterStepMarker("research"), created_at: "2026-12-09T10:00:00Z" },
      { content: enterStepMarker("prd"), created_at: "2026-12-09T10:05:00Z" },
      { content: "普通评论，不含标记", created_at: "2026-12-09T10:06:00Z" },
    ]);
    expect(markers.currentStep).toBe("prd");
  });

  it("评论乱序返回时按评论时间排序", () => {
    const markers = readRootMarkers([
      { content: enterStepMarker("prd"), created_at: "2026-12-09T10:05:00Z" },
      { content: enterStepMarker("research"), created_at: "2026-12-09T10:00:00Z" },
    ]);
    expect(markers.currentStep).toBe("prd");
  });

  it("示例里的产物标记不算数，同一评论里的门禁决定仍然算数", () => {
    const markers = readRootMarkers([
      {
        content: [
          "<!-- pipeline:gate gate=materials -->",
          "<!-- pipeline:instruction -->",
          "产物登记（必须原样评论到本 Issue）",
          "<!-- pipeline:artifact stage=prd -->",
        ].join("\n"),
        created_at: "2026-12-09T10:00:00Z",
      },
    ]);
    expect(markers.approvedGates).toEqual(["materials"]);
    expect(markers.artifacts).toEqual([]);
  });

  it("门禁与产物沿用 MULT-28 的 pipeline 标记，自定义门禁 id 也能读", () => {
    const markers = readRootMarkers([
      {
        content: [
          "<!-- pipeline:gate gate=materials -->",
          "<!-- pipeline:gate gate=custom_gate -->",
          "<!-- pipeline:artifact stage=prd -->",
          "PRD：[支付重构 PRD](mention://doc/doc-1)",
        ].join("\n"),
        created_at: "2026-12-09T10:00:00Z",
      },
    ]);
    expect(markers.approvedGates).toEqual(["materials", "custom_gate"]);
    expect(markers.artifacts).toEqual([{ step: "prd", title: "支付重构 PRD", docId: "doc-1" }]);
  });

  it("产物标记可带 kind，旧标记不带时保持原样", () => {
    const markers = readRootMarkers([
      {
        content: [
          "<!-- pipeline:artifact stage=prd kind=prd -->",
          "PRD：[支付重构 PRD](mention://doc/doc-1)",
          "<!-- pipeline:artifact stage=prd kind=ued -->",
          "UED：[支付重构 UED](mention://doc/doc-2)",
          "<!-- pipeline:artifact stage=research -->",
          "调研：[支付调研](mention://doc/doc-3)",
        ].join("\n"),
        created_at: "2026-12-10T10:00:00Z",
      },
    ]);
    expect(markers.artifacts).toEqual([
      { step: "prd", title: "支付重构 PRD", docId: "doc-1", kind: "prd" },
      { step: "prd", title: "支付重构 UED", docId: "doc-2", kind: "ued" },
      { step: "research", title: "支付调研", docId: "doc-3" },
    ]);
  });

  it("业务验收只来自 accept 标记，同一步骤重复验收只记一次", () => {
    const markers = readRootMarkers([
      { content: acceptMarker("prd"), created_at: "2026-12-09T10:00:00Z" },
      { content: acceptMarker("prd"), created_at: "2026-12-09T10:01:00Z" },
    ]);
    expect(markers.acceptedSteps).toEqual(["prd"]);
  });

  it("退回标记生成一条打开的退回，之后的解决标记把它关闭", () => {
    const open = readRootMarkers([
      { content: recordReturnMarker("prd", "research"), created_at: "2026-12-09T10:00:00Z" },
    ]);
    expect(open.returns).toEqual([{ fromStep: "prd", toStep: "research", open: true }]);

    const closed = readRootMarkers([
      { content: recordReturnMarker("prd", "research"), created_at: "2026-12-09T10:00:00Z" },
      { content: resolveReturnMarker("prd", "research"), created_at: "2026-12-09T10:05:00Z" },
    ]);
    expect(closed.returns).toEqual([{ fromStep: "prd", toStep: "research", open: false }]);
  });

  it("同一对步骤的第二轮退回另记一条，解决标记只关闭最早打开的那条", () => {
    const markers = readRootMarkers([
      { content: recordReturnMarker("prd", "research"), created_at: "2026-12-09T10:00:00Z" },
      { content: resolveReturnMarker("prd", "research"), created_at: "2026-12-09T10:05:00Z" },
      { content: recordReturnMarker("prd", "research"), created_at: "2026-12-09T10:10:00Z" },
      { content: resolveReturnMarker("prd", "research"), created_at: "2026-12-09T10:15:00Z" },
    ]);
    expect(markers.returns).toEqual([
      { fromStep: "prd", toStep: "research", open: false },
      { fromStep: "prd", toStep: "research", open: false },
    ]);
  });

  it("流程标记写在对话消息里不算数", () => {
    const markers = readRootMarkers([
      {
        content: [
          "/note <!-- workbench:chat role=user -->",
          "那 <!-- pipeline:gate gate=materials --> 算通过了吗？",
          "<!-- collab:step step=prd -->",
          "<!-- collab:accept step=prd -->",
        ].join("\n"),
        created_at: "2026-12-09T10:00:00Z",
      },
    ]);
    expect(markers.approvedGates).toEqual([]);
    expect(markers.acceptedSteps).toEqual([]);
    expect(markers.currentStep).toBeNull();
  });

  it("格式不完整的标记被跳过而不是猜测", () => {
    const markers = readRootMarkers([
      { content: "<!-- collab:step -->\n<!-- collab:return from=prd -->", created_at: "2026-12-09T10:00:00Z" },
    ]);
    expect(markers.currentStep).toBeNull();
    expect(markers.returns).toEqual([]);
  });
});
