package handler

import (
	"context"
	"log/slog"
	"net/http"
	"sort"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// DashboardWorkloadCodeRow is one member's code volume, the same five figures
// the full response carries on the member's roster row.
type DashboardWorkloadCodeRow struct {
	UserID        string `json:"user_id"`
	Commits       int64  `json:"commits"`
	CodeMerges    int64  `json:"code_merges"`
	CodeAdditions int64  `json:"code_additions"`
	CodeDeletions int64  `json:"code_deletions"`
	CodeRepos     int64  `json:"code_repos"`
}

// DashboardWorkloadCodeResponse answers code=only. The rows are named `code`
// rather than `people` so a client can tell this answer from the full report
// an older server sends when it ignores the parameter. A member without
// attributed code has no row.
type DashboardWorkloadCodeResponse struct {
	From               string                     `json:"from"`
	To                 string                     `json:"to"`
	CodeStatus         string                     `json:"code_status"`
	CodeReposConnected int                        `json:"code_repos_connected"`
	CodeReposRead      int                        `json:"code_repos_read"`
	CodeRefreshedAt    string                     `json:"code_refreshed_at,omitempty"`
	Code               []DashboardWorkloadCodeRow `json:"code"`
}

// writeWorkloadCodeOnly serves code=only: the repository sweep of a window
// without the roster, usage, trend and score reads. The figures and the status
// are the ones the full report returns for the same window.
func (h *Handler) writeWorkloadCodeOnly(
	w http.ResponseWriter,
	r *http.Request,
	member db.Member,
	since, until time.Time,
	projectScoped bool,
) {
	resp := DashboardWorkloadCodeResponse{
		From:       since.UTC().Format(time.RFC3339Nano),
		To:         until.UTC().Format(time.RFC3339Nano),
		CodeStatus: WorkloadCodeNone,
		Code:       []DashboardWorkloadCodeRow{},
	}
	// Repositories belong to the workspace, not to a project.
	if projectScoped {
		writeJSON(w, http.StatusOK, resp)
		return
	}
	code := h.loadWorkloadCode(r, member, since, until)
	resp.CodeStatus = code.status
	resp.CodeReposConnected = code.connected
	resp.CodeReposRead = code.read
	if !code.refreshedAt.IsZero() {
		resp.CodeRefreshedAt = code.refreshedAt.UTC().Format(time.RFC3339)
	}
	if len(code.totals) > 0 {
		roster, err := h.workloadRosterUserIDs(r.Context(), member.WorkspaceID)
		if err != nil {
			slog.Warn("workload code roster unavailable", "workspace_id", uuidToString(member.WorkspaceID), "error", err)
			writeError(w, http.StatusInternalServerError, "failed to load workload")
			return
		}
		for _, userID := range roster {
			total := code.totals[userID]
			if total == nil {
				continue
			}
			resp.Code = append(resp.Code, DashboardWorkloadCodeRow{
				UserID: userID, Commits: total.commits, CodeMerges: total.merges,
				CodeAdditions: total.additions, CodeDeletions: total.deletions, CodeRepos: int64(len(total.repos)),
			})
		}
		sort.Slice(resp.Code, func(i, j int) bool { return resp.Code[i].UserID < resp.Code[j].UserID })
	}
	writeJSON(w, http.StatusOK, resp)
}

// workloadRosterUserIDs lists the people the workload roster shows. Service
// accounts can author commits too, but they have no row on the board.
func (h *Handler) workloadRosterUserIDs(ctx context.Context, wsID pgtype.UUID) ([]string, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT m.user_id::text
		FROM member m
		JOIN "user" u ON u.id = m.user_id
		WHERE m.workspace_id = $1::uuid AND u.kind = 'human'
	`, wsID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
