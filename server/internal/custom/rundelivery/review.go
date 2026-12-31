package rundelivery

import (
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5/pgtype"
	"slices"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Binding stays out of the general activity stream: a visible issue does
// not imply visibility of every run on that issue.
type Binding struct {
	RunID    string `json:"delivery_run_id,omitempty"`
	Revision int64  `json:"delivery_revision,omitempty"`
}

// Bind executes inside the ordinary review transaction, under the same issue
// lock as a delivery or receipt. Any change rolls back the activity and status.
func (b Binding) Bind(ctx context.Context, q *db.Queries, before, after db.Issue, source db.LatestIssueReviewReplyParams,
	act db.ActivityLog, decision, note string, allowed func(db.Issue, db.Member) bool, access ReviewAccess, conflict error) error {
	if b.RunID == "" && b.Revision == 0 {
		return nil
	}
	id, err := util.ParseUUID(b.RunID)
	if err != nil || b.Revision < 1 || !clean(&note, 1000) || note == "" || decision == "approve" && after.Status != "done" ||
		source.IssueID != before.ID || source.WorkspaceID != before.WorkspaceID || act.ActorType.String != "member" {
		return conflict
	}
	member, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{WorkspaceID: before.WorkspaceID, UserID: act.ActorID})
	if err != nil || !allowed(before, member) {
		return conflict
	}
	task, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: id, WorkspaceID: before.WorkspaceID})
	if err != nil || task.IssueID != before.ID || slices.Contains(source.HiddenAgentIds, task.AgentID) {
		return conflict
	}
	s := scope{WorkspaceID: before.WorkspaceID, IssueID: before.ID, TaskID: id}
	view, err := current(ctx, q, before, s)
	hidden, ok := access.hidden(ctx, q, member, before)
	if !ok {
		return conflict
	}
	if _, denied := hidden[util.UUIDToString(task.AgentID)]; denied {
		return conflict
	}
	if hidden == nil {
		hidden = make(map[string]struct{})
	}
	for _, aid := range source.HiddenAgentIds {
		hidden[util.UUIDToString(aid)] = struct{}{}
	}
	if err != nil || view.hidden(hidden) || view.Revision != b.Revision || !view.ready(member.UserID) {
		return conflict
	}
	payload, err := json.Marshal(signoff{Reference: act.ID, Decision: decision, DescriptionRevision: after.DescriptionRevision, StatusChangedAt: after.StatusChangedAt.Time})
	if err != nil {
		return err
	}
	return q.AppendRunDelivery(ctx, db.AppendRunDeliveryParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, TaskID: id,
		Revision: b.Revision, Kind: "review", AuthorType: "member", AuthorID: act.ActorID, RequestID: act.ID, Payload: payload})
}

// A bound review is an explicit human decision, never a new dispatch.
func (b Binding) Allows(handoff, suppressed bool) bool {
	return b.RunID == "" && b.Revision == 0 || !handoff && suppressed
}

// ReviewAccess re-reads access after any wait on the issue lock. A preview
// and the original request's hidden set are not durable grants.
type ReviewAccess struct {
	Project    func(context.Context, *db.Queries, db.Member, pgtype.UUID) bool
	Restricted func(context.Context, string, string, string, string) (map[string]struct{}, bool)
	Copies     func(context.Context, string, string) (map[string]struct{}, error)
}

func (a ReviewAccess) hidden(ctx context.Context, q *db.Queries, m db.Member, i db.Issue) (map[string]struct{}, bool) {
	if !a.Project(ctx, q, m, i.ProjectID) {
		return nil, false
	}
	ws := util.UUIDToString(i.WorkspaceID)
	ids, ok := a.Restricted(ctx, ws, "member", util.UUIDToString(m.UserID), m.Role)
	if !ok {
		return nil, false
	}
	copies, err := a.Copies(ctx, ws, m.Role)
	if err != nil {
		return nil, false
	}
	for id := range copies {
		delete(ids, id)
	}
	return ids, true
}

// A multi-step workflow may send approval to a merge step. After that
// workflow is complete the requester can sign off separately, without
// moving or dispatching the issue. Require a real review of this delivery.
func (v state) priorReview(ctx context.Context, q *db.Queries, i db.Issue, who actor) pgtype.UUID {
	if i.Status != "done" || i.TriageState.Valid || who.kind != "member" || !who.authorized || !v.ready(who.id) {
		return pgtype.UUID{}
	}
	requester := i.RequesterUserID
	if !requester.Valid && i.CreatorType == "member" {
		requester = i.CreatorID
	}
	if who.id != requester {
		return pgtype.UUID{}
	}
	rows, err := q.ListIssueReviewHistory(ctx, db.ListIssueReviewHistoryParams{WorkspaceID: i.WorkspaceID, IssueID: i.ID})
	if err != nil || len(rows) == 0 {
		return pgtype.UUID{}
	}
	latest := rows[0]
	var entry struct {
		Decision string `json:"decision"`
	}
	if !latest.ActorID.Valid || !v.independent(latest.ActorID) || latest.CreatedAt.Time.Before(v.Delivery.CreatedAt) ||
		json.Unmarshal(latest.Details, &entry) != nil || entry.Decision != "approve" {
		return pgtype.UUID{}
	}
	return latest.ID
}
