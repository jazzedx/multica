package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

const enrollPrefix = "mre_"
const stationPrefix = "mrs_"

// The public ID makes hash checks a primary-key lookup. The secret is independent for each purpose.
func newRelayToken(prefix string, id pgtype.UUID) string {
	var secret [32]byte
	rand.Read(secret[:])
	return prefix + uuidToString(id) + "." + base64.RawURLEncoding.EncodeToString(secret[:])
}
func relayTokenID(token, prefix string) (pgtype.UUID, bool) {
	raw, ok := strings.CutPrefix(token, prefix)
	id, secret, found := strings.Cut(raw, ".")
	if !ok || !found || len(secret) != 43 || len(id) != 36 {
		return pgtype.UUID{}, false
	}
	parsed, err := util.ParseUUID(id)
	return parsed, err == nil
}
func (h *Handler) requireRelayTLS(w http.ResponseWriter, r *http.Request) bool {
	if h.requestScheme(r) != "https" {
		writeError(w, 400, "HTTPS required")
		return false
	}
	return true
}

type relayUpgrade struct {
	Status         string `json:"status"`
	RunningVersion string `json:"running_version,omitempty"`
	GOOS           string `json:"goos,omitempty"`
	GOARCH         string `json:"goarch,omitempty"`
	TargetRelease  string `json:"target_release,omitempty"`
}

type workspaceRelayView struct {
	ID         pgtype.UUID        `json:"id"`
	Name       string             `json:"name"`
	Platform   pgtype.Text        `json:"platform"`
	LastSeenAt pgtype.Timestamptz `json:"last_seen_at"`
	Status     string             `json:"status"`
	Paused     bool               `json:"paused"`
	Upgrade    *relayUpgrade      `json:"upgrade,omitempty"`
}

func (h *Handler) workspaceRelayView(row db.ListWorkspaceRelaysRow) workspaceRelayView {
	v := workspaceRelayView{ID: row.ID, Name: row.Name, Platform: row.Platform, LastSeenAt: row.LastSeenAt, Status: row.Status, Paused: row.Paused}
	if row.Status != "online" && row.Status != "offline" {
		return v
	}
	upgrade := &relayUpgrade{Status: "unknown"}
	v.Upgrade = upgrade
	report := wire.ParseRuntimeReport(row.Runtime)
	if row.Status == "online" && report.Version != "" {
		upgrade.RunningVersion, upgrade.GOOS, upgrade.GOARCH = report.Version, report.GOOS, report.GOARCH
		if h.RelayUpgradeStatus != nil {
			upgrade.Status, upgrade.TargetRelease = h.RelayUpgradeStatus(report)
		}
	}
	return v
}

func (h *Handler) GetWorkspaceRelay(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "relayID"), "relay id")
	if !ok {
		return
	}
	rows, err := h.Queries.ListWorkspaceRelays(r.Context(), db.ListWorkspaceRelaysParams{WorkspaceID: ws, RelayID: id})
	if err != nil {
		writeError(w, 500, "failed to load relay")
		return
	}
	if len(rows) == 0 {
		writeError(w, 404, "relay not found")
		return
	}
	writeJSON(w, 200, h.workspaceRelayView(rows[0]))
}

func (h *Handler) ListWorkspaceRelays(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	member, _ := middleware.MemberFromContext(r.Context())
	rows, err := h.Queries.ListWorkspaceRelays(r.Context(), db.ListWorkspaceRelaysParams{WorkspaceID: ws})
	if err != nil {
		writeError(w, 500, "failed to list relays")
		return
	}
	relays := make([]workspaceRelayView, 0, len(rows))
	for _, row := range rows {
		relays = append(relays, h.workspaceRelayView(row))
	}
	writeJSON(w, 200, map[string]any{"can_manage": roleAllowed(member.Role, "owner", "admin") && !isMachineCredentialActor(r), "relays": relays})
}

// workspaceRelayChoice is what a member needs to pick a relay for a connection:
// its identity and state, without the station's platform, activity or upgrade details.
type workspaceRelayChoice struct {
	ID     pgtype.UUID `json:"id"`
	Name   string      `json:"name"`
	Status string      `json:"status"`
	Paused bool        `json:"paused"`
}

