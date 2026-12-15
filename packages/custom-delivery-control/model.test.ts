// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  DELIVERY_EDGES,
  DELIVERY_NODES,
  DELIVERY_PHASE_EDGES,
  DELIVERY_PHASES,
  clampZoom,
  getCandidateGate,
  getConnectedNodeIds,
  getFitZoom,
  isDirectlyConnectedEdge,
} from "./model";

describe("delivery control model", () => {
  it("keeps the candidate locked until both independent gates pass", () => {
    expect(getCandidateGate(DELIVERY_NODES)).toEqual({
      reviewerPassed: true,
      qaPassed: false,
      passedCount: 1,
      totalCount: 2,
      unlocked: false,
    });

    const qaPassed = DELIVERY_NODES.map((node) =>
      node.id === "qa" ? { ...node, status: "completed" as const } : node,
    );
    expect(getCandidateGate(qaPassed).unlocked).toBe(true);

    const reviewerWaiting = qaPassed.map((node) =>
      node.id === "reviewer" ? { ...node, status: "waiting" as const } : node,
    );
    expect(getCandidateGate(reviewerWaiting)).toEqual({
      reviewerPassed: false,
      qaPassed: true,
      passedCount: 1,
      totalCount: 2,
      unlocked: false,
    });
  });

  it("keeps delivery dependencies acyclic when return paths are excluded", () => {
    const forwardEdges = DELIVERY_EDGES.filter(
      (edge) => edge.kind === "main" && edge.from !== "gate" && edge.to !== "gate",
    );
    const visits = new Map<string, number>();

    function visit(id: string): boolean {
      if (visits.get(id) === 1) return false;
      if (visits.get(id) === 2) return true;
      visits.set(id, 1);
      for (const edge of forwardEdges.filter((candidate) => candidate.from === id)) {
        if (!visit(edge.to)) return false;
      }
      visits.set(id, 2);
      return true;
    }

    expect(DELIVERY_NODES.every((node) => visit(node.id))).toBe(true);
  });

  it("selects direct collaborators without hiding the rest of the graph", () => {
    expect([...getConnectedNodeIds("developer")].sort()).toEqual(
      ["developer", "leader", "qa", "reviewer"].sort(),
    );
    expect(DELIVERY_NODES).toHaveLength(6);
  });

  it("shares direct-node connection rules without gate or release endpoints", () => {
    const reviewerGate = DELIVERY_EDGES.find((edge) => edge.id === "reviewer-gate");
    const buildRelease = DELIVERY_EDGES.find((edge) => edge.id === "build-release");
    const developerReviewer = DELIVERY_EDGES.find((edge) => edge.id === "developer-reviewer");

    expect(reviewerGate && isDirectlyConnectedEdge(reviewerGate, "reviewer")).toBe(false);
    expect(buildRelease && isDirectlyConnectedEdge(buildRelease, "build")).toBe(false);
    expect(developerReviewer && isDirectlyConnectedEdge(developerReviewer, "developer")).toBe(true);
    expect(developerReviewer && isDirectlyConnectedEdge(developerReviewer, "reviewer")).toBe(true);
  });

  it("stores development progress as one numeric model fact", () => {
    expect(DELIVERY_PHASES.find((phase) => phase.id === "development")).toMatchObject({
      progress: 68,
    });
  });

  it("clamps canvas zoom to its supported range", () => {
    expect(clampZoom(0)).toBe(0.55);
    expect(clampZoom(2)).toBe(1.35);
    expect(clampZoom(0.8)).toBe(0.8);
  });

  it("fits the canvas to the available width without upscaling", () => {
    expect(getFitZoom(800)).toBe(0.8);
    expect(getFitZoom(1200)).toBe(1);
    expect(getFitZoom(100)).toBe(0.55);
  });

  it("returns failed release acceptance to development", () => {
    expect(DELIVERY_PHASE_EDGES).toContainEqual({
      id: "release-development-return",
      from: "release",
      to: "development",
      kind: "return",
    });
  });
});
