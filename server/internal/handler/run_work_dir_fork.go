package handler

import (
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// hideForeignWorkDirs blanks the absolute directories of runs that happened on
// somebody else's computer. They stay for the person the run was for and for
// the owner of the computer. Nobody else can use the path, workspace admins
// included; the relative display form stays for everyone. tasks and resp are
// the same runs in the same order.
func (h *Handler) hideForeignWorkDirs(r *http.Request, tasks []db.AgentTaskQueue, resp []AgentTaskResponse) {
	viewer := requestUserID(r)
	var foreign []int
	var runtimes []pgtype.UUID
	for i, t := range tasks {
		if t.OriginatorUserID.Valid && uuidToString(t.OriginatorUserID) == viewer {
			continue
		}
		foreign = append(foreign, i)
		if t.RuntimeID.Valid {
			runtimes = append(runtimes, t.RuntimeID)
		}
	}
	if len(foreign) == 0 {
		return
	}
	mine := map[pgtype.UUID]bool{}
	owners, err := h.Queries.ListRunRuntimeOwners(r.Context(), runtimes)
	if err != nil {
		// Without the owners every foreign path is withheld.
		slog.Warn("resolve run computer owners failed", append(logger.RequestAttrs(r), "error", err)...)
	}
	for _, row := range owners {
		mine[row.ID] = uuidToString(row.OwnerID) == viewer
	}
	for _, i := range foreign {
		if mine[tasks[i].RuntimeID] {
			continue
		}
		resp[i].WorkDir, resp[i].DurableWorkDir = "", ""
		// The stored result is the daemon's completion report, which repeats
		// both directories.
		if result, ok := resp[i].Result.(map[string]any); ok {
			delete(result, "work_dir")
			delete(result, "durable_work_dir")
		}
	}
}

// hideForeignWorkDir is hideForeignWorkDirs for one run.
func (h *Handler) hideForeignWorkDir(r *http.Request, task db.AgentTaskQueue, resp *AgentTaskResponse) {
	one := []AgentTaskResponse{*resp}
	h.hideForeignWorkDirs(r, []db.AgentTaskQueue{task}, one)
	*resp = one[0]
}
