// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DocFolder, DocSummary } from "@multica/core/types";
import {
  collapseDocSelection,
  docDeletionImpact,
  splitDeletableDocSelection,
} from "./doc-tree-selection";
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

describe("splitDeletableDocSelection", () => {
  const theirs = <T extends DocFolder | DocSummary>(item: T): T => ({ ...item, createdById: "other" });
  const mine = (item: DocFolder | DocSummary) => item.createdById === "me";

  it("separates items the member may not delete", () => {
    const items: DocTreeItem[] = [docItem("d1"), { kind: "doc", item: theirs(doc("d2")) }];
    const { deletable, blocked } = splitDeletableDocSelection(items, folders, [], mine);
    expect(deletable.map((i) => i.item.id)).toEqual(["d1"]);
    expect(blocked.map((i) => i.item.id)).toEqual(["d2"]);
  });

  it("blocks a workspace folder holding someone else's doc or folder", () => {
    const withDoc = splitDeletableDocSelection(
      [folderItem("a")],
      folders,
      [doc("mine", "a"), theirs(doc("deep", "a1x"))],
      mine,
    );
    expect(withDoc.blocked.map((i) => i.item.id)).toEqual(["a"]);

    const withFolder = splitDeletableDocSelection(
      [folderItem("a")],
      [folder("a"), theirs(folder("a1", "a"))],
      [],
      mine,
    );
    expect(withFolder.blocked.map((i) => i.item.id)).toEqual(["a"]);

    const clean = splitDeletableDocSelection([folderItem("a")], folders, [doc("mine", "a1")], mine);
    expect(clean.deletable.map((i) => i.item.id)).toEqual(["a"]);
  });

  it("leaves a private folder to its owner rule alone", () => {
    const privateFolder = { ...folder("p"), visibility: "private" as const };
    const { deletable } = splitDeletableDocSelection(
      [{ kind: "folder", item: privateFolder }],
      [privateFolder],
      [theirs(doc("x", "p"))],
      mine,
    );
    expect(deletable.map((i) => i.item.id)).toEqual(["p"]);
  });
});
