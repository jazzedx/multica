package handler

// Work of a colleague's personal copy on issues. The rule is in
// personal_copy_visibility_fork.go.

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// issueWorkHiddenAgents is dashboardRestrictedAgents minus the personal copies.
// Use it only for work bound to an issue the caller is already authorised to
// read. Chats, runs without an issue and agent configuration keep the full set.
func (h *Handler) issueWorkHiddenAgents(w http.ResponseWriter, r *http.Request, workspaceID, role string) (map[string]struct{}, bool) {
	restricted, ok := h.dashboardRestrictedAgents(w, r, workspaceID, role)
	if !ok {
		return nil, false
	}
	return h.withoutPersonalCopies(w, r, workspaceID, role, restricted)
}

// withoutPersonalCopies is issueWorkHiddenAgents for a caller that also needs
// the full set. The given set is left as it is.
func (h *Handler) withoutPersonalCopies(w http.ResponseWriter, r *http.Request, workspaceID, role string, restricted map[string]struct{}) (map[string]struct{}, bool) {
	copies, err := h.personalCopyIDs(r.Context(), workspaceID, role)
	if err != nil {
		slog.Warn("list personal copies failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to resolve agent access")
		return nil, false
	}
	hidden := make(map[string]struct{}, len(restricted))
	for id := range restricted {
		if _, personal := copies[id]; !personal {
			hidden[id] = struct{}{}
		}
	}
	return hidden, true
}

// issueOnlyAgents lists the personal copies in the full restricted set: agents
// whose work the caller may see only on issues they can read.
func issueOnlyAgents(restricted, issueHidden map[string]struct{}) []pgtype.UUID {
	ids := make([]pgtype.UUID, 0, len(restricted)-len(issueHidden))
	for id := range restricted {
		if _, hidden := issueHidden[id]; !hidden {
			ids = append(ids, parseUUID(id))
		}
	}
	return ids
}

// personalCopyIDs lists the copies whose issue work a member of this role may
// see: all of them, or none for a guest.
func (h *Handler) personalCopyIDs(ctx context.Context, workspaceID, role string) (map[string]struct{}, error) {
	if projectaccess.IsGuestRole(role) {
		return nil, nil
	}
	rows, err := h.Queries.ListPersonalCopyIdentities(ctx, parseUUID(workspaceID))
	if err != nil {
		return nil, err
	}
	ids := make(map[string]struct{}, len(rows))
	for _, row := range rows {
		ids[uuidToString(row.ID)] = struct{}{}
	}
	return ids, nil
}

// colleagueCopySnapshot returns the snapshot rows that the agent filter leaves
// out although the caller can read the issue: work in progress of a colleague's
// personal copy. A row says which copy is busy on which issue and since when.
// The result, the error, the working directory and the hand-off are not in it,
// and neither is the copy's last finished run.
func (h *Handler) colleagueCopySnapshot(r *http.Request, workspaceID, role string, allowed map[string]struct{}, tasks []db.AgentTaskQueue) ([]AgentTaskResponse, error) {
	copies, err := h.personalCopyIDs(r.Context(), workspaceID, role)
	if err != nil || len(copies) == 0 {
		return nil, err
	}
	var candidates []db.AgentTaskQueue
	for _, t := range tasks {
		agentID := uuidToString(t.AgentID)
		_, visible := allowed[agentID]
		_, personal := copies[agentID]
		if !visible && personal && t.IssueID.Valid && !isTerminalTaskStatus(t.Status) {
			candidates = append(candidates, t)
		}
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	hidden, err := h.hiddenProjects(r, workspaceID)
	if err != nil {
		return nil, err
	}
	projects, err := projectaccess.TasksProjects(r.Context(), h.Queries, candidates)
	if err != nil {
		return nil, err
	}
	out := make([]AgentTaskResponse, 0, len(candidates))
	for i, t := range candidates {
		if !hidden.CanSeeProjects(projects[i]) {
			continue
		}
		full := taskToResponse(t, workspaceID)
		// Built on the allowlist, so a field added to the response later is
		// withheld until it is put here.
		row := restrictedTaskResponse(full)
		row.Restricted = false
		row.IssueID = full.IssueID
		row.SquadID = full.SquadID
		row.WakeupID = full.WakeupID
		row.WakeupSystemRule = full.WakeupSystemRule
		out = append(out, row)
	}
	return out, nil
}

// colleagueCopyRuns counts, for the working agents the agent filter leaves out,
// the running issue work of colleagues' personal copies on issues the caller can
// see. It admits the copies the working_agents facet admits, so the list behind
// the header chip names the same work as the chip. rows cover issue work only
// when workType is "issue"; every other type admits nothing.
func (h *Handler) colleagueCopyRuns(r *http.Request, workspaceID, role, workType string, allowed map[string]struct{}, rows []db.ListWorkspaceWorkingAgentsRow, hiddenIssues map[pgtype.UUID]struct{}) (map[pgtype.UUID]int32, error) {
	if workType != "issue" {
		return nil, nil
	}
	copies, err := h.personalCopyIDs(r.Context(), workspaceID, role)
	if err != nil || len(copies) == 0 {
		return nil, err
	}
	runs := map[pgtype.UUID]int32{}
	var recount db.CountRunningIssueRunsParams
	for _, row := range rows {
		agentID := uuidToString(row.ID)
		_, visible := allowed[agentID]
		if _, personal := copies[agentID]; visible || !personal {
			continue
		}
		var readable []pgtype.UUID
		for _, id := range row.IssueIds {
			if _, hidden := hiddenIssues[id]; !hidden {
				readable = append(readable, id)
			}
		}
		switch len(readable) {
		case 0:
		case len(row.IssueIds):
			runs[row.ID] = row.RunningTaskCount
		default:
			// The row's count includes work the caller must not learn about.
			recount.AgentIds = append(recount.AgentIds, row.ID)
			recount.IssueIds = append(recount.IssueIds, readable...)
		}
	}
	if len(recount.AgentIds) == 0 {
		return runs, nil
	}
	counts, err := h.Queries.CountRunningIssueRuns(r.Context(), recount)
	if err != nil {
		return nil, err
	}
	for _, count := range counts {
		runs[count.AgentID] = count.Running
	}
	return runs, nil
}
