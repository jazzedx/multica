package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A machine is every runtime one daemon registers in a workspace. Its kind
// decides who manages it: a personal computer belongs to the runtime owner, a
// self-hosted cloud machine is a workspace asset managed by owners and admins.
const (
	machineKindPersonal   = "personal"
	machineKindSelfHosted = "self_hosted"

	// machineKindSourceOverride: an owner/admin set the kind explicitly.
	machineKindSourceOverride = "override"
	// machineKindSourceServiceAccount: inferred because the machine's
	// runtimes are owned by the workspace service account.
	machineKindSourceServiceAccount = "service_account"
	// machineKindSourceDefault: nothing set and nothing inferred.
	machineKindSourceDefault = "default"

	maxMachineLabels      = 20
	maxMachineLabelLength = 64
	maxMachineDaemonIDLen = 255
)

// RuntimeMachineResponse is the machine a runtime belongs to, as decorated
// onto runtime list rows.
type RuntimeMachineResponse struct {
	Kind       string   `json:"kind"`
	KindSource string   `json:"kind_source"`
	Labels     []string `json:"labels"`
	// ConnectedBy is the member whose own credential runs a self-hosted
	// machine the service account owns; empty when the machine signs in as
	// the account itself. Only the runtime list fills it.
	ConnectedBy *string `json:"connected_by,omitempty"`
}

type workspaceMachineResponse struct {
	DaemonID string `json:"daemon_id"`
	RuntimeMachineResponse
	// ServiceAccountRequired: the machine was marked self-hosted while the
	// workspace has no service account, so its runtimes stay with the
	// member who runs them until the account is turned on.
	ServiceAccountRequired bool `json:"service_account_required,omitempty"`
	// SharedDefinitionAgents counts active agents on the machine that run a
	// shared squad definition; they stop claiming tasks once the machine
	// becomes a workspace asset.
	SharedDefinitionAgents int64 `json:"shared_definition_agents,omitempty"`
}

// effectiveMachineKind resolves a machine's kind on the server. The daemon
// never declares it: only an owner/admin override or service-account
// ownership can make a machine self-hosted.
func effectiveMachineKind(override pgtype.Text, ownedByServiceAccount bool) (kind, source string) {
	if override.Valid && (override.String == machineKindPersonal || override.String == machineKindSelfHosted) {
		return override.String, machineKindSourceOverride
	}
	if ownedByServiceAccount {
		return machineKindSelfHosted, machineKindSourceServiceAccount
	}
	return machineKindPersonal, machineKindSourceDefault
}

