package handler

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// deliveryCategoryIDs is the v4 prototype's group list plus the empty string
// for 未分组. It mirrors the CHECK on delivery_package.category_id: the DB is
// the boundary, this slice is what turns a bad value into a 400 instead of a
// constraint violation surfacing as a 500.
var deliveryCategoryIDs = []string{"", "pipeline", "product", "delivery", "toolkit"}

// deliveryFieldMaxLen matches the char_length CHECKs on the two free-text
// columns, so an over-long value is a named 400 rather than a constraint error.
const deliveryFieldMaxLen = 500

// DeliveryPackageResponse is one project's hand-filled delivery fields, or null
// when the project has none yet. Position and timestamps ride along so the
// client can key and sort without a second request.
type DeliveryPackageResponse struct {
	CategoryID       string `json:"category_id"`
	DeliveryArtifact string `json:"delivery_artifact"`
	DeliveryTarget   string `json:"delivery_target"`
	Position         int32  `json:"position"`
	CreatedAt        string `json:"created_at"`
	UpdatedAt        string `json:"updated_at"`
}

// ProjectDeliveryAction points at an open issue in a project the viewer can read.
type ProjectDeliveryAction struct {
	ID           string  `json:"id"`
	Title        string  `json:"title"`
	Kind         string  `json:"kind"`
	AssigneeType *string `json:"assignee_type"`
	AssigneeID   *string `json:"assignee_id"`
}

// ProjectDeliveryHealth distinguishes a failed read from a healthy project.
type ProjectDeliveryHealth struct {
	Unavailable   bool                   `json:"unavailable,omitempty"`
	AwaitingMe    int64                  `json:"awaiting_me"`
	Next          *ProjectDeliveryAction `json:"next,omitempty"`
	FailedIssues  int64                  `json:"failed_issues"`
	BlockedIssues int64                  `json:"blocked_issues"`
}

// DeliveryRowResponse mirrors GET /api/projects' ProjectResponse under
// "project" on purpose: the delivery table shows the same progress, dates and
// lead, and two shapes for one project would drift.
type DeliveryRowResponse struct {
	Project  ProjectResponse          `json:"project"`
	Delivery *DeliveryPackageResponse `json:"delivery"`
	Health   ProjectDeliveryHealth    `json:"health"`
	// CanEdit is the server's own answer for this row at request time. The
	// client greys out from it but never relies on it: every write re-runs
	// canEditDelivery.
	CanEdit bool `json:"can_edit"`
}

type updateDeliveryPackageRequest struct {
	CategoryID       string `json:"category_id"`
	DeliveryArtifact string `json:"delivery_artifact"`
	DeliveryTarget   string `json:"delivery_target"`
}

func deliveryPackageToResponse(p db.DeliveryPackage) *DeliveryPackageResponse {
	return &DeliveryPackageResponse{
		CategoryID:       p.CategoryID,
		DeliveryArtifact: p.DeliveryArtifact,
		DeliveryTarget:   p.DeliveryTarget,
		Position:         p.Position,
		CreatedAt:        timestampToString(p.CreatedAt),
		UpdatedAt:        timestampToString(p.UpdatedAt),
	}
}

// canEditDelivery decides a row's writability: workspace owner/admin, the
// human who created the project, or the human it is assigned to. A project led
// by an agent, with no lead at all, or created by an agent stays writable by
// its creator and owner/admin only (HLD 决策 3 / 需求收口 §2).
func canEditDelivery(member db.Member, project ProjectResponse) bool {
	if projectaccess.IsGuestRole(member.Role) {
		return false
	}
	if projectaccess.IsManagerRole(member.Role) {
		return true
	}
	userID := uuidToString(member.UserID)
	return isMemberActor(project.CreatorType, project.CreatorID, userID) ||
		isMemberActor(project.LeadType, project.LeadID, userID)
}

// isMemberActor reports whether the actor is this member. An agent actor, or a
// missing one, never matches: only a human can be the caller.
func isMemberActor(actorType, actorID *string, userID string) bool {
	return actorType != nil && *actorType == "member" && actorID != nil && *actorID == userID
}

// deliveryHiddenAgents lists the agents whose runs the caller may not see, as
// the workbench does. Never nil: ANY over a NULL array would hide every run.
func (h *Handler) deliveryHiddenAgents(w http.ResponseWriter, r *http.Request, workspaceID, role string) ([]pgtype.UUID, bool) {
	restricted, ok := h.dashboardRestrictedAgents(w, r, workspaceID, role)
	if !ok {
		return nil, false
	}
	out := make([]pgtype.UUID, 0, len(restricted))
	for agentID := range restricted {
		out = append(out, parseUUID(agentID))
	}
	return out, true
}

// Health is read once for all visible projects. A failed read is not a zero.
func (h *Handler) loadDeliveryHealthMap(
	ctx context.Context,
	workspaceID, viewerID pgtype.UUID,
	projectIDs, hiddenAgentIDs []pgtype.UUID,
) map[string]ProjectDeliveryHealth {
	out := make(map[string]ProjectDeliveryHealth, len(projectIDs))
	if len(projectIDs) == 0 {
		return out
	}
	keys := h.projectStatusKeySets(ctx, workspaceID)
	rows, err := h.Queries.ListProjectDeliveryHealth(ctx, db.ListProjectDeliveryHealthParams{
		ViewerID:           viewerID,
		WorkspaceID:        workspaceID,
		ProjectIds:         projectIDs,
		TerminalStatusKeys: keys.terminal,
		StartedStatusKeys:  keys.started,
		HiddenAgentIds:     hiddenAgentIDs,
	})
	if err != nil {
		slog.Warn("load project delivery health failed",
			"workspace_id", uuidToString(workspaceID), "error", err)
		for _, id := range projectIDs {
			out[uuidToString(id)] = ProjectDeliveryHealth{Unavailable: true}
		}
		return out
	}
	for _, row := range rows {
		out[uuidToString(row.ProjectID)] = ProjectDeliveryHealth{
			AwaitingMe: row.AwaitingMe,
			Next: &ProjectDeliveryAction{ID: uuidToString(row.ID), Title: row.Title, Kind: row.Kind,
				AssigneeType: textToPtr(row.AssigneeType), AssigneeID: uuidToPtr(row.AssigneeID)},
			FailedIssues:  row.FailedIssueCount,
			BlockedIssues: row.BlockedIssueCount,
		}
	}
	return out
}

