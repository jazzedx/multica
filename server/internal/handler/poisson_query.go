package handler

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/daemonws"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const poissonMCPPath = "/api/poisson/mcp"

//go:embed poisson_query_tools.json
var poissonToolList json.RawMessage

type poissonAccountReader func(context.Context, string) (string, string, error)

type poissonQueryGateway struct {
	mcpURL, syncAgent, runtimeID string
	signingKey                   []byte
	getAccount                   poissonAccountReader
	dispatch                     func(context.Context, string, []byte) ([]byte, error)
}

func (g *poissonQueryGateway) syncEnabled(run poissonRun) bool {
	return g.dispatch != nil && run.Runtime == g.runtimeID && g.syncAgent != "" && run.Agent == g.syncAgent
}

func (h *Handler) PoissonQueryHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	status := http.StatusOK
	if h.poissonQuery == nil {
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, map[string]bool{"configured": h.poissonQuery != nil})
}

type poissonRun struct {
	Task      string `json:"task"`
	User      string `json:"user"`
	Workspace string `json:"workspace"`
	Agent     string `json:"agent"`
	Chat      string `json:"chat"`
	Issue     string `json:"issue,omitempty"`
	Squad     string `json:"squad,omitempty"`
	Runtime   string `json:"runtime"`
	Dispatch  int64  `json:"dispatch"`
	// Both direct and secondary origins are bound to the pinned host registration.
	Egress       string `json:"egress,omitempty"`
	RuntimeOwner string `json:"runtime_owner,omitempty"`
	Daemon       string `json:"daemon,omitempty"`
}

type poissonClaims struct {
	Run poissonRun `json:"run"`
	jwt.RegisteredClaims
}

func (c poissonClaims) matches(live poissonRun) bool {
	// Keep the shared dispatch rounding tolerance. Personal grants also
	// require the original conversation or issue and host registration.
	if !relayBrokerPrincipalMatches(c.Run, live) || c.Run.Chat != live.Chat || c.Run.Issue != live.Issue || c.Run.Egress != live.Egress {
		return false
	}
	// Grants for the pinned host itself were once minted without the host
	// registration. poissonRun now always fills it, so only such earlier
	// grants lack both fields, and they expire within their 12h lifetime.
	if live.Egress == "" && c.Run.RuntimeOwner == "" && c.Run.Daemon == "" {
		return true
	}
	return c.Run.RuntimeOwner == live.RuntimeOwner && c.Run.Daemon == live.Daemon
}

func (h *Handler) relayTaskPrincipal(ctx context.Context, taskID string) (poissonRun, bool) {
	if run, ok := h.privateChatRun(ctx, taskID); ok {
		return run, true
	}
	return h.poissonIssueRun(ctx, taskID, true)
}

// relayTaskPrincipalForClaim resolves the personal principal for relay MCP on a
// daemon claim. It reuses relayTaskPrincipal and accepts dispatch skew via the
// live relay binding; see relayPersonalPrincipalMatches.
func (h *Handler) relayTaskPrincipalForClaim(ctx context.Context, task db.AgentTaskQueue, bound poissonRun) (poissonRun, bool) {
	if run, ok := h.relayTaskPrincipal(ctx, bound.Task); ok && relayPersonalPrincipalMatches(task, bound, run) {
		return run, true
	}
	if run, ok := h.relayDelegatedIssuePrincipalFromTask(ctx, task, bound); ok {
		return run, true
	}
	if run, ok := h.relayCommentSourcePrincipalFromTask(ctx, task, bound); ok {
		return run, true
	}
	if run, ok := h.relayMemberIssueRerunPrincipalFromTask(ctx, task, bound); ok {
		return run, true
	}
	if run, ok := h.relayIssueRerunPrincipalFromTask(ctx, task, bound); ok {
		return run, true
	}
	return h.relayIssueCommentPrincipalFromTask(ctx, task, bound)
}

// relayIssueRerunPrincipalFromTask carries personal relay authority across a
// manual issue rerun (rerun_of_task_id). RerunIssue copies the source run's
// human attribution and trigger evidence, so a rerun that still names the same
// issue, agent and member runs for that member exactly as the source run did.
// The source row must agree on the human identity, and the renamed evidence is
// evaluated by the ordinary resolvers on a copy without the rerun lineage, so
// a rerun cannot invent an authority its source never held. System retries
// (retry_of_task_id) and automatic escalation runs never inherit personal
// relay.
func (h *Handler) relayIssueRerunPrincipalFromTask(ctx context.Context, task db.AgentTaskQueue, bound poissonRun) (poissonRun, bool) {
	if !relayClaimBoundToTask(task, bound) || !task.IssueID.Valid {
		return poissonRun{}, false
	}
	if !task.RerunOfTaskID.Valid || task.RetryOfTaskID.Valid {
		return poissonRun{}, false
	}
	if !task.OriginatorUserID.Valid || !task.AccountableUserID.Valid ||
		task.OriginatorUserID != task.AccountableUserID {
		return poissonRun{}, false
	}
	if task.AutopilotRunID.Valid || task.RuleVersionID.Valid || task.SquadID.Valid ||
		task.ParentTaskID.Valid || task.EscalationForTaskID.Valid || task.ChannelContextRevision.Valid {
		return poissonRun{}, false
	}
	source, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{
		ID:          task.RerunOfTaskID,
		WorkspaceID: parseUUID(bound.Workspace),
	})
	if err != nil || source.IssueID != task.IssueID || source.AgentID != task.AgentID ||
		source.OriginatorUserID != task.OriginatorUserID || source.AccountableUserID != task.AccountableUserID {
		return poissonRun{}, false
	}
	plain := task
	plain.RerunOfTaskID = pgtype.UUID{}
	if run, ok := h.relayDelegatedIssuePrincipalFromTask(ctx, plain, bound); ok {
		return run, true
	}
	if run, ok := h.relayCommentSourcePrincipalFromTask(ctx, plain, bound); ok {
		return run, true
	}
	return h.relayIssueCommentPrincipalFromTask(ctx, plain, bound)
}