// workspaceServiceAccountUserIDs returns the users acting as the workspace's
// service account: the one the workspace setting created, if it is on.
//
// Callers test each runtime's own owner against this set. That equals a
// per-daemon test because registration refuses a daemon whose existing
// runtimes in the workspace belong to someone else (MUL-8154), so every
// runtime of one machine shares an owner.
func (h *Handler) workspaceServiceAccountUserIDs(ctx context.Context, workspaceID pgtype.UUID) (map[pgtype.UUID]struct{}, error) {
	userID, err := h.Queries.GetWorkspaceServiceAccountUserID(ctx, workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return map[pgtype.UUID]struct{}{userID: {}}, nil
}

func machineView(row *db.ListWorkspaceMachinesRow, ownedByServiceAccount bool) RuntimeMachineResponse {
	var override pgtype.Text
	labels := []string{}
	if row != nil {
		override = row.Kind
		if row.Labels != nil {
			labels = row.Labels
		}
	}
	kind, source := effectiveMachineKind(override, ownedByServiceAccount)
	return RuntimeMachineResponse{Kind: kind, KindSource: source, Labels: labels}
}

// isWorkspaceMachineRuntime reports whether a runtime runs on a machine the
// workspace can classify: a daemon in local mode. Vendor-hosted (cloud mode)
// runtimes are never personal computers or self-hosted machines, so stored
// settings and ownership never change their kind.
func isWorkspaceMachineRuntime(daemonID pgtype.Text, runtimeMode string) bool {
	return daemonID.Valid && runtimeMode == "local"
}

// decorateRuntimeMachines fills the machine field of each runtime response.
// runtimes and resp are parallel slices.
func (h *Handler) decorateRuntimeMachines(ctx context.Context, workspaceID pgtype.UUID, runtimes []db.AgentRuntime, resp []AgentRuntimeResponse) error {
	rows, err := h.Queries.ListWorkspaceMachines(ctx, workspaceID)
	if err != nil {
		return err
	}
	serviceUsers, err := h.workspaceServiceAccountUserIDs(ctx, workspaceID)
	if err != nil {
		return err
	}
	settings := make(map[string]*db.ListWorkspaceMachinesRow, len(rows))
	for i := range rows {
		settings[rows[i].DaemonID] = &rows[i]
	}
	for i, rt := range runtimes {
		if !isWorkspaceMachineRuntime(rt.DaemonID, rt.RuntimeMode) {
			view := machineView(nil, false)
			resp[i].Machine = &view
			continue
		}
		_, serviceOwned := serviceUsers[rt.OwnerID]
		view := machineView(settings[rt.DaemonID.String], rt.OwnerID.Valid && serviceOwned)
		view.ConnectedBy = uuidToPtr(rt.TransportOwnerID)
		resp[i].Machine = &view
	}
	return nil
}

// normalizeMachineLabels trims, drops empty entries and removes duplicates
// (case-insensitively, keeping the first spelling) before enforcing limits.
func normalizeMachineLabels(raw []string) ([]string, string) {
	labels := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, label := range raw {
		label = strings.TrimSpace(label)
		if label == "" {
			continue
		}
		if utf8.RuneCountInString(label) > maxMachineLabelLength {
			return nil, "label is too long"
		}
		if strings.IndexFunc(label, unicode.IsControl) >= 0 {
			return nil, "label contains control characters"
		}
		key := strings.ToLower(label)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		labels = append(labels, label)
	}
	if len(labels) > maxMachineLabels {
		return nil, "too many labels"
	}
	return labels, ""
}

type updateWorkspaceMachineRequest struct {
	// Kind is tri-state: absent leaves it unchanged, null clears the
	// override, a string sets it.
	Kind   json.RawMessage `json:"kind"`
	Labels *[]string       `json:"labels"`
}

// UpdateWorkspaceMachine sets a machine's kind (owner/admin only) and labels
// (owner/admin or the machine's runtime owner).
func (h *Handler) UpdateWorkspaceMachine(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	// chi matches on the escaped path when the client's escaping differs
	// from Go's (e.g. ':' or '@' from encodeURIComponent), so unescape here.
	daemonID, err := url.PathUnescape(chi.URLParam(r, "daemonId"))
	if err != nil || daemonID == "" || len(daemonID) > maxMachineDaemonIDLen {
		writeError(w, http.StatusBadRequest, "invalid daemon id")
		return
	}
	member, ok := middleware.MemberFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusForbidden, "not a workspace member")
		return
	}

	var req updateWorkspaceMachineRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	params := db.UpsertWorkspaceMachineParams{
		WorkspaceID: workspaceID,
		DaemonID:    daemonID,
		UpdatedBy:   member.UserID,
	}
	if len(req.Kind) > 0 {
		params.SetKind = true
		if string(req.Kind) != "null" {
			var kind string
			if err := json.Unmarshal(req.Kind, &kind); err != nil || (kind != machineKindPersonal && kind != machineKindSelfHosted) {
				writeError(w, http.StatusBadRequest, "kind must be personal, self_hosted or null")
				return
			}
			params.Kind = pgtype.Text{String: kind, Valid: true}
		}
	}
	if req.Labels != nil {
		labels, msg := normalizeMachineLabels(*req.Labels)
		if msg != "" {
			writeError(w, http.StatusBadRequest, msg)
			return
		}
		params.SetLabels = true
		params.Labels = labels
	}
	if !params.SetKind && !params.SetLabels {
		writeError(w, http.StatusBadRequest, "nothing to update")
		return
	}

	runtimes, err := h.Queries.ListMachineRuntimes(r.Context(), db.ListMachineRuntimesParams{
		WorkspaceID: workspaceID,
		DaemonID:    daemonID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load machine")
		return
	}
	// Only local-mode runtimes make a daemon a machine of the workspace; a
	// daemon hosting only vendor-hosted runtimes cannot be classified.
	owners := make([]pgtype.UUID, 0, len(runtimes))
	for _, rt := range runtimes {
		if isWorkspaceMachineRuntime(pgtype.Text{String: daemonID, Valid: true}, rt.RuntimeMode) {
			owners = append(owners, rt.OwnerID)
		}
	}
	if len(owners) == 0 {
		writeError(w, http.StatusNotFound, "machine not found")
		return
	}

	isAdmin := roleAllowed(member.Role, "owner", "admin")
	if params.SetKind && !isAdmin {
		writeError(w, http.StatusForbidden, "only workspace owners and admins can change a machine's kind")
		return
	}
	if params.SetLabels && !isAdmin && !h.requestOwnsMachine(r, member, owners) {
		writeError(w, http.StatusForbidden, "you cannot edit this machine's labels")
		return
	}

	row, change, err := h.updateWorkspaceMachineTx(r.Context(), params)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "workspace not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update machine")
		return
	}

	serviceUsers, err := h.workspaceServiceAccountUserIDs(r.Context(), workspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load machine")
		return
	}
	ownedByServiceAccount := false
	for _, owner := range owners {
		if _, ok := serviceUsers[owner]; ok && owner.Valid {
			ownedByServiceAccount = true
			break
		}
	}
	view := machineView(&db.ListWorkspaceMachinesRow{DaemonID: row.DaemonID, Kind: row.Kind, Labels: row.Labels}, ownedByServiceAccount)

	userID := uuidToString(member.UserID)
	h.PublishRuntimeRefresh(uuidToString(workspaceID), "member", userID, "machine")
	writeJSON(w, http.StatusOK, workspaceMachineResponse{
		DaemonID:               row.DaemonID,
		RuntimeMachineResponse: view,
		ServiceAccountRequired: change.serviceAccountRequired,
		SharedDefinitionAgents: change.sharedDefinitionAgents,
	})
}

