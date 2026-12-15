package handler

import (
	"errors"
	"net/http"
	"net/mail"
	"os"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const handleEmailSuffix = "@handles.multica.invalid"

var handlePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

func handleIdentifier(input string) string {
	input = strings.TrimSpace(input)
	if !handlePattern.MatchString(input) {
		return ""
	}
	return strings.ToLower(input)
}

func isHandleEmail(email string) bool {
	return strings.HasSuffix(strings.ToLower(email), handleEmailSuffix)
}

// Placeholder addresses do not establish ownership of an invitation mailbox.
func invitationEmail(email string) string {
	if isHandleEmail(email) {
		return ""
	}
	return strings.ToLower(email)
}

func (h *Handler) handleSignupEnabled() bool {
	return auth.PasswordMode() && !auth.PasswordEmailMode() && os.Getenv("MULTICA_ALLOW_NEW_HANDLES") == "true" &&
		len(h.cfg.AllowedEmails) == 0 && len(h.cfg.AllowedEmailDomains) == 0 && !auth.AccessAllowlistConfigured()
}

type handleLoginResponse struct {
	User               *UserResponse `json:"user,omitempty"`
	MustChangePassword bool          `json:"must_change_password"`
	TemporaryPassword  string        `json:"temporary_password,omitempty"`
}

func (h *Handler) StartPasswordHandle(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier string `json:"identifier"`
	}
	if !h.passwordBody(w, r, &req) {
		return
	}
	if !h.handleSignupEnabled() {
		writeJSON(w, http.StatusOK, handleLoginResponse{})
		return
	}
	handle := handleIdentifier(req.Identifier)
	if handle == "" {
		h.startMemberEmail(w, r, req.Identifier)
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	defer tx.Rollback(ctx)
	q := db.New(tx)
	u, err := q.CreateUserForNewHandle(ctx, db.CreateUserForNewHandleParams{Handle: handle, Email: randomID() + handleEmailSuffix})
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, handleLoginResponse{})
		return
	}
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	temporary := auth.NewTemporaryPassword()
	version, err := q.CreateHandlePassword(ctx, db.CreateHandlePasswordParams{UserID: u.ID, PasswordVerifier: auth.HashPassword(temporary), MustChangePassword: true})
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	// Prepare the cookies before committing so a signing failure cannot strand the new account.
	if !h.setPasswordLoginCookies(w, r, u, uuidToString(version)) {
		return
	}
	if err := tx.Commit(ctx); err != nil {
		w.Header().Del("Set-Cookie")
		writeError(w, 503, "sign-in unavailable")
		return
	}
	user := h.userToResponse(u)
	writeJSON(w, http.StatusCreated, handleLoginResponse{User: &user, MustChangePassword: true, TemporaryPassword: temporary})
}

func memberEmail(input string) string {
	input = strings.ToLower(strings.TrimSpace(input))
	addr, err := mail.ParseAddress(input)
	if err != nil || addr.Address != input || strings.HasSuffix(input, handleEmailSuffix) {
		return ""
	}
	return input
}

// startMemberEmail opens a first session for an address that has no account yet.
// The temporary password is returned once; an existing address stays on the password form.
func (h *Handler) startMemberEmail(w http.ResponseWriter, r *http.Request, identifier string) {
	email := memberEmail(identifier)
	if email == "" || !auth.IsEmailAccessAllowed(email) {
		writeJSON(w, http.StatusOK, handleLoginResponse{})
		return
	}
	ctx := r.Context()
	if _, err := h.Queries.ResolvePasswordIdentity(ctx, email); err == nil {
		writeJSON(w, http.StatusOK, handleLoginResponse{})
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	defer tx.Rollback(ctx)
	q := db.New(tx)
	name := email[:strings.IndexByte(email, '@')]
	u, err := q.CreateUser(ctx, db.CreateUserParams{Name: name, Email: email, AvatarUrl: pgtype.Text{}})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		writeJSON(w, http.StatusOK, handleLoginResponse{})
		return
	}
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	temporary := auth.NewTemporaryPassword()
	version, err := q.CreateHandlePassword(ctx, db.CreateHandlePasswordParams{UserID: u.ID, PasswordVerifier: auth.HashPassword(temporary), MustChangePassword: true})
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	if !h.setPasswordLoginCookies(w, r, u, uuidToString(version)) {
		return
	}
	if err := tx.Commit(ctx); err != nil {
		w.Header().Del("Set-Cookie")
		writeError(w, 503, "sign-in unavailable")
		return
	}
	user := h.userToResponse(u)
	writeJSON(w, http.StatusCreated, handleLoginResponse{User: &user, MustChangePassword: true, TemporaryPassword: temporary})
}

func (h *Handler) pendingPasswordHandle(r *http.Request, identifier, temporary string) (bool, error) {
	handle := handleIdentifier(identifier)
	if handle == "" || !h.handleSignupEnabled() {
		return false, nil
	}
	return h.Queries.PendingPasswordHandle(r.Context(), db.PendingPasswordHandleParams{Handle: handle, TemporaryDigest: auth.ActivationDigest(temporary)})
}

func (h *Handler) CompletePasswordHandle(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier string `json:"identifier"`
		Current    string `json:"current_password"`
		New        string `json:"new_password"`
	}
	if !h.passwordBody(w, r, &req) {
		return
	}
	if !auth.NewPasswordValid(req.New) || req.New == req.Current {
		writeError(w, 400, "choose a different password that is not empty")
		return
	}
	pending, err := h.pendingPasswordHandle(r, req.Identifier, req.Current)
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	if !pending {
		h.rotateInitialHandlePassword(w, r, req.Identifier, req.Current, req.New)
		return
	}
	handle := handleIdentifier(req.Identifier)
	verifier := auth.HashPassword(req.New)
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	defer tx.Rollback(ctx)
	q := db.New(tx)
	u, err := q.CreateUser(ctx, db.CreateUserParams{Name: handle, Email: randomID() + handleEmailSuffix})
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	n, err := q.CompletePasswordHandle(ctx, db.CompletePasswordHandleParams{UserID: u.ID, Handle: handle, Digest: auth.ActivationDigest(req.Current)})
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	if n != 1 {
		writeError(w, 401, "invalid credentials")
		return
	}
	version, err := q.CreateHandlePassword(ctx, db.CreateHandlePasswordParams{UserID: u.ID, PasswordVerifier: verifier})
	if err != nil || tx.Commit(ctx) != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	h.completePasswordLogin(w, r, u, uuidToString(version), false)
}

// Older clients call first-change even when start already established a session.
func (h *Handler) rotateInitialHandlePassword(w http.ResponseWriter, r *http.Request, identifier, current, next string) {
	if handleIdentifier(identifier) == "" {
		writeError(w, 401, "invalid credentials")
		return
	}
	u, err := h.passwordUser(r, identifier)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !isHandleEmail(u.Email)) {
		writeError(w, 401, "invalid credentials")
		return
	}
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	credential, ok := h.checkPassword(w, r, u, current)
	if !ok {
		return
	}
	if !credential.MustChangePassword {
		writeError(w, 401, "invalid credentials")
		return
	}
	if version, ok := h.replacePassword(w, r, u, credential, next); ok {
		h.completePasswordLogin(w, r, u, uuidToString(version), false)
	}
}
