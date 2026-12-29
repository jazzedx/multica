package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Both CLI handoff flows must inherit the browser's exact password version.
// A subsequent password change then invalidates both the code and the token.
func (h *Handler) cliPasswordVersion(w http.ResponseWriter, r *http.Request, userID string) (pgtype.UUID, bool) {
	if !auth.PasswordMode() {
		return pgtype.UUID{}, true
	}
	raw, cookie := sessionTokenFromRequest(r)
	claims, err := auth.ParseSessionToken(raw)
	if !cookie || r.Header.Get("Authorization") != "" || err != nil || claims["sub"] != userID ||
		!auth.ValidateCSRF(r) || !auth.PasswordSessionValid(r.Context(), h.Queries, claims) {
		writeError(w, http.StatusForbidden, "browser session required")
		return pgtype.UUID{}, false
	}
	rawVersion, _ := claims[auth.PasswordVersionClaim].(string)
	version, err := util.ParseUUID(rawVersion)
	if err != nil {
		writeError(w, http.StatusForbidden, "browser session required")
		return pgtype.UUID{}, false
	}
	return version, true
}

func (h *Handler) passwordHTTPHost(r *http.Request) string {
	if forwarded := r.Header.Values("X-Forwarded-Host"); middleware.TrustedProxyPeer(r, h.cfg.TrustedProxies) && len(forwarded) > 0 {
		if len(forwarded) != 1 {
			return ""
		}
		return forwarded[0]
	}
	return r.Host
}

func (h *Handler) ordinaryPasswordHTTP(r *http.Request) bool {
	if !auth.PasswordHTTPAllowed() || h.requestScheme(r) != "http" {
		return false
	}
	origin := auth.SecondaryPasswordOrigin()
	if origin == "" {
		origin = auth.PasswordOrigin()
	}
	return strings.EqualFold(h.passwordHTTPHost(r), strings.TrimPrefix(origin, "http://"))
}

// PasswordCookiePolicy carries the approved HTTP exception through login, logout and renewal.
func (h *Handler) PasswordCookiePolicy(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if h.ordinaryPasswordHTTP(r) {
			r = auth.WithHTTPPasswordCookies(r)
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) passwordBody(w http.ResponseWriter, r *http.Request, out any) bool {
	w.Header().Set("Cache-Control", "no-store")
	origin := auth.PasswordOrigin()
	if !auth.PasswordMode() || auth.ValidatePasswordMode() != nil {
		writeError(w, 503, "password login unavailable")
		return false
	}
	if secondary := auth.SecondaryPasswordOrigin(); secondary != "" && r.Header.Get("Origin") == secondary {
		origin = secondary
	}
	scheme, host, _ := strings.Cut(origin, "://")
	if len(r.Header.Values("Origin")) != 1 || r.Header.Get("Origin") != origin || scheme != h.requestScheme(r) || !strings.EqualFold(host, h.passwordHTTPHost(r)) {
		writeError(w, 403, "configured sign-in origin required")
		return false
	}
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if contentType != "application/json" {
		writeError(w, 415, "JSON required")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(out) != nil || dec.Decode(&struct{}{}) != io.EOF {
		writeError(w, 400, "invalid request")
		return false
	}
	return true
}

func (h *Handler) passwordUser(r *http.Request, identifier string) (db.User, error) {
	if auth.PasswordEmailMode() && memberEmail(identifier) == "" {
		return db.User{}, pgx.ErrNoRows
	}
	id, err := h.Queries.ResolvePasswordIdentity(r.Context(), strings.TrimSpace(identifier))
	if err != nil {
		return db.User{}, err
	}
	u, err := h.Queries.GetUser(r.Context(), id)
	if err != nil {
		return db.User{}, err
	}
	if auth.IsTemporarilyDisabledUser(uuidToString(id), u.Email) || !auth.IsEmailAccessAllowed(u.Email) {
		return db.User{}, pgx.ErrNoRows
	}
	return u, nil
}

func (h *Handler) checkPassword(w http.ResponseWriter, r *http.Request, u db.User, value string) (db.PasswordCredentialRow, bool) {
	ctx := r.Context()
	lock, err := h.Queries.GetVerificationCodeLockout(ctx, u.Email)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 503, "sign-in unavailable")
		return db.PasswordCredentialRow{}, false
	}
	if lock.LockedUntil.Valid && lock.LockedUntil.Time.After(time.Now()) {
		writeError(w, 429, "too many failed attempts")
		return db.PasswordCredentialRow{}, false
	}
	credential, err := h.Queries.PasswordCredential(ctx, u.ID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 503, "sign-in unavailable")
		return credential, false
	}
	if auth.PasswordEmailMode() && (!credential.PasswordLoginEmail.Valid || credential.PasswordLoginEmail.String != strings.ToLower(u.Email)) {
		auth.VerifyPassword(value, nil)
		writeError(w, 401, "invalid credentials")
		return credential, false
	}
	if !auth.VerifyPassword(value, credential.PasswordVerifier) {
		if credential.PasswordVerifier != nil {
			h.recordVerificationFailure(ctx, u.Email)
		}
		writeError(w, 401, "invalid credentials")
		return credential, false
	}
	if err := h.Queries.ResetVerificationCodeLockout(ctx, u.Email); err != nil {
		writeError(w, 503, "sign-in unavailable")
		return credential, false
	}
	return credential, true
}

