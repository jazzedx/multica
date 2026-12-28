package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"golang.org/x/sync/singleflight"
)

type serverSummary struct {
	serverconn.Target
	ID             string      `json:"id"`
	Workspace      string      `json:"workspace_id"`
	RelayID        pgtype.UUID `json:"relay_id"`
	ConnectionMode string      `json:"connection_mode"`
	HasSecret      bool        `json:"has_secret"`
	UpdatedAt      time.Time   `json:"updated_at"`
	// AgentAccess is "all" or "selected"; with "selected" only the agents in
	// AllowedAgentIDs may run commands or read files on the server.
	AgentAccess     string   `json:"agent_access"`
	AllowedAgentIDs []string `json:"allowed_agent_ids"`
}
type serverListEntry struct {
	serverSummary
	Sample *serverconn.Sample `json:"sample,omitempty"`
}

const (
	// serverSamplerInterval is how often the background sampler refreshes a
	// server. A stored sample stays servable for longer than that, so pages
	// read the sampler's work instead of connecting to the host themselves.
	serverSamplerInterval = 60 * time.Second
	serverSampleTTL       = serverSamplerInterval + 30*time.Second
	// serverSamplerBatch bounds how many servers one sampler tick claims; it
	// leaves most of serverSlots to interactive operations.
	serverSamplerBatch    = 16
	maxListedSampleBytes  = 32 << 10
	maxListedSamplesBytes = 2 << 20
)

// List reads are passive. An absent or unusable sample leaves the ordinary
// per-server path available without suppressing the rest of the inventory.
func listedSample(raw []byte, now time.Time) *serverconn.Sample {
	if len(raw) == 0 || len(raw) > maxListedSampleBytes {
		return nil
	}
	var s serverconn.Sample
	if json.Unmarshal(raw, &s) != nil {
		return nil
	}
	if age := now.Sub(s.SampledAt); age < 0 || age >= serverSampleTTL {
		return nil
	}
	switch s.Status {
	case "available", "partial", "stale", "unavailable":
		return &s
	default:
		return nil
	}
}

type savedServer struct {
	fallbacks []pgtype.UUID
	serverSummary
	cipher         []byte
	rotation       bool
	verifyIdentity bool
	sample         *serverconn.Sample
}
type serverInput struct {
	serverconn.Target
	RelayID         json.RawMessage `json:"relay_id"`
	ConnectionMode  *string         `json:"connection_mode"`
	Secret          *string         `json:"secret"`
	AgentAccess     *string         `json:"agent_access"`
	AllowedAgentIDs *[]string       `json:"allowed_agent_ids"`
}

const (
	serverAgentAccessAll      = "all"
	serverAgentAccessSelected = "selected"
	maxServerAllowedAgents    = 256
)

// serverAgentAllowed reports whether an agent may use a server for operations
// that run commands or expose host files. Unknown access modes deny.
func serverAgentAllowed(access string, allowed []string, agentID string) bool {
	if access == serverAgentAccessAll {
		return true
	}
	if access != serverAgentAccessSelected {
		return false
	}
	id, err := uuid.Parse(agentID)
	if err != nil {
		return false
	}
	for _, candidate := range allowed {
		if c, err := uuid.Parse(candidate); err == nil && c == id {
			return true
		}
	}
	return false
}

// applyServerAgentAccess merges the requested access settings into s. Omitted
// fields keep the stored values, so older clients cannot widen or clear them.
func applyServerAgentAccess(w http.ResponseWriter, s *savedServer, in serverInput, editing bool) bool {
	if !editing {
		s.AgentAccess = serverAgentAccessSelected
		s.AllowedAgentIDs = []string{}
	}
	if in.AgentAccess != nil {
		switch *in.AgentAccess {
		case serverAgentAccessAll, serverAgentAccessSelected:
			s.AgentAccess = *in.AgentAccess
		default:
			writeError(w, 400, "invalid agent_access")
			return false
		}
	}
	if in.AllowedAgentIDs != nil {
		if len(*in.AllowedAgentIDs) > maxServerAllowedAgents {
			writeError(w, 400, "too many allowed agents")
			return false
		}
		seen := map[uuid.UUID]bool{}
		ids := []string{}
		for _, raw := range *in.AllowedAgentIDs {
			id, err := uuid.Parse(raw)
			if err != nil {
				writeError(w, 400, "invalid allowed_agent_ids")
				return false
			}
			if !seen[id] {
				seen[id] = true
				ids = append(ids, id.String())
			}
		}
		s.AllowedAgentIDs = ids
	}
	if s.AllowedAgentIDs == nil {
		s.AllowedAgentIDs = []string{}
	}
	return true
}