// relayMemberIssueRerunPrincipalFromTask authorizes personal relay for a
// member-initiated issue rerun. Rerun rows reset trigger_evidence_kind to
// issue_assignment but may retain trigger_comment_id from the source comment
// task; memberRelayIssueRerunEvidence must not treat that lineage as a live
// comment trigger.
func (h *Handler) relayMemberIssueRerunPrincipalFromTask(ctx context.Context, task db.AgentTaskQueue, bound poissonRun) (poissonRun, bool) {
	if !relayClaimBoundToTask(task, bound) || !task.IssueID.Valid || !task.OriginatorUserID.Valid {
		return poissonRun{}, false
	}
	if task.OriginatorSource.String != "direct_human" || !task.RerunOfTaskID.Valid || task.RetryOfTaskID.Valid {
		return poissonRun{}, false
	}
	if !task.InitiatorUserID.Valid || uuidToString(task.InitiatorUserID) != uuidToString(task.OriginatorUserID) {
		return poissonRun{}, false
	}
	if !task.AccountableUserID.Valid || uuidToString(task.AccountableUserID) != uuidToString(task.OriginatorUserID) {
		return poissonRun{}, false
	}
	if task.AutopilotRunID.Valid || task.RuleVersionID.Valid || task.SquadID.Valid ||
		task.ParentTaskID.Valid || task.EscalationForTaskID.Valid || task.DelegatedFromTaskID.Valid {
		return poissonRun{}, false
	}
	if task.TriggerEvidenceKind.String != "issue_assignment" {
		return poissonRun{}, false
	}
	if uuidToString(task.TriggerEvidenceRefID) != uuidToString(task.IssueID) {
		return poissonRun{}, false
	}
	var assigneeType string
	var assigneeID pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT assignee_type, assignee_id FROM issue
		WHERE id=$1 AND workspace_id=$2`,
		task.IssueID, parseUUID(bound.Workspace)).Scan(&assigneeType, &assigneeID)
	if err != nil || assigneeType != "agent" || uuidToString(assigneeID) != bound.Agent {
		return poissonRun{}, false
	}
	run := bound
	run.User = uuidToString(task.OriginatorUserID)
	run.Issue = uuidToString(task.IssueID)
	return h.acceptRelayIssueRun(ctx, run)
}

// relayIssueCommentPrincipalFromTask authorizes personal relay for a
// direct-human issue comment trigger when the stricter SQL evidence is not
// available yet at claim time (for example comment-row visibility ordering).
func (h *Handler) relayIssueCommentPrincipalFromTask(ctx context.Context, task db.AgentTaskQueue, bound poissonRun) (poissonRun, bool) {
	if !relayClaimBoundToTask(task, bound) || !task.IssueID.Valid || !task.OriginatorUserID.Valid {
		return poissonRun{}, false
	}
	if task.OriginatorSource.String != "direct_human" || task.TriggerEvidenceKind.String != "comment" {
		return poissonRun{}, false
	}
	if !task.TriggerCommentID.Valid || task.TriggerCommentID != task.TriggerEvidenceRefID {
		return poissonRun{}, false
	}
	if task.AutopilotRunID.Valid || task.RuleVersionID.Valid || task.SquadID.Valid ||
		task.ParentTaskID.Valid || task.EscalationForTaskID.Valid || task.DelegatedFromTaskID.Valid ||
		task.RerunOfTaskID.Valid || task.RetryOfTaskID.Valid {
		return poissonRun{}, false
	}
	var authorType string
	var authorID pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT author_type, author_id FROM comment
		WHERE id=$1 AND issue_id=$2 AND workspace_id=(SELECT workspace_id FROM issue WHERE id=$2)
		AND deleted_at IS NULL AND source_task_id IS NULL AND via_plugin_id IS NULL`,
		task.TriggerCommentID, task.IssueID).Scan(&authorType, &authorID)
	if err != nil || authorType != "member" || uuidToString(authorID) != uuidToString(task.OriginatorUserID) {
		return poissonRun{}, false
	}
	run := bound
	run.User = uuidToString(task.OriginatorUserID)
	run.Issue = uuidToString(task.IssueID)
	return h.acceptRelayIssueRun(ctx, run)
}

// relayPersonalPrincipalForBroker revalidates personal relay MCP/Git callers with
// the same principal resolution as addRelayMCPForClaim. Broker requests carry only
// the task-scoped JWT, not the daemon claim context.
func (h *Handler) relayPersonalPrincipalForBroker(ctx context.Context, taskID string) (poissonRun, bool) {
	bound, ok := h.relayMCPTask(ctx, taskID)
	if !ok {
		return poissonRun{}, false
	}
	task, err := h.Queries.GetAgentTask(ctx, parseUUID(taskID))
	if err != nil {
		return poissonRun{}, false
	}
	return h.relayTaskPrincipalForClaim(ctx, task, bound)
}

