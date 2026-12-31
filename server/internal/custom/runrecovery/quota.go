package runrecovery

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

// Each group is an administrator's positive assertion that the selected
// runtime/provider/model instances spend the same grant. Neither the owner
// nor the machine nor a daemon-reported account label proves that.
type QuotaScope struct {
	Workspace    string        `json:"workspace_id"`
	ScopeID      string        `json:"scope_id"`
	Replacements []Replacement `json:"approved_replacements,omitempty"`
	Provider     string        `json:"provider"`
	Model        string        `json:"model"`
	Runtimes     []string      `json:"runtime_ids"`
	VerifiedAt   time.Time     `json:"verified_at"`
}

func quotaConfigured() bool { return os.Getenv("MULTICA_DISPATCH_QUOTA_SCOPES") != "" }

func QuotaBlocked(ctx context.Context, q *db.Queries, a db.Agent) (bool, error) {
	raw := os.Getenv("MULTICA_DISPATCH_QUOTA_SCOPES")
	if raw == "" || !a.Model.Valid || a.Model.String == "" {
		return false, nil
	}
	var scopes []QuotaScope
	if err := json.Unmarshal([]byte(raw), &scopes); err != nil {
		return false, errors.New("invalid dispatch quota scopes")
	}
	for _, scope := range scopes {
		if scope.Workspace != id(a.WorkspaceID) || scope.Model != a.Model.String || scope.ScopeID == "" || scope.Provider == "" || scope.VerifiedAt.IsZero() || scope.VerifiedAt.After(time.Now()) {
			continue
		}
		var ids []pgtype.UUID
		matched := false
		for _, rawID := range scope.Runtimes {
			rid, err := util.ParseUUID(rawID)
			if err != nil {
				return false, errors.New("invalid quota scope runtime")
			}
			ids = append(ids, rid)
			matched = matched || rid == a.RuntimeID
		}
		if !matched {
			continue
		}
		rt, err := q.GetAgentRuntime(ctx, a.RuntimeID)
		if err != nil {
			return false, err
		}
		if rt.Provider != scope.Provider || rt.WorkspaceID != a.WorkspaceID {
			continue
		}
		blocked, err := q.DispatchQuotaBlocked(ctx, db.DispatchQuotaBlockedParams{Provider: rt.Provider, Model: scope.Model, WorkspaceID: a.WorkspaceID,
			VerifiedAt: pgtype.Timestamptz{Time: scope.VerifiedAt, Valid: true}, Runtimes: ids, Reason: taskfailure.ReasonAgentProviderQuotaLimit.String()})
		if err != nil || blocked {
			return blocked, err
		}
	}
	return false, nil
}

var ErrConfirmation = errors.New("changing the model after a quota refusal requires a reviewed independent grant and confirmation by the original requester")

// Replacement is an operator's approval for a particular source grant and
// target scope. It never changes the configured agent, selects a different
// account or overrides a budget, approval or provider-access decision.
type Replacement struct {
	ID                     string    `json:"id"`
	FromScope              string    `json:"from_scope"`
	ValidUntil             time.Time `json:"valid_until"`
	Reachable              bool      `json:"reachable"`
	CapabilitiesEquivalent bool      `json:"capabilities_equivalent"`
	CostCeilingChecked     bool      `json:"cost_ceiling_checked"`
	DataScopeChecked       bool      `json:"data_scope_checked"`
	SecurityEquivalent     bool      `json:"security_equivalent"`
}

