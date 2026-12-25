import { projectKeys } from "../projects/queries";

// Project access changes clear every personal projection in this workspace.
export const workbenchKeys = {
  all: (wsId: string) => [...projectKeys.all(wsId), "workbench"] as const,
  viewer: (wsId: string, userId: string) => [...workbenchKeys.all(wsId), userId] as const,
};
