package handler

import (
	"context"
	"crypto/subtle"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/serverconn"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type routeSettings struct {
	Kind      string   `json:"kind"`
	Resource  string   `json:"resource_id"`
	Primary   string   `json:"relay_id"`
	Revision  string   `json:"revision"`
	Fallbacks []string `json:"fallback_ids"`
}
type routeView struct {
	routeSettings
	Name       string        `json:"name"`
	AuthType   string        `json:"auth_type,omitempty"`
	Health     []relayHealth `json:"health"`
	Bound      string        `json:"bound_relay_id,omitempty"`
	LastUsed   *relayUse     `json:"last_used,omitempty"`
	LastSwitch *relaySwitch  `json:"last_switch,omitempty"`
}

// List only bindings that can leave their original station. Fixed adapter
// accounts can live in files on the station, so their identities are not portable.
func (h *Handler) routingResources(ctx context.Context, ws pgtype.UUID) ([]routeView, error) {
	stations, err := h.Queries.ListWorkspaceRelays(ctx, db.ListWorkspaceRelaysParams{WorkspaceID: ws})
	if err != nil {
		return nil, err
	}
	unavailable := make(map[string]string, len(stations))
	for _, s := range stations {
		if s.Paused {
			unavailable[s.ID.String()] = "paused"
		} else if s.Status != "online" {
			unavailable[s.ID.String()] = "offline"
		}
	}
	out := []routeView{}
	add := func(kind, id, name, auth string, primary pgtype.UUID, backups []pgtype.UUID, preferred pgtype.UUID, updated time.Time) {
		route := relayRoute{Workspace: ws.String(), Kind: kind, Resource: id, Primary: primary.String(), UpdatedAt: updated}
		ids := []string{route.Primary}
		for _, b := range backups {
			ids = append(ids, b.String())
		}
		// A preferred station changes selection order, never where secrets
		// are bound. Present the displaced station in the backup list.
		var bound string
		if preferred.Valid {
			if i := slices.Index(ids, preferred.String()); i > 0 {
				bound = ids[0]
				ids[0], ids[i] = ids[i], ids[0]
			}
		}
		health, last, used := h.relayMonitor.snapshot(route, ids, unavailable)
		out = append(out, routeView{
			routeSettings: routeSettings{Kind: kind, Resource: id, Primary: ids[0], Revision: updated.UTC().Format(time.RFC3339Nano), Fallbacks: ids[1:]},
			Name:          name, AuthType: auth, Bound: bound, Health: health, LastSwitch: last, LastUsed: used,
		})
	}
	hosts, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, ws)
	if err != nil {
		return nil, err
	}
	for _, v := range hosts {
		if v.RelayID.Valid && (v.AuthMode == "personal" || (v.Provider == "gitlab" && v.BoardTokenEncrypted != "")) {
			add("vcs", v.ID.String(), v.InstanceUrl, "", v.RelayID, v.RelayFallbackIds, v.PreferredRelayID, v.UpdatedAt.Time)
		}
	}
	tools, err := h.Queries.ListWorkspaceMcpServers(ctx, ws)
	if err != nil {
		return nil, err
	}
	for _, m := range tools {
		if m.RelayID.Valid && m.PersonalAuth {
			add("mcp", m.ID.String(), m.Name, "", m.RelayID, m.RelayFallbackIds, m.PreferredRelayID, m.UpdatedAt.Time)
		}
	}
	rows, err := h.DB.Query(ctx, `SELECT id::text,target->>'name',target->>'auth_type',relay_id,relay_fallback_ids,preferred_relay_id,updated_at
 FROM workspace_server WHERE workspace_id=$1 AND relay_id IS NOT NULL AND target->>'protocol' IN ('ssh','sftp')
 AND coalesce(target->>'host_fingerprint','') <> '' ORDER BY target->>'name',id`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, name, auth string
		var primary, preferred pgtype.UUID
		var backups []pgtype.UUID
		var updated time.Time
		if err := rows.Scan(&id, &name, &auth, &primary, &backups, &preferred, &updated); err != nil {
			return nil, err
		}
		add("server", id, name, auth, primary, backups, preferred, updated)
	}
	return out, rows.Err()
}

