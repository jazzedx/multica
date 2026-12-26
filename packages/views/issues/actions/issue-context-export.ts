import { api } from "@multica/core/api";

/**
 * Downloads a text document through a temporary object URL. Mirrors the
 * download helper used by the board's HTML export so the click feels the
 * same everywhere.
 */
export function downloadTextFile(
  filename: string,
  content: string,
  mime = "text/markdown;charset=utf-8",
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  try {
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

/**
 * Fetches the issue's full task context as Markdown from the server and saves
 * it to the user's downloads. Returns the file name used.
 */
export async function exportIssueContext(issueId: string): Promise<string> {
  const { content, filename } = await api.exportIssueContext(issueId);
  downloadTextFile(filename, content);
  return filename;
}