// relayDelegatedIssuePrincipalFromTask authorizes personal relay when a leader
// delegated work with an issue_assignment target before the issue row exists,
// or delegated through an agent-authored comment on the issue.
func (h *Handler) relayDelegatedIssuePrincipalFromTask(ctx context.Context, task db.AgentTaskQueue, bound poissonRun) (poissonRun, bool) {
	if !relayClaimBoundToTask(task, bound) || !task.IssueID.Valid || !task.AccountableUserID.Valid {
		return poissonRun{}, false
	}
	if !task.OriginatorSource.Valid || task.OriginatorSource.String != "delegation" || !task.DelegatedFromTaskID.Valid {
		return poissonRun{}, false
	}
	if task.RerunOfTaskID.Valid || task.RetryOfTaskID.Valid ||
		task.AutopilotRunID.Valid || task.RuleVersionID.Valid || task.SquadID.Valid ||
		task.ParentTaskID.Valid || task.EscalationForTaskID.Valid || task.ChannelContextRevision.Valid {
		return poissonRun{}, false
	}
	if uuidToString(task.OriginatorUserID) != uuidToString(task.AccountableUserID) {
		return poissonRun{}, false
	}
	switch task.TriggerEvidenceKind.String {
	case "issue_assignment":
		if task.TriggerCommentID.Valid || uuidToString(task.TriggerEvidenceRefID) != uuidToString(task.IssueID) {
			return poissonRun{}, false
		}
	case "comment":
		if !task.TriggerCommentID.Valid || task.TriggerCommentID != task.TriggerEvidenceRefID {
			return poissonRun{}, false
		}
		var exists bool
		if err := h.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM comment
			WHERE id=$1 AND issue_id=$2 AND workspace_id=$3
			  AND deleted_at IS NULL AND via_plugin_id IS NULL)`,
			task.TriggerCommentID, task.IssueID, parseUUID(bound.Workspace)).Scan(&exists); err != nil || !exists {
			return poissonRun{}, false
		}
	default:
		return poissonRun{}, false
	}
	run := bound
	run.User = uuidToString(task.AccountableUserID)
	run.Issue = uuidToString(task.IssueID)
	return h.acceptRelayIssueRun(ctx, run)
}

// relayCommentSourcePrincipalFromTask carries a member's personal relay
// authority through the issue-assignee path when an agent-authored comment
// wakes the next run. This is the comment_source attribution path. It is kept
// separate from explicit delegation because the latter has different trigger
// semantics, while both must validate the complete source-comment chain.
func (h *Handler) relayCommentSourcePrincipalFromTask(ctx context.Context, task db.AgentTaskQueue, bound poissonRun) (poissonRun, bool) {
	if !relayClaimBoundToTask(task, bound) || !task.IssueID.Valid ||
		!task.OriginatorUserID.Valid || !task.AccountableUserID.Valid ||
		task.OriginatorUserID != task.AccountableUserID {
		return poissonRun{}, false
	}
	if task.OriginatorSource.String != "comment_source" || !task.DelegatedFromTaskID.Valid ||
		!task.TriggerCommentID.Valid || task.TriggerCommentID != task.TriggerEvidenceRefID ||
		task.TriggerEvidenceKind.String != "comment" || task.InitiatorUserID.Valid ||
		task.AutopilotRunID.Valid || task.RuleVersionID.Valid || task.ParentTaskID.Valid ||
		task.EscalationForTaskID.Valid || task.RerunOfTaskID.Valid || task.RetryOfTaskID.Valid ||
		task.ChannelContextRevision.Valid {
		return poissonRun{}, false
	}

	var authorType string
	var authorID, sourceTaskID pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT author_type, author_id, source_task_id
		FROM comment
		WHERE id=$1 AND issue_id=$2 AND workspace_id=$3
		  AND deleted_at IS NULL AND via_plugin_id IS NULL`,
		task.TriggerCommentID, task.IssueID, parseUUID(bound.Workspace)).Scan(&authorType, &authorID, &sourceTaskID)
	if err != nil || authorType != "agent" || sourceTaskID != task.DelegatedFromTaskID || !authorID.Valid {
		return poissonRun{}, false
	}
	var assigneeType string
	var assigneeID pgtype.UUID
	if err := h.DB.QueryRow(ctx, `SELECT assignee_type, assignee_id FROM issue
		WHERE id=$1 AND workspace_id=$2`, task.IssueID, parseUUID(bound.Workspace)).Scan(&assigneeType, &assigneeID); err != nil ||
		assigneeType != "agent" || uuidToString(assigneeID) != bound.Agent {
		return poissonRun{}, false
	}

	parent, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{
		ID:          task.DelegatedFromTaskID,
		WorkspaceID: parseUUID(bound.Workspace),
	})
	if err != nil || parent.AgentID != authorID || parent.IssueID != task.IssueID ||
		!parent.OriginatorUserID.Valid || parent.OriginatorUserID != task.OriginatorUserID ||
		!h.CanActFor(ctx, parseUUID(bound.Workspace), parent.AgentID, task.OriginatorUserID) {
		return poissonRun{}, false
	}

	run := bound
	run.User = uuidToString(task.OriginatorUserID)
	run.Issue = uuidToString(task.IssueID)
	return h.acceptRelayIssueRun(ctx, run)
}

