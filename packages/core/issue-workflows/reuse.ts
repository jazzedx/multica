import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";
import { projectKeys } from "../projects/queries";
import { workspaceKeys } from "../workspace/queries";
import { issueWorkflowKeys } from "./queries";

interface ReuseInput {
  request_id: string;
  updated_at: string;
  title: string;
  repository: string;
  ref: string;
  runtime_id: string;
  model: string;
  server_id: string;
  service: string;
  reviewed: boolean;
  step_instructions: Record<string, string>;
  agent_instructions: Record<string, string>;
}

const resultSchema = z.object({
  project_id: z.string().min(1),
  workflow_id: z.string().min(1),
  agents: z.record(z.string(), z.string()),
});

export function useReuseWorkflow(wsId: string, workflowId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: ReuseInput) => {
      const raw = await api.request(`/api/issue-workflows/${encodeURIComponent(workflowId)}/reuse`, {
        method: "POST",
        body: JSON.stringify(input),
        sensitiveBody: true,
      });
      const result = parseWithFallback<z.output<typeof resultSchema> | null>(raw, resultSchema, null, {
        endpoint: "POST /api/issue-workflows/{id}/reuse",
        sensitive: true,
      });
      if (!result) throw new Error("Invalid workflow reuse response");
      return result;
    },
    onSuccess: () => {
      for (const queryKey of [projectKeys.all(wsId), workspaceKeys.agents(wsId), issueWorkflowKeys.all(wsId)]) {
        void client.invalidateQueries({ queryKey });
      }
    },
  });
}
