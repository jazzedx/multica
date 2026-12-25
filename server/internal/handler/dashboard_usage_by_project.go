package handler

import (
	"net/http"
	"sort"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// DashboardProjectModelUsage is one (provider, model) slice of a project's
// usage, with the same cost split as DashboardUsageDailyResponse so the
// client prices it from its per-model table.
type DashboardProjectModelUsage struct {
	Provider                 string `json:"provider"`
	Model                    string `json:"model"`
	InputTokens              int64  `json:"input_tokens"`
	OutputTokens             int64  `json:"output_tokens"`
	CacheReadTokens          int64  `json:"cache_read_tokens"`
	CacheWriteTokens         int64  `json:"cache_write_tokens"`
	CostUSDTicks             int64  `json:"cost_usd_ticks"`
	UncostedInputTokens      int64  `json:"uncosted_input_tokens"`
	UncostedOutputTokens     int64  `json:"uncosted_output_tokens"`
	UncostedCacheReadTokens  int64  `json:"uncosted_cache_read_tokens"`
	UncostedCacheWriteTokens int64  `json:"uncosted_cache_write_tokens"`
	TaskCount                int32  `json:"task_count"`
}

// DashboardUsageByProjectResponse is one project's usage and run time.
// ProjectID is "" for the bucket holding usage outside any project together
// with usage in projects the viewer may not see, so the rows always add up
// to the workspace totals of usage/daily and agent-runtime.
type DashboardUsageByProjectResponse struct {
	ProjectID        string                       `json:"project_id"`
	Models           []DashboardProjectModelUsage `json:"models"`
	TotalSeconds     int64                        `json:"total_seconds"`
	TaskCount        int32                        `json:"task_count"`
	MeteredTaskCount int32                        `json:"metered_task_count"`
	FailedCount      int32                        `json:"failed_count"`
	CancelledCount   int32                        `json:"cancelled_count"`
}

// GetDashboardUsageByProject — GET /api/dashboard/usage/by-project
//
// The per-project breakdown of the workspace usage board in one request,
// replacing one usage-daily and one agent-runtime request per project. It
// takes ?days and ?tz like the other dashboard endpoints and, having no date
// dimension, uses the exact N-day cutoff of the per-agent rollups.
//
// It carries no agent dimension, so the restricted-agent fold does not apply.
// A private project the viewer may not see is never named: its numbers move
// into the "" bucket, which workspace totals already include.
func (h *Handler) GetDashboardUsageByProject(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	if _, ok := h.workspaceMember(w, r, workspaceID); !ok {
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}
	tz := h.resolveViewingTZ(r)
	since := h.dashboardCutoff(w, r, workspaceID, tz, 1).since
	wsUUID := parseUUID(workspaceID)

	usage, err := h.Queries.ListDashboardUsageByProject(r.Context(), db.ListDashboardUsageByProjectParams{
		WorkspaceID: wsUUID,
		Since:       since,
	})
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to list usage by project")
		return
	}
	runtime, err := h.Queries.ListDashboardRunTimeByProject(r.Context(), db.ListDashboardRunTimeByProjectParams{
		WorkspaceID: wsUUID,
		Since:       since,
	})
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to list run time by project")
		return
	}
	writeJSON(w, http.StatusOK, buildUsageByProject(usage, runtime, hidden))
}

// buildUsageByProject merges the usage and run-time rows per project and
// folds projects the viewer may not see into the "" bucket.
func buildUsageByProject(
	usage []db.ListDashboardUsageByProjectRow,
	runtime []db.ListDashboardRunTimeByProjectRow,
	hidden projectaccess.Hidden,
) []DashboardUsageByProjectResponse {
	byProject := map[string]*DashboardUsageByProjectResponse{}
	modelAt := map[string]map[providerModelKey]int{}
	entry := func(projectID pgtype.UUID) *DashboardUsageByProjectResponse {
		key := ""
		if projectID.Valid && hidden.CanSeeProject(projectID) {
			key = uuidToString(projectID)
		}
		row, ok := byProject[key]
		if !ok {
			row = &DashboardUsageByProjectResponse{ProjectID: key, Models: []DashboardProjectModelUsage{}}
			byProject[key] = row
			modelAt[key] = map[providerModelKey]int{}
		}
		return row
	}
	for _, u := range usage {
		row := entry(u.ProjectID)
		k := providerModelKey{provider: u.Provider, model: u.Model}
		i, ok := modelAt[row.ProjectID][k]
		if !ok {
			i = len(row.Models)
			modelAt[row.ProjectID][k] = i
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
		m.TaskCount += u.TaskCount
	}
	for _, t := range runtime {
		row := entry(t.ProjectID)
		row.TotalSeconds += t.TotalSeconds
		row.TaskCount += t.TaskCount
		row.MeteredTaskCount += t.MeteredTaskCount
		row.FailedCount += t.FailedCount
		row.CancelledCount += t.CancelledCount
	}
	out := make([]DashboardUsageByProjectResponse, 0, len(byProject))
	for _, row := range byProject {
		out = append(out, *row)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ProjectID < out[j].ProjectID })
	return out
}
