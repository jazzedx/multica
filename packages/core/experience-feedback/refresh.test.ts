// @vitest-environment node
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { experienceFeedbackKeys, refreshExperienceFeedback } from "./queries";

it("replaces stale first loads for the changed workspace, even if the old response arrives last", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const stale = Promise.withResolvers<number>();
  let changed = false;
  const keys = [
    experienceFeedbackKeys.summary("a"),
    experienceFeedbackKeys.list("a", { statuses: "pending" }),
    experienceFeedbackKeys.detail("a", "F-1"),
    [...experienceFeedbackKeys.all("a"), "similar", "word"],
  ];
  const other = experienceFeedbackKeys.summary("b");
  const stop = [...keys, other].map((queryKey) =>
    new QueryObserver(client, {
      queryKey,
      queryFn: () => changed ? Promise.resolve(2) : stale.promise,
    }).subscribe(() => {}),
  );
  changed = true;
  await refreshExperienceFeedback(client, "a");
  stale.resolve(1);
  await stale.promise;
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (const key of keys) expect(client.getQueryData(key)).toBe(2);
  expect(client.getQueryData(other)).toBe(1);
  stop.forEach((unsubscribe) => unsubscribe());
  client.clear();
});