func decodeServer(w http.ResponseWriter, r *http.Request, dest any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(dest) != nil || dec.Decode(new(any)) != io.EOF {
		writeError(w, 400, "invalid JSON request")
		return false
	}
	return true
}
func (h *Handler) serverAccess(w http.ResponseWriter, r *http.Request, admin, taskOnly bool) (string, bool) {
	ws := chi.URLParam(r, "id")
	id, valid := parseUUIDOrBadRequest(w, ws, "workspace id")
	if !valid {
		return "", false
	}
	ws = uuidToString(id)
	if bound := middleware.WorkspaceIDFromContext(r.Context()); bound != "" && bound != ws {
		writeError(w, 404, "workspace not found")
		return "", false
	}
	m, ok := h.workspaceMember(w, r, ws)
	if !ok {
		return "", false
	}
	if !roleAllowed(m.Role, "member", "owner", "admin") {
		writeError(w, 403, "workspace member required")
		return "", false
	}
	machine := isMachineCredentialActor(r)
	if admin && (machine || !roleAllowed(m.Role, "owner", "admin")) {
		writeError(w, 403, "workspace administrator required")
		return "", false
	}
	if taskOnly && !machine {
		writeError(w, 403, "active task required")
		return "", false
	}
	if machine {
		_, valid := middleware.TaskRunFromContext(r.Context())
		if !valid || r.Header.Get("X-Workspace-ID") != ws {
			writeError(w, 403, "active workspace task required")
			return "", false
		}
		var live bool
		err := h.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM agent_task_queue q JOIN agent a ON a.id=q.agent_id WHERE q.id=$1 AND a.id=$2 AND a.workspace_id=$3 AND q.status IN ('running','dispatched'))`, r.Header.Get("X-Task-ID"), r.Header.Get("X-Agent-ID"), ws).Scan(&live)
		if err != nil || !live {
			writeError(w, 403, "active workspace task required")
			return "", false
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	return ws, true
}
func (h *Handler) loadServer(w http.ResponseWriter, r *http.Request, ws string) (savedServer, bool) {
	var s savedServer
	id, valid := parseUUIDOrBadRequest(w, chi.URLParam(r, "serverId"), "server id")
	if !valid {
		return s, false
	}
	s.ID = uuidToString(id)
	s.Workspace = ws
	e := h.DB.QueryRow(r.Context(), `SELECT target,credential,updated_at,sample,relay_id,relay_fallback_ids,agent_access,allowed_agent_ids::text[],connection_mode FROM workspace_server WHERE workspace_id=$1 AND id=$2`, ws, s.ID).Scan(&s.Target, &s.cipher, &s.UpdatedAt, &s.sample, &s.RelayID, &s.fallbacks, &s.AgentAccess, &s.AllowedAgentIDs, &s.ConnectionMode)
	if e == nil {
		s.ConnectionMode = connectionModeOrDefault(s.ConnectionMode)
	}
	if e != nil {
		if errors.Is(e, pgx.ErrNoRows) {
			writeError(w, 404, "server not found")
		} else {
			writeError(w, 500, "failed to load server")
		}
		return s, false
	}
	s.HasSecret = len(s.cipher) > 0
	return s, true
}
func (h *Handler) ListWorkspaceServers(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, false, false)
	if !ok {
		return
	}
	limit, offset := 100, 0
	var err error
	if v := r.URL.Query().Get("limit"); v != "" {
		limit, err = strconv.Atoi(v)
		if err != nil || limit < 1 || limit > 256 {
			writeError(w, 400, "invalid limit")
			return
		}
	}
	if v := r.URL.Query().Get("offset"); v != "" {
		offset, err = strconv.Atoi(v)
		if err != nil || offset < 0 {
			writeError(w, 400, "invalid offset")
			return
		}
	}
	includeSamples := r.URL.Query().Get("include_samples") == "true"
	rows, e := h.DB.Query(r.Context(), `
    SELECT id::text, target, updated_at, relay_id, agent_access, allowed_agent_ids::text[],
           CASE WHEN $4::boolean AND octet_length(sample::text) <= $5 THEN sample END, connection_mode
      FROM workspace_server
     WHERE workspace_id = $1
     ORDER BY target->>'name', id LIMIT $2 OFFSET $3`, ws, limit+1, offset, includeSamples, maxListedSampleBytes)
	if e != nil {
		writeError(w, 500, "failed to list servers")
		return
	}
	defer rows.Close()
	list := []serverListEntry{}
	remaining := maxListedSamplesBytes
	now := time.Now()
	for rows.Next() {
		s := serverListEntry{serverSummary: serverSummary{Workspace: ws, HasSecret: true}}
		var raw []byte
		if rows.Scan(&s.ID, &s.Target, &s.UpdatedAt, &s.RelayID, &s.AgentAccess, &s.AllowedAgentIDs, &raw, &s.ConnectionMode) != nil {
			writeError(w, 500, "failed to list servers")
			return
		}
		s.ConnectionMode = connectionModeOrDefault(s.ConnectionMode)
		if includeSamples && len(raw) <= remaining && len(list) < limit {
			if sample := listedSample(raw, now); sample != nil {
				s.Sample = sample
				remaining -= len(raw)
			}
		}
		list = append(list, s)
	}
	if rows.Err() != nil {
		writeError(w, 500, "failed to list servers")
		return
	}
	if len(list) > limit {
		list = list[:limit]
		w.Header().Set("X-Next-Offset", strconv.Itoa(offset+limit))
	}
	for _, row := range list {
		if row.Sample != nil {
			serverAudit(r, savedServer{serverSummary: row.serverSummary}, "sample", "cached")
		}
	}
	writeJSON(w, 200, list)
}
func (h *Handler) GetWorkspaceServer(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, false, false)
	if !ok {
		return
	}
	s, ok := h.loadServer(w, r, ws)
	if ok {
		writeJSON(w, 200, s.serverSummary)
	}
}
func (s savedServer) aad() []byte {
	// Bind the ciphertext to its authorized endpoint as well as its owner.
	binding := []any{"workspace_server", s.Workspace, s.ID, s.Protocol, s.Host, s.Port, s.Username, s.AuthType, s.Fingerprint}
	if s.RelayID.Valid {
		binding = append(binding, s.RelayID.String(), s.Root)
		if len(s.fallbacks) > 0 {
			binding = append(binding, s.fallbacks)
		}
	}
	data, _ := json.Marshal(binding)
	return data
}
func (h *Handler) openServer(w http.ResponseWriter, s savedServer) (string, bool) {
	if h.VCSSecretBox != nil {
		if b, e := h.VCSSecretBox.OpenWithAAD(s.cipher, s.aad()); e == nil {
			return string(b), true
		}
	}
	writeError(w, 503, "server credential key unavailable")
	return "", false
}
func serverAudit(r *http.Request, s savedServer, op, result string) {
	slog.InfoContext(r.Context(), "workspace server access", "workspace_id", s.Workspace, "server_id", s.ID, "user_id", requestUserID(r), "task_id", r.Header.Get("X-Task-ID"), "operation", op, "result", result)
}
func (h *Handler) serverDraft(w http.ResponseWriter, r *http.Request, ws string, test bool) (savedServer, string, bool) {
	s := savedServer{serverSummary: serverSummary{Workspace: ws}}
	editing := chi.URLParam(r, "serverId") != ""
	if editing {
		var ok bool
		s, ok = h.loadServer(w, r, ws)
		if !ok {
			return s, "", false
		}
	} else {
		id, e := uuid.NewV7()
		if e != nil {
			writeError(w, 500, "failed to allocate server id")
			return s, "", false
		}
		s.ID = id.String()
	}
	var in serverInput
	if !decodeServer(w, r, &in) {
		return s, "", false
	}
	if editing && test && in.Target == (serverconn.Target{}) {
		in.Target = s.Target
		// A test that names no target tests the saved one, which includes its
		// transfer root; without it the saved credential is treated as foreign
		// to the target and the test demands a replacement secret.
		in.Root = s.Root
	}
	if e := in.Target.Validate(); e != nil {
		writeError(w, 400, e.Error())
		return s, "", false
	}
	if !applyServerAgentAccess(w, &s, in, editing) {
		return s, "", false
	}
	route, ok := resourceRelayID(w, in.RelayID, s.RelayID)
	if !ok {
		return s, "", false
	}
	previousMode := connectionModeOrDefault(s.ConnectionMode)
	mode := previousMode
	if in.ConnectionMode != nil {
		mode = strings.TrimSpace(*in.ConnectionMode)
		if !validConnectionMode(mode) {
			writeError(w, 400, "invalid connection_mode")
			return s, "", false
		}
	} else if len(in.RelayID) > 0 {
		if string(in.RelayID) == "null" {
			mode = connectionModeDirect
		} else {
			mode = connectionModeRelay
		}
	}
	if usesRelay(mode) {
		if !route.Valid {
			primary, err := h.relayPoolBinding(r.Context(), parseUUID(ws))
			if err != nil {
				writeError(w, 503, "relay configuration unavailable")
				return s, "", false
			}
			if !primary.Valid {
				writeError(w, 400, "relay is unavailable in this workspace")
				return s, "", false
			}
			route = primary
		}
	} else {
		route = pgtype.UUID{}
	}
	sameBinding := mode == previousMode && route == s.RelayID && s.Target.SameCredentialTarget(in.Target) && (!route.Valid || s.Root == in.Root)
	var secret string
	if in.Secret != nil {
		s.rotation = editing
		secret = *in.Secret
	} else if editing && sameBinding {
		var ok bool
		secret, ok = h.openServer(w, s)
		if !ok {
			return s, "", false
		}
	}
	if len(secret) == 0 || len(secret) > 65536 {
		writeError(w, 400, "a replacement credential is required for this target")
		return s, "", false
	}
	if in.Target.ValidateCredential(secret) != nil {
		writeError(w, 400, "invalid credential format")
		return s, "", false
	}
	s.fallbacks = nil // An edited target needs a fresh grant for every backup.
	s.verifyIdentity = usesRelay(mode) || in.Target.Secure() && (!editing || !sameBinding)
	s.RelayID = route
	s.ConnectionMode = mode
	s.Target = in.Target
	return s, secret, true
}

// serverUsesRelay reports whether a server connection runs through the relay
// pool. Legacy rows without a stored connection mode fall back to their relay
// binding.
func serverUsesRelay(s savedServer) bool {
	if s.ConnectionMode == "" {
		return s.RelayID.Valid
	}
	return usesRelay(connectionModeOrDefault(s.ConnectionMode))
}

var serverSlots = make(chan struct{}, 32)
var errServerBusy = errors.New("server connections busy")
var errRelaySSHHostUntrusted = errors.New("SSH host is not trusted by the relay")
var errRelayUpgradeRequired = errors.New("the relay station rejected the command; stations older than this server cannot run commands and must be upgraded")

func (h *Handler) runServer(ctx context.Context, s savedServer, secret string, o serverconn.Operation) (any, error) {
	select {
	case serverSlots <- struct{}{}:
		defer func() { <-serverSlots }()
	default:
		return nil, errServerBusy
	}
	if serverUsesRelay(s) {
		return h.relayServerCall(ctx, s, secret, o)
	}
	return serverconn.Execute(ctx, s.Target, secret, o)
}
func serverFailure(w http.ResponseWriter, e error, admin bool) {
	var key *serverconn.HostKey
	switch {
	case admin && errors.As(e, &key):
		writeJSON(w, 409, map[string]string{"error": key.Error(), "host_fingerprint": key.Fingerprint})
	case errors.Is(e, serverconn.ErrPath), errors.Is(e, serverconn.ErrOperation), errors.Is(e, serverconn.ErrConfig):
		writeError(w, 400, e.Error())
	case errors.Is(e, relay.ErrOffline):
		writeError(w, 503, "workspace relay unavailable")
	case errors.Is(e, errRelaySSHHostUntrusted):
		writeError(w, http.StatusForbidden, errRelaySSHHostUntrusted.Error())
	case errors.Is(e, errRelayWorkspaceConnectionsDisabled):
		writeError(w, http.StatusForbidden, e.Error())
	case errors.Is(e, errServerBusy):
		writeError(w, 429, e.Error())
	case errors.Is(e, errRelayUpgradeRequired):
		writeError(w, 502, e.Error())
	default:
		writeError(w, 502, "remote operation unavailable")
	}
}
func (h *Handler) TestWorkspaceServer(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, true, false)
	if !ok {
		return
	}
	s, secret, ok := h.serverDraft(w, r, ws, true)
	if !ok {
		return
	}
	result, e := h.runServer(r.Context(), s, secret, serverconn.Operation{Operation: "test"})
	if e != nil {
		serverAudit(r, s, "test", "failed")
		serverFailure(w, e, true)
		return
	}
	serverAudit(r, s, "test", "connected")
	writeJSON(w, 200, result)
}
func (h *Handler) SaveWorkspaceServer(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, true, false)
	if !ok {
		return
	}
	if h.VCSSecretBox == nil {
		writeError(w, 503, "server credential key unavailable")
		return
	}
	s, secret, ok := h.serverDraft(w, r, ws, false)
	if !ok {
		return
	}
	if s.verifyIdentity {
		if _, e := h.runServer(r.Context(), s, secret, serverconn.Operation{Operation: "test"}); e != nil {
			serverAudit(r, s, "test", "failed")
			serverFailure(w, e, true)
			return
		}
	}
	cipher, e := h.VCSSecretBox.SealWithAAD([]byte(secret), s.aad())
	if e != nil {
		writeError(w, 503, "server credential key unavailable")
		return
	}
	// Keep the relay active through this write, including when it was revoked after the test call.
	const bindingAvailable = `($5::uuid IS NULL OR EXISTS (
		SELECT 1 FROM workspace_relay WHERE workspace_id=$1 AND id=$5
			AND revoked_at IS NULL AND session_id IS NOT NULL AND last_seen_at > now() - interval '90 seconds'
		FOR SHARE))`
	// Only agents of this workspace are stored; deleted or foreign ids drop out.
	const allowedAgents = `ARRAY(SELECT a.id FROM agent a WHERE a.workspace_id=$1 AND a.id = ANY($8::uuid[]) ORDER BY a.id)`
	status := 200
	if chi.URLParam(r, "serverId") == "" {
		status = 201
		// Serialize resource creation with workspace teardown; workspace-owned rows
		// use explicit deletion rather than foreign keys in this schema.
		e = h.DB.QueryRow(r.Context(), `WITH live AS (SELECT id FROM workspace WHERE id=$1 FOR KEY SHARE)
			INSERT INTO workspace_server(workspace_id,id,target,credential,relay_id,connection_mode,agent_access,allowed_agent_ids)
			SELECT live.id,$2,$3,$4,$5,$6,$7,`+allowedAgents+` FROM live WHERE `+bindingAvailable+`
			RETURNING updated_at,allowed_agent_ids::text[]`, ws, s.ID, s.Target, cipher, s.RelayID, connectionModeOrDefault(s.ConnectionMode), s.AgentAccess, s.AllowedAgentIDs).Scan(&s.UpdatedAt, &s.AllowedAgentIDs)
	} else {
		e = h.DB.QueryRow(r.Context(), `UPDATE workspace_server
			SET target=$3,credential=$4,relay_id=$5,connection_mode=$6,relay_fallback_ids='{}',preferred_relay_id=NULL,updated_at=clock_timestamp(),sample=NULL,next_sample_at=now(),
				agent_access=$7,allowed_agent_ids=`+allowedAgents+`
			WHERE workspace_id=$1 AND id=$2 AND updated_at=$9 AND `+bindingAvailable+`
			RETURNING updated_at,allowed_agent_ids::text[]`, ws, s.ID, s.Target, cipher, s.RelayID, connectionModeOrDefault(s.ConnectionMode), s.AgentAccess, s.AllowedAgentIDs, s.UpdatedAt).Scan(&s.UpdatedAt, &s.AllowedAgentIDs)
	}
	if errors.Is(e, pgx.ErrNoRows) {
		writeError(w, 409, "workspace or server changed")
		return
	}
	if e != nil {
		writeError(w, 500, "failed to save server")
		return
	}
	s.HasSecret = true
	op := "create"
	if status == 200 {
		op = "update"
	}
	if s.rotation {
		op = "rotate_credential"
	}
	serverAudit(r, s, op, "ok")
	writeJSON(w, status, s.serverSummary)
}
func (h *Handler) DeleteWorkspaceServer(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, true, false)
	if !ok {
		return
	}
	s, ok := h.loadServer(w, r, ws)
	if !ok {
		return
	}
	tag, e := h.DB.Exec(r.Context(), `DELETE FROM workspace_server WHERE workspace_id=$1 AND id=$2`, ws, s.ID)
	if e != nil {
		writeError(w, 500, "failed to revoke server")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, 404, "server not found")
		return
	}
	serverAudit(r, s, "revoke", "ok")
	w.WriteHeader(204)
}
func (h *Handler) SampleWorkspaceServer(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, false, false)
	if !ok {
		return
	}
	s, ok := h.loadServer(w, r, ws)
	if !ok {
		return
	}
	h.serveSample(w, r, s)
}
func (h *Handler) UseWorkspaceServer(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, false, true)
	if !ok {
		return
	}
	var o serverconn.Operation
	if !decodeServer(w, r, &o) {
		return
	}
	if e := o.Validate(); e != nil {
		serverFailure(w, e, false)
		return
	}
	s, ok := h.loadServer(w, r, ws)
	if !ok {
		return
	}
	if o.Operation == "sample" {
		h.serveSample(w, r, s)
		return
	}
	// Anything beyond a sample runs commands or exposes host files, which only
	// the agents an administrator selected for this server may do.
	if !serverAgentAllowed(s.AgentAccess, s.AllowedAgentIDs, r.Header.Get("X-Agent-ID")) {
		serverAudit(r, s, o.Operation, "denied")
		writeError(w, http.StatusForbidden, "agent not allowed on this server")
		return
	}
	secret, ok := h.openServer(w, s)
	if !ok {
		return
	}
	v, e := h.runServer(r.Context(), s, secret, o)
	if e != nil {
		serverAudit(r, s, o.Operation, "failed")
		serverFailure(w, e, false)
		return
	}
	serverAudit(r, s, o.Operation, "ok")
	writeJSON(w, 200, v)
}
func (h *Handler) serveSample(w http.ResponseWriter, r *http.Request, s savedServer) {
	if s.sample != nil && time.Since(s.sample.SampledAt) < serverSampleTTL {
		serverAudit(r, s, "sample", "cached")
		writeJSON(w, 200, s.sample)
		return
	}
	result, e := h.collectServerSampleShared(r.Context(), s)
	if e != nil {
		if errors.Is(e, errServerBusy) {
			if stored, ok := storedSampleWhileBusy(s.sample, time.Now()); ok {
				serverAudit(r, s, "sample", "busy_cached")
				writeJSON(w, 200, stored)
				return
			}
			serverFailure(w, e, false)
		} else if errors.Is(e, pgx.ErrNoRows) {
			writeError(w, 409, "server changed")
		} else {
			writeError(w, 500, "failed to store sample")
		}
		return
	}
	serverAudit(r, s, "sample", result.Status)
	writeJSON(w, 200, result)
}

// sampleFailureReason turns a failed sample into a stable reason code by the
// error's type, so an operator can tell a relay outage, a rejected credential
// and an unreachable host apart. Unclassified failures keep the generic code.
func sampleFailureReason(e error) string {
	var key *serverconn.HostKey
	switch {
	case errors.As(e, &key):
		return key.Error()
	case errors.Is(e, relay.ErrOffline):
		return "relay_offline"
	case errors.Is(e, errRelaySSHHostUntrusted), errors.Is(e, serverconn.ErrSSHHostUntrusted):
		return "host_untrusted"
	case errors.Is(e, serverconn.ErrAuth):
		return "auth_failed"
	case errors.Is(e, serverconn.ErrTimeout):
		return "timeout"
	case errors.Is(e, serverconn.ErrUnreachable):
		return "unreachable"
	default:
		return "connection_failed"
	}
}

// storedSampleWhileBusy answers a sample request with the stored sample when
// every connection slot is taken, rather than failing a page that only reads.
// A reading older than the serving window is reported as stale.
func storedSampleWhileBusy(stored *serverconn.Sample, now time.Time) (serverconn.Sample, bool) {
	if stored == nil {
		return serverconn.Sample{}, false
	}
	out := *stored
	if now.Sub(out.SampledAt) >= serverSampleTTL && (out.Status == "available" || out.Status == "partial") {
		out.Status = "stale"
	}
	return out, true
}

func (h *Handler) collectServerSample(ctx context.Context, s savedServer) (serverconn.Sample, error) {
	result := serverconn.EmptySample(s.Target)
	if monitor, secret, e := h.samplingConnection(s); e != nil {
		result.Reason = "credential_key_unavailable"
	} else {
		op := serverconn.Operation{Operation: "sample"}
		if s.sample != nil {
			op.Platform = s.sample.Platform
		}
		v, e := h.runServer(ctx, monitor, secret, op)
		if e == nil {
			result = v.(serverconn.Sample)
			h.fillRelayContainers(ctx, monitor, secret, &result)
		} else {
			if errors.Is(e, errServerBusy) {
				return result, e
			}
			result.Reason = sampleFailureReason(e)
		}
	}
	if result.LastSuccess == nil && s.sample != nil && s.sample.LastSuccess != nil {
		when, why := result.SampledAt, result.Reason
		result = *s.sample
		result.SampledAt = when
		result.Status = "stale"
		result.Reason = why
	}
	tag, e := h.DB.Exec(ctx, `UPDATE workspace_server SET sample=$3,next_sample_at=now()+make_interval(secs => $6) WHERE workspace_id=$1 AND id=$2 AND updated_at=$4 AND (sample IS NULL OR (sample->>'sampled_at')::timestamptz <= $5)`, s.Workspace, s.ID, result, s.UpdatedAt, result.SampledAt, serverSamplerInterval.Seconds())
	if e != nil {
		return result, e
	}
	if tag.RowsAffected() == 0 {
		// A concurrent collection may have stored a newer reading for the same
		// connection settings; that one answers this request too. Only an
		// edited or deleted server is a real conflict.
		var stored *serverconn.Sample
		var updated time.Time
		e = h.DB.QueryRow(ctx, `SELECT sample,updated_at FROM workspace_server WHERE workspace_id=$1 AND id=$2`, s.Workspace, s.ID).Scan(&stored, &updated)
		if e == nil && updated.Equal(s.UpdatedAt) && stored != nil && !stored.SampledAt.Before(result.SampledAt) {
			return *stored, nil
		}
		return result, pgx.ErrNoRows
	}
	// VTX-409 A-2: ops alert hook — a stored sample may produce WeLink alerts.
	h.welinkNotifyOpsSample(ctx, s, result)
	return result, nil
}

// serverSampleFlight merges concurrent live samples of the same server.
var serverSampleFlight singleflight.Group

// collectServerSampleShared lets concurrent requests for one server share a
// single live collection. The collection outlives any one caller's request,
// and each caller stops waiting when its own request ends.
func (h *Handler) collectServerSampleShared(ctx context.Context, s savedServer) (serverconn.Sample, error) {
	key := s.Workspace + "/" + s.ID + "/" + s.UpdatedAt.UTC().Format(time.RFC3339Nano)
	done := serverSampleFlight.DoChan(key, func() (any, error) {
		return h.collectServerSample(context.WithoutCancel(ctx), s)
	})
	select {
	case <-ctx.Done():
		return serverconn.Sample{}, ctx.Err()
	case res := <-done:
		sample, _ := res.Val.(serverconn.Sample)
		return sample, res.Err
	}
}

// relaySampleMissingContainers reports a sample from a station built before
// container sampling: those stations omit the containers field, which decodes
// to nil, while every current station sends a list even when it is empty.
func relaySampleMissingContainers(s savedServer, sample serverconn.Sample) bool {
	return serverUsesRelay(s) && s.Target.Protocol == "ssh" && sample.Containers == nil && sample.Status != "unavailable"
}

func applyRelayContainers(sample *serverconn.Sample, result serverconn.ExecResult) {
	sample.Containers = serverconn.ParseContainerLines(result.Stdout)
	sample.ContainersAvailable = result.ExitCode == 0
}

// fillRelayContainers reads containers from the same host when an outdated
// relay station could not report them, so both routes show the same data.
func (h *Handler) fillRelayContainers(ctx context.Context, s savedServer, secret string, sample *serverconn.Sample) {
	if !relaySampleMissingContainers(s, *sample) {
		return
	}
	v, e := h.runServer(ctx, s, secret, serverconn.Operation{Operation: "exec", Command: serverconn.ContainerCommand(), Timeout: 10})
	if e != nil {
		return
	}
	result, ok := v.(serverconn.ExecResult)
	if !ok || result.TimedOut {
		return
	}
	applyRelayContainers(sample, result)
}

// Claim a due target before connecting. The lease survives process crashes and
// competing backend replicas, and a revoked target cannot be scheduled again.
func (h *Handler) RunWorkspaceServerSampler(ctx context.Context) {
	if h.VCSSecretBox == nil {
		return
	}
	timer := time.NewTicker(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		if e := h.refreshDueServers(ctx); e != nil && ctx.Err() == nil {
			slog.WarnContext(ctx, "workspace server sampler could not process due targets")
		}
	}
}
func (h *Handler) refreshDueServers(ctx context.Context) error {
	rows, e := h.DB.Query(ctx, `WITH due AS (SELECT workspace_id,id FROM workspace_server WHERE next_sample_at<=now() ORDER BY next_sample_at LIMIT $1 FOR UPDATE SKIP LOCKED) UPDATE workspace_server s SET next_sample_at=now()+make_interval(secs => $2) FROM due WHERE s.workspace_id=due.workspace_id AND s.id=due.id RETURNING s.workspace_id::text,s.id::text,s.target,s.credential,s.updated_at,s.sample,s.relay_id,s.relay_fallback_ids,s.connection_mode`, serverSamplerBatch, serverSamplerInterval.Seconds())
	if e != nil {
		return e
	}
	var targets []savedServer
	for rows.Next() {
		var s savedServer
		if e = rows.Scan(&s.Workspace, &s.ID, &s.Target, &s.cipher, &s.UpdatedAt, &s.sample, &s.RelayID, &s.fallbacks, &s.ConnectionMode); e != nil {
			rows.Close()
			return e
		}
		s.ConnectionMode = connectionModeOrDefault(s.ConnectionMode)
		targets = append(targets, s)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		return e
	}
	var wg sync.WaitGroup
	for _, s := range targets {
		wg.Go(func() {
			if _, e := h.collectServerSample(ctx, s); e != nil && !errors.Is(e, pgx.ErrNoRows) && ctx.Err() == nil {
				slog.WarnContext(ctx, "workspace server sample not stored", "workspace_id", s.Workspace, "server_id", s.ID)
			}
		})
	}
	wg.Wait()
	return nil
}
