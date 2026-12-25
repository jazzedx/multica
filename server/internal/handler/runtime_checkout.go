package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// An import is a single read of one repository on an existing GitLab
// connection. No command, arbitrary upstream or personal token is queued.
type RuntimeCheckout struct {
	ConnectionID pgtype.UUID `json:"connection_id"`
	UserID       pgtype.UUID `json:"user_id"`
	WorkspaceID  pgtype.UUID `json:"workspace_id"`
	Repository   string      `json:"repository"`
	Branch       string      `json:"branch"`
	Remote       string      `json:"remote"`
}

func (req *RuntimeDirectoryRequest) retention() time.Duration {
	if req.Checkout != nil {
		return 17 * time.Minute
	}
	return runtimeDirectoryRetention
}
func (req *RuntimeDirectoryRequest) runningTimeout() time.Duration {
	if req.Checkout != nil {
		return 16 * time.Minute
	}
	return runtimeDirectoryRunningTimeout
}

func (h *Handler) InitiateRuntimeCheckout(w http.ResponseWriter, r *http.Request) {
	rt, member, ok := h.requireRuntimeReadAccess(w, r, obsmetrics.RuntimeLookupSourceRuntimeAPI, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	// Hide inaccessible machines before checking the caller's credential type.
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return
	}
	if !roleAllowed(member.Role, "member", "admin", "owner") || !h.canManageRuntimeAsOwner(r, member, rt) {
		writeError(w, 403, "only a machine manager may import repositories")
		return
	}
	if rt.Status != "online" {
		writeError(w, 409, "machine offline")
		return
	}
	var input struct {
		ConnectionID string `json:"connection_id"`
		Repository   string `json:"repository"`
		Branch       string `json:"branch"`
		Path         string `json:"path"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&input) != nil || !relayRepository.MatchString(input.Repository) || len(input.Repository) > 2048 || strings.TrimSpace(input.Path) == "" || len(input.Path) > maxRuntimeDirectoryPath || strings.ContainsRune(input.Path, 0) || len(input.Branch) > 512 || input.Branch == "" || strings.HasPrefix(input.Branch, "-") || strings.ContainsAny(input.Branch, "\x00\r\n") {
		writeError(w, 400, "invalid repository, destination or branch")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, input.ConnectionID, "connection id")
	if !ok {
		return
	}
	conn, err := h.Queries.GetVCSConnectionByID(r.Context(), id)
	if err != nil || conn.WorkspaceID != rt.WorkspaceID || conn.Provider != "gitlab" || !strings.HasPrefix(vcs.NormalizeInstanceURL(conn.InstanceUrl), "https://") {
		writeError(w, 404, "GitLab connection not found")
		return
	}
	job := &RuntimeCheckout{ConnectionID: id, WorkspaceID: rt.WorkspaceID, UserID: member.UserID, Repository: input.Repository, Branch: input.Branch, Remote: vcs.NormalizeInstanceURL(conn.InstanceUrl) + "/" + input.Repository + ".git"}
	req, err := h.RuntimeDirectoryStore.CreateCheckout(r.Context(), rt.ID.String(), input.Path, job)
	if err != nil {
		writeError(w, 503, "cannot queue checkout")
		return
	}
	h.requestDaemonPendingWork(rt.ID.String(), protocol.PendingWorkKindDirectoryListing)
	writeJSON(w, 202, req)
}

// The daemon may fetch only the requested repository, only while running.
// Check membership, machine control and the connection again on each call.
func (h *Handler) RuntimeCheckoutGit(w http.ResponseWriter, r *http.Request) {
	rt, ok := h.requireDaemonRuntimeAccess(w, r, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	req, err := h.RuntimeDirectoryStore.Get(r.Context(), chi.URLParam(r, "requestId"))
	op, repo, media := gitExchange(r, chi.URLParam(r, "*"))
	if err != nil || !checkoutAllows(req, rt, op, repo) {
		writeError(w, 404, "checkout not found")
		return
	}
	job := req.Checkout
	member, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{UserID: job.UserID, WorkspaceID: rt.WorkspaceID})
	if err != nil || !roleAllowed(member.Role, "member", "owner", "admin") || !h.managesRuntimeAsOwner(r.Context(), member, true, rt) {
		writeError(w, 403, "checkout no longer permitted")
		return
	}
	conn, err := h.Queries.GetVCSConnectionByID(r.Context(), job.ConnectionID)
	if err != nil || conn.WorkspaceID != rt.WorkspaceID || conn.Provider != "gitlab" || vcs.NormalizeInstanceURL(conn.InstanceUrl)+"/"+repo+".git" != job.Remote {
		writeError(w, 404, "GitLab connection changed")
		return
	}
	if conn.RelayID.Valid {
		h.serveRelayGit(w, r, conn, job.UserID.String(), op, repo, media, func(ctx context.Context) bool {
			live, err := h.RuntimeDirectoryStore.Get(ctx, chi.URLParam(r, "requestId"))
			if err != nil || !checkoutAllows(live, rt, op, repo) || *live.Checkout != *job {
				return false
			}
			current, err := h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: job.UserID, WorkspaceID: rt.WorkspaceID})
			return err == nil && roleAllowed(current.Role, "member", "owner", "admin") && h.managesRuntimeAsOwner(ctx, current, true, rt)
		})
		return
	}
	h.serveDirectGit(w, r, conn, job.UserID.String(), op, repo, media)
}

func checkoutAllows(req *RuntimeDirectoryRequest, rt db.AgentRuntime, op, repo string) bool {
	return req != nil && req.Checkout != nil && req.RuntimeID == rt.ID.String() && req.Status == runtimeDirectoryRunning && req.Checkout.WorkspaceID == rt.WorkspaceID && req.Checkout.Repository == repo && (op == "discover_fetch" || op == "fetch")
}