func (h *Handler) RelayRouting(w http.ResponseWriter, r *http.Request) {
	wsID, ok := h.serverAccess(w, r, true, false)
	if !ok || !h.requireRelayTLS(w, r) {
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}
	ctx := r.Context()
	resources, err := h.routingResources(ctx, ws)
	if err != nil {
		writeError(w, 503, "relay configuration unavailable")
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, 200, map[string]any{"resources": resources})
		return
	}
	var in struct {
		routeSettings
		Credential string `json:"server_credential"`
		Promote    string `json:"promote_id"`
	}
	if !decodeServer(w, r, &in) {
		return
	}
	if in.Fallbacks == nil || len(in.Fallbacks) > 8 || (in.Kind != "server" && in.Credential != "") {
		writeError(w, 400, "invalid relay configuration")
		return
	}
	resource, ok := parseUUIDOrBadRequest(w, in.Resource, "resource_id")
	if !ok {
		return
	}
	idx := slices.IndexFunc(resources, func(v routeView) bool { return v.Resource == in.Resource && v.Kind == in.Kind })
	if idx < 0 {
		writeError(w, 404, "routable service not found")
		return
	}
	current := resources[idx]
	if current.Primary != in.Primary || current.Revision != in.Revision {
		writeError(w, 409, "reload changed resource")
		return
	}
	bound := current.Primary
	if current.Bound != "" {
		bound = current.Bound
		if !slices.Contains(in.Fallbacks, bound) {
			writeError(w, 400, "restore the bound station before removing it")
			return
		}
	}
	ids := make([]pgtype.UUID, 0, len(in.Fallbacks))
	var added []pgtype.UUID
	for pos, raw := range in.Fallbacks {
		id, ok := parseUUIDOrBadRequest(w, raw, "fallback_id")
		if !ok {
			return
		}
		if id.String() != raw || raw == in.Primary || slices.Contains(in.Fallbacks[:pos], raw) {
			writeError(w, 400, "invalid backup relay")
			return
		}
		if !slices.Contains(current.Fallbacks, raw) {
			added = append(added, id)
		}
		// Convert display order back to the original credential binding.
		if raw == current.Bound {
			id = parseUUID(current.Primary)
		}
		ids = append(ids, id)
	}
	var promote pgtype.UUID
	if in.Promote != "" {
		if in.Credential != "" || !slices.Equal(current.Fallbacks, in.Fallbacks) || !slices.Contains(current.Fallbacks, in.Promote) {
			writeError(w, 400, "only a configured backup can become primary")
			return
		}
		promote, ok = parseUUIDOrBadRequest(w, in.Promote, "promote_id")
		if !ok {
			return
		}
	}
	// Validate before testing a server. No credential may be sent to a station
	// outside this workspace, even when a concurrent edit is in progress.
	for _, id := range added {
		if _, err := h.Queries.GetActiveWorkspaceRelaySession(ctx, db.GetActiveWorkspaceRelaySessionParams{WorkspaceID: ws, ID: id}); err != nil {
			writeError(w, 400, "backup relay unavailable")
			return
		}
	}
	updated, _ := time.Parse(time.RFC3339Nano, current.Revision)
	args := []any{ws, resource, bound, updated, ids}
	checkTargets := added
	if promote.Valid && in.Promote != bound {
		checkTargets = []pgtype.UUID{promote}
	}
	set := "relay_fallback_ids=$5,updated_at=clock_timestamp()"
	switch in.Kind {
	case "mcp":
		server, err := h.Queries.GetWorkspaceMcpServer(ctx, db.GetWorkspaceMcpServerParams{WorkspaceID: ws, ID: resource})
		if err != nil || !server.UpdatedAt.Time.Equal(updated) {
			writeError(w, 409, "reload changed resource")
			return
		}
		if len(checkTargets) > 0 {
			config, e := h.storedWorkspaceMcpConfig(server)
			req, reqErr := relayMCPRequest(config, in.Resource, true)
			if e != nil || reqErr != nil || !server.PersonalAuth {
				writeError(w, 400, "invalid tool binding")
				return
			}
			for _, id := range checkTargets {
				if !h.relayPersonalAllowed(id.String(), req.Target, req.Adapter) {
					writeError(w, 400, "target not permitted on relay")
					return
				}
			}
		}
	case "vcs":
		host, err := h.Queries.GetVCSConnectionByID(ctx, resource)
		if err != nil || host.WorkspaceID != ws || !host.UpdatedAt.Time.Equal(updated) {
			writeError(w, 409, "reload changed resource")
			return
		}
		for _, id := range checkTargets {
			if !(host.Provider == "gitlab" && host.BoardTokenEncrypted != "") && !h.relayGitTokenAllowed(id.String(), host.Provider, host.InstanceUrl) {
				writeError(w, 400, "target not permitted on relay")
				return
			}
		}
	case "server":
		sealed, ok := h.authorizeServerRoute(w, r, ws, resource, updated, added, ids, in.Credential)
		if !ok {
			return
		}
		if !promote.Valid {
			set += ",credential=$6"
			args = append(args, sealed)
		}
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 503, "relay storage unavailable")
		return
	}
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	if (len(added) > 0 || promote.Valid) && !checkRelayBinding(w, ctx, q, ws, parseUUID(bound)) {
		return
	}
	if promote.Valid {
		// The lock serializes promotion against pause and revocation.
		if in.Promote != bound && !checkRelayBinding(w, ctx, q, ws, promote) {
			return
		}
		if _, err := q.GetActiveWorkspaceRelaySession(ctx, db.GetActiveWorkspaceRelaySessionParams{WorkspaceID: ws, ID: promote}); err != nil {
			writeError(w, 400, "backup relay unavailable")
			return
		}
		if in.Promote == bound {
			promote = pgtype.UUID{}
		}
		set = "preferred_relay_id=$5,updated_at=clock_timestamp()"
		args[4] = promote
	}
	for _, id := range added {
		if !checkRelayBinding(w, ctx, q, ws, id) {
			return
		}
		if _, err := q.GetActiveWorkspaceRelaySession(ctx, db.GetActiveWorkspaceRelaySessionParams{WorkspaceID: ws, ID: id}); err != nil {
			writeError(w, 400, "backup relay unavailable")
			return
		}
	}
	var changed time.Time
	err = tx.QueryRow(ctx, "UPDATE "+relayTable(in.Kind)+" SET "+set+" WHERE workspace_id=$1 AND id=$2 AND relay_id=$3 AND updated_at=$4 RETURNING updated_at", args...).Scan(&changed)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 409, "reload changed resource")
		return
	}
	if err != nil {
		writeError(w, 503, "relay update failed")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, 503, "relay update failed")
		return
	}
	if in.Promote != "" {
		h.relayMonitor.promoted(relayRoute{Workspace: wsID, Kind: in.Kind, Resource: in.Resource, UpdatedAt: updated}, changed)
	}
	slog.InfoContext(ctx, "workspace relay routing changed", "promote_id", in.Promote, "workspace_id", wsID, "kind", in.Kind, "resource_id", in.Resource, "user_id", requestUserID(r), "fallback_ids", in.Fallbacks)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// Adding a server path requires the original credential and a successful
