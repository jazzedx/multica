const MARK_BEGIN = '<script id="snapshot" type="application/json">';
const MARK_END = "</script>";

// "<" must not close the script tag, and a backtick must not close a comment's
// code fence if the page is copied into one.
export function injectSnapshot(html: string, snapshot: unknown): string {
  const start = html.indexOf(MARK_BEGIN);
  const end = start < 0 ? -1 : html.indexOf(MARK_END, start);
  if (start < 0 || end < 0) throw new Error("boards: snapshot marker not found");
  const data = JSON.stringify(snapshot).replace(/</g, "\\u003c").replace(/`/g, "\\u0060");
  return html.slice(0, start + MARK_BEGIN.length) + data + html.slice(end);
}