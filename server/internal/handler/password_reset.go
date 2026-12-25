package handler

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) passwordResetMember(r *http.Request, email string) (pgtype.UUID, pgtype.UUID, error) {
	var none pgtype.UUID
	if email == "" {
		return none, none, pgx.ErrNoRows
	}
	u, err := h.passwordUser(r, email)
	if err != nil {
		return none, none, err
	}
	credential, err := h.Queries.PasswordCredential(r.Context(), u.ID)
	if err != nil {
		return none, none, err
	}
	if !strings.EqualFold(u.Email, email) || (credential.PasswordLoginEmail.Valid && credential.PasswordLoginEmail.String != email) {
		return none, none, pgx.ErrNoRows
	}
	return u.ID, credential.SessionVersion, nil
}

// A password change invalidates any challenge issued for the previous version.
func resetCodeInput(version pgtype.UUID, code string) string {
	return "password-reset:" + uuidToString(version) + ":" + code
}

func (h *Handler) RequestMemberPasswordReset(w http.ResponseWriter, r *http.Request) {
	var req SendCodeRequest
	if !h.passwordBody(w, r, &req) {
		return
	}
	email := h.memberCodeEmail(req.Email)
	userID, version, err := h.passwordResetMember(r, email)
	if errors.Is(err, pgx.ErrNoRows) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "password reset unavailable")
		return
	}
	code, err := generateCode()
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "password reset unavailable")
		return
	}
	ctx := r.Context()
	hash := auth.HashVerificationCode(email, resetCodeInput(version, code))
	rows, err := h.Queries.StartMemberPasswordReset(ctx, db.StartMemberPasswordResetParams{
		UserID: userID, SessionVersion: version, CodeHash: hash,
	})
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "password reset unavailable")
		return
	}
	if rows == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err := h.EmailService.SendPasswordResetCode(email, code); err != nil {
		// Release only this challenge's cooldown, even if the requester already disconnected.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		if err := h.Queries.DiscardUndeliveredPasswordReset(cleanup, db.DiscardUndeliveredPasswordResetParams{UserID: userID, CodeHash: hash}); err != nil {
			slog.Warn("failed to discard undelivered password reset code", "error", err)
		}
		writeError(w, http.StatusServiceUnavailable, "password reset email unavailable")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) ConfirmMemberPasswordReset(w http.ResponseWriter, r *http.Request) {
	var req struct {
		VerifyCodeRequest
		NewPassword string `json:"new_password"`
	}
	if !h.passwordBody(w, r, &req) {
		return
	}
	const invalid = "invalid or expired reset code"
	email := h.memberCodeEmail(req.Email)
	code := strings.TrimSpace(req.Code)
	if !auth.NewPasswordValid(req.NewPassword) || !isSixDigitCode(code) || email == "" {
		writeError(w, http.StatusBadRequest, invalid)
		return
	}
	if !h.verificationAttemptsAllowed(w, r, email) {
		return
	}
	userID, version, err := h.passwordResetMember(r, email)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusBadRequest, invalid)
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "password reset unavailable")
		return
	}
	ctx := r.Context()
	hash, err := h.Queries.AttemptMemberPasswordReset(ctx, db.AttemptMemberPasswordResetParams{UserID: userID, SessionVersion: version})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusBadRequest, invalid)
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "password reset unavailable")
		return
	}
	if !auth.VerifyVerificationCodeHash(email, resetCodeInput(version, code), hash) {
		h.recordVerificationFailure(ctx, email)
		writeError(w, http.StatusBadRequest, invalid)
		return
	}
	rows, err := h.Queries.CompleteMemberPasswordReset(ctx, db.CompleteMemberPasswordResetParams{
		UserID: userID, SessionVersion: version, CodeHash: hash, Email: email, NewVerifier: auth.HashPassword(req.NewPassword),
	})
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "password reset unavailable")
		return
	}
	if rows == 0 {
		writeError(w, http.StatusBadRequest, invalid)
		return
	}
	_ = h.Queries.ResetVerificationCodeLockout(ctx, email)
	w.WriteHeader(http.StatusNoContent)
}
