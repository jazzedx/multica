// Package rundelivery binds evidence and its independent decisions to a
// visible issue run. It never schedules work or changes a task's outcome.
package rundelivery

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/redact"
)

type scope = db.GetCurrentRunDeliveryParams
type material struct {
	Change         *changeSet `json:"change,omitempty"`
	DeliveredScope string     `json:"delivered_scope"`
	RemainingScope string     `json:"remaining_scope"`
	NextAction     string     `json:"next_action"`
	BlockingReason string     `json:"blocking_reason"`
	HandoffOwner   string     `json:"handoff_owner"`
	ArtifactRefs   []string   `json:"artifact_refs"`
}

type storedMaterial struct {
	FeedbackIDs []pgtype.UUID `json:"feedback_ids"`
	material
	DescriptionRevision int64 `json:"description_revision"`
}
type decision struct {
	Decision string `json:"decision"`
	Reason   string `json:"reason"`
}

type metadata struct {
	AuthorID   string    `json:"author_id"`
	AuthorType string    `json:"author_type"`
	CreatedAt  time.Time `json:"created_at"`
}
type delivery struct {
	material
	metadata
}
type receipt struct {
	decision
	metadata
	Revision int64 `json:"revision"`
}
type state struct {
	UpdatedAt     *time.Time `json:"updated_at,omitempty"`
	CanAccept     bool       `json:"can_accept"`
	RequiredTrack string     `json:"required_track,omitempty"`
	missingRefs   bool
	latestTask    pgtype.UUID
	obsolete      bool
	requiredTrack string
	Checks        map[string]verified `json:"checks,omitempty"`
	PendingCheck  string              `json:"pending_check,omitempty"`
	CanCheck      bool                `json:"can_check"`
	ScopeChanged  bool                `json:"scope_changed"`
	IssueRevision int64               `json:"issue_revision"`
	RunID         string              `json:"run_id"`
	Revision      int64               `json:"revision"`
	Delivery      *delivery           `json:"delivery"`
	Receipt       *receipt            `json:"receipt"`
	Acceptance    string              `json:"acceptance"`
	CanEdit       bool                `json:"can_edit"`
	CanReceive    bool                `json:"can_receive"`
	CanReview     bool                `json:"can_review"`
	reviewed      bool
}
type signoff struct {
	Reference           pgtype.UUID `json:"reference"`
	Reason              string      `json:"reason,omitempty"`
	Decision            string      `json:"decision"`
	DescriptionRevision int64       `json:"description_revision"`
	StatusChangedAt     time.Time   `json:"status_changed_at"`
}

var errUnavailable = errors.New("delivery evidence unavailable")
var unsafeText = regexp.MustCompile(`(?i)(?:[a-z]:[\\/]|/(?:home|root|users|var|data|tmp|mnt|opt|private)/|<\s*/?(?:thinking|analysis|think)\b|(?:bearer|basic)\s+\S+|(?:token|password|secret|api[_-]?key)\s*[:=]|[[:alnum:]_.+-]+@[[:alnum:].-]+\.[a-z]{2,})`)

func clean(s *string, max int) bool {
	*s = strings.TrimSpace(*s)
	return !strings.ContainsRune(*s, 0) && utf8.RuneCountInString(*s) <= max && !unsafeText.MatchString(*s) && redact.Comment(*s) == *s
}
func (m *material) valid() bool {
	return m.Change.valid() && clean(&m.DeliveredScope, 4000) && m.DeliveredScope != "" && clean(&m.NextAction, 2000) && m.NextAction != "" &&
		clean(&m.RemainingScope, 4000) && clean(&m.BlockingReason, 2000) && clean(&m.HandoffOwner, 200) && len(m.ArtifactRefs) <= 20
}
func (d *decision) valid() bool {
	return (d.Decision == "received" || d.Decision == "returned") && clean(&d.Reason, 2000) && d.Reason != ""
}
func (m *material) visible(ctx context.Context, q *db.Queries, s scope) bool {
	if len(m.ArtifactRefs) == 0 {
		return true
	}
	ids := make([]pgtype.UUID, 0, len(m.ArtifactRefs))
	for _, ref := range m.ArtifactRefs {
		id, err := util.ParseUUID(ref)
		if err != nil {
			return false
		}
		ids = append(ids, id)
	}
	n, err := q.CheckRunDeliveryAttachments(ctx, db.CheckRunDeliveryAttachmentsParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, Ids: ids})
	return err == nil && n == int64(len(ids))
}

