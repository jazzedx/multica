// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DocSyncRemoteNode } from "@multica/core/types";
import {
  buildRemoteTree,
  initiallyExpandedRows,
  remoteSubtreeIds,
  visibleRemoteRows,
} from "./doc-sync-tree";

const page = (id: string, parentId = "", title = id): DocSyncRemoteNode => ({
  id,
  parentId,
  title,
  hasChildren: false,
});

// The shape ONES returns for a space: a home page, sections under it, and
// pages under those sections.
const nodes = [
  page("home", "", "主页"),
  page("guide", "home", "01.开发须知"),
  page("python", "guide", "Python开发代码规范"),
  page("java", "guide", "Java编程规范"),
  page("onboarding", "home", "02.新人指引"),
  page("intro", "onboarding", "新人入门指引帖"),
];

describe("buildRemoteTree", () => {
  it("nests every page under its parent and keeps only the top page as a root", () => {
    const { childMap, roots } = buildRemoteTree(nodes);
    expect(roots.map((node) => node.id)).toEqual(["home"]);
    expect(childMap.get("home")!.map((node) => node.id)).toEqual(["guide", "onboarding"]);
    expect(childMap.get("guide")!.map((node) => node.id)).toEqual(["python", "java"]);
    expect(childMap.get("onboarding")!.map((node) => node.id)).toEqual(["intro"]);
    expect(childMap.get("python")).toBeUndefined();
  });

  it("keeps a page whose parent is not in the reply as a root instead of hiding it", () => {
    const { roots } = buildRemoteTree([page("home"), page("orphan", "missing-parent")]);
    expect(roots.map((node) => node.id)).toEqual(["home", "orphan"]);
  });

  it("treats a page that names itself as parent as a root", () => {
    const { roots } = buildRemoteTree([page("home", "home")]);
    expect(roots.map((node) => node.id)).toEqual(["home"]);
  });
});

describe("visibleRemoteRows", () => {
  it("draws only the top level until a page is expanded", () => {
    const { childMap, roots } = buildRemoteTree(nodes);
    expect(visibleRemoteRows(roots, childMap, new Set()).map((row) => row.node.id)).toEqual(["home"]);
    expect(visibleRemoteRows(roots, childMap, new Set(["home"])).map((row) => row.node.id)).toEqual([
      "home",
      "guide",
      "onboarding",
    ]);
  });

  it("reports the depth of every row so the picker can indent it", () => {
    const { childMap, roots } = buildRemoteTree(nodes);
    const rows = visibleRemoteRows(roots, childMap, new Set(["home", "guide"]));
    expect(rows.map((row) => [row.node.id, row.depth])).toEqual([
      ["home", 0],
      ["guide", 1],
      ["python", 2],
      ["java", 2],
      ["onboarding", 1],
    ]);
  });

  it("does not loop forever on a cyclic reply", () => {
    const { childMap, roots } = buildRemoteTree([page("a", "b"), page("b", "a")]);
    expect(visibleRemoteRows(roots, childMap, new Set(["a", "b"]))).toEqual([]);
  });
});

describe("remoteSubtreeIds", () => {
  it("collects a page and every page beneath it", () => {
    const { childMap } = buildRemoteTree(nodes);
    expect(remoteSubtreeIds(page("guide"), childMap)).toEqual(["guide", "python", "java"]);
    expect(remoteSubtreeIds(page("home"), childMap)).toHaveLength(nodes.length);
    expect(remoteSubtreeIds(page("python"), childMap)).toEqual(["python"]);
  });
});

describe("initiallyExpandedRows", () => {
  it("opens the first two levels so the tree arrives populated", () => {
    const { childMap, roots } = buildRemoteTree(nodes);
    expect(initiallyExpandedRows(roots, childMap)).toEqual(["home", "guide", "onboarding"]);
  });

  it("does not walk a deep tree all the way down", () => {
    const deep = [
      page("a"),
      page("b", "a"),
      page("c", "b"),
      page("d", "c"),
      page("e", "d"),
    ];
    const { childMap, roots } = buildRemoteTree(deep);
    expect(initiallyExpandedRows(roots, childMap)).toEqual(["a", "b"]);
  });

  it("opens nothing for a tree without children", () => {
    const { childMap, roots } = buildRemoteTree([page("home")]);
    expect(initiallyExpandedRows(roots, childMap)).toEqual([]);
  });
});
