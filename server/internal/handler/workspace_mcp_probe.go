package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/mcpprobe"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// mcpProbeTimeout bounds one connection test. A settings page request is
// waiting on it, so it stays well under a reverse-proxy read timeout.
const mcpProbeTimeout = 15 * time.Second

// TestWorkspaceMcpServer performs a real MCP initialize handshake against the
// stored entry, directly or through the relay station it is bound to, so an
// admin can see whether a library entry actually works before assigning it.
func (h *Handler) TestWorkspaceMcpServer(w http.ResponseWriter, r *http.Request) {
	workspaceID := workspaceIDFromURL(r, "id")
	idUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if !h.requireWorkspaceMcpWriter(w, r, workspaceID) {
		return
	}
	serverUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "serverId"), "server id")
	if !ok {
		return
	}
	server, err := h.Queries.GetWorkspaceMcpServer(r.Context(), db.GetWorkspaceMcpServerParams{ID: serverUUID, WorkspaceID: idUUID})
	if err != nil {
		writeError(w, http.StatusNotFound, "mcp server not found")
		return
	}
	config, err := h.storedWorkspaceMcpConfig(server)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "mcp server configuration unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), mcpProbeTimeout)
	defer cancel()
	protocol, err := h.probeWorkspaceMcpServer(ctx, r, server, config)
	if err != nil {
		writeProbeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "connected", "protocol_version": protocol})
}

var errProbeLocalOnly = errors.New("this server runs on the agent machine and cannot be tested here")

// errProbePersonalUnauthorized means this deployment has not listed the relay
// as one that may carry a member's personal account. Nothing was sent and
// nothing was rejected upstream, so the settings page must not report a
// handshake failure: the operator has to authorize the relay first.
var errProbePersonalUnauthorized = errors.New("this relay is not authorized to use a personal account; the deployment operator must allow the relay in MULTICA_RELAY_PERSONAL_TARGETS")

// errProbeRelayRefused means the station answered 403 to a relay-bound call.
// The station says that both for a call it would not run and for an upstream
// that denied the member's credential, so it must not be reported as a
// handshake the MCP server rejected. A registered station runs the servers its
// workspace defines, so the usual cause is an operator who turned workspace
// connections off.
var errProbeRelayRefused = errors.New("the relay station refused the MCP call; check that workspace connections are not turned off on it, and that the personal account may use this server")

func writeProbeFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errProbeLocalOnly):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, errProbePersonalUnauthorized):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, errProbeRelayRefused):
		writeError(w, http.StatusBadGateway, err.Error())
	case errors.Is(err, mcpprobe.ErrRejected):
		writeError(w, http.StatusBadGateway, err.Error())
	case errors.Is(err, relay.ErrOffline):
		writeError(w, http.StatusServiceUnavailable, "workspace relay unavailable")
	default:
		writeError(w, http.StatusBadGateway, mcpprobe.ErrUnreachable.Error())
	}
}

type mcpProbeEntry struct {
	Type    string            `json:"type"`
	URL     string            `json:"url"`
	Adapter string            `json:"adapter"`
	Headers map[string]string `json:"headers"`
}

// probeWorkspaceMcpServer returns the negotiated protocol version. Relay-bound
// entries run the handshake on the station, exactly like a task would.
func (h *Handler) probeWorkspaceMcpServer(ctx context.Context, r *http.Request, server db.WorkspaceMcpServer, config json.RawMessage) (string, error) {
	transport := mcpTransportOf(config)
	var entry mcpProbeEntry
	if json.Unmarshal(config, &entry) != nil {
		return "", mcpprobe.ErrRejected
	}
	switch transport {
	case "stdio":
		return "", errProbeLocalOnly
	case "sse":
		if !relayHTTPS(entry.URL) {
			return "", mcpprobe.ErrRejected
		}
		return "", mcpprobe.OpenStream(ctx, entry.URL, entry.Headers)
	}
	if !server.RelayID.Valid {
		if transport != "http" || !relayHTTPS(entry.URL) {
			return "", mcpprobe.ErrRejected
		}
		return mcpprobe.Handshake(ctx, entry.URL, entry.Headers)
	}
	if h.RelaySessions == nil {
		return "", relay.ErrOffline
	}
	request, err := relayMCPRequest(config, uuidToString(server.ID), server.PersonalAuth)
	if err != nil {
		return "", mcpprobe.ErrRejected
	}
	if server.PersonalAuth {
		if !h.relayPersonalAllowed(uuidToString(server.RelayID), request.Target, request.Adapter) {
			return "", errProbePersonalUnauthorized
		}
		if h.PoissonAccounts == nil {
			return "", mcpprobe.ErrRejected
		}
		username, secret, err := h.PoissonAccounts.Get(ctx, requestUserID(r))
		if errors.Is(err, poissonaccount.ErrNotConfigured) {
			return "", errors.New("a personal Poisson account is required for this server")
		}
		if err != nil {
			return "", err
		}
		request.Auth.Username, request.Auth.Secret = username, secret
		if request.Adapter == "ones" {
			ctx, err = h.personalMCPContext(ctx, uuidToString(server.RelayID), requestUserID(r), &request)
			if err != nil {
				return "", err
			}
		}
	}
	request.ContentLength = int64(len(mcpprobe.Request))
	res, err := h.RelaySessions.Dispatch(ctx, uuidToString(server.WorkspaceID), uuidToString(server.RelayID), request, io.NopCloser(strings.NewReader(mcpprobe.Request)))
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized {
		return "", mcpprobe.ErrRejected
	}
	// A station answers 403 both when it has no resource matching this entry
	// and when the upstream denied the member's credential, so the message has
	// to name the station rather than the MCP server.
	if res.StatusCode == http.StatusForbidden {
		return "", errProbeRelayRefused
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", mcpprobe.ErrUnreachable
	}
	return mcpprobe.ParseResult(io.LimitReader(res.Body, 1<<20), res.Header.Get("Content-Type"))
}