// ListWorkspaceRelayChoices returns the workspace relays a member may select
// when connecting an app or a service. Managing the stations stays admin-only.
func (h *Handler) ListWorkspaceRelayChoices(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	rows, err := h.Queries.ListWorkspaceRelays(r.Context(), db.ListWorkspaceRelaysParams{WorkspaceID: ws})
	if err != nil {
		writeError(w, 500, "failed to list relays")
		return
	}
	relays := make([]workspaceRelayChoice, 0, len(rows))
	for _, row := range rows {
		relays = append(relays, workspaceRelayChoice{ID: row.ID, Name: row.Name, Status: row.Status, Paused: row.Paused})
	}
	writeJSON(w, 200, map[string]any{"relays": relays})
}
func (h *Handler) CreateWorkspaceRelay(w http.ResponseWriter, r *http.Request) {
	if !h.requireRelayTLS(w, r) {
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil {
		writeError(w, 400, "invalid request")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || utf8.RuneCountInString(req.Name) > 128 {
		writeError(w, 400, "name must contain 1 to 128 characters")
		return
	}
	id := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	token := newRelayToken(enrollPrefix, id)
	expires, err := h.Queries.CreateWorkspaceRelay(r.Context(), db.CreateWorkspaceRelayParams{ID: id, WorkspaceID: ws, Name: req.Name, EnrollmentHash: auth.HashToken(token)})
	if err != nil {
		writeError(w, 500, "failed to create relay")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 201, map[string]any{"id": id, "enrollment_token": token, "expires_at": expires})
}

// CreateWorkspaceRelayEnrollment issues a fresh one-time code for a relay that
// is still pending registration. Only the code's hash is stored, so reopening
// the registration commands issues a new code and invalidates the old one.
func (h *Handler) CreateWorkspaceRelayEnrollment(w http.ResponseWriter, r *http.Request) {
	if !h.requireRelayTLS(w, r) {
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "relayID"), "relay id")
	if !ok {
		return
	}
	rows, err := h.Queries.ListWorkspaceRelays(r.Context(), db.ListWorkspaceRelaysParams{WorkspaceID: ws, RelayID: id})
	if err != nil {
		writeError(w, 500, "failed to load relay")
		return
	}
	if len(rows) == 0 {
		writeError(w, 404, "relay not found")
		return
	}
	token := newRelayToken(enrollPrefix, id)
	expires, err := h.Queries.ReissueWorkspaceRelayEnrollment(r.Context(), db.ReissueWorkspaceRelayEnrollmentParams{
		EnrollmentHash: auth.HashToken(token),
		ID:             id,
		WorkspaceID:    ws,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 409, "relay is not pending registration")
		return
	}
	if err != nil {
		writeError(w, 500, "failed to create enrollment code")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"id": id, "enrollment_token": token, "expires_at": expires})
}

