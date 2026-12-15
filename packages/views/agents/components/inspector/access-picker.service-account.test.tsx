// @vitest-environment jsdom

// The workspace service account is a machine login: nobody can let it run an
// agent, so it is never offered in the invocation allow-list.
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { MemberWithUser } from "@multica/core/types";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../../../locales/en/common.json";
import enAgents from "../../../locales/en/agents.json";
import enIssues from "../../../locales/en/issues.json";
import enBilling from "../../../locales/en/billing.json";
import { AccessPicker } from "./access-picker";

vi.mock("../../../common/actor-avatar", () => ({
  ActorAvatar: () => null,
}));

const MEMBERS = [
  { user_id: "u1", name: "Alice", role: "member", kind: "human" },
  { user_id: "u2", name: "Bob", role: "member" },
  { user_id: "svc-1", name: "Self-hosted cloud · Acme", role: "member", kind: "service" },
] as unknown as MemberWithUser[];

describe("AccessPicker and the service account", () => {
  it("offers people only", () => {
    render(
      <I18nProvider
        locale="en"
        resources={{ en: { common: enCommon, agents: enAgents, issues: enIssues, billing: enBilling } }}
      >
        <AccessPicker
          permissionMode="private"
          invocationTargets={[]}
          visibility="private"
          members={MEMBERS}
          canEdit
          onChange={() => {}}
        />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("radio", { name: /^Specific people/i }));

    expect(screen.getByRole("checkbox", { name: /Alice/i })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Bob/i })).toBeInTheDocument();
    expect(screen.queryByText("Self-hosted cloud · Acme")).toBeNull();
  });
});