// Use the writer for a fresh view on every RPC. Check the authenticated
// sender stamp and the task-owned input row together. Channel sessions may
// still have a binding after retirement and a separate delivery snapshot.
func (h *Handler) privateChatRun(ctx context.Context, taskID string) (poissonRun, bool) {
	var run poissonRun
	var projectID, ownerID pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT t.id, t.originator_user_id, a.workspace_id, a.id, s.id, t.runtime_id,
		(extract(epoch from t.dispatched_at)*1000000)::bigint, s.project_id, a.owner_id
		FROM agent_task_queue t JOIN chat_session s ON s.id=t.chat_session_id
		JOIN agent a ON a.id=t.agent_id AND a.id=s.agent_id AND a.workspace_id=s.workspace_id AND a.runtime_id=t.runtime_id
		WHERE t.id=$1 AND t.status IN ('dispatched','running') AND t.dispatched_at IS NOT NULL
		AND a.archived_at IS NULL AND s.status='active' AND s.creator_id=t.originator_user_id
		AND t.originator_user_id=t.initiator_user_id AND t.originator_source='direct_human' AND t.chat_input_task_id=t.id
		AND t.context->>'chat_input_actor_type'='member' AND t.trigger_evidence_kind='chat' AND t.trigger_evidence_ref_id=s.id
		AND t.issue_id IS NULL AND t.doc_id IS NULL AND t.trigger_comment_id IS NULL AND t.autopilot_run_id IS NULL
		AND t.rule_version_id IS NULL AND t.squad_id IS NULL AND t.escalation_for_task_id IS NULL AND t.parent_task_id IS NULL
		AND t.delegated_from_task_id IS NULL AND t.rerun_of_task_id IS NULL AND t.retry_of_task_id IS NULL
		AND t.channel_context_revision IS NULL AND t.context->>'private_query_sender'=s.creator_id::text
		AND EXISTS (SELECT 1 FROM chat_message m WHERE m.task_id=t.id AND m.chat_session_id=s.id AND m.role='user' AND m.message_kind='message' AND NOT m.channel_ingested AND m.wakeup_id IS NULL)
		AND NOT EXISTS (SELECT 1 FROM channel_chat_session_binding b WHERE b.chat_session_id=s.id)
		AND NOT EXISTS (SELECT 1 FROM channel_task_delivery d WHERE d.task_id=t.id)`, taskID).Scan(&run.Task, &run.User, &run.Workspace, &run.Agent, &run.Chat, &run.Runtime, &run.Dispatch, &projectID, &ownerID)
	if err != nil || (projectID.Valid && !h.relayProjectVisible(ctx, run, projectID, ownerID)) {
		return poissonRun{}, false
	}
	return h.acceptPoissonRun(ctx, run)
}

// Relay assignments carry the explicit actor at enqueue. For a comment, the
// original member-authored row independently identifies the initiating member.
const directRelayIssueEvidence = `
 AND t.originator_source='direct_human'
 AND t.autopilot_run_id IS NULL AND t.rule_version_id IS NULL AND t.squad_id IS NULL
 AND t.parent_task_id IS NULL AND t.escalation_for_task_id IS NULL AND t.delegated_from_task_id IS NULL
 AND t.rerun_of_task_id IS NULL AND t.retry_of_task_id IS NULL
 AND ((t.trigger_evidence_kind='issue_assignment' AND t.trigger_evidence_ref_id=i.id
       AND t.trigger_comment_id IS NULL AND t.initiator_user_id=t.originator_user_id
       AND i.id IS NOT NULL AND i.assignee_type='agent' AND i.assignee_id=a.id)
   OR (t.trigger_evidence_kind='comment' AND t.trigger_comment_id=t.trigger_evidence_ref_id
       AND EXISTS (SELECT 1 FROM comment c WHERE c.id=t.trigger_comment_id AND c.issue_id=i.id
                   AND c.workspace_id=i.workspace_id AND c.author_type='member' AND c.author_id=t.originator_user_id
                   AND c.source_task_id IS NULL AND c.via_plugin_id IS NULL AND c.deleted_at IS NULL))
   OR (t.trigger_evidence_kind IS NULL AND t.trigger_comment_id IS NULL AND t.delegated_from_task_id IS NULL
       AND t.accountable_user_id IS NOT NULL AND t.accountable_user_id=t.originator_user_id
       AND t.issue_id IS NOT NULL
       AND (i.id IS NULL OR (i.assignee_type='agent' AND i.assignee_id=a.id))))`

// Worker tasks delegated from a leader keep the accountable human on the row.
// Personal relay MCP/Git credentials follow that human without treating the run
// as an automatic or trigger-owned execution.
const delegatedRelayIssueEvidence = `
 AND t.originator_source='delegation'
 AND t.delegated_from_task_id IS NOT NULL
 AND t.accountable_user_id IS NOT NULL
 AND t.originator_user_id=t.accountable_user_id
 AND t.autopilot_run_id IS NULL AND t.rule_version_id IS NULL AND t.squad_id IS NULL
 AND t.parent_task_id IS NULL AND t.escalation_for_task_id IS NULL
 AND t.rerun_of_task_id IS NULL AND t.retry_of_task_id IS NULL
 AND ((t.trigger_evidence_kind='issue_assignment' AND t.trigger_comment_id IS NULL
       AND t.trigger_evidence_ref_id=COALESCE(i.id, t.issue_id)
       AND (i.id IS NULL OR (i.assignee_type='agent' AND i.assignee_id=a.id)))
   OR (t.trigger_evidence_kind='comment' AND t.trigger_comment_id=t.trigger_evidence_ref_id
       AND i.id IS NOT NULL
       AND EXISTS (SELECT 1 FROM comment c WHERE c.id=t.trigger_comment_id AND c.issue_id=i.id
                   AND c.workspace_id=i.workspace_id AND c.deleted_at IS NULL AND c.via_plugin_id IS NULL)))`

// memberRelayIssueRerunEvidence covers explicit member reruns on an assigned issue.
// rerun rows carry rerun_of_task_id, which directRelayIssueEvidence excludes so
// automatic retries do not inherit personal relay; a member-initiated issue rerun
// still binds to the same accountable human at claim time.
const memberRelayIssueRerunEvidence = `
 AND t.originator_source='direct_human'
 AND t.rerun_of_task_id IS NOT NULL AND t.retry_of_task_id IS NULL
 AND t.initiator_user_id IS NOT NULL AND t.initiator_user_id=t.originator_user_id
 AND t.accountable_user_id IS NOT NULL AND t.accountable_user_id=t.originator_user_id
 AND t.autopilot_run_id IS NULL AND t.rule_version_id IS NULL AND t.squad_id IS NULL
 AND t.parent_task_id IS NULL AND t.escalation_for_task_id IS NULL AND t.delegated_from_task_id IS NULL
 AND t.trigger_evidence_kind='issue_assignment'
 AND t.trigger_evidence_ref_id=COALESCE(i.id, t.issue_id)
 AND i.id IS NOT NULL AND i.assignee_type='agent' AND i.assignee_id=a.id`

// relayEvidenceClause strips the leading "AND" from an evidence fragment so
// fragments can be OR-ed together.
func relayEvidenceClause(fragment string) string {
	return strings.TrimPrefix(strings.TrimSpace(fragment), "AND ")
}

func (h *Handler) poissonIssueRun(ctx context.Context, taskID string, requireDirectMember bool) (poissonRun, bool) {
	var run poissonRun
	var projectID, ownerID pgtype.UUID
	query := `SELECT t.id, t.originator_user_id, COALESCE(i.workspace_id, a.workspace_id), a.id, COALESCE(i.id, t.issue_id), t.runtime_id, (extract(epoch from t.dispatched_at)*1000000)::bigint, i.project_id, a.owner_id
		FROM agent_task_queue t
		JOIN agent a ON a.id=t.agent_id AND a.runtime_id=t.runtime_id
		LEFT JOIN issue i ON i.id=t.issue_id AND i.workspace_id=a.workspace_id
		WHERE t.id=$1 AND t.status IN ('dispatched','running') AND t.dispatched_at IS NOT NULL AND a.archived_at IS NULL
		AND t.chat_session_id IS NULL AND t.doc_id IS NULL AND t.originator_user_id IS NOT NULL
		AND t.channel_context_revision IS NULL
		AND NOT EXISTS (SELECT 1 FROM channel_task_delivery d WHERE d.task_id=t.id)`
	if requireDirectMember {
		query += ` AND ((` + relayEvidenceClause(directRelayIssueEvidence) + `) OR (` + relayEvidenceClause(delegatedRelayIssueEvidence) + `) OR (` + relayEvidenceClause(memberRelayIssueRerunEvidence) + `))`
	}
	err := h.DB.QueryRow(ctx, query, taskID).Scan(&run.Task, &run.User, &run.Workspace, &run.Agent, &run.Issue, &run.Runtime, &run.Dispatch, &projectID, &ownerID)
	if err != nil {
		return poissonRun{}, false
	}
	if requireDirectMember && !h.relayProjectVisible(ctx, run, projectID, ownerID) {
		return poissonRun{}, false
	}
	return h.acceptPoissonRun(ctx, run)
}

func (h *Handler) relayProjectVisible(ctx context.Context, run poissonRun, projectID, ownerID pgtype.UUID) bool {
	hidden, err := projectaccess.ForPrincipals(ctx, h.Queries, parseUUID(run.Workspace), parseUUID(run.User), ownerID)
	return err == nil && hidden.CanSeeProject(projectID)
}

// acceptRelayIssueRun applies poissonIssueRun's project visibility check to a
// principal resolved from the task row, then accepts it.
func (h *Handler) acceptRelayIssueRun(ctx context.Context, run poissonRun) (poissonRun, bool) {
	var projectID, ownerID pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT i.project_id, a.owner_id FROM issue i JOIN agent a ON a.id=$3 AND a.workspace_id=i.workspace_id
		WHERE i.id=$1 AND i.workspace_id=$2`, run.Issue, run.Workspace, run.Agent).Scan(&projectID, &ownerID)
	if err != nil || !h.relayProjectVisible(ctx, run, projectID, ownerID) {
		return poissonRun{}, false
	}
	return h.acceptPoissonRun(ctx, run)
}

