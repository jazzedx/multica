package handler

import (
	"context"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"net/http"

	"github.com/multica-ai/multica/server/internal/custom/rundelivery"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) RunDelivery(w http.ResponseWriter, r *http.Request) {
	rundelivery.Access{
		Queries: h.Queries, Begin: h.TxStarter.Begin, Load: h.loadIssueForUser, Member: h.requireWorkspaceMember,
		Hidden: h.issueWorkHiddenAgents, Visible: h.requireTaskVisible, Actor: h.resolveActor, Machine: actsAsAgent,
		Invoke: h.canInvokeAgent, Review: reviewAllowed, Final: func(ctx context.Context, q *db.Queries, i db.Issue) bool {
			next, _, err := issueReviewTargets(ctx, q, i)
			return err == nil && next != nil && next.Status == "done" && !next.Handoff
		},
	}.Serve(w, r)
}

func (h *Handler) deliveryReviewAccess() rundelivery.ReviewAccess {
	return rundelivery.ReviewAccess{Restricted: h.restrictedAgentIDs, Copies: h.personalCopyIDs,
		Project: func(ctx context.Context, q *db.Queries, m db.Member, id pgtype.UUID) bool {
			hidden, err := projectaccess.ForMember(ctx, q, m)
			return err == nil && hidden.CanSeeProject(id)
		}}
}
