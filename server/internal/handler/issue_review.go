package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/rundelivery"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

type reviewReply struct {
	ID        string `json:"id"`
	Revision  int64  `json:"revision"`
	AuthorID  string `json:"author_id"`
	UpdatedAt string `json:"updated_at"`
	Excerpt   string `json:"excerpt"`
	Truncated bool   `json:"truncated"`
}

type reviewDecision struct {
	Decision      string `json:"decision"`
	Note          string `json:"note,omitempty"`
	Status        string `json:"status"`
	ReplyID       string `json:"reply_id,omitempty"`
	ReplyRevision int64  `json:"reply_revision,omitempty"`
}

type reviewEntry struct {
	reviewDecision
	ID         string `json:"id"`
	ReviewerID string `json:"reviewer_id"`
	CreatedAt  string `json:"created_at"`
}

type reviewTarget struct {
	Status  string `json:"status"`
	Handoff bool   `json:"handoff"`
}

type issueReviewResponse struct {
	Revision      int64         `json:"revision"`
	Reply         *reviewReply  `json:"reply"`
	History       []reviewEntry `json:"history"`
	RecordedSteps []string      `json:"recorded_steps"`
	Approve       *reviewTarget `json:"approve"`
	Return        *reviewTarget `json:"return"`
}

type issueReviewRequest struct {
	rundelivery.Binding
	reviewDecision
	ExpectedRevision         int64 `json:"expected_revision"`
	StopPreviousAssigneeRuns bool  `json:"stop_previous_assignee_runs,omitempty"`
	SuppressRun              bool  `json:"suppress_run,omitempty"`
	Handoff                  bool  `json:"handoff"`
}

type issueReviewWrite struct {
	access   rundelivery.ReviewAccess
	binding  rundelivery.Binding
	decision reviewDecision
	actorID  pgtype.UUID
	source   db.LatestIssueReviewReplyParams
	activity db.ActivityLog
}

func reviewAllowed(issue db.Issue, member db.Member) bool {
	if issue.Status != issuestatus.InReview || issue.TriageState.Valid || projectaccess.IsGuestRole(member.Role) {
		return false
	}
	if projectaccess.IsManagerRole(member.Role) {
		return true
	}
	// Use the same accountable person as the personal review queue.
	if issue.AssigneeType.String == "member" && issue.AssigneeID.Valid {
		return issue.AssigneeID == member.UserID
	}
	if issue.RequesterUserID.Valid {
		return issue.RequesterUserID == member.UserID
	}
	return issue.CreatorType == "member" && issue.CreatorID == member.UserID
}

func (h *Handler) reviewContext(w http.ResponseWriter, r *http.Request, issue db.Issue) (db.Member, db.LatestIssueReviewReplyParams, bool) {
	workspaceID := uuidToString(issue.WorkspaceID)
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "issue not found")
	source := db.LatestIssueReviewReplyParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID}
	if !ok {
		return member, source, false
	}
	actor, _ := h.resolveActor(r, requestUserID(r), workspaceID)
	if actsAsAgent(r, actor) {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return member, source, false
	}
	hidden, ok := h.issueWorkHiddenAgents(w, r, workspaceID, member.Role)
	if !ok {
		return member, source, false
	}
	source.HiddenAgentIds = make([]pgtype.UUID, 0, len(hidden))
	for id := range hidden {
		source.HiddenAgentIds = append(source.HiddenAgentIds, parseUUID(id))
	}
	return member, source, true
}

func issueReviewTargets(ctx context.Context, q *db.Queries, issue db.Issue) (*reviewTarget, *reviewTarget, error) {
	def, _, err := issueworkflow.ForProject(ctx, q, issue.WorkspaceID, issue.ProjectID)
	if err != nil {
		return nil, nil, err
	}
	if def == nil {
		base, err := issueworkflow.DefaultFor(ctx, q, issue.WorkspaceID)
		if err != nil {
			return nil, nil, err
		}
		def = &base
	}
	next, back := def.ReviewTargets(func(key string) string { return issuestatus.Effective(ctx, q, issue.WorkspaceID, key) })
	target := func(status string) *reviewTarget {
		step, found := def.Step(status)
		if status == "" || !found {
			return nil
		}
		return &reviewTarget{Status: status, Handoff: issue.ProjectID.Valid && step.HandsOff()}
	}
	return target(next), target(back), nil
}

func reviewReadError(w http.ResponseWriter, err error) {
	slog.Warn("issue review unavailable", "error", err)
	writeError(w, http.StatusInternalServerError, "issue review unavailable")
}

