package handler

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
)

// PoissonRequestHTTPS accepts a forwarded scheme only from a configured TLS
// terminator. A terminator must overwrite the header on every request.
func (h *Handler) PoissonRequestHTTPS(r *http.Request) bool {
	return h.requestScheme(r) == "https"
}

func (h *Handler) requestScheme(r *http.Request) string {
	peer, ok := parseNetIPAddr(remoteAddrHost(r.RemoteAddr))
	values := r.Header.Values("X-Forwarded-Proto")
	if ok && addrInPrefixes(peer, h.cfg.TrustedProxies) && len(values) > 0 {
		if len(values) == 1 {
			return strings.ToLower(values[0])
		}
		return ""
	}
	if r.TLS != nil {
		return "https"
	}
	return "http"
}

func (h *Handler) secureBrowserRequest(r *http.Request) bool {
	if !h.PoissonRequestHTTPS(r) {
		return false
	}
	if !auth.PasswordMode() {
		return true
	}
	origin := auth.PasswordOrigin()
	if !strings.HasPrefix(origin, "https://") || !strings.EqualFold(h.passwordHTTPHost(r), strings.TrimPrefix(origin, "https://")) {
		return false
	}
	values := r.Header.Values("Origin")
	return (len(values) == 0 && auth.IsSafeMethod(r.Method)) || (len(values) == 1 && values[0] == origin)
}

func poissonVerifiedBrowserUser(r *http.Request) (string, bool) {
	cookie, err := r.Cookie(auth.AuthCookieName)
	if err != nil || r.Header.Get("Authorization") != "" {
		return "", false
	}
	claims, err := auth.ParseSessionToken(cookie.Value)
	userID, _ := claims["sub"].(string)
	return userID, err == nil && claims[auth.VerifiedLoginClaim] == true && userID != "" && userID == r.Header.Get("X-User-ID")
}

func (h *Handler) PersonalPoissonAccount(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.secureBrowserRequest(r) || h.PoissonAccounts == nil {
		writeError(w, http.StatusServiceUnavailable, "secure personal accounts unavailable")
		return
	}
	userID, verified := poissonVerifiedBrowserUser(r)
	if !verified {
		writeError(w, http.StatusForbidden, "verified browser login required")
		return
	}
	if !auth.ValidateCSRF(r) {
		writeError(w, http.StatusForbidden, "CSRF validation failed")
		return
	}
	var err error
	switch r.Method {
	case http.MethodGet:
		var configured bool
		configured, err = h.PoissonAccounts.Configured(r.Context(), userID)
		if err == nil {
			writeJSON(w, http.StatusOK, map[string]bool{"configured": configured})
			return
		}
	case http.MethodPut:
		var account struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(&account) != nil || dec.Decode(&struct{}{}) != io.EOF {
			writeError(w, http.StatusBadRequest, "invalid account details")
			return
		}
		err = h.PoissonAccounts.Set(r.Context(), userID, account.Username, account.Password)
		if err == nil {
			// The personal account is stored for the server-side gateway; the
			// user's own agents read the same login from their execution
			// settings when a run calls the ONES/Confluence/SonarQube skills.
			// Mirroring here is what makes one save cover both, and it only
			// touches agents this user owns and only they may invoke.
			if syncErr := h.syncPoissonAccountEnv(r.Context(), userID, account.Username, account.Password); syncErr != nil {
				slog.Error("poisson account saved but agent env mirror failed",
					append(logger.RequestAttrs(r), "error", syncErr, "user_id", userID)...)
				writeError(w, http.StatusServiceUnavailable, "account saved but agent env sync failed; save again to retry")
				return
			}
		}
	case http.MethodDelete:
		err = h.PoissonAccounts.Delete(r.Context(), userID)
		if err == nil {
			if syncErr := h.clearPoissonAccountEnv(r.Context(), userID); syncErr != nil {
				slog.Error("poisson account revoked but agent env cleanup failed",
					append(logger.RequestAttrs(r), "error", syncErr, "user_id", userID)...)
				writeError(w, http.StatusServiceUnavailable, "account revoked but agent env cleanup failed; revoke again to retry")
				return
			}
		}
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if errors.Is(err, poissonaccount.ErrInvalidAccount) {
		writeError(w, http.StatusBadRequest, "invalid account details")
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
