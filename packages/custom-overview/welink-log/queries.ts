import { z } from "zod";
import { api } from "@multica/core/api";
import { parseWithFallback } from "@multica/core/api/schema";
import { DeliverySchema } from "@multica/core/welink-notify";

const Page = z.object({
  items: z.array(DeliverySchema),
  next: z.string().catch(""),
  today: z.object({
    sent: z.number(), queued: z.number(), failed: z.number(), expired: z.number(),
  }),
});

export interface LogFilter {
  workspaceId: string;
  event: string;
  group: string;
  status: string;
  date: string;
  today: string;
}

function dayBounds(day: string) {
  const start = new Date(day + "T00:00:00");
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return [start.toISOString(), end.toISOString()] as const;
}

export async function loadPage(filter: LogFilter, size: number, cursor: string, exporting = false) {
  const [today, tomorrow] = dayBounds(filter.today);
  const params = new URLSearchParams({
    workspace_id: filter.workspaceId, log_size: String(size), cursor, today, tomorrow,
  });
  if (filter.event !== "all") params.set("event", filter.event);
  if (filter.group !== "all") params.set("group", filter.group);
  if (filter.status !== "all") params.set("status", filter.status === "queued" ? "pending" : filter.status);
  if (filter.date) {
    const [start, end] = dayBounds(filter.date);
    params.set("start", start);
    params.set("end", end);
  }
  if (exporting) params.set("export", "1");
  const endpoint = "/api/welink/notify/config";
  const data = parseWithFallback<z.infer<typeof Page> | null>(
    await api.request(endpoint + "?" + params), Page, null, { endpoint },
  );
  if (!data) throw new Error("Invalid delivery page");
  return data;
}
