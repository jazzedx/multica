package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Connection modes accepted for relay-capable resources.
const (
	connectionModeRelay  = "relay"
	connectionModeDirect = "direct"
)

func validConnectionMode(mode string) bool {
	return mode == connectionModeRelay || mode == connectionModeDirect
}

// connectionModeOrDefault treats an unknown or empty stored value as direct,
// so rows from older stations keep working.
func connectionModeOrDefault(mode string) string {
	if validConnectionMode(mode) {
		return mode
	}
	return connectionModeDirect
}

// usesRelay reports whether a connection mode routes through the relay pool.
func usesRelay(mode string) bool {
	return mode == connectionModeRelay
}

type relayPoolConfig struct {
	Primary    pgtype.UUID
	Backups    []pgtype.UUID
	Configured bool
}

// relayPoolConfig returns the saved workspace relay pool. Without a stored
// row every route still resolves through the pool query, using its bound
// station as the single-station pool's primary; the settings page shows that
// default primary so an administrator can add backups by saving the pool.
func (h *Handler) relayPoolConfig(ctx context.Context, ws pgtype.UUID) (relayPoolConfig, error) {
	row, err := h.Queries.GetWorkspaceRelayPool(ctx, ws)
	if err == nil {
		return relayPoolConfig{Primary: row.PrimaryRelayID, Backups: row.BackupRelayIds, Configured: row.PrimaryRelayID.Valid}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return relayPoolConfig{}, err
	}
	return relayPoolConfig{}, nil
}

// defaultRelayPoolPrimary picks the first station a new relay-mode resource
// can bind to when the workspace has no configured pool yet.
func (h *Handler) defaultRelayPoolPrimary(ctx context.Context, ws pgtype.UUID) (pgtype.UUID, error) {
	relays, err := h.Queries.ListWorkspaceRelays(ctx, db.ListWorkspaceRelaysParams{WorkspaceID: ws})
	if err != nil {
		return pgtype.UUID{}, err
	}
	for _, r := range relays {
		if r.Status == "online" && !r.Paused {
			return r.ID, nil
		}
	}
	for _, r := range relays {
		if r.Status != "revoked" && r.Status != "pending" {
			return r.ID, nil
		}
	}
	return pgtype.UUID{}, nil
}

// relayPoolStations returns active stations of the workspace relay pool in
// selection order. The bound station is the single-station pool's primary
// until the workspace saves its own pool.
func (h *Handler) relayPoolStations(ctx context.Context, ws, bound pgtype.UUID) ([]string, error) {
	return h.Queries.ListEffectiveWorkspaceRelayPoolStations(ctx, db.ListEffectiveWorkspaceRelayPoolStationsParams{
		WorkspaceID:  ws,
		BoundRelayID: bound,
	})
}

type relayPoolResourceView struct {
	Kind           string `json:"kind"`
	ResourceID     string `json:"resource_id"`
	Name           string `json:"name"`
	ConnectionMode string `json:"connection_mode"`
}

type relayPoolStationView struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Role       string     `json:"role"`
	Status     string     `json:"status"`
	Paused     bool       `json:"paused"`
	LastSeenAt *time.Time `json:"last_seen_at,omitempty"`
	LatencyMs  int64      `json:"latency_ms"`
	CheckedAt  *time.Time `json:"checked_at,omitempty"`
}

