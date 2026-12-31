package rundelivery

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const missing = "run delivery not found"

type Access struct {
	Queries *db.Queries
	Begin   func(context.Context) (pgx.Tx, error)
	Load    func(http.ResponseWriter, *http.Request, string) (db.Issue, bool)
	Member  func(http.ResponseWriter, *http.Request, string, string) (db.Member, bool)
	Hidden  func(http.ResponseWriter, *http.Request, string, string) (map[string]struct{}, bool)
	Visible func(http.ResponseWriter, *http.Request, string, db.AgentTaskQueue, int, string) bool
	Actor   func(*http.Request, string, string) (string, string)
	Machine func(*http.Request, string) bool
	Invoke  func(context.Context, db.Agent, string, string, string, string) bool
	Review  func(db.Issue, db.Member) bool
	Final   func(context.Context, *db.Queries, db.Issue) bool
}

type actor struct {
	manager    bool
	hidden     map[string]struct{}
	id         pgtype.UUID
	kind       string
	authorized bool
	reviewer   bool
}

func responsible(issue db.Issue, m db.Member) bool {
	return m.Role == "admin" || m.Role == "owner" || issue.AssigneeType.String == "member" && issue.AssigneeID == m.UserID ||
		issue.RequesterUserID == m.UserID || issue.CreatorType == "member" && issue.CreatorID == m.UserID
}

func (a Access) identify(w http.ResponseWriter, r *http.Request, q *db.Queries, issue db.Issue, s scope) (actor, bool) {
	ctx := r.Context()
	ws := util.UUIDToString(s.WorkspaceID)
	member, ok := a.Member(w, r, ws, missing)
	if !ok {
		return actor{}, false
	}
	user := util.UUIDToString(member.UserID)
	live, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: member.UserID, WorkspaceID: s.WorkspaceID})
	if err != nil || live.Role != member.Role || live.Role == "guest" {
		http.Error(w, missing, 404)
		return actor{}, false
	}
	task, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: s.TaskID, WorkspaceID: s.WorkspaceID})
	if err != nil || task.IssueID != s.IssueID {
		http.Error(w, missing, 404)
		return actor{}, false
	}
	if !a.Visible(w, r, ws, task, 404, missing) {
		return actor{}, false
	}
	hidden, ok := a.Hidden(w, r, ws, live.Role)
	if !ok {
		return actor{}, false
	}
	if _, deny := hidden[util.UUIDToString(task.AgentID)]; deny {
		http.Error(w, missing, 404)
		return actor{}, false
	}
	kind, id := a.Actor(r, user, ws)
	if !a.Machine(r, kind) && kind == "member" && id == user {
		return actor{manager: live.Role == "admin" || live.Role == "owner", hidden: hidden, id: member.UserID, kind: "member", authorized: responsible(issue, member), reviewer: a.Review(issue, member)}, true
	}
	if r.Header.Get("X-Actor-Source") == "task_token" && kind == "agent" {
		aid, e1 := util.ParseUUID(id)
		src, e2 := util.ParseUUID(r.Header.Get("X-Task-ID"))
		_, hide := hidden[id]
		if e1 == nil && e2 == nil && !hide && a.leader(ctx, q, s, aid, src, task) {
			return actor{hidden: hidden, id: aid, kind: "agent", authorized: true}, true
		}
	}
	http.Error(w, missing, 404)
	return actor{}, false
}
func (a Access) leader(ctx context.Context, q *db.Queries, s scope, aid, src pgtype.UUID, task db.AgentTaskQueue) bool {
	permitted, err := q.CheckRunDeliveryLeader(ctx, db.CheckRunDeliveryLeaderParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, LeaderRunID: src, LeaderAgentID: aid, WorkerRunID: s.TaskID})
	if err != nil || !permitted {
		return false
	}
	source, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: src, WorkspaceID: s.WorkspaceID})
	if err != nil || source.Status != "running" || !source.OriginatorUserID.Valid {
		return false
	}
	owner, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: source.OriginatorUserID, WorkspaceID: s.WorkspaceID})
	if err != nil || owner.Role == "guest" {
		return false
	}
	agent, e1 := q.GetAgent(ctx, aid)
	worker, e2 := q.GetAgent(ctx, task.AgentID)
	user, ws := util.UUIDToString(owner.UserID), util.UUIDToString(s.WorkspaceID)
	return e1 == nil && e2 == nil && a.Invoke(ctx, agent, "member", user, user, ws) && a.Invoke(ctx, worker, "agent", util.UUIDToString(aid), user, ws)
}

