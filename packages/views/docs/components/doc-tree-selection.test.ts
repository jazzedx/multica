// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DocFolder, DocSummary } from "@multica/core/types";
import { collapseDocSelection, docDeletionImpact } from "./doc-tree-selection";
import type { DocTreeItem } from "./doc-tree-dnd";

const folder = (id: string, parentId: string | null = null): DocFolder =>
  ({
    id,
    workspaceId: "ws",
    parentId,
    title: id,
    visibility: "workspace",
    ownerId: null,
    createdByType: "member",
    createdById: "me",
    createdAt: "",
    updatedAt: "",
  });

const doc = (id: string, folderId: string | null = null): DocSummary =>
  ({
    id,
    workspaceId: "ws",
    folderId,
    title: id,
    revision: 1,
    versionCount: 1,
    visibility: "workspace",
    ownerId: null,
    createdByType: "member",
    createdById: "me",
    updatedByType: "member",
    updatedById: "me",
    createdAt: "",
    updatedAt: "",
  });

const folderItem = (id: string): DocTreeItem => ({ kind: "folder", item: folder(id) });
const docItem = (id: string): DocTreeItem => ({ kind: "doc", item: doc(id) });

const folders = [folder("a"), folder("a1", "a"), folder("a1x", "a1"), folder("b")];

describe("collapseDocSelection", () => {
  it("keeps plain docs and folders", () => {
    const items = [docItem("d1"), folderItem("b")];
    expect(collapseDocSelection(items, folders).map((i) => i.item.id)).toEqual(["d1", "b"]);
  });

  it("drops descendants already covered by a selected folder", () => {
    const items = [folderItem("a"), folderItem("a1"), folderItem("a1x"), docItem("d1"), folderItem("b")];
    expect(collapseDocSelection(items, folders).map((i) => i.item.id)).toEqual(["a", "d1", "b"]);
  });

  it("returns an empty selection unchanged", () => {
    expect(collapseDocSelection([], folders)).toEqual([]);
  });
});

describe("docDeletionImpact", () => {
  it("covers every subfolder and doc beneath a deleted folder", () => {
    const docs = [doc("inside", "a1x"), doc("elsewhere", "b"), doc("root", null)];
    const impact = docDeletionImpact([folderItem("a")], folders, docs);
    expect([...impact.folderIds].sort()).toEqual(["a", "a1", "a1x"]);
    expect([...impact.docIds]).toEqual(["inside"]);
  });

  it("covers a deleted doc on its own", () => {
    const docs = [doc("d1"), doc("d2")];
    const impact = docDeletionImpact([docItem("d1")], folders, docs);
    expect([...impact.folderIds]).toEqual([]);
    expect([...impact.docIds]).toEqual(["d1"]);
  });

  it("ignores docs in unrelated folders", () => {
    const docs = [doc("elsewhere", "b")];
    const impact = docDeletionImpact([folderItem("a")], folders, docs);
    expect([...impact.docIds]).toEqual([]);
  });
});
