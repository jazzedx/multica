// @vitest-environment node

/** Page number buttons for the table footer (1-based page, inclusive pageCount). */
export function tablePagerSequence(
  page: number,
  pageCount: number,
): Array<number | "ellipsis"> {
  if (pageCount <= 1) return [1];
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  const raw: Array<number | string> = [
    1,
    "...",
    page - 1,
    page,
    page + 1,
    "...",
    pageCount,
  ];
  const out: Array<number | "ellipsis"> = [];
  for (const item of raw) {
    if (item === "...") {
      if (out[out.length - 1] !== "ellipsis") out.push("ellipsis");
      continue;
    }
    const n = item as number;
    if (n < 1 || n > pageCount) continue;
    if (out[out.length - 1] === n) continue;
    out.push(n);
  }
  return out;
}