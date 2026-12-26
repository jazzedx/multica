import { api } from "@multica/core/api";
import type { CreateDocRequest } from "@multica/core/types";
import { isPlainTextAttachment } from "./model";
import type { MaterialPipelineIo } from "./evidence-pipeline";
import { fetchAttachmentExtractedText } from "./api";

async function readPlainTextFile(file: File): Promise<string> {
  if (!isPlainTextAttachment(file.name)) return "";
  try {
    if (typeof file.text === "function") return (await file.text()).trim();
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result.trim() : "");
      reader.onerror = () => resolve("");
      reader.readAsText(file);
    });
  } catch {
    return "";
  }
}

/** Build the pipeline io from the workbench's doc mutations and the api client. */
export function createEvidenceIo(options: {
  wsId: string;
  updateDoc: (input: { id: string; baseRevision: number; content: string; title?: string; message: string }) => Promise<unknown>;
  createDoc?: (input: CreateDocRequest) => Promise<{ id?: string; revision?: number }>;
  onProgress?: MaterialPipelineIo["onProgress"];
}): MaterialPipelineIo {
  return {
    uploadFile: async (file) => {
      const attachment = await api.uploadFile(file);
      const plainText = isPlainTextAttachment(file.name) ? await readPlainTextFile(file) : "";
      return {
        id: attachment.id ?? "",
        name: attachment.filename || file.name,
        url: attachment.markdown_url || attachment.download_url || attachment.url,
        ...(plainText ? { text: plainText } : {}),
      };
    },
    extractText: (attachmentId, workspaceId) => fetchAttachmentExtractedText(attachmentId, workspaceId),
    readDoc: async (docId) => {
      const doc = await api.getDoc(docId);
      return { revision: doc.revision, content: doc.content };
    },
    updateDoc: (input) => options.updateDoc(input),
    createDoc: (input) =>
      options.createDoc ? options.createDoc(input) : Promise.reject(new Error("createDoc unavailable")),
    now: () => new Date().toISOString(),
    onProgress: options.onProgress,
  };
}