func current(ctx context.Context, q *db.Queries, issue db.Issue, s scope) (state, error) {
	view := state{IssueRevision: issue.Revision, RunID: util.UUIDToString(s.TaskID), Acceptance: "pending"}
	rows, err := q.GetCurrentRunDelivery(ctx, s)
	if err != nil {
		return view, err
	}
	var proof signoff
	var feedback []pgtype.UUID
	for _, r := range rows {
		view.Revision = r.Revision
		if view.UpdatedAt == nil || r.CreatedAt.Time.After(*view.UpdatedAt) {
			view.UpdatedAt = &r.CreatedAt.Time
		}
		meta := metadata{AuthorID: util.UUIDToString(r.AuthorID), AuthorType: r.AuthorType, CreatedAt: r.CreatedAt.Time}
		switch r.Kind {
		case "delivery":
			var m storedMaterial
			if json.Unmarshal(r.Payload, &m) != nil || !m.valid() {
				return view, errUnavailable
			}
			feedback = append([]pgtype.UUID{}, m.FeedbackIDs...)
			view.Delivery = &delivery{material: m.material, metadata: meta}
			view.missingRefs = !m.visible(ctx, q, s)
			if view.missingRefs {
				view.Delivery.material = material{}
			}
			view.ScopeChanged = view.missingRefs || m.DescriptionRevision != issue.DescriptionRevision
		case "receipt":
			d := &receipt{metadata: meta, Revision: r.Revision}
			if json.Unmarshal(r.Payload, &d.decision) != nil || !d.valid() {
				return view, errUnavailable
			}
			view.Receipt = d
		case "technical", "release", "online":
			var check verification
			if json.Unmarshal(r.Payload, &check) != nil || !check.valid() || check.Stage != r.Kind || r.AuthorType != "member" {
				return view, errUnavailable
			}
			if view.Checks == nil {
				view.Checks = make(map[string]verified)
			}
			view.Checks[check.Stage] = verified{verification: check, metadata: meta}
		case "review":
			if json.Unmarshal(r.Payload, &proof) != nil {
				return view, errUnavailable
			}
			view.reviewed = true
		}
	}
	latest, err := q.RunDeliveryBaseline(ctx, db.RunDeliveryBaselineParams{WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, TaskID: s.TaskID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return view, err
	}
	if err == nil {
		view.requiredTrack = latest.Track
		view.latestTask = latest.TaskID
		view.obsolete = latest.TaskID != s.TaskID && (view.Delivery != nil || !latest.CanSupersede) || latest.TaskID == s.TaskID && latest.Revision != view.Revision
	}
	if view.ScopeChanged || view.obsolete {
		view.Receipt = nil
		view.Checks = nil
	}
	view.PendingCheck = view.pendingCheck()
	if view.received() && view.reviewed && view.PendingCheck == "" {
		if proof.Decision == "return" {
			view.Acceptance = "returned"
		}
		if proof.Decision == "approve" && issue.Status == "done" && proof.DescriptionRevision == issue.DescriptionRevision &&
			proof.StatusChangedAt.Equal(issue.StatusChangedAt.Time) {
			since := view.Receipt.CreatedAt
			if online, ok := view.Checks["online"]; ok && online.CreatedAt.After(since) {
				since = online.CreatedAt
			}
			pending, err := q.RunDeliveryVerificationPending(ctx, db.RunDeliveryVerificationPendingParams{
				WorkspaceID: s.WorkspaceID, IssueID: s.IssueID, ExpectedIds: feedback, ReceivedAt: pgtype.Timestamptz{Time: since, Valid: true}})
			if err != nil {
				return view, err
			}
			if !pending {
				view.Acceptance = "accepted"
			}
		}
	}
	return view, nil
}

func (v state) received() bool {
	return v.Delivery != nil && v.Receipt != nil && v.Receipt.Decision == "received" && v.Receipt.Revision == v.Revision
}
func (v state) independent(id pgtype.UUID) bool {
	return v.Delivery != nil && v.Delivery.AuthorID != util.UUIDToString(id)
}
func (v state) ready(id pgtype.UUID) bool {
	return v.received() && !v.reviewed && v.independent(id) && v.pendingCheck() == ""
}

func (v state) hidden(hidden map[string]struct{}) bool {
	if v.Delivery != nil && v.Delivery.AuthorType == "agent" {
		if _, denied := hidden[v.Delivery.AuthorID]; denied {
			return true
		}
	}
	if v.Receipt != nil && v.Receipt.AuthorType == "agent" {
		if _, denied := hidden[v.Receipt.AuthorID]; denied {
			return true
		}
	}
	return false
}
