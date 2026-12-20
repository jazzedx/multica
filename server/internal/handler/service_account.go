package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// A workspace service account is the account daemons on self-hosted cloud
// machines sign in as. Turning the workspace setting on creates it as a
// plain member; it has no password, holds no seat, cannot be picked as a
// person and is not notified. Its runtimes make their machine self-hosted.
const (
	userKindHuman   = "human"
	userKindService = "service"

	// serviceAccountEmailDomain is a placeholder that can receive no mail;
	// password sign-in never resolves an address in it.
	serviceAccountEmailDomain = "service.multica.invalid"
	serviceAccountNamePrefix  = "Self-hosted cloud · "
	serviceAccountRole        = "member"

	serviceAccountBootstrapTTL       = time.Hour
	serviceAccountBootstrapTokenName = "Self-hosted cloud bootstrap"

	serviceAccountManagedMessage = "the workspace service account is managed from the self-hosted cloud settings"
)

func serviceAccountEmail(workspaceID pgtype.UUID) string {
	return "svc-" + uuidToString(workspaceID) + "@" + serviceAccountEmailDomain
}

// RegisterServiceAccountRoutes mounts the service-account endpoints. The
// caller's group already requires a workspace owner or admin.
func (h *Handler) RegisterServiceAccountRoutes(r chi.Router) {
	r.Route("/service-account", func(r chi.Router) {
		r.Use(RequireHumanActor)
		r.Get("/", h.GetWorkspaceServiceAccount)
		r.Put("/", h.EnableWorkspaceServiceAccount)
		r.Delete("/", h.DisableWorkspaceServiceAccount)
		r.Post("/bootstrap-token", h.IssueServiceAccountBootstrapToken)
		r.Get("/daemon-credentials", h.ListServiceAccountDaemonCredentials)
		r.Delete("/daemon-credentials/{credId}", h.RevokeServiceAccountDaemonCredential)
	})
}

type serviceAccountImpactResponse struct {
	Runtimes          int64 `json:"runtimes"`
	Agents            int64 `json:"agents"`
	DaemonCredentials int64 `json:"daemon_credentials"`
	// ReturnedRuntimes run on a member's own credential: turning the
	// setting off hands them back to that member instead of taking them
	// down, so they are not counted in Runtimes.
	ReturnedRuntimes int64 `json:"returned_runtimes"`
}

type serviceAccountResponse struct {
	UserID    string  `json:"user_id"`
	Name      string  `json:"name"`
	Email     string  `json:"email"`
	CreatedBy *string `json:"created_by"`
	CreatedAt string  `json:"created_at"`
}

type workspaceServiceAccountResponse struct {
	Enabled bool                          `json:"enabled"`
	Account *serviceAccountResponse       `json:"account"`
	Impact  *serviceAccountImpactResponse `json:"impact"`
}

func (h *Handler) loadServiceAccountState(ctx context.Context, workspaceID pgtype.UUID) (workspaceServiceAccountResponse, error) {
	row, err := h.Queries.GetWorkspaceServiceAccount(ctx, workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return workspaceServiceAccountResponse{}, nil
	}
	if err != nil {
		return workspaceServiceAccountResponse{}, err
	}
	impact, err := h.Queries.GetServiceAccountImpact(ctx, db.GetServiceAccountImpactParams{
		WorkspaceID: workspaceID, UserID: row.UserID,
	})
	if err != nil {
		return workspaceServiceAccountResponse{}, err
	}
	var createdBy *string
	if row.CreatedBy.Valid {
		id := uuidToString(row.CreatedBy)
		createdBy = &id
	}
	return workspaceServiceAccountResponse{
		Enabled: true,
		Account: &serviceAccountResponse{
			UserID:    uuidToString(row.UserID),
			Name:      row.UserName,
			Email:     row.UserEmail,
			CreatedBy: createdBy,
			CreatedAt: timestampToString(row.CreatedAt),
		},
		Impact: &serviceAccountImpactResponse{
			Runtimes:          impact.Runtimes,
			Agents:            impact.Agents,
			DaemonCredentials: impact.DaemonCredentials,
			ReturnedRuntimes:  impact.ReturnedRuntimes,
		},
	}, nil
}

