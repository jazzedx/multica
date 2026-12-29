// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { agentDetailOptions } from "@multica/core/workspace/queries";
import { runtimeListOptions, runtimeModelsOptions } from "@multica/core/runtimes";
import type { IssueWorkflow } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import { WorkflowReuse } from "./workflow-reuse";

vi.mock("@multica/core/api", () => ({ api: { request: vi.fn() }, clientErrorMessage: () => undefined }));
vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws", repos: [{ url: "https://git.example/org/target.git" }] }),
}));
vi.mock("@multica/core/resources", () => ({ useServers: () => ({ data: [{ id: "server", name: "Stage" }] }) }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => "owner" }));
vi.mock("../issues/utils/status-label", () => ({ useStatusLabel: () => (key: string) => key }));
vi.mock("./step-handler", () => ({ useStepHandlerLabel: () => () => "Builder" }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function choose(field: RegExp, option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: field }));
  await user.click(await screen.findByRole("option", { name: option }));
}

it("requires fresh bindings, previews one copy per agent and retries with the same request", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(agentDetailOptions("ws", "agent").queryKey, { id: "agent", name: "Builder", instructions: "Build", custom_env: { token: "do-not-copy" } } as never);
  qc.setQueryData(runtimeListOptions("ws").queryKey, [
    { id: "rt", name: "Destination", provider: "codex", status: "online", owner_id: "owner" },
  ] as never);
  qc.setQueryData(runtimeModelsOptions("rt").queryKey, {
    models: [{ id: "model", label: "Target" }], supported: true,
  } as never);
  const send = vi.mocked(api.request).mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValue({ project_id: "new-project", workflow_id: "copy", agents: { agent: "new-agent" } });
  const workflow: IssueWorkflow = {
    id: "src", workspace_id: "ws", name: "Source", description: "", owner_id: "owner",
    project_ids: [], is_default: false, created_at: "", updated_at: "revision",
    steps: ["todo", "in_progress"].map((status_key) => ({
      status_key, handler: { type: "agent", id: "agent" }, instructions: "Review",
    })),
  };
  const created = vi.fn();
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <WorkflowReuse workflow={workflow} disabled={false} onCreated={created} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Reuse in new project" }));
  const submit = screen.getByRole("button", { name: "Reuse in new project" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  expect(screen.getAllByText(/Builder →/)).toHaveLength(1);
  const change = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  change(/Project and workflow name/, "Target");
  await choose(/Connected repository/, "https://git.example/org/target.git");
  change(/Branch or tag/, "main");
  await choose(/Runtime/, "Destination · codex");
  await choose(/^Model/, "Target");
  expect(screen.getByRole("combobox", { name: /^Model/ }).textContent).toContain("Target");
  await choose(/Deployment server/, "Stage");
  change(/Environment \/ service/, "stage/app");
  change(/^Builder$/, "Use target");
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(submit);
  await screen.findByRole("alert");
  fireEvent.click(submit);
  await waitFor(() => expect(created).toHaveBeenCalledWith("copy"));
  const bodies = send.mock.calls.filter(([url]) => url.endsWith("/src/reuse")).map(([, options]) => String(options?.body));
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(bodies[0]).not.toContain("do-not-copy");
  expect(JSON.parse(bodies[0]!)).toMatchObject({
    request_id: expect.any(String), runtime_id: "rt", model: "model", server_id: "server", service: "stage/app",
    agent_instructions: { agent: "Use target" }, ref: "main",
  });
});

it("sends masked instructions the user left unedited and flags a description with credentials", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(agentDetailOptions("ws", "agent").queryKey, { id: "agent", name: "Builder", instructions: "Clone ssh://git@example.org/app", description: "token: abcdef123" } as never);
  qc.setQueryData(runtimeListOptions("ws").queryKey, [
    { id: "rt", name: "Destination", provider: "codex", status: "online", owner_id: "owner" },
  ] as never);
  const send = vi.mocked(api.request).mockReset().mockResolvedValue({ project_id: "p", workflow_id: "copy", agents: { agent: "new" } });
  const workflow: IssueWorkflow = {
    id: "src", workspace_id: "ws", name: "Source", description: "", owner_id: "owner",
    project_ids: [], is_default: false, created_at: "", updated_at: "revision",
    steps: [
      { status_key: "todo", handler: { type: "agent", id: "agent" }, instructions: "Use token: abcdef123 here" },
      { status_key: "done", handler: { type: "agent", id: "agent" }, instructions: "Plain" },
    ],
  };
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <WorkflowReuse workflow={workflow} disabled={false} onCreated={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Reuse in new project" }));
  expect(screen.getByRole("alert").textContent).toMatch(/description contains credentials/);
  const change = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  change(/Project and workflow name/, "Target");
  await choose(/Connected repository/, "https://git.example/org/target.git");
  change(/Branch or tag/, "main");
  await choose(/Runtime/, "Destination · codex");
  await choose(/Deployment server/, "Disable deployment");
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Reuse in new project" }));
  await waitFor(() => expect(send.mock.calls.some(([url]) => url.endsWith("/src/reuse"))).toBe(true));
  const body = JSON.parse(String(send.mock.calls.find(([url]) => url.endsWith("/src/reuse"))![1]?.body));
  expect(body.step_instructions).toEqual({ todo: "Use **** here" });
  expect(body.agent_instructions).toEqual({ agent: "Clone ****example.org/app" });
});
