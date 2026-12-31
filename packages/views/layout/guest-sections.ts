/**
 * The workspace sections a guest may open (`/{slug}/{segment}/...`). Every
 * other section is about agents or workspace administration, which the
 * server refuses a guest. The dashboard guard redirects guests away from the
 * rest, and every surface that offers destinations (command palette pages,
 * feature registry) filters by this same list.
 */
export const GUEST_SECTIONS: ReadonlySet<string> = new Set([
  "inbox",
  "my-issues",
  "issues",
  "projects",
  "settings",
  // VTX-586: the platform-group boards are open to every role, including guests.
  "boards",
]);

export function isGuestSection(segment: string): boolean {
  return GUEST_SECTIONS.has(segment);
}