// GetWorkspaceServiceAccount reports whether the setting is on and what
// turning it off would take down.
func (h *Handler) GetWorkspaceServiceAccount(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	state, err := h.loadServiceAccountState(r.Context(), workspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load service account")
		return
	}
	writeJSON(w, http.StatusOK, state)
}

// EnableWorkspaceServiceAccount turns the setting on: in one transaction it
// creates the account, adds it as a member and records the setting. Enabling
// an enabled workspace changes nothing.
func (h *Handler) EnableWorkspaceServiceAccount(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	actorID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	ws, err := h.Queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		writeError(w, http.StatusNotFound, "workspace not found")
		return
	}

	member, user, created, err := h.createWorkspaceServiceAccount(ctx, ws, parseUUID(actorID))
	if errors.Is(err, errServiceAccountWorkspaceGone) {
		writeError(w, http.StatusConflict, "workspace is being deleted")
		return
	}
	if err != nil {
		slog.Warn("enable service account failed", append(logger.RequestAttrs(r), "error", err, "workspace_id", uuidToString(workspaceID))...)
		writeError(w, http.StatusInternalServerError, "failed to enable service account")
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
		wsID := uuidToString(workspaceID)
		h.MembershipCache.Invalidate(ctx, uuidToString(user.ID), wsID)
		h.publish(protocol.EventMemberAdded, wsID, "member", actorID, map[string]any{
			"member":         h.memberWithUserResponse(member, user),
			"workspace_name": ws.Name,
		})
		slog.Info("service account enabled", append(logger.RequestAttrs(r), "workspace_id", wsID, "user_id", uuidToString(user.ID))...)
	}
	state, err := h.loadServiceAccountState(ctx, workspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load service account")
		return
	}
	writeJSON(w, status, state)
}

var errServiceAccountWorkspaceGone = errors.New("workspace is being deleted")