// Check at send time and again after proof of mailbox ownership. A nil account
// with no error means this address may register when the code is redeemed.
func (h *Handler) eligibleMemberEmail(ctx context.Context, q *db.Queries, email string) (*db.User, error) {
	if email == "" || !auth.IsEmailAccessAllowed(email) || auth.IsTemporarilyDisabledUserEmail(email) {
		return nil, ErrEmailNotAllowed
	}
	users, err := q.FindMemberEmailAccounts(ctx, email)
	if err != nil {
		return nil, err
	}
	switch len(users) {
	case 0:
		return nil, h.checkSignupAllowed(ctx, email, true)
	case 1:
		u := users[0]
		if !auth.IsTemporarilyDisabledUser(uuidToString(u.ID), u.Email) {
			return &u, nil
		}
	}
	return nil, ErrEmailNotAllowed
}

func (h *Handler) memberCodeEmail(input string) string {
	email := memberEmail(input)
	_, domain, _ := strings.Cut(email, "@")
	if len(h.cfg.MemberCodeDomains) > 0 && !contains(h.cfg.MemberCodeDomains, domain) {
		return ""
	}
	return email
}

func (h *Handler) SendMemberCode(w http.ResponseWriter, r *http.Request) {
	var req SendCodeRequest
	if !h.passwordBody(w, r, &req) {
		return
	}
	email := h.memberCodeEmail(req.Email)
	if _, err := h.eligibleMemberEmail(r.Context(), h.Queries, email); err != nil {
		var policy SignupError
		if errors.As(err, &policy) {
			writeJSON(w, http.StatusOK, map[string]string{"message": "Verification code sent"})
		} else {
			writeError(w, http.StatusServiceUnavailable, "sign-in unavailable")
		}
		return
	}
	h.sendVerificationCode(w, r, email)
}

func (h *Handler) VerifyMemberCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		VerifyCodeRequest
		NewPassword string `json:"new_password"`
	}
	if !h.passwordBody(w, r, &req) {
		return
	}
	email := h.memberCodeEmail(req.Email)
	if email == "" {
		writeError(w, http.StatusBadRequest, "invalid or expired code")
		return
	}
	if _, ok := h.consumeVerificationCode(w, r, email, strings.TrimSpace(req.Code)); !ok {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "sign-in unavailable")
		return
	}
	defer tx.Rollback(ctx)
	q := db.New(tx)
	user, err := h.eligibleMemberEmail(ctx, q, email)
	if err != nil {
		var policy SignupError
		if errors.As(err, &policy) {
			writeError(w, http.StatusBadRequest, "invalid or expired code")
		} else {
			writeError(w, http.StatusServiceUnavailable, "sign-in unavailable")
		}
		return
	}
	if user == nil {
		created, err := q.CreateVerifiedEmailMember(ctx, email)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "sign-in unavailable")
			return
		}
		user = &created
	}
	version, result, err := grantVerifiedMemberPassword(ctx, q, user.ID, email, req.NewPassword)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "sign-in unavailable")
		return
	}
	if !h.setPasswordLoginCookies(w, r, *user, uuidToString(version)) {
		return
	}
	if err := tx.Commit(ctx); err != nil {
		w.Header().Del("Set-Cookie")
		writeError(w, http.StatusServiceUnavailable, "sign-in unavailable")
		return
	}
	resp := h.userToResponse(*user)
	result.User = &resp
	writeJSON(w, http.StatusOK, result)
}

func grantVerifiedMemberPassword(ctx context.Context, q *db.Queries, userID pgtype.UUID, email, initialPassword string) (pgtype.UUID, handleLoginResponse, error) {
	existing, err := q.GrantExistingMemberPassword(ctx, db.GrantExistingMemberPasswordParams{UserID: userID, Email: email})
	if err == nil {
		return existing.SessionVersion, handleLoginResponse{MustChangePassword: existing.MustChangePassword}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return pgtype.UUID{}, handleLoginResponse{}, err
	}
	generated := initialPassword == ""
	if generated {
		initialPassword = auth.NewTemporaryPassword()
	}
	credential, err := q.AuthorizeMemberPassword(ctx, db.AuthorizeMemberPasswordParams{
		UserID: userID, Email: email, InitialVerifier: auth.HashPassword(initialPassword), Generated: generated,
	})
	if err != nil {
		return pgtype.UUID{}, handleLoginResponse{}, err
	}
	result := handleLoginResponse{MustChangePassword: credential.MustChangePassword}
	if generated && credential.Initialized {
		result.TemporaryPassword = initialPassword
	}
	return credential.SessionVersion, result, nil
}

