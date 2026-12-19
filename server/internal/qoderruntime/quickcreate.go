package qoderruntime

import (
	"context"
	"errors"
	"net/http"

	"github.com/multica-ai/multica/server/internal/quickcreate"
)

// The embedded request keeps the existing journal fields flat.
type quickCreate struct {
	quickcreate.Request
	// Submitted is saved before the create request so a retry after a lost
	// response can recognize its own issue in the duplicate-title guard.
	Submitted bool `json:"submitted,omitempty"`
	Created   bool `json:"created,omitempty"`
	// The task credential is never persisted; after a restart it is gone and
	// the run fails instead of creating the issue.
	token string
}

func prepareQuickCreate(t *claimedTask, r *run) *run {
	qc := &quickCreate{
		Request: quickcreate.Request{
			Priority:         t.QuickCreatePriority,
			DueDate:          t.QuickCreateDueDate,
			AttachmentIDs:    t.QuickCreateAttachmentIDs,
			ProjectID:        t.ProjectID,
			ParentIssueID:    t.ParentIssueID,
			Prompt:           t.QuickCreatePrompt,
			HasSourceContext: len(t.QuickCreateSourceContext) > 0,
		},
		token: t.AuthToken,
	}
	qc.Prepare()
	switch {
	case t.SquadID != "":
		qc.AssigneeType, qc.AssigneeID = "squad", t.SquadID
	case t.Agent != nil && t.Agent.ID != "":
		qc.AssigneeType, qc.AssigneeID = "agent", t.Agent.ID
	}
	r.QuickCreate = qc

	r.Prompt = qc.DraftPrompt(t.QuickCreateSourceContext, t.ProjectTitle)
	return r
}

// createQuickIssue turns the agent's draft into an issue. Definite failures
// finalize the run as failed; transient errors are returned for a retry.
func (b *Bridge) createQuickIssue(ctx context.Context, r *run) error {
	qc := r.QuickCreate
	fail := func(reason string) error {
		r.Outcome, r.Failure = "failed", reason
		return b.persist()
	}
	if qc.token == "" {
		if qc.Submitted {
			// The create request may have reached Multica before the restart.
			return fail("the Qoder bridge restarted while creating the issue; check whether it was created before retrying quick-create")
		}
		return fail("the Qoder bridge restarted before the issue was created; retry quick-create")
	}
	draft, err := quickcreate.ParseDraft(r.Output)
	if err != nil {
		return fail(err.Error())
	}
	body := qc.Body(r.TaskID, draft)
	retry := qc.Submitted
	qc.Submitted = true
	if err := b.persist(); err != nil {
		return err
	}
	taskAPI := *b.multica
	taskAPI.token = qc.token
	var created struct {
		Identifier string `json:"identifier"`
	}
	err = taskAPI.call(ctx, http.MethodPost, "/api/issues", body, &created)
	var rejected *apiError
	switch {
	case err == nil:
		r.Output = "Created issue " + created.Identifier + ": " + draft.Title
	case retry && errors.As(err, &rejected) && rejected.Status == http.StatusConflict && rejected.Code == "active_duplicate_issue":
		// The earlier request most likely created the issue but its response
		// was lost. Only the duplicate-title conflict qualifies; the server's
		// completion handler still locates the issue by origin_id, so a
		// same-titled issue from someone else is reported as not found.
		r.Output = "Created issue: " + draft.Title
	case definitelyRejected(err):
		return fail("Multica rejected the issue: " + err.Error())
	default:
		return err
	}
	qc.Created = true
	return b.persist()
}
