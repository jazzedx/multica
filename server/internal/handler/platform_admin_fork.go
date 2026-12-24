package handler

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/go-chi/chi/v5"

	"github.com/multica-ai/multica/server/internal/custom/platformadmin"
	"github.com/multica-ai/multica/server/internal/logger"
)

// Platform administrators (VTX-345).
//
// A thin adapter over server/internal/custom/platformadmin: the role is
// instance-wide and decoupled from every workspace. The deployment config names
// the roots; the roots appoint and remove everyone else.

// GlobalAdminsResponse is GET /api/global-admins, PUT and DELETE
// /api/global-admins/{userId}.
type GlobalAdminsResponse struct {
	GlobalAdminUserIDs []string `json:"global_admin_user_ids"`
	CanManage          bool     `json:"can_manage"`
	IsPlatformAdmin    bool     `json:"is_platform_admin"`
}

// PlatformAdminsResponse is GET /api/platform/admins: the list the platform
// administrator page renders.
type PlatformAdminsResponse struct {
	Admins          []platformadmin.Admin `json:"admins"`
	CanManage       bool                  `json:"can_manage"`
	IsPlatformAdmin bool                  `json:"is_platform_admin"`
}

// ResolvePlatformAdmins resolves the configured root emails to user ids at
// startup. An empty or unusable configuration is logged and leaves the root
// set empty: nobody can manage platform administrators until it is fixed.
func (h *Handler) ResolvePlatformAdmins(ctx context.Context) {
	emails := platformadmin.ParseEmails(strings.Join(h.cfg.PlatformRootEmails, ","))
	roots := platformadmin.ResolveRoots(ctx, h.DB, emails)
	h.setPlatformRoots(roots)
}

// platformRootsState guards the resolved root set. Held behind a pointer so
// copying a Handler value never copies a lock.
type platformRootsState struct {
	mu    sync.RWMutex
	roots platformadmin.Roots
}

func (h *Handler) setPlatformRoots(roots platformadmin.Roots) {
	state := h.platformRoots
	if state == nil {
		state = &platformRootsState{}
		h.platformRoots = state
	}
	state.mu.Lock()
	state.roots = roots
	state.mu.Unlock()
}

func (h *Handler) platformAdminRoots() platformadmin.Roots {
	state := h.platformRoots
	if state == nil {
		return platformadmin.Roots{}
	}
	state.mu.RLock()
	defer state.mu.RUnlock()
	return state.roots
}

func (h *Handler) platformAdminStore() *platformadmin.Store {
	return platformadmin.NewStore(h.DB, h.platformAdminRoots())
}

// ListGlobalAdmins returns the platform administrator user ids for the member
// badges, and whether the caller may appoint or remove them. Any signed-in
// user may read the ids; the response carries no names or emails.
func (h *Handler) ListGlobalAdmins(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	store := h.platformAdminStore()
	admins, err := store.ListAdmins(ctx)
	if err != nil {
		slog.Warn("platform admins unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load platform administrators")
		return
	}
	writeJSON(w, http.StatusOK, h.globalAdminsResponse(ctx, r, store, admins))
}

func (h *Handler) globalAdminsResponse(ctx context.Context, r *http.Request, store *platformadmin.Store, admins []platformadmin.Admin) GlobalAdminsResponse {
	userID := requestUserID(r)
	ids := make([]string, 0, len(admins))
	for _, admin := range admins {
		ids = append(ids, admin.UserID)
	}
	isAdmin, err := store.IsPlatformAdmin(ctx, userID)
	if err != nil {
		slog.Warn("platform admin check failed", append(logger.RequestAttrs(r), "error", err)...)
		isAdmin = false
	}
	return GlobalAdminsResponse{
		GlobalAdminUserIDs: ids,
		CanManage:          store.CanManage(userID),
		IsPlatformAdmin:    isAdmin,
	}
}

// GetPlatformAdmins returns the platform administrator list for the
// /{slug}/platform/admins page: names, emails, source and who may remove whom.
// Only a platform administrator may read it.
func (h *Handler) GetPlatformAdmins(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	userID := requestUserID(r)
	store := h.platformAdminStore()
	isAdmin, err := store.IsPlatformAdmin(ctx, userID)
	if err != nil {
		slog.Warn("platform admin check failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load platform administrators")
		return
	}
	if !isAdmin {
		writeError(w, http.StatusForbidden, "platform administrators only")
		return
	}
	admins, err := store.ListAdmins(ctx)
	if err != nil {
		slog.Warn("platform admins unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load platform administrators")
		return
	}
	canManage := store.CanManage(userID)
	for i := range admins {
		admins[i].Removable = canManage && admins[i].Source == "appointed"
	}
	writeJSON(w, http.StatusOK, PlatformAdminsResponse{
		Admins:          admins,
		CanManage:       canManage,
		IsPlatformAdmin: true,
	})
}

// SearchPlatformUsers finds accounts for the root's appointment picker by
// name or email. Only a platform root may search.
func (h *Handler) SearchPlatformUsers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	store := h.platformAdminStore()
	if !store.CanManage(requestUserID(r)) {
		writeError(w, http.StatusForbidden, "platform roots only")
		return
	}
	limit := 20
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil {
			limit = parsed
		}
	}
	users, err := store.SearchUsers(ctx, r.URL.Query().Get("q"), limit)
	if err != nil {
		slog.Warn("platform user search failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to search users")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

// AppointGlobalAdmin appoints an instance user a platform administrator. Only
// a configured root may do it; the target needs no workspace membership.
func (h *Handler) AppointGlobalAdmin(w http.ResponseWriter, r *http.Request) {
	h.changePlatformAdmin(w, r, true)
}

// RemoveGlobalAdmin removes an appointed platform administrator. Only a
// configured root may do it; a root cannot be removed.
func (h *Handler) RemoveGlobalAdmin(w http.ResponseWriter, r *http.Request) {
	h.changePlatformAdmin(w, r, false)
}

func (h *Handler) changePlatformAdmin(w http.ResponseWriter, r *http.Request, appoint bool) {
	targetID := chi.URLParam(r, "userId")
	if _, ok := parseUUIDOrBadRequest(w, targetID, "userId"); !ok {
		return
	}
	ctx := r.Context()
	store := h.platformAdminStore()
	actorID := requestUserID(r)
	if !store.CanManage(actorID) {
		writeError(w, http.StatusForbidden, "only a platform root may change platform administrators")
		return
	}
	var err error
	if appoint {
		err = store.Appoint(ctx, targetID, actorID)
	} else {
		err = store.Remove(ctx, targetID)
	}
	switch {
	case errors.Is(err, platformadmin.ErrRootImmutable):
		writeError(w, http.StatusBadRequest, "a platform root cannot be removed; change MULTICA_PLATFORM_ROOT_EMAILS")
		return
	case errors.Is(err, platformadmin.ErrUserNotFound):
		writeError(w, http.StatusNotFound, "user not found")
		return
	case err != nil:
		slog.Warn("platform admin change failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to change the platform administrator")
		return
	}
	admins, err := store.ListAdmins(ctx)
	if err != nil {
		slog.Warn("platform admins unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load platform administrators")
		return
	}
	writeJSON(w, http.StatusOK, h.globalAdminsResponse(ctx, r, store, admins))
}