type version struct {
	IssueRevision *int64 `json:"expected_issue_revision"`
	Expected      *int64 `json:"expected_revision"`
	Request       string `json:"request_id"`
}
type change struct {
	acceptance    *decision
	check         *verification
	issueRevision *int64
	kind          string
	expected      int64
	request       pgtype.UUID
	payload       []byte
	evidence      *material
}

func parse(w http.ResponseWriter, r *http.Request) (change, bool) {
	var v version
	var m material
	var d decision
	var result change
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil || !utf8.Valid(b) {
		return result, false
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var content any
	if strings.HasSuffix(r.URL.Path, "/acceptance") {
		payload := struct {
			*version
			*decision
		}{&v, &d}
		if dec.Decode(&payload) != nil || (d.Decision != "approve" && d.Decision != "return") || !required(&d.Reason, 1000) {
			return result, false
		}
		result.kind = "review"
		result.acceptance = &d
		content = d
	} else if strings.HasSuffix(r.URL.Path, "/verification") {
		var check verification
		payload := struct {
			*version
			*verification
		}{&v, &check}
		if dec.Decode(&payload) != nil || !check.valid() || v.IssueRevision == nil {
			return result, false
		}
		result.kind = check.Stage
		result.check = &check
		content = check
	} else if strings.HasSuffix(r.URL.Path, "/receipt") {
		payload := struct {
			*version
			*decision
		}{&v, &d}
		if dec.Decode(&payload) != nil || !d.valid() {
			return result, false
		}
		result.kind = "receipt"
		content = d
	} else {
		payload := struct {
			*version
			*material
		}{&v, &m}
		if dec.Decode(&payload) != nil || !m.valid() {
			return result, false
		}
		result.kind = "delivery"
		result.evidence = &m
		content = m
	}
	if dec.Decode(&struct{}{}) != io.EOF || v.Expected == nil || *v.Expected < 0 || v.IssueRevision == nil || *v.IssueRevision < 1 {
		return result, false
	}
	result.request, err = util.ParseUUID(v.Request)
	if err != nil || result.request.Bytes == [16]byte{} {
		return result, false
	}
	result.expected = *v.Expected
	result.issueRevision = v.IssueRevision
	result.payload, err = json.Marshal(content)
	return result, err == nil
}

func (c change) apply(ctx context.Context, q *db.Queries, s scope, who actor, v state, issue db.Issue) int {
	if !who.authorized {
		return 403
	}
	if c.evidence != nil {
		if !c.evidence.visible(ctx, q, s) {
			return 400
		}
		feedback, err := q.RunDeliveryFeedbackIDs(ctx, db.RunDeliveryFeedbackIDsParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID})
		if err != nil {
			return 500
		}
		c.payload, err = json.Marshal(storedMaterial{material: *c.evidence, DescriptionRevision: issue.DescriptionRevision, FeedbackIDs: feedback})
		if err != nil {
			return 500
		}
	}
	revision := c.expected
	if c.kind == "delivery" {
		revision++
	}
	prior, err := q.GetRunDeliveryRequest(ctx, db.GetRunDeliveryRequestParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, TaskID: s.TaskID, RequestID: c.request})
	if err == nil {
		if c.acceptance != nil {
			var signed signoff
			if prior.Kind == "review" && prior.Revision == revision && prior.AuthorID == who.id && who.kind == "member" && json.Unmarshal(prior.Payload, &signed) == nil && signed.Decision == c.acceptance.Decision && signed.Reason == c.acceptance.Reason {
				return 0
			}
			return 409
		}
		var a, b any
		if prior.Kind != c.kind || prior.Revision != revision || prior.AuthorID != who.id || prior.AuthorType != who.kind ||
			json.Unmarshal(c.payload, &a) != nil || json.Unmarshal(prior.Payload, &b) != nil || !reflect.DeepEqual(a, b) {
			return 409
		}
		return 0
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return 500
	}
	if v.Revision != c.expected || v.Acceptance == "accepted" || *c.issueRevision != issue.Revision {
		return 409
	}
	if c.acceptance != nil {
		ref := v.priorReview(ctx, q, issue, who)
		if !ref.Valid {
			return 403
		}
		c.payload, err = json.Marshal(signoff{Reference: ref, Decision: c.acceptance.Decision, Reason: c.acceptance.Reason, DescriptionRevision: issue.DescriptionRevision, StatusChangedAt: issue.StatusChangedAt.Time})
		if err != nil {
			return 500
		}
	}
	if c.check != nil {
		if c.kind != v.pendingCheck() || v.Delivery == nil || v.Delivery.Change == nil || c.check.Version != v.Delivery.Change.Version {
			return 409
		}
		if !v.checkAllowed(who) {
			return 403
		}
	}
	if !v.currentRun(c.evidence) {
		return 409
	}
	if c.kind == "receipt" {
		if v.ScopeChanged || v.Delivery == nil || v.Receipt != nil {
			return 409
		}
		if !v.independent(who.id) {
			return 403
		}
	}
	err = q.AppendRunDelivery(ctx, db.AppendRunDeliveryParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, TaskID: s.TaskID,
		Revision: revision, Kind: c.kind, AuthorType: who.kind, AuthorID: who.id, RequestID: c.request, Payload: c.payload})
	if err != nil {
		return 500
	}
	return 0
}