func (h *Handler) acceptPoissonRun(ctx context.Context, run poissonRun) (poissonRun, bool) {
	if auth.CheckAccountAccess(ctx, run.User, "") != nil || !h.CanActFor(ctx, parseUUID(run.Workspace), parseUUID(run.Agent), parseUUID(run.User)) {
		return poissonRun{}, false
	}
	return run, true
}

func (h *Handler) poissonRun(ctx context.Context, taskID string) (poissonRun, bool) {
	if h.poissonQuery == nil {
		return poissonRun{}, false
	}
	run, ok := h.privateChatRun(ctx, taskID)
	if !ok {
		run, ok = h.poissonIssueRun(ctx, taskID, false)
	}
	if !ok {
		return poissonRun{}, false
	}
	err := h.DB.QueryRow(ctx, `SELECT pin.owner_id, pin.daemon_id
		FROM agent_runtime pin JOIN agent_runtime origin ON origin.daemon_id=pin.daemon_id AND origin.owner_id=pin.owner_id
		JOIN member mp ON mp.workspace_id=pin.workspace_id AND mp.user_id=pin.owner_id
		JOIN member mo ON mo.workspace_id=origin.workspace_id AND mo.user_id=origin.owner_id
		WHERE pin.id=$1 AND origin.id=$2 AND origin.workspace_id=$3 AND btrim(pin.daemon_id)<>''`,
		h.poissonQuery.runtimeID, run.Runtime, run.Workspace).Scan(&run.RuntimeOwner, &run.Daemon)
	if err != nil {
		return poissonRun{}, false
	}
	// Only a verified secondary origin needs an alternate dispatch target.
	if run.Runtime != h.poissonQuery.runtimeID {
		run.Egress = h.poissonQuery.runtimeID
	}
	return run, true
}

func (h *Handler) addPoissonQueryForClaim(ctx context.Context, task db.AgentTaskQueue, base json.RawMessage, socket daemonws.ClientIdentity) json.RawMessage {
	if h.poissonQuery == nil || !socket.PersonalVerified || (!task.ChatSessionID.Valid && !task.IssueID.Valid) {
		return base
	}
	run, ok := h.poissonRun(ctx, uuidToString(task.ID))
	if !ok || !relayClaimBoundToTask(task, run) || run.Runtime != uuidToString(task.RuntimeID) {
		return base
	}
	// DispatchPersonalQuery always targets the configured operator runtime on
	// whichever daemon hosts it; the claiming machine only needs to run the
	// task itself.
	if !slices.Contains(socket.RuntimeIDs, run.Runtime) {
		return base
	}
	if socket.Subscribed != nil && !socket.Subscribed(run.Runtime) {
		return base
	}
	claims := poissonClaims{Run: run, RegisteredClaims: jwt.RegisteredClaims{Issuer: "multica-poisson-query", ExpiresAt: jwt.NewNumericDate(time.Now().Add(12 * time.Hour))}}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(h.poissonQuery.signingKey)
	if err != nil {
		return base
	}
	overlay, _ := json.Marshal(map[string]any{"mcpServers": map[string]any{"poisson-services": map[string]any{"type": "http", "url": h.poissonQuery.mcpURL, "headers": map[string]string{"Authorization": "Bearer " + token}}}})
	merged, err := mergeMCPOverlay(base, overlay)
	if err != nil {
		return base
	}
	return merged
}

