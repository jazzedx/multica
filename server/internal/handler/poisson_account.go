package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
)

// PoissonRequestHTTPS accepts a forwarded scheme only from a configured TLS
// terminator. A terminator must overwrite the header on every request.
func (h *Handler) PoissonRequestHTTPS(r *http.Request) bool {
	return h.requestScheme(r) == "https"
}

func (h *Handler) requestScheme(r *http.Request) string {
	values := r.Header.Values("X-Forwarded-Proto")
	if middleware.TrustedProxyPeer(r, h.cfg.TrustedProxies) && len(values) > 0 {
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
		if err == nil && !configured {
			writeJSON(w, http.StatusOK, map[string]any{"configured": false})
			return
		}
		if err == nil {
			var username string
			username, _, err = h.PoissonAccounts.Get(r.Context(), userID)
			if err == nil {
				writeJSON(w, http.StatusOK, map[string]any{"configured": true, "username": username})
				return
			}
			if errors.Is(err, poissonaccount.ErrNotConfigured) {
				writeJSON(w, http.StatusOK, map[string]any{"configured": false})
				return
			}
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
	case http.MethodDelete:
		err = h.PoissonAccounts.Delete(r.Context(), userID)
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
