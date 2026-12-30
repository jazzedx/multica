package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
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
// For a task-token request the reporter is the person who triggered the run
// (TaskRun.Trigger). The write routes record the run for that person
// (RequireTrigger), so X-User-ID, the membership and every permission check
// already speak for them. A run with no trigger, such as a run nobody started
// or a run of another person's agent, or a request that was not moved onto
// the trigger, is refused rather than filed for someone it does not act as.
func (h *Handler) resolveFeedbackActor(w http.ResponseWriter, r *http.Request, workspaceID string) (feedbackActor, bool) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return feedbackActor{}, false
	}
	if r.Header.Get("X-Actor-Source") == "task_token" {
		agentID := r.Header.Get("X-Agent-ID")
		run, hasRun := h.taskRun(r)
		if !hasRun || strings.TrimSpace(agentID) == "" {
			writeError(w, http.StatusForbidden, delegatedActorUnresolved)
			return feedbackActor{}, false
		}
		trigger, ok := run.Trigger()
		if !ok || uuidToString(trigger) != userID || !run.RecordsFor(trigger) {
			writeError(w, http.StatusForbidden, delegatedActorUnresolved)
			return feedbackActor{}, false
		}
		return feedbackActor{
			Type:       "agent",
			ID:         agentID,
			ReporterID: userID,
			Delegated:  true,
		}, true
	}
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return feedbackActor{}, false
	}
	return feedbackActor{Type: "member", ID: userID, ReporterID: userID}, true
}

// experienceFeedbackRequestHash fingerprints the create payload and who sends
// it, so one idempotency key can be replayed only with the same request by the
// same actor for the same reporter. Another person or agent run reusing a key
// gets a conflict instead of someone else's feedback.
func experienceFeedbackRequestHash(req CreateExperienceFeedbackRequest, actor feedbackActor) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		req.TypeKey, req.Title, req.Body, req.SceneKey,
		actor.Type, actor.ID, actor.ReporterID,
	}, "\x00")))
	return hex.EncodeToString(sum[:])
}

// Length limits of the experience_feedback CHECK constraints (migration 90878),
// counted in characters like char_length.
const (
	experienceFeedbackTitleMaxChars   = 500
	experienceFeedbackSceneMaxChars   = 128
	experienceFeedbackBodyMaxChars    = 50000
	experienceFeedbackCommentMaxChars = 20000
)

// Request body caps. They leave room for the character limits above even
// when every character arrives as a six-byte \uXXXX JSON escape, and stop a
// client from streaming an unbounded body into the decoder.
const (
	experienceFeedbackContentBodyLimit = 512 << 10
	experienceFeedbackSmallBodyLimit   = 160 << 10
	// experienceFeedbackMaxCreateAttachments caps attachment_ids on create:
	// each id is bound by its own UPDATE while the hub's per-type counter row
	// stays locked.
	experienceFeedbackMaxCreateAttachments = 50
	// Comment images (VTX-549): up to 9 common image attachments per comment,
	// 10 MiB each. The composer enforces the same limits so the browser refuses
	// before uploading; the server re-checks the bound rows.
	experienceFeedbackCommentMaxAttachments     = 9
	experienceFeedbackCommentAttachmentMaxBytes = 10 << 20
)

// experienceFeedbackCommentImageContentType reports whether a sniffed content
// type is one of the image formats a feedback comment accepts.
func experienceFeedbackCommentImageContentType(contentType string) bool {
	switch contentType {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif":
		return true
	}
	return false
}

// decodeExperienceFeedbackBody decodes a JSON request body of at most limit
// bytes. It writes 413 for an oversized body and 400 for invalid JSON.
func decodeExperienceFeedbackBody(w http.ResponseWriter, r *http.Request, limit int64, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	if err := json.NewDecoder(r.Body).Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid request body")
		return false
	}
	return true
}

// validExperienceFeedbackFields checks trimmed create/update input against
// the table's CHECK constraints, so an over-long field is a 400 instead of a
// failed insert that a retrying client would repeat forever.
func validExperienceFeedbackFields(title, body, scene string) bool {
	titleLen := utf8.RuneCountInString(title)
	sceneLen := utf8.RuneCountInString(scene)
	return titleLen >= 1 && titleLen <= experienceFeedbackTitleMaxChars &&
		sceneLen >= 1 && sceneLen <= experienceFeedbackSceneMaxChars &&
		utf8.RuneCountInString(body) <= experienceFeedbackBodyMaxChars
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
