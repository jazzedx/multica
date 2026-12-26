// @vitest-environment node

import { describe, expect, it } from "vitest";
import { RESEARCH_COPY } from "./copy";
import {
  RESEARCH_ZONES,
  isKnowledgeWorkspaceZone,
  knowledgeFilterSearchParams,
  parseKnowledgeFilterParams,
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
      "候选需求",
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

  it("keeps zone=materials on the materials primary view unless intake=material", () => {
    expect(resolveResearchZone({ zone: "materials" })).toEqual({
      zone: "materials",
      openDeliver: false,
    });
    expect(resolveResearchZone({ zone: "materials", intake: "material" })).toEqual({
      zone: "materials",
      openDeliver: true,
    });
    expect(resolveResearchZone({ zone: "knowledge", intake: "material" }).openDeliver).toBe(false);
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

  it("only the knowledge zone uses the knowledge workspace", () => {
    expect(isKnowledgeWorkspaceZone("knowledge")).toBe(true);
    expect(isKnowledgeWorkspaceZone("materials")).toBe(false);
    expect(isKnowledgeWorkspaceZone("overview")).toBe(false);
    expect(isKnowledgeWorkspaceZone("requirements")).toBe(false);
    expect(isKnowledgeWorkspaceZone("gaps")).toBe(false);
    expect(isKnowledgeWorkspaceZone("deliverables")).toBe(false);
  });
});

describe("knowledge filter params", () => {
  it("parses status and change dimensions", () => {
    expect(parseKnowledgeFilterParams("pending", null)).toEqual({
      status: "pending",
      change: "all",
    });
    expect(parseKnowledgeFilterParams("conflict", "added")).toEqual({
      status: "conflict",
      change: "added",
    });
    expect(parseKnowledgeFilterParams("all", "revised")).toEqual({
      status: "all",
      change: "revised",
    });
  });

  it("maps legacy filter aliases", () => {
    expect(parseKnowledgeFilterParams("locked", null)).toEqual({
      status: "confirmed",
      change: "all",
    });
    expect(parseKnowledgeFilterParams("added", null)).toEqual({
      status: "all",
      change: "added",
    });
    expect(parseKnowledgeFilterParams("revised", null)).toEqual({
      status: "all",
      change: "revised",
    });
    expect(parseKnowledgeFilterParams("deprecated", null)).toEqual({
      status: "deprecated",
      change: "all",
    });
  });

  it("keeps legacy single-value aliases authoritative over a combined change param", () => {
    expect(parseKnowledgeFilterParams("locked", "revised")).toEqual({
      status: "confirmed",
      change: "all",
    });
    expect(parseKnowledgeFilterParams("added", "revised")).toEqual({
      status: "all",
      change: "added",
    });
    expect(parseKnowledgeFilterParams("revised", "added")).toEqual({
      status: "all",
      change: "revised",
    });
  });

  it("combines status params with a valid change param and ignores unknown values", () => {
    expect(parseKnowledgeFilterParams("pending", "added")).toEqual({
      status: "pending",
      change: "added",
    });
    expect(parseKnowledgeFilterParams("conflict", "revised")).toEqual({
      status: "conflict",
      change: "revised",
    });
    expect(parseKnowledgeFilterParams("pending", "bogus")).toEqual({
      status: "pending",
      change: "all",
    });
    expect(parseKnowledgeFilterParams("bogus", "added")).toEqual({
      status: "all",
      change: "all",
    });
  });

  it("falls back to all/all for missing or unknown params", () => {
    expect(parseKnowledgeFilterParams(null, null)).toEqual({ status: "all", change: "all" });
    expect(parseKnowledgeFilterParams("", "")).toEqual({ status: "all", change: "all" });
    expect(parseKnowledgeFilterParams("everything", "bogus")).toEqual({
      status: "all",
      change: "all",
    });
  });

  it("serializes back to URL params, omitting all", () => {
    expect(knowledgeFilterSearchParams({ status: "conflict", change: "added" })).toEqual({
      filter: "conflict",
      change: "added",
    });
    expect(knowledgeFilterSearchParams({ status: "all", change: "all" })).toEqual({
      filter: null,
      change: null,
    });
    expect(knowledgeFilterSearchParams({ status: "confirmed", change: "all" })).toEqual({
      filter: "confirmed",
      change: null,
    });
  });
});
