package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const maxDaemonCredentialLabelLen = 200

type issueDaemonCredentialRequest struct {
	DaemonID string `json:"daemon_id"`
	Profile  string `json:"profile"`
}

// IssueDaemonCredential trades the user login a daemon started with for a
// credential of its own, so revoking that PAT or signing out of the browser
// session does not take the daemon down. Only a user login can mint one.
func (h *Handler) IssueDaemonCredential(w http.ResponseWriter, r *http.Request) {
	switch middleware.DaemonAuthPathFromContext(r.Context()) {
	case middleware.DaemonAuthPathPAT, middleware.DaemonAuthPathJWT:
	default:
		writeError(w, http.StatusForbidden, "a daemon credential can only be issued for a user login")
		return
	}
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	var req issueDaemonCredentialRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.DaemonID = strings.TrimSpace(req.DaemonID)
	req.Profile = strings.TrimSpace(req.Profile)
	if req.DaemonID == "" || len(req.DaemonID) > maxDaemonCredentialLabelLen || len(req.Profile) > maxDaemonCredentialLabelLen {
		writeError(w, http.StatusBadRequest, "daemon_id is required")
		return
	}

	raw, err := auth.GenerateDaemonCredential()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue daemon credential")
		return
	}
	row, err := h.Queries.IssueDaemonCredential(r.Context(), db.IssueDaemonCredentialParams{
		UserID:    parseUUID(userID),
		DaemonID:  req.DaemonID,
		Profile:   req.Profile,
		TokenHash: auth.HashToken(raw),
	})
	if err != nil {
		slog.Warn("issue daemon credential failed", "daemon_id", req.DaemonID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to issue daemon credential")
		return
	}
	if row.PreviousHash != "" {
		h.PATCache.Invalidate(r.Context(), row.PreviousHash)
	}
	writeJSON(w, http.StatusOK, map[string]string{"token": raw})
}

// userTokenStillValid is the WebSocket session guard for PAT and daemon
// credential logins: a connection must not outlive the token it opened with.
// Transient lookup errors keep the connection.
func (h *Handler) userTokenStillValid(raw string) auth.SessionGuard {
	hash := auth.HashToken(raw)
	isCredential := strings.HasPrefix(raw, auth.DaemonCredentialPrefix)
	return func(ctx context.Context) bool {
		if _, ok := h.PATCache.Get(ctx, hash); ok {
			return true
		}
		var (
			userID    pgtype.UUID
			expiresAt time.Time
			err       error
		)
		if isCredential {
			var cred db.DaemonCredential
			cred, err = h.Queries.GetDaemonCredentialByHash(ctx, hash)
			userID = cred.UserID
		} else {
			var pat db.PersonalAccessToken
			pat, err = h.Queries.GetPersonalAccessTokenByHash(ctx, hash)
			userID = pat.UserID
			if pat.ExpiresAt.Valid {
				expiresAt = pat.ExpiresAt.Time
			}
		}
		if err != nil {
			return !errors.Is(err, pgx.ErrNoRows)
		}
		h.PATCache.Set(ctx, hash, uuidToString(userID), auth.TTLForExpiry(time.Now(), expiresAt))
		return true
	}
}
