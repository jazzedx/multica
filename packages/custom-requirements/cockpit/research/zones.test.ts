// @vitest-environment node

import { describe, expect, it } from "vitest";
import { RESEARCH_COPY } from "./copy";
import {
  GAP_VIEW_PARAMS,
  RESEARCH_ZONES,
  isResearchLayerZone,
  parseGapViewParam,
  parseResearchZoneFilter,
  researchZoneParam,
  resolveResearchZone,
} from "./zones";

describe("research zones model", () => {
  it("lists the six zones in order with their labels", () => {
    expect(RESEARCH_ZONES.map((zone) => zone.id)).toEqual([
      "overview",
      "materials",
      "knowledge",
      "requirements",
      "gaps",
      "deliverables",
    ]);
    expect(RESEARCH_ZONES.map((zone) => RESEARCH_COPY.zoneLabels[zone.id])).toEqual([
      "概览",
      "资料",
      "知识",
      "需求",
      "缺口与追问",
      "交付物",
    ]);
  });

  it("writes canonical zone params", () => {
    for (const zone of RESEARCH_ZONES) {
      expect(researchZoneParam(zone.id)).toBe(zone.id);
    }
  });

  it("defaults to the overview when no zone is given", () => {
    expect(resolveResearchZone({})).toEqual({ zone: "overview", openDeliver: false });
    expect(resolveResearchZone({ zone: "" })).toEqual({ zone: "overview", openDeliver: false });
    expect(resolveResearchZone({ zone: "   " })).toEqual({ zone: "overview", openDeliver: false });
  });

  it("falls back to the overview for unknown zones", () => {
    expect(resolveResearchZone({ zone: "bogus" }).zone).toBe("overview");
    expect(resolveResearchZone({ zone: "OUTPUT" }).zone).toBe("overview");
  });

  it("maps the legacy output alias to the requirements zone", () => {
    expect(resolveResearchZone({ zone: "output" })).toEqual({
      zone: "requirements",
      openDeliver: false,
    });
    expect(resolveResearchZone({ zone: "requirements" })).toEqual({
      zone: "requirements",
      openDeliver: false,
    });
  });

  it("keeps zone=materials opening the material intake dialog", () => {
    expect(resolveResearchZone({ zone: "materials" })).toEqual({
      zone: "materials",
      openDeliver: true,
    });
  });

  it("resolves the knowledge, gaps and deliverables zones", () => {
    expect(resolveResearchZone({ zone: "knowledge" })).toEqual({
      zone: "knowledge",
      openDeliver: false,
    });
    expect(resolveResearchZone({ zone: "gaps" }).zone).toBe("gaps");
    expect(resolveResearchZone({ zone: "deliverables" }).zone).toBe("deliverables");
  });

  it("send entry and category deep links to the knowledge zone whatever the zone param says", () => {
    expect(resolveResearchZone({ zone: "output", entry: "BR-001" })).toEqual({
      zone: "knowledge",
      openDeliver: false,
    });
    expect(resolveResearchZone({ zone: "materials", category: "open_question" })).toEqual({
      zone: "knowledge",
      openDeliver: false,
    });
  });

  it("only shows the legacy nav tree on the evidence and knowledge zones", () => {
    expect(isResearchLayerZone("materials")).toBe(true);
    expect(isResearchLayerZone("knowledge")).toBe(true);
    expect(isResearchLayerZone("overview")).toBe(false);
    expect(isResearchLayerZone("requirements")).toBe(false);
    expect(isResearchLayerZone("gaps")).toBe(false);
    expect(isResearchLayerZone("deliverables")).toBe(false);
  });
});

describe("research zone filter param", () => {
  it("accepts the knowledge canvas filters", () => {
    expect(parseResearchZoneFilter("pending")).toBe("pending");
    expect(parseResearchZoneFilter("all")).toBe("all");
    expect(parseResearchZoneFilter("conflict")).toBe("conflict");
  });

  it("ignores missing or unknown filters", () => {
    expect(parseResearchZoneFilter(null)).toBeNull();
    expect(parseResearchZoneFilter("")).toBeNull();
    expect(parseResearchZoneFilter("everything")).toBeNull();
  });
});

describe("research gap view param", () => {
  it("accepts list and outline and ignores unknown values", () => {
    expect(GAP_VIEW_PARAMS).toEqual(["list", "outline"]);
    expect(parseGapViewParam("outline")).toBe("outline");
    expect(parseGapViewParam(" OUTLINE ")).toBe("outline");
    expect(parseGapViewParam("list")).toBe("list");
    expect(parseGapViewParam("bogus")).toBeNull();
    expect(parseGapViewParam("")).toBeNull();
    expect(parseGapViewParam(null)).toBeNull();
  });
});
