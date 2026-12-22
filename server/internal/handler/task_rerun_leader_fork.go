package handler

import (
	"errors"
	"net/http"

	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// rerunLeaderResolver answers whose copy runs a shared squad leader for the
// caller of a rerun.
func (h *Handler) rerunLeaderResolver(r *http.Request) service.RerunLeaderResolver {
	return func(source db.Agent) (db.Agent, error) {
		leader, err := h.directSquadLeader(r, source)
		if errors.Is(err, errWorkflowSquadAccess) {
			return db.Agent{}, service.ErrRerunInvokeNotAllowed
		}
		return leader, err
	}
}
