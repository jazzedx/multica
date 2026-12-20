package flowpilot

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
)

// Actor is the verified caller of a flowpilot endpoint: a human member of the
// workspace and the issue the request targets.
type Actor struct {
	UserID      pgtype.UUID
	WorkspaceID pgtype.UUID
	IssueID     pgtype.UUID
}

// Endpoint serves the flowpilot issue guardrail routes. Store reads and writes
// the issue data; CreateWakeup is the transport's bridge to the platform wakeup
// service (nil leaves wakeup rules alone); LabelsChanged notifies subscribers
// after the breaker attaches a label.
type Endpoint struct {
	Store         Store
	CreateWakeup  func(ctx context.Context, actor Actor, req WakeupRequest) error
	LabelsChanged func(ctx context.Context, actor Actor, revision int64)
}

// SyncResponse is the POST sync reply.
type SyncResponse struct {
	Snapshot      Snapshot `json:"snapshot"`
	Created       []string `json:"created"`
	AttachedLabel bool     `json:"attached_label"`
	Errors        []string `json:"errors"`
}

// Snapshot returns the issue's guardrail state without writing.
func (e Endpoint) Snapshot(w http.ResponseWriter, r *http.Request, actor Actor) {
	snapshot, _, err := BuildIssueSnapshot(r.Context(), e.Store, actor.WorkspaceID, actor.IssueID)
	if err != nil {
		writeEndpointError(w, r, err)
		return
	}
	writeEndpointJSON(w, http.StatusOK, snapshot)
}

// Sync reconciles the issue's guardrail side effects and returns the refreshed
// snapshot.
func (e Endpoint) Sync(w http.ResponseWriter, r *http.Request, actor Actor) {
	create := e.CreateWakeup
	outcome, err := SyncIssue(r.Context(), e.Store, actor.WorkspaceID, actor.IssueID, func(req WakeupRequest) error {
		if create == nil {
			return nil
		}
		return create(r.Context(), actor, req)
	})
	if err != nil {
		writeEndpointError(w, r, err)
		return
	}
	if outcome.AttachedLabel && e.LabelsChanged != nil {
		e.LabelsChanged(r.Context(), actor, outcome.Revision)
	}
	writeEndpointJSON(w, http.StatusOK, SyncResponse{
		Snapshot:      outcome.Snapshot,
		Created:       outcome.Created,
		AttachedLabel: outcome.AttachedLabel,
		Errors:        outcome.Errors,
	})
}

// ActorFromStrings parses the ids the HTTP adapter resolved into an Actor.
func ActorFromStrings(userID, workspaceID, issueID string) (Actor, error) {
	user, err := util.ParseUUID(userID)
	if err != nil {
		return Actor{}, errors.New("invalid user id")
	}
	workspace, err := util.ParseUUID(workspaceID)
	if err != nil {
		return Actor{}, errors.New("invalid workspace id")
	}
	issue, err := util.ParseUUID(issueID)
	if err != nil {
		return Actor{}, errors.New("invalid issue id")
	}
	return Actor{UserID: user, WorkspaceID: workspace, IssueID: issue}, nil
}

func writeEndpointError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, ErrIssueNotFound) {
		writeEndpointJSON(w, http.StatusNotFound, map[string]string{"error": "issue not found"})
		return
	}
	slog.Warn("flowpilot request failed", "path", r.URL.Path, "error", err)
	writeEndpointJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load flow guardrails"})
}

func writeEndpointJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
