/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CollectionDataTable, type CollectionDataTableColumn } from "./collection-data-table";

afterEach(cleanup);

type Row = { id: string; name: string; created_at: string };

const columns: CollectionDataTableColumn<Row>[] = [
  { key: "name", header: "名称", width: "w-32", sortKey: "name", cell: (row) => row.name },
  {
    key: "created_at",
    header: "创建时间",
    width: "w-32",
    sortKey: "created_at",
    cell: (row) => row.created_at,
  },
  { key: "plain", header: "操作", width: "w-20", cell: () => "—" },
];

const rows: Row[] = [{ id: "1", name: "a", created_at: "2026-12-16" }];

describe("CollectionDataTable sorting headers", () => {
  it("renders sortable headers as buttons and marks the active column", () => {
    const onToggle = vi.fn();
    render(
      <CollectionDataTable
        label="列表"
        columns={columns}
        rows={rows}
        getRowId={(row) => row.id}
        empty={null}
        sort={{ field: "created_at", direction: "desc", onToggle }}
      />,
    );
    const createdHeader = screen.getByRole("columnheader", { name: /创建时间/ });
    expect(createdHeader).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("columnheader", { name: /名称/ })).toHaveAttribute("aria-sort", "none");
    expect(screen.queryByRole("button", { name: /操作/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /名称/ }));
    expect(onToggle).toHaveBeenCalledWith("name");
  });
});

describe("CollectionDataTable cell classes", () => {
  it("applies cellClassName to every body cell in the column", () => {
    const cols: CollectionDataTableColumn<Row>[] = [
      { key: "name", header: "名称", width: "w-32", cellClassName: "relative p-0", cell: (row) => row.name },
    ];
    render(
      <CollectionDataTable
        label="列表"
        columns={cols}
        rows={rows}
        getRowId={(row) => row.id}
        empty={null}
      />,
    );
    const cell = screen.getByRole("cell");
    expect(cell).toHaveClass("relative", "p-0");
  });
});