// test through each new station with the existing host key pin. Bind the
// encrypted secret to the exact set of stations, just as for the primary.
func (h *Handler) authorizeServerRoute(w http.ResponseWriter, r *http.Request, ws, id pgtype.UUID, updated time.Time, added, ids []pgtype.UUID, credential string) ([]byte, bool) {
	var s savedServer
	s.ID = id.String()
	s.Workspace = ws.String()
	err := h.DB.QueryRow(r.Context(), `SELECT target,credential,relay_id,relay_fallback_ids,connection_mode FROM workspace_server WHERE workspace_id=$1 AND id=$2 AND updated_at=$3`, ws, id, updated).Scan(&s.Target, &s.cipher, &s.RelayID, &s.fallbacks, &s.ConnectionMode)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 409, "reload changed resource")
		return nil, false
	}
	if err != nil || !s.Target.Secure() || s.Fingerprint == "" || s.Target.Validate() != nil {
		writeError(w, 400, "invalid server binding")
		return nil, false
	}
	secret, ok := h.openServer(w, s)
	if !ok {
		return nil, false
	}
	if len(added) > 0 && subtle.ConstantTimeCompare([]byte(secret), []byte(credential)) != 1 {
		writeError(w, 422, "server verification failed")
		return nil, false
	}
	for _, station := range added {
		test := s
		test.fallbacks = nil
		test.RelayID = station
		test.ConnectionMode = connectionModeRelay
		if _, err := h.runServer(r.Context(), test, credential, serverconn.Operation{Operation: "test"}); err != nil {
			writeError(w, 422, "server verification failed")
			return nil, false
		}
	}
	// Reordering priority within the same verified set does not change
	// the authenticated data. Keep the original sealed value intact.
	if slices.Equal(s.fallbacks, ids) {
		return s.cipher, true
	}
	s.fallbacks = ids
	data, err := h.VCSSecretBox.SealWithAAD([]byte(secret), s.aad())
	if err != nil {
		writeError(w, 503, "server credential unavailable")
		return nil, false
	}
	return data, true
}
