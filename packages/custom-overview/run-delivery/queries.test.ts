// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { api, ApiClient, ApiError, setApiInstance } from "@multica/core/api";
import { deliveryOptions, dispatchOptions, denied, runKey, saveDelivery } from "./queries";

const scope = {
  wsId: "space", userId: "member", issueId: "issue", runId: "acbdbb2c-bab9-4629-a2dc-85e412689170",
};
const requestId = "f96402c2-5175-4021-b065-4e5c9f5beca1";
const sample = { run_id: scope.runId, revision: 0, issue_revision: 5, delivery: null, acceptance: "pending" };
const client = new QueryClient();

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

function serve(payload: unknown) {
  const fetch = vi.fn().mockImplementation(async () => Response.json(payload));
  vi.stubGlobal("fetch", fetch);
  setApiInstance(new ApiClient("https://api.example.test"));
  return fetch;
}

it("keeps the run, workspace, and user in every delivery cache key", () => {
  for (const field of ["userId", "wsId", "issueId", "runId"]) {
    expect(runKey(scope)).not.toEqual(runKey({ ...scope, [field]: "other" }));
  }
  for (const status of [401, 403, 404, 410]) expect(denied(new ApiError("hidden", status, ""))).toBe(true);
  expect(denied(new ApiError("unavailable", 503, ""))).toBe(false);
});

it("rejects malformed and mismatched deliveries without granting controls", async () => {
  for (const value of [null, {}, { ...sample, run_id: "other" }, { ...sample, revision: 4 }]) {
    serve(value);
    await expect(client.fetchQuery(deliveryOptions(scope))).rejects.toThrow("Invalid delivery");
  }
  serve(sample);
  await expect(client.fetchQuery(deliveryOptions(scope))).resolves.toMatchObject({ can_review: false, can_receive: false, can_edit: false });
});

it("checks the existing receipt without issuing another run and hides unrelated rows", async () => {
  const row = { request_id: "req", actual_run_id: scope.runId, effect_state: "future", actual_session_id: "private" };
  const fetch = serve({ receipts: [row, row, { request_id: "other", source_run_id: "other" }] });
  const rows = await client.fetchQuery(dispatchOptions(scope));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ resume_status: "unknown", resumed: null, effect_state: "unknown" });
  expect(JSON.stringify(rows)).not.toContain("private");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]![0]).toContain("/dispatch-receipts");
});

it("binds the check to the exact delivery and issue revisions", async () => {
  const fetch = serve(sample);
  await saveDelivery(scope, 7, 5, requestId, { decision: "returned", reason: "Missing check" });
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toContain("/delivery/receipt");
  expect(init.method).toBe("PUT");
  expect(JSON.parse(init.body)).toEqual({
    expected_revision: 7, expected_issue_revision: 5, request_id: requestId, decision: "returned", reason: "Missing check",
  });
});

it("retains the same request when rechecking a rerun or wake-up", async () => {
  const fetch = serve({});
  await api.rerunIssue(scope.issueId, scope.runId, requestId);
  await api.triggerIssueWakeup(scope.issueId, "rule", requestId);
  for (const [, init] of fetch.mock.calls) expect(new Headers(init.headers).get("Idempotency-Key")).toBe(requestId);
});

it("records separate sign-off against a completed workflow without issuing another review", async () => {
  const fetch = serve(sample);
  for (const decision of ["approve", "return"] as const) {
    await saveDelivery(scope, 4, 9, requestId, { decision, reason: "Check results" });
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [url, init] of fetch.mock.calls) {
    expect(url).toContain("/delivery/acceptance");
    expect(JSON.parse(init.body)).toMatchObject({ expected_revision: 4, expected_issue_revision: 9 });
  }
});