func (h *Handler) EnrollWorkspaceRelay(w http.ResponseWriter, r *http.Request) {
	if !h.requireRelayTLS(w, r) {
		return
	}
	var req struct {
		EnrollmentToken string `json:"enrollment_token"`
		Platform        string `json:"platform"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil || (req.Platform != "windows" && req.Platform != "linux") {
		writeError(w, 400, "invalid registration or platform")
		return
	}
	id, ok := relayTokenID(req.EnrollmentToken, enrollPrefix)
	if !ok {
		writeError(w, 401, "invalid enrollment token")
		return
	}
	token := newRelayToken(stationPrefix, id)
	n, err := h.Queries.EnrollWorkspaceRelay(r.Context(), db.EnrollWorkspaceRelayParams{ID: id, Platform: req.Platform, EnrollmentHash: auth.HashToken(req.EnrollmentToken), CredentialHash: auth.HashToken(token)})
	if err != nil {
		writeError(w, 503, "registration unavailable")
		return
	}
	if n == 0 {
		writeError(w, 401, "invalid enrollment token")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"relay_id": id, "token": token})
}

func (h *Handler) SetWorkspaceRelayPaused(w http.ResponseWriter, r *http.Request) {
	wsID, ok := h.serverAccess(w, r, true, false)
	if !ok || !h.requireRelayTLS(w, r) {
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, wsID, "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "relayID"), "relay id")
	if !ok {
		return
	}
	var req struct {
		Paused *bool `json:"paused"`
	}
	if !decodeServer(w, r, &req) {
		return
	}
	if req.Paused == nil {
		writeError(w, 400, "paused must be a boolean")
		return
	}
	n, err := h.Queries.SetWorkspaceRelayPaused(r.Context(), db.SetWorkspaceRelayPausedParams{
		ID: id, WorkspaceID: ws, Paused: *req.Paused,
	})
	if err != nil {
		writeError(w, 503, "relay update unavailable")
		return
	}
	if n == 0 {
		writeError(w, 404, "enrolled relay not found")
		return
	}
	slog.InfoContext(r.Context(), "workspace relay pause changed", "workspace_id", wsID, "relay_id", id.String(), "user_id", requestUserID(r), "paused", *req.Paused)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (h *Handler) RevokeWorkspaceRelay(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "relayID"), "relay id")
	if !ok {
		return
	}
	n, err := h.Queries.RevokeWorkspaceRelay(r.Context(), db.RevokeWorkspaceRelayParams{ID: id, WorkspaceID: ws})
	if err != nil {
		writeError(w, 500, "failed to revoke relay")
		return
	}
	if n == 0 {
		writeError(w, 404, "relay not found")
		return
	}
	w.WriteHeader(204)
}

func (h *Handler) DeleteWorkspaceRelayRecord(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "relayID"), "relay id")
	if !ok {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 500, "failed to delete relay record")
		return
	}
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	revoked, err := q.LockWorkspaceRelayForRecordDelete(ctx, db.LockWorkspaceRelayForRecordDeleteParams{ID: id, WorkspaceID: ws})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "relay not found")
		return
	}
	if err != nil {
		writeError(w, 500, "failed to check relay state")
		return
	}
	if !revoked {
		writeJSON(w, 409, map[string]string{"code": "relay_not_revoked", "error": "Revoke this relay before deleting its record."})
		return
	}
	// All binding writes hold FOR SHARE on the station. A separate statement after
	// FOR UPDATE sees any binding that committed while the lock was pending.
	refs, err := q.CountWorkspaceRelayReferences(ctx, db.CountWorkspaceRelayReferencesParams{WorkspaceID: ws, RelayID: id})
	if err != nil {
		writeError(w, 500, "failed to check relay references")
		return
	}
	if refs.Git > 0 || refs.Mcp > 0 || refs.Servers > 0 {
		writeJSON(w, 409, map[string]any{
			"code": "relay_in_use", "references": refs,
			"error": "Reassign or remove the Git connections, MCP servers, and workspace servers using this relay before deleting its record.",
		})
		return
	}
	if err := q.DeleteRevokedWorkspaceRelayRecord(ctx, db.DeleteRevokedWorkspaceRelayRecordParams{ID: id, WorkspaceID: ws}); err != nil {
		writeError(w, 500, "failed to delete relay record")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, 500, "failed to delete relay record")
		return
	}
	w.WriteHeader(204)
}

func (h *Handler) RelaySocket(w http.ResponseWriter, r *http.Request) {
	if !h.requireRelayTLS(w, r) {
		return
	}
	parts := strings.Fields(r.Header.Get("Authorization"))
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		writeError(w, 401, "station credential required")
		return
	}
	id, ok := relayTokenID(parts[1], stationPrefix)
	if !ok {
		writeError(w, 401, "invalid station credential")
		return
	}
	hash := auth.HashToken(parts[1])
	ws, err := h.Queries.AuthenticateWorkspaceRelay(r.Context(), db.AuthenticateWorkspaceRelayParams{ID: id, CredentialHash: hash})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 401, "invalid station credential")
		return
	}
	if err != nil || h.RelaySessions == nil {
		writeError(w, 503, "relay unavailable")
		return
	}
	if callID := chi.URLParam(r, "callID"); callID != "" {
		h.RelaySessions.AcceptCall(w, r, ws, id, callID)
		return
	}
	h.RelaySessions.Connect(w, r, ws, id, hash)
}

// A restart may close an older station's control connection just before
// its upgrade response arrives. Only accept a fresh online report whose
// executable digest matches the release, never the version string alone.
func (h *Handler) relayReleaseActive(ctx context.Context, ws, id pgtype.UUID, version string) (bool, error) {
	rows, err := h.Queries.ListWorkspaceRelays(ctx, db.ListWorkspaceRelaysParams{WorkspaceID: ws, RelayID: id})
	if err != nil || len(rows) != 1 {
		return false, err
	}
	v := h.workspaceRelayView(rows[0])
	return v.Status == "online" && v.Upgrade != nil && v.Upgrade.Status == "current" &&
		v.Upgrade.TargetRelease == version && v.Upgrade.RunningVersion == version, nil
}

func (h *Handler) confirmRelayRestart(ctx context.Context, ws, id pgtype.UUID, version string) bool {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		active, err := h.relayReleaseActive(ctx, ws, id, version)
		if err != nil || active {
			return active
		}
		select {
		case <-ctx.Done():
			return false
		case <-tick.C:
		}
	}
}

// relayUpgradeDispatchTimeout bounds how long a station may take to verify,
// install and acknowledge an upgrade. Tests shorten it.
var relayUpgradeDispatchTimeout = 6 * time.Minute

// UpgradeWorkspaceRelay sends the server's CLI build to an online relay
// station, which verifies and installs it and then restarts itself.
func (h *Handler) UpgradeWorkspaceRelay(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "relayID"), "relay id")
	if !ok {
		return
	}
	if h.RelaySessions == nil || h.RelayUpgradeArchive == nil {
		writeError(w, 503, "relay upgrades are unavailable")
		return
	}
	rows, err := h.Queries.ListWorkspaceRelays(r.Context(), db.ListWorkspaceRelaysParams{WorkspaceID: ws, RelayID: id})
	if err != nil {
		writeError(w, 500, "failed to load relay")
		return
	}
	if len(rows) == 0 {
		writeError(w, 404, "relay not found")
		return
	}
	view := h.workspaceRelayView(rows[0])
	if view.Status != "online" || view.Upgrade == nil || view.Upgrade.GOOS == "" {
		writeError(w, 409, "relay is not online")
		return
	}
	if view.Upgrade.Status == "current" {
		writeError(w, 409, "relay already runs this server's build")
		return
	}
	archive, sum, version, err := h.RelayUpgradeArchive(view.Upgrade.GOOS, view.Upgrade.GOARCH)
	if err != nil || len(archive) > wire.MaxStationUpgradeBytes {
		writeError(w, 404, "no relay build is available for "+view.Upgrade.GOOS+"/"+view.Upgrade.GOARCH)
		return
	}
	req := relay.Request{Kind: "station", Operation: "upgrade", ResourceID: uuidToString(id), Target: view.Upgrade.GOOS + "/" + view.Upgrade.GOARCH, ContentLength: int64(len(archive)), ReleaseSHA256: sum, Auth: relay.Auth{Mode: "fixed"}}
	ctx, cancel := context.WithTimeout(r.Context(), relayUpgradeDispatchTimeout)
	defer cancel()
	res, err := h.RelaySessions.Dispatch(ctx, uuidToString(ws), uuidToString(id), req, io.NopCloser(bytes.NewReader(archive)))
	if err != nil {
		// Never redeliver an installation. Reconcile the result of the
		// original attempt against the same workspace and station. The
		// dispatch deadline may be what failed, so the reconciliation gets
		// its own budget instead of inheriting an expired context.
		if h.confirmRelayRestart(context.WithoutCancel(r.Context()), ws, id, version) {
			slog.Info("relay upgrade verified after reconnect", "workspace_id", uuidToString(ws), "relay_id", uuidToString(id), "to", version)
			writeJSON(w, 200, map[string]string{"status": "restarting", "target_release": version})
			return
		}
		writeError(w, 502, "relay did not respond")
		return
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	switch res.StatusCode {
	case 200:
		slog.Info("relay upgrade installed", "workspace_id", uuidToString(ws), "relay_id", uuidToString(id), "from", view.Upgrade.RunningVersion, "to", version)
		writeJSON(w, 200, map[string]string{"status": "restarting", "target_release": version})
	case 400, 403:
		writeError(w, 409, "this relay version cannot be upgraded remotely; upgrade it once on its machine")
	default:
		var failure struct {
			Error string `json:"error"`
		}
		msg := "relay upgrade failed"
		if json.Unmarshal(data, &failure) == nil && failure.Error != "" {
			msg = "relay upgrade failed: " + failure.Error
		}
		writeError(w, 502, msg)
	}
}
