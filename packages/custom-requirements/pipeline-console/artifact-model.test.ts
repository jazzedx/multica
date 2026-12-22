// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  ARTIFACT_ENDPOINT,
  artifactKindForPath,
  buildArtifactUrl,
  isPreviewableArtifactPath,
  parseArtifactEnvelope,
} from "./artifact-model";

describe("artifact-model", () => {
  it("classifies previewable extensions", () => {
    expect(artifactKindForPath("docs/MULT-225-design.md")).toBe("markdown");
    expect(artifactKindForPath("docs/README.MDX")).toBe("markdown");
    expect(artifactKindForPath("packages/app.tsx")).toBe("text");
    expect(artifactKindForPath("contracts/billing.yaml")).toBe("text");
    expect(artifactKindForPath("assets/logo.png")).toBeNull();
    expect(artifactKindForPath("Makefile")).toBeNull();
    expect(isPreviewableArtifactPath("docs/design.md")).toBe(true);
    expect(isPreviewableArtifactPath("assets/logo.png")).toBe(false);
  });

  it("builds the on-demand artifact url", () => {
    const url = buildArtifactUrl({
      run: "run-mult-225",
      node: "node-1",
      path: "docs/MULT-225 design.md",
      demo: false,
    });
    expect(url.startsWith(`${ARTIFACT_ENDPOINT}?`)).toBe(true);
    const params = new URL(url, "http://localhost").searchParams;
    expect(params.get("mode")).toBe("live");
    expect(params.get("run")).toBe("run-mult-225");
    expect(params.get("node")).toBe("node-1");
    expect(params.get("path")).toBe("docs/MULT-225 design.md");

    const demo = new URL(
      buildArtifactUrl({ run: "r", node: "n", path: "a.md", demo: true }),
      "http://localhost",
    );
    expect(demo.searchParams.get("mode")).toBe("demo");
  });

  it("parses available and unavailable envelopes", () => {
    expect(
      parseArtifactEnvelope({
        available: true,
        path: "docs/design.md",
        commit: "4d1344a",
        kind: "markdown",
        content: "# 标题",
        truncated: false,
        size: 5,
      }),
    ).toEqual({
      available: true,
      path: "docs/design.md",
      commit: "4d1344a",
      ref: "4d1344a",
      kind: "markdown",
      content: "# 标题",
      truncated: false,
      size: 5,
      version_at: "",
      fallback: false,
    });
    expect(
      parseArtifactEnvelope({
        available: true,
        path: "docs/design.md",
        commit: "bbbbbbb",
        ref: "refs/heads/xuhaibo/fea_236",
        kind: "markdown",
        content: "# 分支",
        truncated: false,
        size: 5,
        version_at: "2026-12-22T10:00:00+08:00",
        fallback: true,
        requested_commit: "aaaaaaa",
      }),
    ).toMatchObject({
      available: true,
      ref: "refs/heads/xuhaibo/fea_236",
      version_at: "2026-12-22T10:00:00+08:00",
      fallback: true,
      requested_commit: "aaaaaaa",
    });
    expect(
      parseArtifactEnvelope({ available: false, code: "not_found", message: "无法读取" }),
    ).toEqual({ available: false, code: "not_found", message: "无法读取" });
    expect(
      parseArtifactEnvelope({
        available: false,
        code: "not_found",
        message: "无法读取",
        reason: "no_candidate",
        hint: "分支可能已更新，点击刷新重新读取",
        retryable: true,
      }),
    ).toEqual({
      available: false,
      code: "not_found",
      message: "无法读取",
      reason: "no_candidate",
      hint: "分支可能已更新，点击刷新重新读取",
      retryable: true,
    });
    expect(
      parseArtifactEnvelope({ available: false }),
    ).toEqual({ available: false, code: "unavailable", message: "" });
    expect(parseArtifactEnvelope({ available: true, path: "a.md" })).toBeNull();
    expect(parseArtifactEnvelope({ available: true, path: "a.md", commit: "abc", kind: "pdf", content: "x" })).toBeNull();
    expect(parseArtifactEnvelope(null)).toBeNull();
    expect(parseArtifactEnvelope("oops")).toBeNull();
  });
});
