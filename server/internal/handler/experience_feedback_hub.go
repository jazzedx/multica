package handler

import (
	"context"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// defaultExperienceFeedbackHubSlug is the workspace every experience feedback
// is stored in unless the deployment configures another one through
// EXPERIENCE_FEEDBACK_HUB_WORKSPACE_SLUG.
const defaultExperienceFeedbackHubSlug = "vertex-ai"

// experienceFeedbackHubWorkspace resolves the hub workspace that stores every
// experience feedback. It returns false when the configured slug (or the
// default) does not name an existing workspace; callers then fall back to the
// workspace-scoped behaviour they had before the hub existed.
func (h *Handler) experienceFeedbackHubWorkspace(ctx context.Context) (db.Workspace, bool) {
	slug := strings.TrimSpace(h.cfg.ExperienceFeedbackHubSlug)
	if slug == "" {
		slug = defaultExperienceFeedbackHubSlug
	}
	ws, err := h.Queries.GetWorkspaceBySlug(ctx, slug)
	if err != nil || !ws.ID.Valid {
		return db.Workspace{}, false
	}
	return ws, true
}

// experienceFeedbackAccess is the viewer's standing over experience feedback
// for one request. Requests still arrive scoped to the workspace in the URL
// (requestWS), while the rows live in the hub (storageWS).
type experienceFeedbackAccess struct {
	requestWS   pgtype.UUID
	storageWS   pgtype.UUID
	viewerID    string
	hubEnabled  bool
	isHub       bool
	isHubMember bool
}

// experienceFeedbackAccessFor computes the viewer's standing for a request.
// Without a resolvable hub every member manages the workspace's own feedback,
// which is exactly the pre-hub behaviour.
func (h *Handler) experienceFeedbackAccessFor(r *http.Request, requestWS pgtype.UUID, viewerID string) experienceFeedbackAccess {
	acc := experienceFeedbackAccess{
		requestWS:   requestWS,
		storageWS:   requestWS,
		viewerID:    viewerID,
		isHub:       true,
		isHubMember: true,
	}
	hub, ok := h.experienceFeedbackHubWorkspace(r.Context())
	if !ok {
		return acc
	}
	acc.hubEnabled = true
	acc.storageWS = hub.ID
	acc.isHub = hub.ID == requestWS
	acc.isHubMember = acc.isHub
	if !acc.isHub {
		acc.isHubMember = h.feedbackWorkspaceMember(r, hub.ID)
	}
	return acc
}

// A cross-workspace feedback does not extend the scope of a machine or
// workspace-bound credential. Check membership again in the target workspace.
func (h *Handler) feedbackWorkspaceMember(r *http.Request, ws pgtype.UUID) bool {
	id := uuidToString(ws)
	if !ws.Valid || isMachineCredentialActor(r) || patBoundToOtherWorkspace(r, id) {
		return false
	}
	member, err := h.getWorkspaceMember(r.Context(), requestUserID(r), id)
	return err == nil && !projectaccess.IsGuestRole(member.Role)
}

// canManage reports whether the viewer may accept, assign, move, link or hand
// over feedback. Only hub members may.
func (a experienceFeedbackAccess) canManage() bool { return a.isHubMember }

// canSee reports whether the viewer may read this row: hub members see every
// feedback in the hub, everyone else sees feedback sourced from their own
// workspace plus what they reported themselves.
func (a experienceFeedbackAccess) canSee(row db.ExperienceFeedback) bool {
	if a.isHubMember {
		return true
	}
	if uuidToString(row.ReporterUserID) == a.viewerID {
		return true
	}
	return row.SourceWorkspaceID.Valid && row.SourceWorkspaceID == a.requestWS
}

// canEdit reports whether the viewer may edit or delete this row: hub members
// any row, everyone else only what they reported.
func (a experienceFeedbackAccess) canEdit(row db.ExperienceFeedback) bool {
	if a.isHubMember {
		return true
	}
	return uuidToString(row.ReporterUserID) == a.viewerID
}

// canVerify reports whether the viewer may pass or reject this feedback at the
// verification step: hub members any feedback, everyone else only their own.
func (a experienceFeedbackAccess) canVerify(row db.ExperienceFeedback) bool {
	return a.canEdit(row)
}

// experienceFeedbackVerifyTransitions is the subset of transitions a reporter
// outside the hub may still perform: the verification decision on their own
// feedback.
func experienceFeedbackVerifyTransitions() []ExperienceFeedbackTransitionOption {
	return []ExperienceFeedbackTransitionOption{
		{ToStatus: "closed", Action: "verify_pass"},
		{ToStatus: "in_progress", Action: "verify_reject"},
	}
}

// publishExperienceFeedbackChange notifies viewers on both the request
// workspace and the hub that stores the row, since a page open in either
// place shows the feedback.
func (h *Handler) publishExperienceFeedbackChange(requestWorkspaceID string, storageWS pgtype.UUID) {
	h.publishFeedbackChange(requestWorkspaceID)
	if s := uuidToString(storageWS); s != "" && s != requestWorkspaceID {
		h.publishFeedbackChange(s)
	}
}
