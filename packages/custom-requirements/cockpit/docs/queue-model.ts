import { ANALYSIS_GATE_SHORT_LABELS, ANALYSIS_GATE_TITLES, type AnalysisGateId } from "../../lifecycle";
import type { WorkbenchRequirement } from "../workbench-model";
import { chainStageOfRow, nextAnalysisGateOf } from "../../stage-chain/model";
import {
  allKnowledgeEntries,
  isOpenQuestion,
  openQuestions,
  type DocsCatalog,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
} from "./model";
import type { WorkshopDocMeta } from "./workshop-model";

/**
 * MULT-130 read-only projections for the 「我的工作」 sidebar. Every queue is
 * derived from the requirements already passed to the workbench and the
 * loaded knowledge-base catalog; nothing here stores or invents data.
 */

export interface GateQueueItem {
  id: string;
  title: string;
  status: string;
  gate: AnalysisGateId;
  gateShortLabel: string;
  gateTitle: string;
}

export function gateQueue(requirements: readonly WorkbenchRequirement[]): GateQueueItem[] {
  return requirements.flatMap((row) => {
    const gate = nextAnalysisGateOf(chainStageOfRow(row));
    if (!gate) return [];
    return [
      {
        id: row.id,
        title: row.title,
        status: row.status,
        gate,
        gateShortLabel: ANALYSIS_GATE_SHORT_LABELS[gate],
        gateTitle: ANALYSIS_GATE_TITLES[gate],
      },
    ];
  });
}

export function pendingKnowledgeQueue(catalog: DocsCatalog | null): DocsKnowledgeEntry[] {
  if (!catalog) return [];
  return allKnowledgeEntries(catalog).filter(
    (entry) => entry.status === "待确认" && !isOpenQuestion(entry),
  );
}

export function unresolvedQuestionQueue(catalog: DocsCatalog | null): DocsKnowledgeEntry[] {
  return openQuestions(catalog).filter((entry) => entry.status !== "已确认");
}

export interface WorkshopQueueItem {
  docId: string;
  title: string;
  status: WorkshopDocMeta["status"];
  revision: number | null;
  category: string;
}

export function workshopQueue(
  docs: readonly DocsStageDoc[],
  metas: Readonly<Record<string, WorkshopDocMeta | null>>,
): WorkshopQueueItem[] {
  return docs.flatMap((doc) => {
    if (!doc.docId) return [];
    const meta = metas[doc.docId];
    if (!meta || meta.status === "已定稿") return [];
    return [
      {
        docId: doc.docId,
        title: doc.docTitle,
        status: meta.status,
        revision: doc.revision,
        category: doc.category,
      },
    ];
  });
}
