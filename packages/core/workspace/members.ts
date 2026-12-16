/** Whether a member row is the workspace service account, not a person. */
export function isServiceAccountMember(member: { kind?: string | null }): boolean {
  return member.kind === "service";
}

/**
 * The members who are people. Use it wherever someone picks a person
 * (mentions, assignees, subscribers, leads, sharing); the workspace service
 * account is a machine login and can never be picked. Rows from servers that
 * predate `kind` count as people.
 */
export function humanMembers<T extends { kind?: string | null }>(members: readonly T[]): T[] {
  return members.filter((member) => !isServiceAccountMember(member));
}