func (h *Handler) PoissonQueryMCP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	g := h.poissonQuery
	if g == nil || !h.PoissonRequestHTTPS(r) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	bearer, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	var claims poissonClaims
	if !ok || len(bearer) > 2048 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	_, err := jwt.ParseWithClaims(bearer, &claims, func(*jwt.Token) (any, error) { return g.signingKey, nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired(), jwt.WithIssuer("multica-poisson-query"))
	if err != nil {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	run, ok := h.poissonRun(r.Context(), claims.Run.Task)
	if !ok || !claims.matches(run) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	var rpc struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<10))
	if err != nil || json.Unmarshal(raw, &rpc) != nil || rpc.JSONRPC != "2.0" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if len(rpc.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	response := map[string]any{"jsonrpc": "2.0", "id": rpc.ID}
	switch rpc.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(rpc.Params, &params)
		version := "2025-03-26"
		switch params.ProtocolVersion {
		case "2025-11-25", "2025-06-18", "2024-11-05":
			version = params.ProtocolVersion
		}
		response["result"] = map[string]any{"protocolVersion": version, "capabilities": map[string]any{"tools": struct{}{}}, "serverInfo": map[string]string{"name": "poisson-services", "version": "1"}}
	case "ping":
		response["result"] = struct{}{}
	case "tools/list":
		registered, err := h.registeredRelayAdapters(r.Context(), run.Workspace)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "tool library unavailable")
			return
		}
		var tools []any
		if g.syncEnabled(run) {
			tools = gitlabSyncTools()
		} else if err := json.Unmarshal(poissonToolList, &tools); err != nil {
			writeError(w, http.StatusInternalServerError, "tool library unavailable")
			return
		}
		tools = slices.DeleteFunc(tools, func(tool any) bool {
			name := tool.(map[string]any)["name"].(string)
			return registered[poissonRelayAdapter(name)]
		})
		response["result"] = map[string]any{"tools": tools}
	case "tools/call":
		var params struct {
			Name      string                     `json:"name"`
			Arguments map[string]json.RawMessage `json:"arguments"`
			Meta      json.RawMessage            `json:"_meta"`
		}
		// MCP permits protocol metadata outside arguments.
		decoder := json.NewDecoder(bytes.NewReader(rpc.Params))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&params) != nil || (!poissonArgumentsAllowed(params.Name, params.Arguments) && !h.allowSync(r.Context(), run, params.Name, params.Arguments)) {
			response["error"] = map[string]any{"code": -32602, "message": "Unknown tool or invalid arguments"}
			break
		}
		if adapter := poissonRelayAdapter(params.Name); adapter != "" {
			registered, err := h.registeredRelayAdapters(r.Context(), run.Workspace)
			if err != nil {
				writeError(w, http.StatusServiceUnavailable, "tool library unavailable")
				return
			}
			if registered[adapter] {
				response["error"] = map[string]any{"code": -32602, "message": "Unknown tool or invalid arguments"}
				break
			}
		}
		if params.Arguments == nil {
			params.Arguments = map[string]json.RawMessage{}
		}
		text, success := g.call(r.Context(), run, params.Name, params.Arguments)
		response["result"] = map[string]any{"isError": !success, "content": []map[string]string{{"type": "text", "text": text}}}
	default:
		response["error"] = map[string]any{"code": -32601, "message": "Method not found"}
	}
	writeJSON(w, http.StatusOK, response)
}

func poissonRelayAdapter(tool string) string {
	prefix, _, _ := strings.Cut(tool, "_")
	switch prefix {
	case "ones", "confluence", "sonarqube", "devops", "nexus":
		return prefix
	case "wiki":
		return "ones-wiki"
	case "reviewboard":
		return "rbt"
	}
	return ""
}

