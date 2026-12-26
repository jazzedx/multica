// @vitest-environment node

import { describe, expect, it } from "vitest";
import { RESEARCH_COPY } from "./copy";
import {
  RESEARCH_ZONES,
  isResearchLayerZone,
  parseResearchZoneFilter,
  researchZoneParam,
  resolveResearchZone,
  stripResearchIntake,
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

  it("lands on the materials zone without opening the intake dialog for plain zone=materials", () => {
    expect(resolveResearchZone({ zone: "materials" })).toEqual({
      zone: "materials",
      openDeliver: false,
    });
  });

  it("opens the intake dialog only for the one-shot intake=material hand-off", () => {
    expect(resolveResearchZone({ zone: "materials", intake: "material" })).toEqual({
      zone: "materials",
      openDeliver: true,
    });
    expect(resolveResearchZone({ zone: "materials", intake: " material " })).toEqual({
      zone: "materials",
      openDeliver: true,
    });
    expect(resolveResearchZone({ zone: "materials", intake: "" }).openDeliver).toBe(false);
    expect(resolveResearchZone({ zone: "materials", intake: "bogus" }).openDeliver).toBe(false);
    expect(resolveResearchZone({ intake: "material" })).toEqual({
      zone: "overview",
      openDeliver: false,
    });
    expect(resolveResearchZone({ zone: "knowledge", intake: "material" })).toEqual({
      zone: "knowledge",
      openDeliver: false,
    });
    expect(resolveResearchZone({ zone: "materials", entry: "BR-001", intake: "material" })).toEqual({
      zone: "knowledge",
      openDeliver: false,
    });
  });

  it("strips only the intake param while keeping the rest in order", () => {
    expect(stripResearchIntake("project=p1&zone=materials&intake=material")).toBe(
      "project=p1&zone=materials",
    );
    expect(stripResearchIntake(new URLSearchParams("?project=p1&intake=material&req=REQ-1"))).toBe(
      "project=p1&req=REQ-1",
    );
    expect(stripResearchIntake(new URLSearchParams("project=p1&zone=materials"))).toBe(
      "project=p1&zone=materials",
    );
    expect(stripResearchIntake(new URLSearchParams("intake=material"))).toBe("");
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
