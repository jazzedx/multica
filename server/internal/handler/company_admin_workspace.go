package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/multica-ai/multica/server/internal/custom/platformusage"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// defaultCompanyAdminWorkspaceSlug is the workspace whose owners and admins
// are the company admins, unless the deployment configures another one
// through COMPANY_ADMIN_WORKSPACE_SLUG.
const defaultCompanyAdminWorkspaceSlug = "vertex-ai"

// companyAdminWorkspaceCacheTTL bounds how long a resolved admin workspace is
// reused, so a slug change or a deleted workspace takes effect within this
// window instead of waiting for a restart.
const companyAdminWorkspaceCacheTTL = 30 * time.Second

// companyAdminWorkspaceCache remembers which workspace the configured slug
// resolved to. The answer expires after companyAdminWorkspaceCacheTTL; a
// different slug (tests change it) resolves at once.
type companyAdminWorkspaceCache struct {
	mu       sync.Mutex
	resolved bool
	slug     string
	ws       db.Workspace
	enabled  bool
	at       time.Time
	// now is the clock; nil means time.Now. Tests replace it.
	now func() time.Time
}

func (c *companyAdminWorkspaceCache) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

func (h *Handler) companyAdminWorkspaceSlug() string {
	slug := strings.TrimSpace(h.cfg.CompanyAdminWorkspaceSlug)
	if slug == "" {
		slug = defaultCompanyAdminWorkspaceSlug
	}
	return slug
}

// companyAdminWorkspace resolves the workspace that carries the company
// admins: its owners and admins see every workspace's usage counts.
// enabled=false means the configured slug names no workspace; the company
// view is then unavailable to everyone (the entry stays hidden). Any other
// lookup failure is returned so the caller fails closed instead of guessing.
func (h *Handler) companyAdminWorkspace(ctx context.Context) (db.Workspace, bool, error) {
	slug := h.companyAdminWorkspaceSlug()
	cache := h.companyAdmin
	if cache != nil {
		cache.mu.Lock()
		defer cache.mu.Unlock()
		if cache.resolved && cache.slug == slug && cache.clock().Sub(cache.at) < companyAdminWorkspaceCacheTTL {
			return cache.ws, cache.enabled, nil
		}
	}
	ws, err := h.Queries.GetWorkspaceBySlug(ctx, slug)
	enabled := true
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		ws, enabled = db.Workspace{}, false
	case err != nil:
		return db.Workspace{}, false, fmt.Errorf("resolve company admin workspace: %w", err)
	case !ws.ID.Valid:
		ws, enabled = db.Workspace{}, false
	}
	if cache != nil {
		changed := !cache.resolved || cache.slug != slug || cache.enabled != enabled || cache.ws.ID != ws.ID
		cache.resolved, cache.slug, cache.ws, cache.enabled, cache.at = true, slug, ws, enabled, cache.clock()
		if changed {
			slog.Info("company admin workspace resolved", "slug", slug, "enabled", enabled, "workspace_id", uuidToString(ws.ID))
		}
	}
	return ws, enabled, nil
}

// ResolveCompanyAdminWorkspace resolves the admin workspace at startup so the
// log states which workspace is in effect. A failure is logged and left
// unresolved; the first request retries it.
func (h *Handler) ResolveCompanyAdminWorkspace(ctx context.Context) {
	if _, _, err := h.companyAdminWorkspace(ctx); err != nil {
		slog.Warn("resolve company admin workspace failed", "slug", h.companyAdminWorkspaceSlug(), "error", err)
	}
}

// boardAccess is who is looking at one of the platform-group boards
// (platform management, AI delivery, silicon). Guests cannot open them.
// A platform administrator sees every workspace, while
// everyone else is confined to the workspace of the request.
type boardAccess struct {
	UserID          string
	WorkspaceID     string
	IsPlatformAdmin bool
	IsMember        bool
	view            platformusage.BoardView
}

// boardAccess resolves the caller's platform administrator status and
// membership in the workspace of the request. Machine credentials are refused
// by the route. Platform administrators are instance-wide; everyone else must
// belong to the request's workspace.
func (h *Handler) boardAccess(r *http.Request) (boardAccess, error) {
	access := boardAccess{UserID: requestUserID(r), WorkspaceID: h.resolveWorkspaceID(r)}
	if isMachineCredentialActor(r) || access.UserID == "" || access.WorkspaceID == "" || patBoundToOtherWorkspace(r, access.WorkspaceID) {
		return access, nil
	}
	isAdmin, err := h.platformAdminStore().IsPlatformAdmin(r.Context(), access.UserID)
	if err != nil {
		slog.Warn("platform admin check failed", append(logger.RequestAttrs(r), "error", err)...)
		isAdmin = false
	}
	if pat, ok := middleware.PersonalAccessTokenFromContext(r.Context()); ok && pat.WorkspaceID != "" {
		isAdmin = false
	}
	member, ok := ctxMember(r.Context())
	if !ok || uuidToString(member.UserID) != access.UserID || uuidToString(member.WorkspaceID) != access.WorkspaceID {
		member, err = h.getWorkspaceMember(r.Context(), access.UserID, access.WorkspaceID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return boardAccess{}, err
		}
	}
	if member.Role == "guest" || (!isAdmin && !roleAllowed(member.Role, "owner", "admin", "member")) {
		return access, nil
	}
	access.IsMember = member.UserID.Valid
	access.IsPlatformAdmin = isAdmin
	access.view, err = platformusage.NewBoardView(r.Context(), h.Queries, h.accessibleAgentIDs, access.UserID, access.WorkspaceID, member.Role, isAdmin)
	if err != nil {
		return boardAccess{}, err
	}
	return access, nil
}

// canViewAllWorkspaces reports whether the caller may read every workspace's
// data; everyone else only sees the workspace of the request.
func (a boardAccess) canViewAllWorkspaces() bool { return a.IsPlatformAdmin }

// allowed reports whether the caller may open the board at all.
func (a boardAccess) allowed() bool {
	return a.UserID != "" && (a.IsPlatformAdmin || a.IsMember)
}

// filterWorkspacesForAccess keeps every workspace for a platform
// administrator, and only the request workspace for everyone else.
func filterWorkspacesForAccess(workspaces []db.ListCompanyWorkspacesRow, access boardAccess) []db.ListCompanyWorkspacesRow {
	if access.IsPlatformAdmin {
		return workspaces
	}
	out := make([]db.ListCompanyWorkspacesRow, 0, 1)
	for _, ws := range workspaces {
		if uuidToString(ws.ID) == access.WorkspaceID {
			out = append(out, ws)
			break
		}
	}
	return out
}