func (h *Handler) PasswordLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier string `json:"identifier"`
		Password   string `json:"password"`
	}
	if !h.passwordBody(w, r, &req) {
		return
	}
	u, err := h.passwordUser(r, req.Identifier)
	if errors.Is(err, pgx.ErrNoRows) {
		pending, lookupErr := h.pendingPasswordHandle(r, req.Identifier, req.Password)
		if lookupErr != nil {
			writeError(w, 503, "sign-in unavailable")
			return
		}
		if pending {
			writeJSON(w, 200, handleLoginResponse{MustChangePassword: true})
			return
		}
		auth.VerifyPassword(req.Password, nil)
		writeError(w, 401, "invalid credentials")
		return
	}
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	credential, ok := h.checkPassword(w, r, u, req.Password)
	if !ok {
		return
	}
	h.completePasswordLogin(w, r, u, uuidToString(credential.SessionVersion), credential.MustChangePassword)
}

func (h *Handler) completePasswordLogin(w http.ResponseWriter, r *http.Request, u db.User, version string, mustChange bool) {
	if h.setPasswordLoginCookies(w, r, u, version) {
		user := h.userToResponse(u)
		writeJSON(w, http.StatusOK, handleLoginResponse{User: &user, MustChangePassword: mustChange})
	}
}

func (h *Handler) setPasswordLoginCookies(w http.ResponseWriter, r *http.Request, u db.User, version string) bool {
	// An account enrolled before a deployment switched to password sign-in
	// still requires its second factor. Never downgrade it to a password alone.
	if enabled, ok := h.twoFactorEnabled(w, r, u.ID); !ok {
		return false
	} else if enabled {
		writeError(w, http.StatusForbidden, "two-step verification requires the original sign-in method")
		return false
	}
	token, err := h.issueSessionJWT(u, h.secureBrowserRequest(r), version, auth.SessionClientLogin)
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return false
	}
	if err := auth.SetRequestAuthCookies(w, r, token); err != nil {
		auth.ClearAuthCookies(w, r)
		writeError(w, 503, "sign-in unavailable")
		return false
	}
	if h.CFSigner != nil && h.secureBrowserRequest(r) {
		for _, cookie := range h.CFSigner.SignedCookies(time.Now().Add(auth.AuthTokenTTL())) {
			http.SetCookie(w, cookie)
		}
	}
	return true
}

func (h *Handler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
	}
	if !h.passwordBody(w, r, &req) {
		return
	}
	raw, cookie := sessionTokenFromRequest(r)
	claims, err := auth.ParseSessionToken(raw)
	sub, _ := claims["sub"].(string)
	if !cookie || r.Header.Get("Authorization") != "" || err != nil || sub == "" || sub != r.Header.Get("X-User-ID") || !auth.ValidateCSRF(r) {
		writeError(w, 403, "browser session required")
		return
	}
	if !auth.NewPasswordValid(req.New) || req.Current == req.New {
		writeError(w, 400, "choose a different password that is not empty")
		return
	}
	ctx := r.Context()
	u, err := h.Queries.GetUser(ctx, parseUUID(sub))
	if err != nil {
		writeError(w, 503, "password change unavailable")
		return
	}
	credential, ok := h.checkPassword(w, r, u, req.Current)
	if !ok {
		return
	}
	if claims[auth.PasswordVersionClaim] != uuidToString(credential.SessionVersion) {
		writeError(w, 401, "session expired")
		return
	}
	if _, ok := h.replacePassword(w, r, u, credential, req.New); !ok {
		return
	}
	auth.ClearAuthCookies(w, r)
	w.WriteHeader(204)
}

func (h *Handler) replacePassword(w http.ResponseWriter, r *http.Request, u db.User, credential db.PasswordCredentialRow, value string) (pgtype.UUID, bool) {
	version, err := h.Queries.ReplacePassword(r.Context(), db.ReplacePasswordParams{UserID: u.ID, SessionVersion: credential.SessionVersion, PasswordVerifier: auth.HashPassword(value)})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 401, "session expired")
		return version, false
	}
	if err != nil {
		writeError(w, 503, "password change unavailable")
		return version, false
	}
	return version, true
}