func (a Access) Serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx := r.Context()
	issue, ok := a.Load(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var id pgtype.UUID
	var err error
	if chi.URLParam(r, "runId") == "" && r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/latest-delivery") {
		ws := util.UUIDToString(issue.WorkspaceID)
		m, ok := a.Member(w, r, ws, missing)
		if !ok {
			return
		}
		kind, _ := a.Actor(r, util.UUIDToString(m.UserID), ws)
		if a.Machine(r, kind) || m.Role == "guest" {
			http.Error(w, missing, 404)
			return
		}
		hidden, ok := a.Hidden(w, r, ws, m.Role)
		if !ok {
			return
		}
		ids := make([]pgtype.UUID, 0, len(hidden))
		for raw := range hidden {
			hiddenID, e := util.ParseUUID(raw)
			if e != nil {
				http.Error(w, missing, 404)
				return
			}
			ids = append(ids, hiddenID)
		}
		id, err = a.Queries.LatestVisibleRunDelivery(ctx, db.LatestVisibleRunDeliveryParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, HiddenAgentIds: ids})
		if errors.Is(err, pgx.ErrNoRows) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(state{IssueRevision: issue.Revision, Acceptance: "pending"})
			return
		}
	} else {
		id, err = util.ParseUUID(chi.URLParam(r, "runId"))
	}
	if err != nil {
		http.Error(w, missing, 404)
		return
	}
	s := scope{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, TaskID: id}
	q := a.Queries
	var tx pgx.Tx
	var c change
	if r.Method == http.MethodPut {
		c, ok = parse(w, r)
		if !ok {
			http.Error(w, "invalid run delivery", 400)
			return
		}
		tx, err = a.Begin(ctx)
		if err != nil {
			http.Error(w, "delivery unavailable", 500)
			return
		}
		defer tx.Rollback(ctx)
		q = q.WithTx(tx)
		locked, e := q.LockIssueForDescriptionUpdate(ctx, db.LockIssueForDescriptionUpdateParams{ID: issue.ID, WorkspaceID: issue.WorkspaceID})
		if e != nil || locked.ProjectID != issue.ProjectID {
			http.Error(w, missing, 404)
			return
		}
		issue = locked
	}
	who, ok := a.identify(w, r, q, issue, s)
	if !ok {
		return
	}
	view, err := current(ctx, q, issue, s)
	if err != nil || view.hidden(who.hidden) || view.missingRefs && (!who.authorized || tx != nil && c.kind != "delivery") {
		http.Error(w, missing, 404)
		return
	}
	if tx != nil {
		if status := c.apply(ctx, q, s, who, view, issue); status != 0 {
			http.Error(w, "delivery not saved", status)
			return
		}
		view, err = current(ctx, q, issue, s)
		if err != nil || tx.Commit(ctx) != nil {
			http.Error(w, "delivery unavailable", 500)
			return
		}
	}
	view.CanAccept = view.priorReview(ctx, a.Queries, issue, who).Valid
	if view.requiredTrack != "" && who.authorized && !view.obsolete {
		ids := make([]pgtype.UUID, 0, len(who.hidden))
		for value := range who.hidden {
			if hid, e := util.ParseUUID(value); e == nil {
				ids = append(ids, hid)
			}
		}
		visible, e := a.Queries.LatestVisibleRunDelivery(ctx, db.LatestVisibleRunDeliveryParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, HiddenAgentIds: ids})
		if e == nil && visible == view.latestTask {
			view.RequiredTrack = view.requiredTrack
		}
	}
	view.CanCheck = view.checkAllowed(who)
	view.CanEdit = who.authorized && view.Acceptance != "accepted" && !view.obsolete
	view.CanReceive = !view.ScopeChanged && view.CanEdit && view.independent(who.id) && view.Receipt == nil
	view.CanReview = who.reviewer && view.ready(who.id) && a.Final(ctx, a.Queries, issue)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(view)
}
