// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { flushCoalescedRefresh } from "../realtime/coalesced-refresh";
import type { InboxItem } from "../types";
import { workbenchKeys } from "../workbench/keys";
import { onInboxInvalidate, onInboxListsInvalidate, onInboxNew } from "./ws-updaters";

const wsId = "ws-1";

// The workbench's "mine" scope counts unread mentions, so every inbox refresh
// path has to bring it along, the one that skips the snoozed list included.
it.each([
  ["a full inbox refresh", (qc: QueryClient) => onInboxInvalidate(qc, wsId)],
  ["a read or archive", (qc: QueryClient) => onInboxListsInvalidate(qc, wsId)],
  ["a new notification", (qc: QueryClient) => onInboxNew(qc, wsId, { id: "n1", issue_id: "issue-1" } as InboxItem)],
])("%s refreshes the workbench", async (_name, refresh) => {
  const qc = new QueryClient();
  const key = [...workbenchKeys.viewer(wsId, "u1"), "scope=mine"];
  qc.setQueryData(key, {});
  await refresh(qc);
  await flushCoalescedRefresh(qc, wsId);
  expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
});