// ListDeliveryPackages answers the delivery board: every project the caller may
// see, each with its optional delivery record and its task health. The left
// side is the project list, so a project with no delivery record still gets a
// row, and an orphaned delivery record (its project deleted) can never appear.
func (h *Handler) ListDeliveryPackages(w http.ResponseWriter, r *http.Request) {
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}

	// No query string: filtering, sorting and the KPI cells all run on the
	// client over one fetch. Server-side paging would fight "the KPI cells
	// follow the current filter", and a workspace holds hundreds of projects,
	// not thousands.
	resp, ok := h.listVisibleProjectResponses(w, r, workspaceID, wsUUID, projectListQuery{
		sort: "created_at",
		desc: true,
	})
	if !ok {
		return
	}

	packages, err := h.Queries.ListDeliveryPackagesByWorkspace(r.Context(), wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list delivery packages")
		return
	}
	byProject := make(map[string]db.DeliveryPackage, len(packages))
	for _, p := range packages {
		byProject[uuidToString(p.ProjectID)] = p
	}

	projectIDs := make([]pgtype.UUID, 0, len(resp))
	for _, pr := range resp {
		id, err := util.ParseUUID(pr.ID)
		if err != nil {
			continue
		}
		projectIDs = append(projectIDs, id)
	}
	hiddenAgents, ok := h.deliveryHiddenAgents(w, r, workspaceID, member.Role)
	if !ok {
		return
	}
	health := h.loadDeliveryHealthMap(r.Context(), wsUUID, member.UserID, projectIDs, hiddenAgents)

	items := make([]DeliveryRowResponse, 0, len(resp))
	for _, pr := range resp {
		row := DeliveryRowResponse{
			Project: pr,
			Health:  health[pr.ID],
			CanEdit: canEditDelivery(member, pr),
		}
		if p, found := byProject[pr.ID]; found {
			row.Delivery = deliveryPackageToResponse(p)
		}
		items = append(items, row)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

// UpdateDeliveryPackage saves one project's delivery fields as a whole row.
// The first save on a project with no record creates it, so the UI never has to
// create-then-update and leave a half-filled row in between.
func (h *Handler) UpdateDeliveryPackage(w http.ResponseWriter, r *http.Request) {
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	projectUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "projectId"), "project id")
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}

	// A project in another workspace answers like a missing one: a caller must
	// not be able to tell "exists elsewhere" from "does not exist".
	project, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
		ID: projectUUID, WorkspaceID: wsUUID,
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "project not found")
		return
	}
	if !h.requireProjectVisible(w, r, workspaceID, project.ID, http.StatusNotFound, "project not found") {
		return
	}

	projectResp := projectToResponse(project)
	h.fillProjectIssueStats(r.Context(), &projectResp, project)

	if !canEditDelivery(member, projectResp) {
		writeError(w, http.StatusForbidden, "insufficient permissions")
		return
	}

	bodyBytes, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<10))
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to read request body")
		return
	}
	var req updateDeliveryPackageRequest
	if err := json.Unmarshal(bodyBytes, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if msg := validateDeliveryPackageRequest(req); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	hiddenAgents, ok := h.deliveryHiddenAgents(w, r, workspaceID, member.Role)
	if !ok {
		return
	}

	pkg, err := h.Queries.UpsertDeliveryPackage(r.Context(), db.UpsertDeliveryPackageParams{
		WorkspaceID:      wsUUID,
		ProjectID:        projectUUID,
		CategoryID:       req.CategoryID,
		DeliveryArtifact: req.DeliveryArtifact,
		DeliveryTarget:   req.DeliveryTarget,
	})
	if err != nil {
		slog.Warn("upsert delivery package failed",
			append(logger.RequestAttrs(r), "workspace_id", workspaceID, "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to update delivery package")
		return
	}

	row := DeliveryRowResponse{
		Project:  projectResp,
		Delivery: deliveryPackageToResponse(pkg),
		CanEdit:  true,
	}
	if health, found := h.loadDeliveryHealthMap(r.Context(), wsUUID, member.UserID, []pgtype.UUID{project.ID}, hiddenAgents)[projectResp.ID]; found {
		row.Health = health
	}
	writeJSON(w, http.StatusOK, row)
}

// validateDeliveryPackageRequest returns the error message for an invalid body,
// or "" when it is acceptable.
func validateDeliveryPackageRequest(req updateDeliveryPackageRequest) string {
	if !slices.Contains(deliveryCategoryIDs, req.CategoryID) {
		return "invalid category_id"
	}
	if utf8.RuneCountInString(req.DeliveryArtifact) > deliveryFieldMaxLen {
		return "delivery_artifact too long"
	}
	if utf8.RuneCountInString(req.DeliveryTarget) > deliveryFieldMaxLen {
		return "delivery_target too long"
	}
	return ""
}
