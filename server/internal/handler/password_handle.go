package handler

import (
	"net/http"
	"os"
	"regexp"
	"strings"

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
	return auth.PasswordMode() && os.Getenv("MULTICA_ALLOW_NEW_HANDLES") == "true" &&
		len(h.cfg.AllowedEmails) == 0 && len(h.cfg.AllowedEmailDomains) == 0 && !auth.AccessAllowlistConfigured()
}

type handleLoginResponse struct {
	MustChangePassword bool   `json:"must_change_password"`
	TemporaryPassword  string `json:"temporary_password,omitempty"`
}

func (h *Handler) StartPasswordHandle(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier string `json:"identifier"`
	}
	if !h.passwordBody(w, r, &req) {
		return
	}
	handle := handleIdentifier(req.Identifier)
	if handle == "" || !h.handleSignupEnabled() {
		writeJSON(w, http.StatusOK, handleLoginResponse{})
		return
	}
	// Until rotation, this row reserves only the handle. No account or mailbox exists.
	temporary, digest := auth.NewActivation()
	n, err := h.Queries.ReservePasswordHandle(r.Context(), db.ReservePasswordHandleParams{Handle: handle, Digest: digest})
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	if n == 0 {
		writeJSON(w, http.StatusOK, handleLoginResponse{})
		return
	}
	writeJSON(w, http.StatusCreated, handleLoginResponse{MustChangePassword: true, TemporaryPassword: temporary})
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
		writeError(w, 400, "choose a different password of at least 15 characters and at most 1024 bytes")
		return
	}
	pending, err := h.pendingPasswordHandle(r, req.Identifier, req.Current)
	if err != nil {
		writeError(w, 503, "sign-in unavailable")
		return
	}
	if !pending {
		writeError(w, 401, "invalid credentials")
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
	h.completePasswordLogin(w, r, u, uuidToString(version))
}