func (h *Handler) GetIssueReview(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	member, source, ok := h.reviewContext(w, r, issue)
	if !ok {
		return
	}
	response := issueReviewResponse{Revision: issue.Revision, History: []reviewEntry{}}
	if issue.Status == issuestatus.InReview {
		reply, err := h.Queries.LatestIssueReviewReply(r.Context(), source)
		switch {
		case err == nil:
			response.Reply = &reviewReply{ID: uuidToString(reply.ID), Revision: reply.Revision, AuthorID: uuidToString(reply.AuthorID), UpdatedAt: timestampToString(reply.UpdatedAt), Excerpt: reply.Excerpt, Truncated: reply.Truncated}
		case !errors.Is(err, pgx.ErrNoRows):
			reviewReadError(w, err)
			return
		}
		if reviewAllowed(issue, member) {
			response.Approve, response.Return, err = issueReviewTargets(r.Context(), h.Queries, issue)
			if err != nil {
				reviewReadError(w, err)
				return
			}
		}
	}
	steps, err := h.Queries.RecordedReviewSteps(r.Context(), db.RecordedReviewStepsParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		reviewReadError(w, err)
		return
	}
	response.RecordedSteps = append([]string{}, steps...)
	past, err := h.Queries.ListIssueReviewHistory(r.Context(), db.ListIssueReviewHistoryParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		reviewReadError(w, err)
		return
	}
	for _, row := range past {
		entry := reviewEntry{ID: uuidToString(row.ID), ReviewerID: uuidToString(row.ActorID), CreatedAt: timestampToString(row.CreatedAt)}
		if err := json.Unmarshal(row.Details, &entry.reviewDecision); err != nil {
			reviewReadError(w, err)
			return
		}
		response.History = append(response.History, entry)
	}
	writeJSON(w, http.StatusOK, response)
}

// Keep a separate route. An older server must fail the whole request rather
// than accepting a plain status update and silently dropping a review.
func (h *Handler) ReviewIssue(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	h.updateIssue(w, r, true)
}

func (h *Handler) parseIssueReview(w http.ResponseWriter, r *http.Request, issue db.Issue, body []byte) (*issueReviewWrite, UpdateIssueRequest, bool) {
	var req issueReviewRequest
	var update UpdateIssueRequest
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if !utf8.Valid(body) || dec.Decode(&req) != nil || dec.Decode(&struct{}{}) != io.EOF || req.ExpectedRevision < 1 ||
		(req.Decision != "approve" && req.Decision != "return") || req.Status == "" {
		writeError(w, http.StatusBadRequest, "invalid review request")
		return nil, update, false
	}
	req.Note = strings.TrimSpace(req.Note)
	if (req.Decision == "return" && req.Note == "") || utf8.RuneCountInString(req.Note) > 1000 || strings.ContainsRune(req.Note, 0) {
		writeError(w, http.StatusBadRequest, "provide a reason for a return; use at most 1000 characters")
		return nil, update, false
	}
	member, source, ok := h.reviewContext(w, r, issue)
	if !ok {
		return nil, update, false
	}
	if req.ExpectedRevision != issue.Revision {
		writeRevisionConflict(w, "issue", issue.ID, req.ExpectedRevision, issue.Revision)
		return nil, update, false
	}
	if !reviewAllowed(issue, member) {
		writeError(w, http.StatusForbidden, "review requires the reviewer or a workspace manager")
		return nil, update, false
	}
	approve, sendBack, err := issueReviewTargets(r.Context(), h.Queries, issue)
	if err != nil {
		reviewReadError(w, err)
		return nil, update, false
	}
	target := approve
	if req.Decision == "return" {
		target = sendBack
	}
	if target == nil || target.Status != req.Status || target.Handoff != req.Handoff || !req.Binding.Allows(target.Handoff, req.SuppressRun) {
		writeError(w, http.StatusConflict, "review workflow has changed")
		return nil, update, false
	}
	update = UpdateIssueRequest{Status: &req.Status, ExpectedRevision: &req.ExpectedRevision, HandoffNote: req.Note,
		StopPreviousAssigneeRuns: req.StopPreviousAssigneeRuns && req.Handoff, SuppressRun: req.SuppressRun}
	return &issueReviewWrite{access: h.deliveryReviewAccess(), binding: req.Binding, decision: req.reviewDecision, actorID: member.UserID, source: source}, update, true
}

// Called after the issue write while its row lock is still held. Re-check
// the exact evidence the reviewer saw, including an absent reply. An edited
// reply, deleted comment or failed history insert rolls back the status too.
func (review *issueReviewWrite) record(ctx context.Context, q *db.Queries, before, after db.Issue) error {
	reply, err := q.LatestIssueReviewReply(ctx, review.source)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	id := ""
	if reply.ID.Valid {
		id = uuidToString(reply.ID)
	}
	if id != review.decision.ReplyID || reply.Revision != review.decision.ReplyRevision {
		return errIssueFieldConflict
	}
	details, err := json.Marshal(review.decision)
	if err != nil {
		return err
	}
	review.activity, err = q.CreateActivity(ctx, db.CreateActivityParams{
		ID: dbid.NewV7(), WorkspaceID: review.source.WorkspaceID, IssueID: review.source.IssueID,
		ActorType: strToText("member"), ActorID: review.actorID, Action: "issue_reviewed", Details: details,
	})
	if err != nil {
		return err
	}
	return review.binding.Bind(ctx, q, before, after, review.source, review.activity, review.decision.Decision, review.decision.Note, reviewAllowed, review.access, errIssueFieldConflict)
}
