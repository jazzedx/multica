package handler

import (
	"net/http"
	"sort"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// DashboardUsageByPersonResponse is one accountable member's usage and run
// time inside the workspace window. UserID is "" for the bucket of runs with
// no accountable human (the client shows it as unattributed). Models keeps
// the provider + model split so the client prices every token with the same
// rate table the other usage breakdowns use.
type DashboardUsageByPersonResponse struct {
	UserID           string                       `json:"user_id"`
	UserName         string                       `json:"user_name"`
	Models           []DashboardProjectModelUsage `json:"models"`
	TotalSeconds     int64                        `json:"total_seconds"`
	TaskCount        int32                        `json:"task_count"`
	MeteredTaskCount int32                        `json:"metered_task_count"`
	FailedCount      int32                        `json:"failed_count"`
	CancelledCount   int32                        `json:"cancelled_count"`
}

// GetDashboardUsageByPerson — GET /api/dashboard/usage/by-person
//
// The per-person breakdown of the workspace usage board, the same attribution
// the platform board's by-person view uses: the run's accountable human,
// falling back to its originator. It takes ?days, ?tz and the optional
// ?project_id every dashboard rollup takes, and the exact-N-day cutoff of the
// per-agent rollups since it has no date dimension.
//
// It carries no agent dimension, so the restricted-agent fold does not apply;
// a private project the viewer may not see is answered like a missing one.
func (h *Handler) GetDashboardUsageByPerson(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	if _, ok := h.workspaceMember(w, r, workspaceID); !ok {
		return
	}
	projectID, ok := parseProjectIDParam(w, r)
	if !ok {
		return
	}
	if !h.dashboardProjectVisible(w, r, workspaceID, projectID) {
		return
	}
	tz := h.resolveViewingTZ(r)
	since := h.dashboardCutoff(w, r, workspaceID, tz, 1).since

	usage, err := h.Queries.ListDashboardUsageByPerson(r.Context(), db.ListDashboardUsageByPersonParams{
		WorkspaceID: parseUUID(workspaceID),
		Since:       since,
		ProjectID:   projectID,
	})
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to list usage by person")
		return
	}
	runtime, err := h.Queries.ListDashboardRunTimeByPerson(r.Context(), db.ListDashboardRunTimeByPersonParams{
		WorkspaceID: parseUUID(workspaceID),
		Since:       since,
		ProjectID:   projectID,
	})
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to list run time by person")
		return
	}
	writeJSON(w, http.StatusOK, buildUsageByPerson(usage, runtime))
}

// buildUsageByPerson merges the usage and run-time rows per accountable
// member. A member with only one half still gets a row so their runs or
// tokens stay visible.
func buildUsageByPerson(
	usage []db.ListDashboardUsageByPersonRow,
	runtime []db.ListDashboardRunTimeByPersonRow,
) []DashboardUsageByPersonResponse {
	byUser := map[string]*DashboardUsageByPersonResponse{}
	modelAt := map[string]map[providerModelKey]int{}
	entry := func(userID, userName string) *DashboardUsageByPersonResponse {
		row, ok := byUser[userID]
		if !ok {
			row = &DashboardUsageByPersonResponse{UserID: userID, UserName: userName, Models: []DashboardProjectModelUsage{}}
			byUser[userID] = row
			modelAt[userID] = map[providerModelKey]int{}
		} else if row.UserName == "" && userName != "" {
			row.UserName = userName
		}
		return row
	}
	for _, u := range usage {
		row := entry(u.UserID, u.UserName)
		k := providerModelKey{provider: u.Provider, model: u.Model}
		i, ok := modelAt[u.UserID][k]
		if !ok {
			i = len(row.Models)
			modelAt[u.UserID][k] = i
			row.Models = append(row.Models, DashboardProjectModelUsage{Provider: u.Provider, Model: u.Model})
		}
		m := &row.Models[i]
		m.InputTokens += u.InputTokens
		m.OutputTokens += u.OutputTokens
		m.CacheReadTokens += u.CacheReadTokens
		m.CacheWriteTokens += u.CacheWriteTokens
		m.CostUSDTicks += u.CostUsdTicks
		m.UncostedInputTokens += u.UncostedInputTokens
		m.UncostedOutputTokens += u.UncostedOutputTokens
		m.UncostedCacheReadTokens += u.UncostedCacheReadTokens
		m.UncostedCacheWriteTokens += u.UncostedCacheWriteTokens
	}
	for _, t := range runtime {
		row := entry(t.UserID, t.UserName)
		row.TotalSeconds += t.TotalSeconds
		row.TaskCount += t.TaskCount
		row.MeteredTaskCount += t.MeteredTaskCount
		row.FailedCount += t.FailedCount
		row.CancelledCount += t.CancelledCount
	}
	out := make([]DashboardUsageByPersonResponse, 0, len(byUser))
	for _, row := range byUser {
		out = append(out, *row)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UserID < out[j].UserID })
	return out
}