// createWorkspaceServiceAccount runs the enable transaction. Locks: the
// workspace row FOR KEY SHARE (twice, by the setting row and the member row,
// as every member admission does), then the new setting row. A concurrent
// enable waits on the setting's primary key and then creates nothing.
func (h *Handler) createWorkspaceServiceAccount(ctx context.Context, ws db.Workspace, actorID pgtype.UUID) (db.Member, db.User, bool, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return db.Member{}, db.User{}, false, err
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)

	userID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := qtx.InsertWorkspaceServiceAccount(ctx, db.InsertWorkspaceServiceAccountParams{
		WorkspaceID: ws.ID, UserID: userID, CreatedBy: actorID,
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// Either already enabled, or the workspace is going away.
			if _, gerr := h.Queries.GetWorkspaceServiceAccountUserID(ctx, ws.ID); gerr == nil {
				return db.Member{}, db.User{}, false, nil
			}
			return db.Member{}, db.User{}, false, errServiceAccountWorkspaceGone
		}
		return db.Member{}, db.User{}, false, err
	}
	user, err := qtx.CreateServiceAccountUser(ctx, db.CreateServiceAccountUserParams{
		ID:    userID,
		Name:  serviceAccountNamePrefix + ws.Name,
		Email: serviceAccountEmail(ws.ID),
	})
	if err != nil {
		return db.Member{}, db.User{}, false, err
	}
	member, err := qtx.CreateMember(ctx, db.CreateMemberParams{
		WorkspaceID: ws.ID, UserID: userID, Role: serviceAccountRole,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.Member{}, db.User{}, false, errServiceAccountWorkspaceGone
	}
	if err != nil {
		return db.Member{}, db.User{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return db.Member{}, db.User{}, false, err
	}
	return member, user, true, nil
}

type disableServiceAccountRequest struct {
	Confirm bool `json:"confirm"`
}

// DisableWorkspaceServiceAccount turns the setting off. It needs
// {"confirm": true}; without it nothing changes and 409 returns what would
// be taken down. Then the account leaves the workspace the way a removed
// member does (agents on its runtimes archived, their tasks cancelled), its
// credentials are deleted and the account is tombstoned. A retry after a
// partial failure resumes where it stopped.
func (h *Handler) DisableWorkspaceServiceAccount(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	actorID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	var req disableServiceAccountRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	ctx := r.Context()
	state, err := h.loadServiceAccountState(ctx, workspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load service account")
		return
	}
	if !state.Enabled {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !req.Confirm {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":  "turning off the service account needs confirmation",
			"code":   "confirmation_required",
			"impact": state.Impact,
		})
		return
	}

	serviceUserID := parseUUID(state.Account.UserID)
	wsID := uuidToString(workspaceID)
	// Machines that run on a member's own credential go back to that member
	// before the account leaves, so only machines that sign in as the
	// account are taken down with it. Idempotent, so a retry repeats it.
	// While the account is a member this runs inside the revocation's
	// transaction: a member's register could otherwise move the returned
	// rows back to the account before the revocation selects its runtimes,
	// and their agents would be archived.
	var returned []pgtype.UUID
	returnRuntimes := func(ctx context.Context, q *db.Queries) error {
		var err error
		returned, err = q.ReturnServiceAccountRuntimesToTransportOwners(ctx, db.ReturnServiceAccountRuntimesToTransportOwnersParams{
			WorkspaceID: workspaceID, ServiceAccountID: serviceUserID,
		})
		return err
	}
	member, err := h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{
		UserID: serviceUserID, WorkspaceID: workspaceID,
	})
	switch {
	case err == nil:
		result, rerr := h.revokeAndRemoveMember(withRevokeBeforeRuntimeSelection(ctx, returnRuntimes), workspaceID, serviceUserID, member.ID, parseUUID(actorID))
		if rerr != nil {
			slog.Warn("disable service account: revoke failed", append(logger.RequestAttrs(r), "error", rerr, "workspace_id", wsID)...)
			writeError(w, http.StatusInternalServerError, "failed to disable service account")
			return
		}
		h.Hub.DisconnectMember(wsID, state.Account.UserID, uuidToString(member.ID))
		h.settleMemberCapacityRelease(ctx, uuid.UUID(workspaceID.Bytes), uuid.UUID(member.ID.Bytes))
		h.MembershipCache.Invalidate(ctx, state.Account.UserID, wsID)
		logRevocation(result, wsID, state.Account.UserID)
		h.publishRevocation(ctx, result, wsID, "member", actorID)
		h.publish(protocol.EventMemberRemoved, wsID, "member", actorID, map[string]any{
			"member_id":    uuidToString(member.ID),
			"workspace_id": wsID,
			"user_id":      state.Account.UserID,
		})
		h.notifyDaemonWorkspacesChanged(state.Account.UserID)
	case errors.Is(err, pgx.ErrNoRows):
		// A previous attempt already removed the membership; nothing is
		// revoked any more, so the return runs on its own.
		if err := returnRuntimes(ctx, h.Queries); err != nil {
			slog.Warn("disable service account: return member-run runtimes failed", append(logger.RequestAttrs(r), "error", err, "workspace_id", wsID)...)
			writeError(w, http.StatusInternalServerError, "failed to disable service account")
			return
		}
	default:
		writeError(w, http.StatusInternalServerError, "failed to disable service account")
		return
	}
	if len(returned) > 0 {
		h.PublishRuntimeRefresh(wsID, "member", actorID, "service_account")
	}

	retired, err := h.retireServiceAccount(ctx, workspaceID)
	if err != nil {
		slog.Warn("disable service account: retire failed", append(logger.RequestAttrs(r), "error", err, "workspace_id", wsID)...)
		writeError(w, http.StatusInternalServerError, "failed to disable service account")
		return
	}
	h.afterServiceAccountRetired(ctx, retired)
	slog.Info("service account disabled", append(logger.RequestAttrs(r), "workspace_id", wsID, "user_id", state.Account.UserID)...)
	w.WriteHeader(http.StatusNoContent)
}

