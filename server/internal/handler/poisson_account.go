package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
)

// PoissonRequestHTTPS accepts a forwarded scheme only from a configured TLS
// terminator. A terminator must overwrite the header on every request.
func (h *Handler) PoissonRequestHTTPS(r *http.Request) bool {
	peer, ok := parseNetIPAddr(remoteAddrHost(r.RemoteAddr))
	values := r.Header.Values("X-Forwarded-Proto")
	if ok && addrInPrefixes(peer, h.cfg.TrustedProxies) && len(values) > 0 {
		return len(values) == 1 && strings.EqualFold(values[0], "https")
	}
	return r.TLS != nil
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
	if !h.PoissonRequestHTTPS(r) || h.PoissonAccounts == nil {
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
