// @vitest-environment node

/**
 * Page number buttons for the table footer (1-based page, inclusive pageCount).
 * The first and last page are always shown; an ellipsis only stands for a
 * real gap, so a run never starts with "1 … 2".
 */
export function tablePagerSequence(
  page: number,
  pageCount: number,
): Array<number | "ellipsis"> {
  if (pageCount <= 7) {
    return Array.from({ length: Math.max(1, pageCount) }, (_, index) => index + 1);
  }
  const out: Array<number | "ellipsis"> = [1];
  const first = Math.max(2, page - 1);
  const last = Math.min(pageCount - 1, page + 1);
  if (first > 2) out.push("ellipsis");
  for (let n = first; n <= last; n += 1) out.push(n);
  if (last < pageCount - 1) out.push("ellipsis");
  out.push(pageCount);
  return out;
}
