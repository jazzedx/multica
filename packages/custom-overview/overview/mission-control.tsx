"use client";

import type { Agent, Issue } from "@multica/core/types";
import { MissionForest } from "./mission-forest";
import { MISSION_SEARCH, useSearchState } from "./search-state";

interface MissionControlProps {
  issues: Issue[];
  agents: Agent[];
}

export function MissionControl({ issues, agents }: MissionControlProps) {
  // The selected task is in the URL so reload and links keep it.
  const search = useSearchState();
  const selectedId = search.params.get(MISSION_SEARCH);
  const setSelectedId = (id: string | null) => search.update({ [MISSION_SEARCH]: id }, "replace");
  return (
    <div className="viz-fill-host flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="viz-fill-slot">
        <MissionForest
          issues={issues}
          agents={agents}
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
      </div>
    </div>
  );
}
