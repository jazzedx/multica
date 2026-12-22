import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";

/** The periods the Member activity tab offers; the server refuses more than 90 days. */
export const MEMBER_ACTIVITY_PERIODS = [7, 30, 90] as const;
export type MemberActivityPeriod = (typeof MEMBER_ACTIVITY_PERIODS)[number];

export const MEMBER_ACTIVITY_MEASURES = [
  "chats_started",
  "messages_sent",
  "issues_created",
  "comments",
] as const;
export type MemberActivityMeasure = (typeof MEMBER_ACTIVITY_MEASURES)[number];

// Null is "could not be read". A count that is missing or malformed reads the
// same way: a number nobody sent must not show up as zero.
const count = z.number().nullable().catch(null);
const counts = {
  chats_started: count,
  messages_sent: count,
  issues_created: count,
  comments: count,
};

export const MemberActivitySchema = z.object({
  totals: z.object({
    members: count,
    active_members: count,
    ...counts,
    group_channel_messages: count,
  }).loose(),
  daily: z.array(z.object({ date: z.string(), active_members: count }).loose()),
  members: z.array(z.object({
    user_id: z.string(),
    name: z.string().catch(""),
    avatar_url: z.string().nullable().catch(null),
    last_active_on: z.string().nullable().catch(null),
    ...counts,
  }).loose()),
}).loose();

export type MemberActivity = z.infer<typeof MemberActivitySchema>;
export type MemberActivityPerson = MemberActivity["members"][number];

export async function getMemberActivity(days: MemberActivityPeriod, tz: string): Promise<MemberActivity> {
  const search = new URLSearchParams({ days: String(days), tz });
  const data = parseWithFallback<MemberActivity | null>(
    await api.request(`/api/dashboard/member-activity?${search}`),
    MemberActivitySchema,
    null,
    { endpoint: "GET /api/dashboard/member-activity" },
  );
  // An empty report would read as "nobody did anything".
  if (!data) throw new Error("Invalid member activity response");
  return data;
}

/**
 * Not under `dashboardKeys`: the usage rollups refresh every few minutes and on
 * agent changes, and these queries count rows across the whole workspace.
 */
export function memberActivityOptions(wsId: string, days: MemberActivityPeriod, tz: string) {
  return queryOptions({
    queryKey: ["member-activity", wsId, days, tz] as const,
    queryFn: () => getMemberActivity(days, tz),
    enabled: !!wsId,
    staleTime: 5 * 60_000,
  });
}
