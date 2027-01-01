package runrecovery

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A claim's immutable issue snapshot is committed alongside the existing
// delivery receipt. Never store raw session tokens or path names here.
type guard struct {
	Config    string `json:"config"`
	ModelRef  string `json:"model_ref,omitempty"`
	Requested string `json:"requested,omitempty"`
	Rejected  string `json:"rejected,omitempty"`
	Session   string `json:"session,omitempty"`
}

type MayInvoke func(context.Context, *db.Queries, db.Agent, pgtype.UUID, pgtype.UUID) bool

func previous(raw []byte) guard {
	var snapshot struct {
		Guard guard `json:"resume_guard"`
	}
	_ = json.Unmarshal(raw, &snapshot)
	return snapshot.Guard
}
func sessionRef(workspace, issue pgtype.UUID, session string) string {
	if session == "" {
		return ""
	}
	return digest("session", workspace, issue, session)[:24]
}

// When legacy personal runs predate attribution, only the same private
// owner's personal agent can supply the missing principal. Shared agents
// never fall back to an operator or an accountable user.
func principal(t db.AgentTaskQueue, a db.Agent) pgtype.UUID {
	if t.OriginatorUserID.Valid {
		return t.OriginatorUserID
	}
	if t.InitiatorUserID.Valid {
		return t.InitiatorUserID
	}
	if a.PermissionMode == "private" && !a.ShareDefinition && !a.DefinitionSourceID.Valid {
		return a.OwnerID
	}
	return pgtype.UUID{}
}

func compatible(task, src db.AgentTaskQueue, a db.Agent, config string) string {
	if !task.IssueID.Valid || src.IssueID != task.IssueID || src.AgentID != task.AgentID || task.AgentID != a.ID || src.ID == task.ID {
		return "identity_changed"
	}
	legacyStep := !src.WorkflowStep.Valid && (task.WorkflowStep.String == "todo" || task.WorkflowStep.String == "backlog" || task.WorkflowStep.String == "in_progress")
	if src.IsLeaderTask != task.IsLeaderTask || src.SquadID != task.SquadID || (src.WorkflowStep != task.WorkflowStep && !legacyStep) {
		return "role_changed"
	}
	if src.OriginatorUserID.Valid && task.OriginatorUserID.Valid && src.OriginatorUserID != task.OriginatorUserID || src.InitiatorUserID.Valid && task.InitiatorUserID.Valid && src.InitiatorUserID != task.InitiatorUserID {
		return "identity_changed"
	}
	actor := principal(task, a)
	if !actor.Valid || actor != principal(src, a) {
		return "identity_changed"
	}
	prior := previous(src.IssueSnapshot)
	if src.RuntimeID != task.RuntimeID || (prior.Config != "" && prior.Config != config) {
		return "configuration_changed"
	}
	if prior.Config == "" && (a.ShareDefinition || a.DefinitionSourceID.Valid || task.SquadID.Valid || (task.WorkflowStep.Valid && !legacyStep) || a.PermissionMode != "private") {
		return "configuration_changed"
	}
	return ""
}

// GuardClaim runs before any prior-session deltas are built. It only narrows
// the source already selected by the normal exact-rerun / latest-safe query.
func GuardClaim(ctx context.Context, q *db.Queries, task db.AgentTaskQueue, a db.Agent, source pgtype.UUID,
	snapshot *[]byte, session, workdir, drop *string, unavailable *bool, mayInvoke MayInvoke) error {
	config, err := q.DispatchConfigRef(ctx, task.ID)
	if err != nil {
		return err
	}
	g := guard{Config: config, ModelRef: modelRef(a.RuntimeID, a.Model.String)}
	if task.RerunOfTaskID.Valid {
		if err = verifyReplacement(ctx, q, task, a); err != nil {
			return err
		}
	}
	if source.Valid {
		src, e := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: source, WorkspaceID: a.WorkspaceID})
		if e != nil {
			return e
		}
		g.Rejected = compatible(task, src, a, config)
		if g.Rejected == "" && task.OriginatorUserID.Valid && !mayInvoke(ctx, q, a, task.OriginatorUserID, a.WorkspaceID) {
			g.Rejected = "permission_changed"
		}
		if g.Rejected != "" {
			*session = ""
			*workdir = ""
			*unavailable = true
		} else if *session != "" {
			g.Requested = id(source)
			g.Session = sessionRef(a.WorkspaceID, task.IssueID, *session)
		} else if src.SessionID.Valid || src.SessionRolloutMissing {
			g.Requested = id(source)
			g.Rejected = "session_unavailable"
		}
		*drop = g.Rejected
	}
	return g.attach(snapshot)
}

func (g guard) attach(snapshot *[]byte) error {
	var data map[string]json.RawMessage
	if err := json.Unmarshal(*snapshot, &data); err != nil || data == nil {
		return errors.New("missing issue snapshot")
	}
	data["resume_guard"], _ = json.Marshal(g)
	encoded, err := json.Marshal(data)
	if err != nil {
		return err
	}
	*snapshot = encoded
	return nil
}

// RefreshIssueSnapshot updates the issue fields after a live description
// flush. Keep the guard captured before the flush so a concurrent change
// still fails the final claim check.
func RefreshIssueSnapshot(current, refreshed []byte) []byte {
	g := previous(current)
	if g.Config == "" || g.attach(&refreshed) != nil {
		return current
	}
	return refreshed
}

// Validate again at the final claim transaction and before launch. It is
// safe for a replayed start of an already running task to remain a no-op.
func CheckGuard(ctx context.Context, q *db.Queries, task db.AgentTaskQueue, snapshot []byte, mayInvoke MayInvoke) error {
	g := previous(snapshot)
	if g.Config == "" || task.Status == "running" {
		return nil
	}
	current, err := q.DispatchConfigRef(ctx, task.ID)
	if err != nil {
		return err
	}
	if current != g.Config {
		return errors.New("dispatch configuration changed")
	}
	if g.Session == "" && !task.RerunOfTaskID.Valid && !quotaConfigured() {
		return nil
	}
	agent, err := q.GetAgent(ctx, task.AgentID)
	if err != nil {
		return err
	}
	if task.RerunOfTaskID.Valid {
		if err := verifyReplacement(ctx, q, task, agent); err != nil {
			return err
		}
	}
	if blocked, err := QuotaBlocked(ctx, q, agent); err != nil {
		return err
	} else if blocked {
		return errors.New("verified dispatch quota exhausted")
	}
	if g.Session == "" {
		return nil
	}
	if task.OriginatorUserID.Valid && !mayInvoke(ctx, q, agent, task.OriginatorUserID, agent.WorkspaceID) {
		return errors.New("resume permission changed")
	}
	source, err := util.ParseUUID(g.Requested)
	if err != nil {
		return err
	}
	src, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: source, WorkspaceID: agent.WorkspaceID})
	if err != nil {
		return err
	}
	if compatible(task, src, agent, current) != "" || src.RuntimeID != task.RuntimeID || !src.SessionID.Valid || g.Session != sessionRef(agent.WorkspaceID, task.IssueID, src.SessionID.String) {
		return errors.New("resume source changed")
	}
	retired, err := q.IsTaskSessionRetired(ctx, db.IsTaskSessionRetiredParams{AgentID: task.AgentID, SessionID: src.SessionID.String})
	if err != nil {
		return err
	}
	if retired {
		return errors.New("session retired")
	}
	return nil
}
