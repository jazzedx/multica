// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "./client";

// The delivery board reads one list and writes one row. Both are parsed through
// the response boundary, and the list parses row by row: a single malformed row
// drops that row, where parsing the envelope whole would empty the board — the
// same degradation an older server without the endpoint already produces.

const project = {
  id: "project",
  workspace_id: "workspace",
  title: "Project",
  description: null,
  icon: null,
  status: "in_progress",
  priority: "none",
  lead_type: null,
  lead_id: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const delivery = {
  category_id: "pipeline",
  delivery_artifact: "Board",
  delivery_target: "PM",
  position: 0,
  created_at: "2026-01-02T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

function stub(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }),
    ),
  );
  return new ApiClient("https://api.example.test");
}

afterEach(() => vi.unstubAllGlobals());

describe("delivery package API boundary", () => {
  it("reads the viewer's action and tolerates an unsupported action on another row", async () => {
    const next = { id: "review", kind: "mine", title: "Read report" };
    const client = stub({
      items: [
        { project, health: { awaiting_me: 2, next } },
        { project: { ...project, id: "second" }, health: { awaiting_me: -1, next: { ...next, kind: "future" } } },
      ],
    });
    const { items } = await client.listDeliveryPackages("workspace");
    expect(items).toHaveLength(2);
    expect(items[0]?.health).toMatchObject({ awaiting_me: 2, next });
    expect(items[1]?.health.next).toBeUndefined();
    expect(items[1]?.health.awaiting_me).toBeUndefined();
  });

  it("keeps a project with no delivery record as a row with null fields", async () => {
    const client = stub({
      items: [{ project, delivery: null, health: { failed_issues: 0, blocked_issues: 1 }, can_edit: true }],
      total: 1,
    });
    const rows = await client.listDeliveryPackages("workspace");
    expect(rows.total).toBe(1);
    expect(rows.items[0]).toMatchObject({
      delivery: null,
      health: { failed_issues: 0, blocked_issues: 1 },
      can_edit: true,
    });
    expect(rows.items[0]?.project.id).toBe("project");
  });

  it("defaults a row whose health and can_edit are missing", async () => {
    const client = stub({ items: [{ project, delivery }] });
    const rows = await client.listDeliveryPackages("workspace");
    expect(rows.items[0]).toMatchObject({
      delivery: { category_id: "pipeline", delivery_artifact: "Board", delivery_target: "PM" },
      health: { failed_issues: 0, blocked_issues: 0 },
      can_edit: false,
    });
  });

  it("drops only the malformed row instead of emptying the board", async () => {
    const client = stub({
      items: [
        { project, delivery: null, health: { failed_issues: 0, blocked_issues: 0 }, can_edit: true },
        { project: "not-an-object", can_edit: true },
        { project: { ...project, id: "project-2" }, delivery: null },
      ],
      total: 3,
    });
    const rows = await client.listDeliveryPackages("workspace");
    expect(rows.items.map((row) => row.project.id)).toEqual(["project", "project-2"]);
    // `total` follows what parsed, so the board never claims rows it dropped.
    expect(rows.total).toBe(2);
  });

  it("falls back to an empty list when the envelope is malformed", async () => {
    const client = stub({ items: "nope", total: "nope" });
    expect(await client.listDeliveryPackages("workspace")).toEqual({ items: [], total: 0 });
  });

  it("returns the saved row so the caller can replace it in place", async () => {
    const client = stub({
      project,
      delivery,
      health: { failed_issues: 0, blocked_issues: 0 },
      can_edit: true,
    });
    const row = await client.updateDeliveryPackage("workspace", "project", {
      category_id: "pipeline",
      delivery_artifact: "Board",
      delivery_target: "PM",
    });
    expect(row?.delivery?.delivery_artifact).toBe("Board");
    expect(row?.project.id).toBe("project");
  });

  it("returns null for a malformed save response rather than a half-built row", async () => {
    const client = stub({ project: 42 });
    expect(
      await client.updateDeliveryPackage("workspace", "project", {
        category_id: "",
        delivery_artifact: "",
        delivery_target: "",
      }),
    ).toBeNull();
  });
});

describe("delivery risks schema", () => {
  it("reads truncation and per-project counts, tolerating older servers", async () => {
    const { DeliveryRisksResponseSchema } = await import("./schemas");
    const parsed = DeliveryRisksResponseSchema.parse({
      items: [],
      total: 260,
      truncated: true,
      project_counts: [
        { project_id: "p1", blocked: 2, overdue: "bad", due_soon: 1, total: 3 },
        { project_id: null, blocked: 0, overdue: 1, due_soon: 0, total: 1 },
      ],
    });
    expect(parsed.truncated).toBe(true);
    expect(parsed.project_counts?.[0]).toMatchObject({ project_id: "p1", blocked: 2, overdue: 0, total: 3 });
    expect(parsed.project_counts?.[1]?.project_id).toBeNull();

    const legacy = DeliveryRisksResponseSchema.parse({ items: [], total: 0 });
    expect(legacy.truncated).toBe(false);
    expect(legacy.project_counts).toBeUndefined();
  });
});
