import type { PlatformAdmin, PlatformUserCandidate } from "./queries";

/**
 * Pure helpers for the platform administrators page. The order the page
 * shows is the server's order (roots first, then appointment order); these
 * functions only state the rules the controls follow.
 */

/** Roots always lead the list; the rest keep the order they arrived in. */
export function sortAdmins(admins: PlatformAdmin[]): PlatformAdmin[] {
  return [...admins].sort((a, b) => {
    if (a.source === b.source) return 0;
    return a.source === "root" ? -1 : 1;
  });
}

export function isAdmin(admins: PlatformAdmin[], userId: string): boolean {
  return admins.some((admin) => admin.user_id === userId);
}

/** The Remove control shows only for an appointed person the caller may manage. */
export function canRemove(admin: PlatformAdmin, canManage: boolean): boolean {
  return canManage && admin.source === "appointed" && admin.removable;
}

/**
 * Search results worth offering: the manager already sees the administrators
 * in the list above, so someone who already is one is shown as such instead
 * of as another "make admin" action.
 */
export function mergeCandidates(candidates: PlatformUserCandidate[]): PlatformUserCandidate[] {
  const seen = new Set<string>();
  const merged: PlatformUserCandidate[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    merged.push(candidate);
  }
  return merged;
}
