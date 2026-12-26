package handler

import (
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/featureflags"
)

// resolveQuickCreateFeedbackRef validates the optional feedback_ref on
// POST /api/issues/quick-create. The viewer must manage the feedback hub, the
// feedback must live in the request workspace and still be eligible for
// handover. It returns the feedback UUID the quick-create task links once the
// agent creates the issue.
func (h *Handler) resolveQuickCreateFeedbackRef(w http.ResponseWriter, r *http.Request, requestWS pgtype.UUID, viewerID, ref string) (pgtype.UUID, bool) {
	if !featureflags.ExperienceFeedbackV1Enabled(r.Context(), h.FeatureFlags) {
		writeError(w, http.StatusNotFound, "not found")
		return pgtype.UUID{}, false
	}
	acc, ok := h.requireExperienceFeedbackAccess(w, r, requestWS, viewerID)
	if !ok {
		return pgtype.UUID{}, false
	}
	if !acc.canManage() {
		writeError(w, http.StatusForbidden, "forbidden")
		return pgtype.UUID{}, false
	}
	row, ok := h.loadExperienceFeedbackForMember(w, r, acc.storageWS, strings.TrimSpace(ref))
	if !ok {
		return pgtype.UUID{}, false
	}
	if !acc.canSee(row) || row.WorkspaceID != requestWS {
		writeError(w, http.StatusBadRequest, "feedback not found in this workspace")
		return pgtype.UUID{}, false
	}
	if row.LinkedIssueID.Valid {
		writeError(w, http.StatusConflict, "feedback is already linked")
		return pgtype.UUID{}, false
	}
	if row.Status != "accepted" && row.Status != "in_progress" {
		writeError(w, http.StatusConflict, "feedback cannot be handed over in its current status")
		return pgtype.UUID{}, false
	}
	return row.ID, true
}
