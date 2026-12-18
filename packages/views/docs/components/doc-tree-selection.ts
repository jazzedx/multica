import type { DocFolder, DocSummary } from "@multica/core/types";
import type { DocTreeItem } from "./doc-tree-dnd";

/**
 * Drops selected items that a selected ancestor folder already covers: deleting
 * or moving the folder cascades to everything inside it, so sending the
 * descendants separately would either conflict or duplicate work.
 */
export function collapseDocSelection(
  items: readonly DocTreeItem[],
  folders: readonly Pick<DocFolder, "id" | "parentId">[],
): DocTreeItem[] {
  const selectedFolderIds = new Set(
    items.filter((item) => item.kind === "folder").map((item) => item.item.id),
  );
  if (selectedFolderIds.size === 0) return [...items];

  const parentOf = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  // Folders beneath a selected folder, whether or not they are also selected.
  const coveredFolders = new Set<string>();
  for (const folder of folders) {
    let current = folder.parentId;
    for (let steps = 0; current && steps <= folders.length; steps++) {
      if (selectedFolderIds.has(current)) {
        coveredFolders.add(folder.id);
        break;
      }
      current = parentOf.get(current) ?? null;
    }
  }

  const coveredDocFolder = (folderId: string | null) =>
    folderId !== null &&
    (selectedFolderIds.has(folderId) || coveredFolders.has(folderId));

  return items.filter((item) =>
    item.kind === "folder"
      ? !coveredFolders.has(item.item.id)
      : !coveredDocFolder((item.item as DocSummary).folderId),
  );
}

/**
 * Every folder and doc a batch delete of `items` removes, including folders and
 * docs beneath selected folders. Used to decide whether the open page is going
 * away with them.
 */
export function docDeletionImpact(
  items: readonly DocTreeItem[],
  folders: readonly Pick<DocFolder, "id" | "parentId">[],
  docs: readonly Pick<DocSummary, "id" | "folderId">[],
): { folderIds: Set<string>; docIds: Set<string> } {
  const folderIds = new Set<string>();
  const docIds = new Set<string>();
  const roots = new Set<string>();
  for (const item of items) {
    if (item.kind === "doc") {
      docIds.add(item.item.id);
    } else {
      roots.add(item.item.id);
      folderIds.add(item.item.id);
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && folderIds.has(folder.parentId) && !folderIds.has(folder.id)) {
        folderIds.add(folder.id);
        grew = true;
      }
    }
  }
  for (const doc of docs) {
    if (doc.folderId && folderIds.has(doc.folderId)) docIds.add(doc.id);
  }
  return { folderIds, docIds };
}
