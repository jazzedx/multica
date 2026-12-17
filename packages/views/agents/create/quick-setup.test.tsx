// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RuntimeDevice } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { QuickSetup } from "./quick-setup";

const submit = vi.hoisted(() => ({
  create: vi.fn(),
  clearNameError: vi.fn(),
  draft: vi.fn(),
}));
vi.mock("./use-create-agent-submit", () => ({
  useCreateAgentSubmit: (options: unknown) => {
    submit.draft(options);
    return submit;
  },
}));

afterEach(cleanup);

function machine(id: string, owner = "me", status = "online") {
  const runtime = {
    id,
    provider: "codex",
    owner_id: owner,
    visibility: "private",
    status,
  } as RuntimeDevice;
  return [
    id,
    { option: { runtime, label: "Codex", custom: false, version: null }, where: id },
  ] as const;
}

const props = { currentUserId: "me", selectedId: null, ownerName: () => null, onConnect: vi.fn() };

it("offers connection instead of using an offline or inaccessible machine", () => {
  renderWithI18n(
    <QuickSetup
      {...props}
      options={new Map([machine("a", "me", "offline"), machine("b", "other")])}
    />,
  );
  expect(screen.queryByText("Quick setup")).toBeNull();
  fireEvent.click(screen.getByRole("button"));
  expect(props.onConnect).toHaveBeenCalledOnce();
});

it("requires confirmation of a replacement when the selected machine disconnects", () => {
  const { rerender } = renderWithI18n(<QuickSetup {...props} options={new Map([machine("a")])} />);
  fireEvent.click(screen.getByText("Quick setup"));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Reviewer" } });
  const button = screen.getByRole("button", { name: "Create agent" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  expect(submit.draft).toHaveBeenLastCalledWith(expect.objectContaining({ runtimeId: "a" }));
  rerender(<QuickSetup {...props} options={new Map([machine("b")])} />);
  expect(button.disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("Choose another");
  expect(submit.draft).toHaveBeenLastCalledWith(expect.objectContaining({ runtimeId: null }));
});
