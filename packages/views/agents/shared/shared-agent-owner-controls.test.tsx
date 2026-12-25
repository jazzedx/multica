// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Agent } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { SharedAgentOwnerControls } from "./shared-agent-owner-controls";
import { SharedArchiveNote } from "./shared-archive-note";

const agent = { id: "a", name: "Reviewer", permission_mode: "private" } as Agent;

it("does not open Access after the author has left the page", async () => {
  let saved = () => {};
  const onUpdate = vi.fn(() => new Promise<void>((resolve) => { saved = resolve; }));
  const onOpenAccess = vi.fn();
  const view = renderWithI18n(
    <SharedAgentOwnerControls agent={agent} onUpdate={onUpdate} onOpenAccess={onOpenAccess} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Make it a shared agent" }));
  expect(onUpdate).toHaveBeenCalled();
  view.unmount();
  await act(async () => saved());
  expect(onOpenAccess).not.toHaveBeenCalled();
});

it("adds the archive note once for a selection with a shared agent, and in Chinese", () => {
  const shared = { ...agent, share_definition: true };
  renderWithI18n(<SharedArchiveNote agents={[agent, shared, shared]} />, { locale: "zh-Hans" });
  expect(screen.getAllByText(/成员的个人副本会停止工作/)).toHaveLength(1);
});