type machineKindChange struct {
	serviceAccountRequired bool
	sharedDefinitionAgents int64
}

// updateWorkspaceMachineTx writes the machine row and moves its runtimes'
// ownership in one transaction, so a kind change takes effect at once in
// both directions: self-hosted hands the runtimes to the workspace service
// account (the member who runs the daemon stays its credential owner), and
// personal gives them back with the access policy they had before.
func (h *Handler) updateWorkspaceMachineTx(ctx context.Context, params db.UpsertWorkspaceMachineParams) (db.UpsertWorkspaceMachineRow, machineKindChange, error) {
	var change machineKindChange
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return db.UpsertWorkspaceMachineRow{}, change, err
	}
	defer tx.Rollback(context.Background())
	qtx := h.Queries.WithTx(tx)

	row, err := qtx.UpsertWorkspaceMachine(ctx, params)
	if err != nil {
		return db.UpsertWorkspaceMachineRow{}, change, err
	}
	daemonID := strToText(params.DaemonID)
	if params.SetKind && params.Kind.Valid {
		switch params.Kind.String {
		case machineKindPersonal:
			if err := qtx.ReclaimPersonalMachineRuntimes(ctx, db.ReclaimPersonalMachineRuntimesParams{
				WorkspaceID: params.WorkspaceID,
				DaemonID:    daemonID,
			}); err != nil {
				return db.UpsertWorkspaceMachineRow{}, change, err
			}
		case machineKindSelfHosted:
			serviceUserID, err := qtx.GetWorkspaceServiceAccountUserID(ctx, params.WorkspaceID)
			if errors.Is(err, pgx.ErrNoRows) {
				change.serviceAccountRequired = true
				break
			}
			if err != nil {
				return db.UpsertWorkspaceMachineRow{}, change, err
			}
			shared, err := qtx.CountSharedDefinitionAgentsOnMachine(ctx, db.CountSharedDefinitionAgentsOnMachineParams{
				WorkspaceID: params.WorkspaceID,
				DaemonID:    daemonID,
			})
			if err != nil {
				return db.UpsertWorkspaceMachineRow{}, change, err
			}
			adopted, err := qtx.AdoptSelfHostedMachineRuntimesByAdmin(ctx, db.AdoptSelfHostedMachineRuntimesByAdminParams{
				ServiceAccountID: serviceUserID,
				WorkspaceID:      params.WorkspaceID,
				DaemonID:         daemonID,
			})
			if err != nil {
				return db.UpsertWorkspaceMachineRow{}, change, err
			}
			// Only this change breaks those agents; a machine that was
			// already the workspace's has nothing new to warn about.
			if len(adopted) > 0 {
				change.sharedDefinitionAgents = shared
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return db.UpsertWorkspaceMachineRow{}, change, err
	}
	return row, change, nil
}

// requestOwnsMachine mirrors canEditRuntime's owner branch across every
// runtime the daemon hosts in the workspace.
func (h *Handler) requestOwnsMachine(r *http.Request, member db.Member, owners []pgtype.UUID) bool {
	for _, owner := range owners {
		if owner.Valid && owner == member.UserID && h.requestIsUser(r, owner) {
			return true
		}
	}
	return false
}
