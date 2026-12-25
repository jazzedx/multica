import type { MemberActivityMeasure, MemberActivityPerson } from "@multica/core/dashboard";

export type MemberActivitySortKey = "name" | "last_active_on" | MemberActivityMeasure;
export interface MemberActivitySort {
  key: MemberActivitySortKey;
  direction: "asc" | "desc";
}

/** A name starts at A, everything else at its largest or latest value. */
export function nextMemberActivitySort(current: MemberActivitySort, key: MemberActivitySortKey): MemberActivitySort {
  if (current.key === key) return { key, direction: current.direction === "asc" ? "desc" : "asc" };
  return { key, direction: key === "name" ? "asc" : "desc" };
}

/** Sorted copy; ties go by name, and rows without a value come last either way. */
export function sortMemberActivity(
  members: readonly MemberActivityPerson[],
  { key, direction }: MemberActivitySort,
  locale: string,
): MemberActivityPerson[] {
  const byName = (a: MemberActivityPerson, b: MemberActivityPerson) =>
    a.name.localeCompare(b.name, locale) || a.user_id.localeCompare(b.user_id);
  const sign = direction === "asc" ? 1 : -1;
  return [...members].sort((a, b) => {
    if (key === "name") return sign * byName(a, b);
    const left = a[key];
    const right = b[key];
    if (left === right) return byName(a, b);
    if (left === null) return 1;
    if (right === null) return -1;
    return sign * (left < right ? -1 : 1);
  });
}
