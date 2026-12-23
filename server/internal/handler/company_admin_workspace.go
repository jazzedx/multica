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

// companyAdminViewer reports whether this request may see the company usage:
// its workspace is the admin workspace, the caller is that workspace's owner
// or admin, and the caller is a person (machine credentials are refused by the
// route as well). available=false with a nil error is the ordinary "no" for
// any workspace or role; the error is a failed lookup only.
func (h *Handler) companyAdminViewer(r *http.Request) (admin db.Workspace, member db.Member, available bool, err error) {
	workspaceID := h.resolveWorkspaceID(r)
	if workspaceID == "" {
		return admin, member, false, nil
	}
	admin, ok, err := h.companyAdminWorkspace(r.Context())
	if err != nil {
		return admin, member, false, err
	}
	if !ok || uuidToString(admin.ID) != workspaceID {
		return admin, member, false, nil
	}
	userID := requestUserID(r)
	if userID == "" {
		return admin, member, false, nil
	}
	member, err = h.getWorkspaceMember(r.Context(), userID, workspaceID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return admin, member, false, nil
		}
		return admin, member, false, err
	}
	if !roleAllowed(member.Role, "owner", "admin") {
		return admin, member, false, nil
	}
	return admin, member, true, nil
}
