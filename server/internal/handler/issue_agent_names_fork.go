package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A shared definition's owner cannot open another member's private copy.
// Name it only on authorized issue rows, without adding it to the directory.
// Resolve all occurrences in one read, after project redaction.
func (h *Handler) hydrateIssueAgentNames(r *http.Request, workspaceID pgtype.UUID, entries []TimelineEntry, runs []AgentTaskResponse) {
	if isMachineCredentialActor(r) {
		return
	}
	viewer, err := util.ParseUUID(requestUserID(r))
	if err != nil {
		return
	}
	fields := make(map[string][]*string)
	for i := range entries {
		e := &entries[i]
		if e.ActorType == "agent" && e.ActorID != "" {
			fields[e.ActorID] = append(fields[e.ActorID], &e.ActorName)
		}
	}
	for i := range runs {
		run := &runs[i]
		if !run.Restricted && run.AgentID != "" {
			fields[run.AgentID] = append(fields[run.AgentID], &run.AgentName)
		}
	}
	ids := make([]pgtype.UUID, 0, len(fields))
	for id := range fields {
		if parsed, err := util.ParseUUID(id); err == nil {
			ids = append(ids, parsed)
		}
	}
	if len(ids) == 0 {
		return
	}
	names, err := h.Queries.ListIssueSharedCopyNames(r.Context(), db.ListIssueSharedCopyNamesParams{
		WorkspaceID: workspaceID, ViewerID: viewer, AgentIds: ids,
	})
	if err != nil {
		return // Display metadata must not block issue history.
	}
	for _, row := range names {
		for _, name := range fields[uuidToString(row.ID)] {
			*name = row.Name
		}
	}
}