// RelayPool (GET|PUT /workspaces/{id}/relay-pool) is the single place where a
// workspace sets the relay pool's primary and backup stations. Every
// relay-mode service connects to this pool instead of choosing a station.
func (h *Handler) RelayPool(w http.ResponseWriter, r *http.Request) {
	wsID, ok := h.serverAccess(w, r, true, false)
	if !ok || !h.requireRelayTLS(w, r) {
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodGet {
		pool, err := h.relayPoolConfig(ctx, ws)
		if err != nil {
			writeError(w, 503, "relay configuration unavailable")
			return
		}
		primary := pool.Primary
		backups := pool.Backups
		if !pool.Configured {
			primary, err = h.defaultRelayPoolPrimary(ctx, ws)
			if err != nil {
				writeError(w, 503, "relay configuration unavailable")
				return
			}
			backups = nil
		}
		resources, err := h.relayPoolResources(ctx, ws)
		if err != nil {
			writeError(w, 503, "relay configuration unavailable")
			return
		}
		stations, err := h.relayPoolStationViews(ctx, ws, primary, backups)
		if err != nil {
			writeError(w, 503, "relay configuration unavailable")
			return
		}
		writeJSON(w, 200, map[string]any{
			"primary_relay_id": uuidOrEmpty(primary),
			"backup_relay_ids": uuidStrings(backups),
			"configured":       pool.Configured,
			"resources":        resources,
			"stations":         stations,
		})
		return
	}
	var req struct {
		Primary string   `json:"primary_relay_id"`
		Backups []string `json:"backup_relay_ids"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, 400, "invalid request body")
		return
	}
	primary, ok := parseUUIDOrBadRequest(w, req.Primary, "primary_relay_id")
	if !ok {
		return
	}
	current, err := h.relayPoolConfig(ctx, ws)
	if err != nil {
		writeError(w, 503, "relay configuration unavailable")
		return
	}
	// Stations already in the pool stay eligible as backups when the primary
	// changes, even while offline or paused: promoting a backup keeps the
	// displaced primary and the other backups. Only newly added backups must
	// be online and unpaused.
	kept := make(map[string]bool, len(current.Backups)+1)
	if current.Configured {
		if current.Primary.Valid {
			kept[current.Primary.String()] = true
		}
		for _, id := range current.Backups {
			if id.Valid {
				kept[id.String()] = true
			}
		}
	}
	relays, err := h.Queries.ListWorkspaceRelays(ctx, db.ListWorkspaceRelaysParams{WorkspaceID: ws})
	if err != nil {
		writeError(w, 503, "relay configuration unavailable")
		return
	}
	byID := make(map[string]db.ListWorkspaceRelaysRow, len(relays))
	for _, relay := range relays {
		byID[relay.ID.String()] = relay
	}
	primaryRow, exists := byID[primary.String()]
	if !exists || primaryRow.Status == "revoked" || primaryRow.Status == "pending" {
		writeError(w, 400, "primary relay is unavailable in this workspace")
		return
	}
	if len(req.Backups) > 8 {
		writeError(w, 400, "too many backup relays")
		return
	}
	backups := make([]pgtype.UUID, 0, len(req.Backups))
	for _, raw := range req.Backups {
		id, ok := parseUUIDOrBadRequest(w, raw, "backup_relay_id")
		if !ok {
			return
		}
		if id == primary || slices.ContainsFunc(backups, func(other pgtype.UUID) bool { return other == id }) {
			writeError(w, 400, "duplicate backup relay")
			return
		}
		row, exists := byID[id.String()]
		if !exists || row.Status == "revoked" || row.Status == "pending" {
			writeError(w, 400, "backup relay unavailable")
			return
		}
		if !kept[id.String()] && (row.Status != "online" || row.Paused) {
			writeError(w, 400, "backup relay unavailable")
			return
		}
		backups = append(backups, id)
	}
	if _, err := h.Queries.UpsertWorkspaceRelayPool(ctx, db.UpsertWorkspaceRelayPoolParams{
		WorkspaceID:    ws,
		PrimaryRelayID: primary,
		BackupRelayIds: backups,
	}); err != nil {
		writeError(w, 503, "relay configuration unavailable")
		return
	}
	slog.InfoContext(ctx, "workspace relay pool changed", "workspace_id", wsID, "primary_relay_id", req.Primary, "backup_relay_ids", req.Backups, "user_id", requestUserID(r))
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (h *Handler) relayPoolStationViews(ctx context.Context, ws pgtype.UUID, primary pgtype.UUID, backups []pgtype.UUID) ([]relayPoolStationView, error) {
	relays, err := h.Queries.ListWorkspaceRelays(ctx, db.ListWorkspaceRelaysParams{WorkspaceID: ws})
	if err != nil {
		return nil, err
	}
	byID := make(map[string]db.ListWorkspaceRelaysRow, len(relays))
	for _, relay := range relays {
		byID[relay.ID.String()] = relay
	}
	health := h.relayMonitor.stationSummary(ws.String())
	ordered := []struct {
		id   pgtype.UUID
		role string
	}{{primary, "primary"}}
	for _, id := range backups {
		ordered = append(ordered, struct {
			id   pgtype.UUID
			role string
		}{id, "backup"})
	}
	out := make([]relayPoolStationView, 0, len(ordered))
	for _, item := range ordered {
		if !item.id.Valid {
			continue
		}
		row, ok := byID[item.id.String()]
		if !ok {
			continue
		}
		view := relayPoolStationView{
			ID: item.id.String(), Name: row.Name, Role: item.role,
			Status: row.Status, Paused: row.Paused,
		}
		if row.LastSeenAt.Valid {
			t := row.LastSeenAt.Time.UTC()
			view.LastSeenAt = &t
		}
		if entry, ok := health[item.id.String()]; ok {
			view.LatencyMs = entry.Latency
			view.CheckedAt = entry.CheckedAt
		}
		out = append(out, view)
	}
	return out, nil
}

func (h *Handler) relayPoolResources(ctx context.Context, ws pgtype.UUID) ([]relayPoolResourceView, error) {
	rows, err := h.DB.Query(ctx, `SELECT id::text, provider, instance_url, connection_mode
 FROM vcs_connection WHERE workspace_id=$1 AND connection_mode <> 'direct'
 ORDER BY created_at`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []relayPoolResourceView{}
	for rows.Next() {
		var id, provider, instanceURL, mode string
		if err := rows.Scan(&id, &provider, &instanceURL, &mode); err != nil {
			return nil, err
		}
		out = append(out, relayPoolResourceView{
			Kind: "vcs", ResourceID: id,
			Name:           provider + " · " + instanceURL,
			ConnectionMode: connectionModeOrDefault(mode),
		})
	}
	return out, rows.Err()
}

func uuidOrEmpty(id pgtype.UUID) string {
	if !id.Valid {
		return ""
	}
	return id.String()
}

func uuidStrings(ids []pgtype.UUID) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id.Valid {
			out = append(out, id.String())
		}
	}
	return out
}

// relayPoolBinding picks the station a relay-mode resource binds to when the
// caller did not name one: the configured pool primary, or the workspace's
// first usable station before the pool is configured.
func (h *Handler) relayPoolBinding(ctx context.Context, ws pgtype.UUID) (pgtype.UUID, error) {
	pool, err := h.relayPoolConfig(ctx, ws)
	if err != nil {
		return pgtype.UUID{}, err
	}
	if pool.Configured && pool.Primary.Valid {
		return pool.Primary, nil
	}
	relays, err := h.Queries.ListWorkspaceRelays(ctx, db.ListWorkspaceRelaysParams{WorkspaceID: ws})
	if err != nil {
		return pgtype.UUID{}, err
	}
	for _, relay := range relays {
		if relay.Status == "online" && !relay.Paused {
			return relay.ID, nil
		}
	}
	return pgtype.UUID{}, nil
}

// RelayPoolStationsFor exposes the effective pool stations to the
// connected-apps service; bound is the connection's station, used as the
// single-station pool's primary while the workspace pool is unsaved.
func (h *Handler) RelayPoolStationsFor(ctx context.Context, ws, bound pgtype.UUID) ([]string, error) {
	return h.relayPoolStations(ctx, ws, bound)
}