// A registered adapter owns its tool family even after an agent binding or the
// relay is revoked. Removing the last registration restores the legacy tools.
func (h *Handler) registeredRelayAdapters(ctx context.Context, workspace string) (map[string]bool, error) {
	ws := parseUUID(workspace)
	rows, err := h.DB.Query(ctx, `SELECT id, config, config_sealed FROM workspace_mcp_server
		WHERE workspace_id=$1 AND relay_id IS NOT NULL`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	registered := map[string]bool{}
	for rows.Next() {
		var id pgtype.UUID
		var config, sealed []byte
		if err := rows.Scan(&id, &config, &sealed); err != nil {
			return nil, err
		}
		if len(sealed) > 0 {
			config, err = h.workspaceMcpServerConfig(ws, id, config, sealed)
			if err != nil {
				return nil, err
			}
		}
		if mcpTransportOf(config) != "relay-adapter" {
			continue
		}
		var entry struct{ Adapter string }
		if err := json.Unmarshal(config, &entry); err != nil {
			return nil, err
		}
		if entry.Adapter != "" {
			registered[entry.Adapter] = true
		}
	}
	return registered, rows.Err()
}

var poissonFields = map[string][]string{
	"ones_search_tasks":           {"query", "team", "mine"},
	"confluence_search_pages":     {"query"},
	"confluence_get_page":         {"page_id"},
	"sonarqube_search_projects":   {"query"},
	"sonarqube_get_quality_gate":  {"project_key"},
	"gitlab_whoami":               {},
	"gitlab_list_projects":        {"query"},
	"gitlab_get_project":          {"project"},
	"gitlab_list_branches":        {"project", "query"},
	"gitlab_get_branch":           {"project", "branch"},
	"gitlab_create_branch":        {"project", "branch", "ref", "confirm"},
	"gitlab_list_commits":         {"project", "ref", "query"},
	"gitlab_get_commit":           {"project", "sha"},
	"gitlab_compare":              {"project", "source", "target"},
	"gitlab_repository_tree":      {"project", "ref", "path"},
	"gitlab_get_file":             {"project", "file_path", "ref"},
	"gitlab_list_merge_requests":  {"project", "state", "query"},
	"gitlab_get_merge_request":    {"project", "iid"},
	"gitlab_create_merge_request": {"project", "source_branch", "target_branch", "title", "description", "confirm"},
	"gitlab_merge_merge_request":  {"project", "iid", "confirm"},
	"gitlab_create_commit":        {"project", "branch", "commit_message", "actions", "confirm"},
	"devops_check_logins":         {},
	"devops_list_apps":            {"query"},
	"devops_get_options":          {"app", "repo", "branch"},
	"devops_list_logs":            {"kind", "app", "branch", "size"},
	"devops_get_build":            {"build_id", "tail"},
	"devops_build":                {"app", "repo", "branch", "env", "stages", "deploy", "confirm"},
	"devops_merge":                {"app", "repo", "branch", "trunk", "review_id", "commit", "keep_branch", "confirm"},
	"devops_stop_build":           {"build_id", "confirm"},
	"devops_get_ai_review":        {"review_id"},
	"reviewboard_get_review":      {"review_id"},
	"reviewboard_search_reviews":  {"query", "status"},
	"reviewboard_create_review":   {"repository", "commit_id", "summary", "description", "testing_done", "target_people", "bugs_closed", "confirm"},
	"reviewboard_update_review":   {"review_id", "commit_id", "summary", "description", "testing_done", "target_people", "bugs_closed", "publish", "confirm"},
	"reviewboard_list_reviews":    {"review_id"},
	"reviewboard_add_comment":     {"review_id", "comment", "reply_to", "confirm"},
	"reviewboard_ship_it":         {"review_id", "comment", "confirm"},
}

var poissonIDs = map[string]*regexp.Regexp{
	"page_id":       regexp.MustCompile(`^[0-9]{1,20}$`),
	"team":          regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`),
	"project_key":   regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,400}$`),
	"project":       regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"app":           regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`),
	"repo":          regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`),
	"branch":        regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"source_branch": regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"target_branch": regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"ref":           regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"source":        regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"target":        regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"trunk":         regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`),
	"path":          regexp.MustCompile(`^[A-Za-z0-9_./-]{1,400}$`),
	"file_path":     regexp.MustCompile(`^[A-Za-z0-9_./-]{1,400}$`),
	"build_id":      regexp.MustCompile(`^[1-9][0-9]{0,8}$`),
	"review_id":     regexp.MustCompile(`^[1-9][0-9]{0,8}$`),
	"reply_to":      regexp.MustCompile(`^[1-9][0-9]{0,8}$`),
	"iid":           regexp.MustCompile(`^[1-9][0-9]{0,8}$`),
	"size":          regexp.MustCompile(`^[1-9][0-9]{0,1}$`),
	"tail":          regexp.MustCompile(`^[0-9]{1,4}$`),
	"kind":          regexp.MustCompile(`^(build|merge|deploy)$`),
	"status":        regexp.MustCompile(`^(pending|submitted|discarded|all)$`),
	"state":         regexp.MustCompile(`^(opened|closed|merged|all)$`),
	"stages":        regexp.MustCompile(`^[A-Za-z0-9_,]{1,400}$`),
	"commit":        regexp.MustCompile(`^[0-9a-f]{40}$`),
	"commit_id":     regexp.MustCompile(`^[0-9a-f]{40}$`),
	"sha":           regexp.MustCompile(`^[0-9a-f]{40}$`),
	"env":           regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`),
	"deploy":        regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`),
	"repository":    regexp.MustCompile(`^[A-Za-z0-9_.:/-]{1,120}$`),
	"target_people": regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}(?:,[A-Za-z0-9_.-]{1,64}){0,7}$`),
	"bugs_closed":   regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}(?:,[A-Za-z0-9_-]{1,32}){0,15}$`),
}

var onesArgID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var wikiRevision = regexp.MustCompile(`^[a-f0-9]{64}$`)

var wikiSpec = map[string]struct {
	required []string
	fields   []string
}{
	"wiki_tool_info":        {},
	"wiki_list_spaces":      {fields: []string{"team"}},
	"wiki_read_page":        {required: []string{"page_id"}, fields: []string{"page_id", "team", "include_content"}},
	"wiki_preview_edit":     {required: []string{"page_id", "operations"}, fields: []string{"page_id", "team", "operations", "title", "base_revision"}},
	"wiki_edit_page":        {required: []string{"page_id", "request_id", "base_revision"}, fields: []string{"page_id", "team", "request_id", "base_revision", "operations", "title"}},
	"wiki_operation_status": {required: []string{"request_id"}, fields: []string{"request_id"}},
	"wiki_create_page":      {required: []string{"title", "request_id"}, fields: []string{"team", "space_id", "parent_page_id", "title", "markdown", "request_id"}},
}

func (g *poissonQueryGateway) call(ctx context.Context, run poissonRun, name string, args map[string]json.RawMessage) (string, bool) {
	if g.dispatch == nil || run.Runtime != g.runtimeID && run.Egress != g.runtimeID {
		return "Private runtime unavailable.", false
	}
	if name == syncPreview || name == syncPublish {
		if !g.syncEnabled(run) {
			return "Private runtime unavailable.", false
		}
	} else if run.User == "" || run.Task == "" {
		return "Private runtime unavailable.", false
	}
	username, password, err := g.getAccount(ctx, run.User)
	if err != nil || username == "" || password == "" {
		return "Personal account unavailable. Check your Poisson account in personal settings.", false
	}
	body := map[string]any{"name": name, "arguments": args, "username": username, "password": password}
	if name == syncPreview || name == syncPublish {
		body["scope"] = syncScope(run)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return "Invalid query arguments.", false
	}
	result, err := g.dispatch(ctx, g.runtimeID, payload)
	if err != nil {
		return "Private runtime operation failed. Check your account and service access.", false
	}
	return poissonResult(result)
}
func wikiArgumentsAllowed(name string, args map[string]json.RawMessage) bool {
	spec, ok := wikiSpec[name]
	if !ok {
		return false
	}
	for _, key := range spec.required {
		if args[key] == nil {
			return false
		}
	}
	for key := range args {
		if !slices.Contains(spec.fields, key) {
			return false
		}
	}
	if name == "wiki_edit_page" && args["title"] == nil && args["operations"] == nil {
		return false
	}
	if name == "wiki_create_page" && args["space_id"] == nil && args["parent_page_id"] == nil {
		return false
	}
	for key, value := range args {
		switch key {
		case "include_content":
			if string(value) != "true" && string(value) != "false" {
				return false
			}
		case "operations":
			if !wikiOperationsAllowed(value) {
				return false
			}
		case "base_revision":
			if !wikiTextAllowed(value, 64, false) || !wikiRevision.MatchString(unquote(value)) {
				return false
			}
		case "title":
			if !wikiTextAllowed(value, 120, false) {
				return false
			}
		case "markdown":
			if !wikiTextAllowed(value, 4000, true) {
				return false
			}
		default:
			if !wikiTextAllowed(value, 128, false) || !onesArgID.MatchString(unquote(value)) {
				return false
			}
		}
	}
	return true
}

func unquote(value json.RawMessage) string {
	var text string
	if json.Unmarshal(value, &text) != nil {
		return ""
	}
	return text
}

func wikiTextAllowed(value json.RawMessage, limit int, newlines bool) bool {
	text := unquote(value)
	if text == "" || utf8.RuneCountInString(text) > limit || strings.Contains(text, "//") || len(value) == 0 || value[0] != '"' {
		return false
	}
	for _, char := range text {
		if (char == '\n' || char == '\t') && newlines {
			continue
		}
		if char < 32 || char == 127 {
			return false
		}
	}
	return true
}

func wikiOperationsAllowed(value json.RawMessage) bool {
	var operations []map[string]json.RawMessage
	if json.Unmarshal(value, &operations) != nil || len(operations) == 0 || len(operations) > 8 {
		return false
	}
	for _, item := range operations {
		if len(item) == 0 {
			return false
		}
		for key := range item {
			if !slices.Contains([]string{"block_id", "old", "new", "markdown", "before", "after"}, key) {
				return false
			}
		}
		_, old := item["old"]
		_, newText := item["new"]
		_, markdown := item["markdown"]
		_, block := item["block_id"]
		switch {
		case old || newText:
			if !old || !newText || !block || len(item) > 3 {
				return false
			}
		case block && markdown:
			if len(item) != 2 {
				return false
			}
		case markdown:
			if _, before := item["before"]; before {
				if _, after := item["after"]; after {
					return false
				}
			}
		default:
			return false
		}
		for key, raw := range item {
			if key == "block_id" || key == "before" || key == "after" {
				if !wikiTextAllowed(raw, 128, false) || !onesArgID.MatchString(unquote(raw)) {
					return false
				}
				continue
			}
			if !wikiTextAllowed(raw, 2000, true) {
				return false
			}
		}
	}
	return true
}

// Match the runtime helper's public tool schema before reading the user's password.
func poissonArgumentsAllowed(name string, args map[string]json.RawMessage) bool {
	if strings.HasPrefix(name, "wiki_") {
		return wikiArgumentsAllowed(name, args)
	}
	fields, ok := poissonFields[name]
	if !ok {
		return false
	}
	required := map[string]bool{}
	switch name {
	case "confluence_get_page":
		required["page_id"] = true
	case "sonarqube_get_quality_gate":
		required["project_key"] = true
	case "gitlab_get_project", "gitlab_list_branches", "gitlab_list_commits", "gitlab_repository_tree":
		required["project"] = true
	case "gitlab_get_branch":
		required["project"] = true
		required["branch"] = true
	case "gitlab_create_branch":
		required["project"] = true
		required["branch"] = true
		required["ref"] = true
		required["confirm"] = true
	case "gitlab_get_commit":
		required["project"] = true
		required["sha"] = true
	case "gitlab_compare":
		required["project"] = true
		required["source"] = true
		required["target"] = true
	case "gitlab_get_file":
		required["project"] = true
		required["file_path"] = true
	case "gitlab_get_merge_request":
		required["project"] = true
		required["iid"] = true
	case "gitlab_merge_merge_request":
		required["project"] = true
		required["iid"] = true
		required["confirm"] = true
	case "gitlab_create_merge_request":
		required["project"] = true
		required["source_branch"] = true
		required["target_branch"] = true
		required["title"] = true
		required["confirm"] = true
	case "gitlab_create_commit":
		required["project"] = true
		required["branch"] = true
		required["commit_message"] = true
		required["actions"] = true
		required["confirm"] = true
	case "devops_list_logs":
		required["kind"] = true
	case "devops_get_build", "devops_stop_build":
		required["build_id"] = true
	case "devops_build", "devops_merge":
		required["branch"] = true
		required["confirm"] = true
	case "devops_get_ai_review", "reviewboard_get_review":
		required["review_id"] = true
	case "reviewboard_create_review":
		required["repository"] = true
		required["commit_id"] = true
		required["summary"] = true
		required["confirm"] = true
	case "reviewboard_update_review":
		required["review_id"] = true
		required["confirm"] = true
	case "reviewboard_list_reviews":
		required["review_id"] = true
	case "reviewboard_add_comment":
		required["review_id"] = true
		required["comment"] = true
		required["confirm"] = true
	case "reviewboard_ship_it":
		required["review_id"] = true
		required["confirm"] = true
	}
	if name == "devops_stop_build" {
		required["confirm"] = true
	}
	for key := range required {
		if args[key] == nil {
			return false
		}
	}
	if name == "devops_get_options" || name == "devops_build" || name == "devops_merge" {
		if args["app"] == nil && args["repo"] == nil {
			return false
		}
	}
	for key, value := range args {
		if !slices.Contains(fields, key) {
			return false
		}
		switch key {
		case "mine", "confirm", "keep_branch", "publish":
			if string(value) != "true" && string(value) != "false" {
				return false
			}
		case "query", "summary", "description", "testing_done", "comment", "env", "deploy", "repository", "title", "commit_message", "actions":
			var text string
			if len(value) == 0 || value[0] != '"' || json.Unmarshal(value, &text) != nil {
				return false
			}
			limit := 256
			newlines := false
			switch key {
			case "summary", "env", "deploy", "repository", "title", "commit_message":
				limit = 120
			case "description", "testing_done", "comment":
				limit = 2000
				newlines = true
			case "actions":
				limit = 120000
				newlines = true
			}
			if utf8.RuneCountInString(text) > limit || strings.Contains(text, "//") {
				return false
			}
			for _, char := range text {
				if (char == '\n' || char == '\t') && newlines {
					continue
				}
				if char < 32 || char == 127 {
					return false
				}
			}
			if key == "env" || key == "deploy" || key == "repository" {
				if !poissonIDs[key].MatchString(text) {
					return false
				}
			}
		default:
			var text string
			if len(value) == 0 || value[0] != '"' || json.Unmarshal(value, &text) != nil {
				return false
			}
			if (key == "path" || key == "file_path") && strings.Contains(text, "//") {
				return false
			}
			re := poissonIDs[key]
			if re == nil || !re.MatchString(text) {
				return false
			}
		}
	}
	return true
}

func poissonResult(result []byte) (string, bool) {
	result = bytes.TrimSpace(result)
	if len(result) > 2<<20 || len(result) == 0 || result[0] != '{' || !json.Valid(result) {
		return "Invalid response from query service.", false
	}
	return string(result), true
}