type retiredServiceAccount struct {
	userID            pgtype.UUID
	tokenHashes       []string
	daemonTokenHashes []string
}

// retireServiceAccount deletes the setting row, the account's credentials
// and tombstones it, in one transaction. Locks: the setting row first (the
// delete), then the user row (the tombstone). Issuing a bootstrap token
// holds the setting row FOR SHARE, so it either finishes first and its
// token is deleted here, or waits and finds the setting gone.
func (h *Handler) retireServiceAccount(ctx context.Context, workspaceID pgtype.UUID) (retiredServiceAccount, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return retiredServiceAccount{}, err
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	userID, err := qtx.DeleteWorkspaceServiceAccount(ctx, workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return retiredServiceAccount{}, nil
	}
	if err != nil {
		return retiredServiceAccount{}, err
	}
	out, err := retireServiceAccountUser(ctx, qtx, userID)
	if err != nil {
		return retiredServiceAccount{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return retiredServiceAccount{}, err
	}
	return out, nil
}

// retireServiceAccountUser deletes every credential of a service account and
// tombstones it. The caller owns the transaction.
func retireServiceAccountUser(ctx context.Context, qtx *db.Queries, userID pgtype.UUID) (retiredServiceAccount, error) {
	out := retiredServiceAccount{userID: userID}
	credentialHashes, err := qtx.DeleteDaemonCredentialsByUser(ctx, userID)
	if err != nil {
		return out, err
	}
	patHashes, err := qtx.DeletePersonalAccessTokensByUser(ctx, userID)
	if err != nil {
		return out, err
	}
	out.tokenHashes = append(credentialHashes, patHashes...)
	if err := qtx.DeleteTaskTokensByUser(ctx, userID); err != nil {
		return out, err
	}
	if out.daemonTokenHashes, err = qtx.DeleteDaemonTokensByOwner(ctx, userID); err != nil {
		return out, err
	}
	if _, err := qtx.TombstoneUser(ctx, userID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}
	return out, nil
}

// afterServiceAccountRetired makes a committed retirement take effect on
// every node: the token caches drop the deleted credentials and the account
// reads as deleted.
func (h *Handler) afterServiceAccountRetired(ctx context.Context, retired retiredServiceAccount) {
	if !retired.userID.Valid {
		return
	}
	auth.ActiveAccountStates().MarkDeleted(ctx, uuidToString(retired.userID))
	for _, hash := range retired.tokenHashes {
		h.PATCache.Invalidate(ctx, hash)
	}
	for _, hash := range retired.daemonTokenHashes {
		h.DaemonTokenCache.Invalidate(ctx, hash)
	}
}

// retireWorkspaceServiceAccounts is the workspace-delete step: the setting
// row goes with the workspace and its account is retired in the same
// transaction. The caller passes the result to afterServiceAccountRetired once
// the transaction commits.
func retireWorkspaceServiceAccounts(ctx context.Context, qtx *db.Queries, workspaceID pgtype.UUID) ([]retiredServiceAccount, error) {
	userIDs, err := qtx.DeleteWorkspaceServiceAccounts(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	retired := make([]retiredServiceAccount, 0, len(userIDs))
	for _, userID := range userIDs {
		out, err := retireServiceAccountUser(ctx, qtx, userID)
		if err != nil {
			return nil, err
		}
		retired = append(retired, out)
	}
	return retired, nil
}

type serviceAccountBootstrapTokenResponse struct {
	Token     string `json:"token"`
	ExpiresAt string `json:"expires_at"`
}

// IssueServiceAccountBootstrapToken issues a one-hour personal access token
// of the service account, bound to this workspace. A daemon that logs in
// with it trades it for a daemon credential on first start, so the daemon
// keeps running after the token expires.
func (h *Handler) IssueServiceAccountBootstrapToken(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	ctx := r.Context()
	raw, err := auth.GeneratePATToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}
	expiresAt := time.Now().Add(serviceAccountBootstrapTTL)

	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	row, err := qtx.LockWorkspaceServiceAccount(ctx, workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "the service account is not enabled")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}
	prefix := raw
	if len(prefix) > 12 {
		prefix = prefix[:12]
	}
	if _, err := qtx.CreatePersonalAccessToken(ctx, db.CreatePersonalAccessTokenParams{
		UserID:      row.UserID,
		Name:        serviceAccountBootstrapTokenName,
		TokenHash:   auth.HashToken(raw),
		TokenPrefix: prefix,
		ExpiresAt:   pgtype.Timestamptz{Time: expiresAt, Valid: true},
		WorkspaceID: workspaceID,
		Source:      "cli",
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}
	slog.Info("service account bootstrap token issued", append(logger.RequestAttrs(r), "workspace_id", uuidToString(workspaceID))...)
	writeJSON(w, http.StatusCreated, serviceAccountBootstrapTokenResponse{
		Token:     raw,
		ExpiresAt: expiresAt.UTC().Format(time.RFC3339),
	})
}

// ListServiceAccountDaemonCredentials lists the daemons signed in as the
// service account, one per machine and profile.
func (h *Handler) ListServiceAccountDaemonCredentials(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	userID, err := h.Queries.GetWorkspaceServiceAccountUserID(r.Context(), workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, []DaemonCredentialResponse{})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list daemon credentials")
		return
	}
	rows, err := h.Queries.ListDaemonCredentialsByUser(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list daemon credentials")
		return
	}
	resp := make([]DaemonCredentialResponse, len(rows))
	for i, row := range rows {
		resp[i] = DaemonCredentialResponse{
			ID:         uuidToString(row.ID),
			DaemonID:   row.DaemonID,
			Profile:    row.Profile,
			DeviceName: row.DeviceName,
			CreatedAt:  timestampToString(row.CreatedAt),
			LastUsedAt: timestampToPtr(row.LastUsedAt),
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// RevokeServiceAccountDaemonCredential disconnects one daemon of the service
// account. The account's login tokens go with it: a daemon keeps the token it
// signed in with, and would otherwise trade it for a new credential on its
// next start. The daemon cannot sign in again until an admin creates a new
// login token.
func (h *Handler) RevokeServiceAccountDaemonCredential(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	credentialID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "credId"), "credential id")
	if !ok {
		return
	}
	ctx := r.Context()
	userID, err := h.Queries.GetWorkspaceServiceAccountUserID(ctx, workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "the service account is not enabled")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke daemon credential")
		return
	}
	hashes, err := h.revokeServiceAccountDaemonCredential(ctx, userID, credentialID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke daemon credential")
		return
	}
	for _, hash := range hashes {
		h.PATCache.Invalidate(ctx, hash)
	}
	w.WriteHeader(http.StatusNoContent)
}

// revokeServiceAccountDaemonCredential deletes the credential and, when it
// was the account's, every login token of the account, in one transaction.
// It returns the deleted token hashes for the cache.
func (h *Handler) revokeServiceAccountDaemonCredential(ctx context.Context, userID, credentialID pgtype.UUID) ([]string, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	hash, err := qtx.RevokeDaemonCredential(ctx, db.RevokeDaemonCredentialParams{ID: credentialID, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	patHashes, err := qtx.DeletePersonalAccessTokensByUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return append([]string{hash}, patHashes...), nil
}

// requireNotServiceAccountMember answers 409 for member-management requests
// aimed at the workspace service account: only the workspace setting adds or
// removes it, and its role never changes.
func (h *Handler) requireNotServiceAccountMember(w http.ResponseWriter, r *http.Request, userID pgtype.UUID) bool {
	isService, err := h.Queries.IsServiceAccountUser(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load member")
		return false
	}
	if isService {
		writeError(w, http.StatusConflict, serviceAccountManagedMessage)
		return false
	}
	return true
}