func modelRef(runtime pgtype.UUID, model string) string { return digest(runtime, model) }
func (s QuotaScope) includes(runtime pgtype.UUID) bool {
	for _, r := range s.Runtimes {
		if r == id(runtime) {
			return true
		}
	}
	return false
}
func permit(ctx context.Context, q *db.Queries, a db.Agent, src db.AgentTaskQueue, actor pgtype.UUID, requested, stored string) (string, error) {
	if src.FailureReason.String != taskfailure.ReasonAgentProviderQuotaLimit.String() {
		return "", nil
	}
	old := previous(src.IssueSnapshot)
	if old.ModelRef == "" || old.ModelRef == modelRef(a.RuntimeID, a.Model.String) {
		return "", nil
	}
	if !actor.Valid || actor != src.OriginatorUserID || (requested == "" && stored == "") {
		return "", ErrConfirmation
	}
	var scopes []QuotaScope
	if json.Unmarshal([]byte(os.Getenv("MULTICA_DISPATCH_QUOTA_SCOPES")), &scopes) != nil {
		return "", ErrConfirmation
	}
	rt, err := q.GetAgentRuntime(ctx, a.RuntimeID)
	if err != nil || rt.WorkspaceID != a.WorkspaceID || rt.Status != "online" {
		return "", ErrConfirmation
	}
	source, err := q.GetAgentRuntime(ctx, src.RuntimeID)
	if err != nil || source.WorkspaceID != a.WorkspaceID {
		return "", ErrConfirmation
	}
	now := time.Now()
	for _, from := range scopes {
		if from.ScopeID == "" || from.Workspace != id(a.WorkspaceID) || from.Provider != source.Provider || from.VerifiedAt.IsZero() || from.VerifiedAt.After(now) || !from.includes(src.RuntimeID) || modelRef(src.RuntimeID, from.Model) != old.ModelRef {
			continue
		}
		for _, to := range scopes {
			if to.ScopeID == "" || to.ScopeID == from.ScopeID || to.Workspace != from.Workspace || to.Model != a.Model.String || to.Provider != rt.Provider || !to.includes(a.RuntimeID) || to.VerifiedAt.IsZero() || to.VerifiedAt.After(now) {
				continue
			}
			for _, approval := range to.Replacements {
				if approval.ID == "" || approval.FromScope != from.ScopeID || !approval.ValidUntil.After(now) || !approval.Reachable || !approval.CapabilitiesEquivalent || !approval.CostCeilingChecked || !approval.DataScopeChecked || !approval.SecurityEquivalent {
					continue
				}
				ref := digest("replacement", approval, from.ScopeID, to.ScopeID, actor, src.ID, a.ID, a.RuntimeID, a.Model.String)
				if requested == approval.ID || (stored != "" && ref == stored) {
					return ref, nil
				}
			}
		}
	}
	return "", ErrConfirmation
}

func CheckReplacement(ctx context.Context, q *db.Queries, issue db.Issue, source, agent, actor pgtype.UUID, fresh bool) error {
	if !source.Valid {
		return nil
	}
	src, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{WorkspaceID: issue.WorkspaceID, ID: source})
	if err != nil || src.IssueID != issue.ID || src.AgentID != agent {
		return ErrConflict
	}
	if src.FailureReason.String != taskfailure.ReasonAgentProviderQuotaLimit.String() {
		return nil
	}
	a, err := q.GetAgent(ctx, agent)
	if err != nil {
		return err
	}
	req, _ := ctx.Value(rerunKey).(*request)
	confirmation := ""
	if req != nil && fresh && req.fresh {
		confirmation = req.confirm
	}
	ref, err := permit(ctx, q, a, src, actor, confirmation, "")
	if err == nil && ref != "" {
		req.authorization = pgtype.Text{String: ref, Valid: true}
	}
	return err
}

func verifyReplacement(ctx context.Context, q *db.Queries, task db.AgentTaskQueue, a db.Agent) error {
	src, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{WorkspaceID: a.WorkspaceID, ID: task.RerunOfTaskID})
	if err != nil || src.AgentID != a.ID || src.IssueID != task.IssueID {
		return nil
	} // The existing source guard discards incompatible pointers.
	if src.FailureReason.String != taskfailure.ReasonAgentProviderQuotaLimit.String() {
		return nil
	}
	stored, _ := q.GetRerunApproval(ctx, db.GetRerunApprovalParams{WorkspaceID: a.WorkspaceID, IssueID: task.IssueID, ActualRunID: task.ID})
	_, err = permit(ctx, q, a, src, task.OriginatorUserID, "", stored.String)
	return err
}
