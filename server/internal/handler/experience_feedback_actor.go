package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// RequireFeedbackWriter guards the experience-feedback write routes. People
// and agent runs (a task token) may write; the server resolves the agent's
// initiator from the token, never from a client-supplied reporter. External
// MCP traffic stays rejected like every other human-only write.
func RequireFeedbackWriter(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isMachineCredentialActor(r) && r.Header.Get("X-Actor-Source") != "task_token" {
			writeError(w, http.StatusForbidden, humanActorOnlyMessage)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// feedbackActor is who the request acts as for record keeping. Type/ID go on
// events, comments and attachment uploaders; ReporterID is the person the
// feedback belongs to. An agent run writes on behalf of the run's human
// initiator (ADR: the initiator comes from the task token, not the CLI).
type feedbackActor struct {
	Type       string
	ID         string
	ReporterID string
	Delegated  bool
}

const delegatedActorUnresolved = "delegated_actor_unresolved"

// resolveFeedbackActor resolves the actor for an experience-feedback write.
// For a task-token request the initiator is the human who triggered the run;
// when the token carries no initiator, or that person is not a member of the
// workspace, the write is refused rather than falling back to the runtime
// owner.
func (h *Handler) resolveFeedbackActor(w http.ResponseWriter, r *http.Request, workspaceID string) (feedbackActor, bool) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return feedbackActor{}, false
	}
	if r.Header.Get("X-Actor-Source") == "task_token" {
		agentID := r.Header.Get("X-Agent-ID")
		run, hasRun := middleware.TaskRunFromContext(r.Context())
		if !hasRun || !run.OriginatorID.Valid || strings.TrimSpace(agentID) == "" {
			writeError(w, http.StatusForbidden, delegatedActorUnresolved)
			return feedbackActor{}, false
		}
		originator := uuidToString(run.OriginatorID)
		wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
		if !ok {
			return feedbackActor{}, false
		}
		member, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
			UserID:      run.OriginatorID,
			WorkspaceID: wsUUID,
		})
		if err != nil || !member.UserID.Valid {
			writeError(w, http.StatusForbidden, delegatedActorUnresolved)
			return feedbackActor{}, false
		}
		return feedbackActor{
			Type:       "agent",
			ID:         agentID,
			ReporterID: originator,
			Delegated:  true,
		}, true
	}
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return feedbackActor{}, false
	}
	return feedbackActor{Type: "member", ID: userID, ReporterID: userID}, true
}

// experienceFeedbackRequestHash fingerprints the create payload so one
// idempotency key can be replayed only with the same request.
func experienceFeedbackRequestHash(req CreateExperienceFeedbackRequest) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		req.TypeKey, req.Title, req.Body, req.SceneKey,
	}, "\x00")))
	return hex.EncodeToString(sum[:])
}

func validExperienceFeedbackStatus(status string) bool {
	switch status {
	case "pending", "accepted", "declined", "in_progress", "awaiting_verification", "closed":
		return true
	default:
		return false
	}
}

// parseAttachmentID validates one attachment id from a request body.
func parseAttachmentID(raw string) (pgtype.UUID, bool) {
	id, err := util.ParseUUID(strings.TrimSpace(raw))
	if err != nil {
		return pgtype.UUID{}, false
	}
	return id, true
}
