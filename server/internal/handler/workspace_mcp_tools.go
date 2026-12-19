package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/mcpprobe"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// WorkspaceMcpToolsResponse is what the settings page shows behind a server's
// tool count. Names and descriptions only — never schemas or headers.
type WorkspaceMcpToolsResponse struct {
	Tools []mcpprobe.Tool `json:"tools"`
	Count int             `json:"count"`
}

// workspaceMcpToolsTTL bounds how often member page views open an upstream
// session on a direct server, which always uses the stored workspace headers.
// The key includes updated_at, so an edited server is listed again at once.
const workspaceMcpToolsTTL = time.Minute

type mcpToolsCache struct {
	mu      sync.Mutex
	entries map[string]mcpToolsCacheEntry
}

type mcpToolsCacheEntry struct {
	tools   []mcpprobe.Tool
	expires time.Time
}

var workspaceMcpTools = mcpToolsCache{entries: map[string]mcpToolsCacheEntry{}}

func (c *mcpToolsCache) get(key string, now time.Time) ([]mcpprobe.Tool, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok || !now.Before(entry.expires) {
		return nil, false
	}
	return entry.tools, true
}

func (c *mcpToolsCache) put(key string, tools []mcpprobe.Tool, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, entry := range c.entries {
		if !now.Before(entry.expires) {
			delete(c.entries, k)
		}
	}
	c.entries[key] = mcpToolsCacheEntry{tools: tools, expires: now.Add(workspaceMcpToolsTTL)}
}

// ListWorkspaceMcpTools asks the stored MCP server for its live tools/list and
// returns the tool names and descriptions. It is the read behind the tool
// count badge and the tool list dialog; a failure is surfaced as an error so
// the page shows "unknown" rather than "0 tools".
func (h *Handler) ListWorkspaceMcpTools(w http.ResponseWriter, r *http.Request) {
	workspaceID := workspaceIDFromURL(r, "id")
	idUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if _, ok := h.workspaceMember(w, r, workspaceID); !ok {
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
	tools, err := h.listWorkspaceMcpTools(ctx, r, server, config)
	if err != nil {
		if errors.Is(err, mcpprobe.ErrNoSessionSupport) || errors.Is(err, errProbeLocalOnly) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeProbeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, WorkspaceMcpToolsResponse{Tools: tools, Count: len(tools)})
}

func (h *Handler) listWorkspaceMcpTools(ctx context.Context, r *http.Request, server db.WorkspaceMcpServer, config json.RawMessage) ([]mcpprobe.Tool, error) {
	transport := mcpTransportOf(config)
	var entry mcpProbeEntry
	if json.Unmarshal(config, &entry) != nil {
		return nil, mcpprobe.ErrRejected
	}
	switch transport {
	case "stdio":
		return nil, errProbeLocalOnly
	case "sse":
		return nil, mcpprobe.ErrNoSessionSupport
	}
	if !server.RelayID.Valid {
		if transport != "http" || !relayHTTPS(entry.URL) {
			return nil, mcpprobe.ErrRejected
		}
		key := fmt.Sprintf("%s\x00%d", uuidToString(server.ID), server.UpdatedAt.Time.UnixNano())
		if tools, ok := workspaceMcpTools.get(key, time.Now()); ok {
			return tools, nil
		}
		tools, err := mcpprobe.ListTools(ctx, nil, entry.URL, entry.Headers)
		if err == nil {
			workspaceMcpTools.put(key, tools, time.Now())
		}
		return tools, err
	}
	if h.RelaySessions == nil {
		return nil, relay.ErrOffline
	}
	request, err := relayMCPRequest(config, uuidToString(server.ID), server.PersonalAuth)
	if err != nil {
		return nil, mcpprobe.ErrRejected
	}
	if server.PersonalAuth {
		if !h.relayPersonalAllowed(uuidToString(server.RelayID), request.Target, request.Adapter) {
			return nil, errProbePersonalUnauthorized
		}
		if h.PoissonAccounts == nil {
			return nil, mcpprobe.ErrRejected
		}
		username, secret, err := h.PoissonAccounts.Get(ctx, requestUserID(r))
		if errors.Is(err, poissonaccount.ErrNotConfigured) {
			return nil, errors.New("a personal Poisson account is required for this server")
		}
		if err != nil {
			return nil, err
		}
		request.Auth.Username, request.Auth.Secret = username, secret
		if request.Adapter != "" {
			ctx, err = h.personalMCPContext(ctx, uuidToString(server.RelayID), requestUserID(r), &request)
			if err != nil {
				return nil, err
			}
		}
	}
	return mcpprobe.CollectToolPages(func(page int, cursor string) ([]mcpprobe.Tool, string, error) {
		params := map[string]string{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": page + 1, "method": "tools/list", "params": params})
		if err != nil {
			return nil, "", err
		}
		request.ContentLength = int64(len(body))
		res, err := dispatchRelayMCP(ctx, "tools/list", func() (*http.Response, error) {
			return h.RelaySessions.Dispatch(ctx, uuidToString(server.WorkspaceID), uuidToString(server.RelayID), request, io.NopCloser(bytes.NewReader(body)))
		})
		if err != nil {
			return nil, "", err
		}
		defer res.Body.Close()
		if res.StatusCode == http.StatusUnauthorized {
			return nil, "", mcpprobe.ErrRejected
		}
		if res.StatusCode == http.StatusForbidden {
			return nil, "", errProbeRelayRefused
		}
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return nil, "", mcpprobe.ErrUnreachable
		}
		return mcpprobe.ParseToolPage(res.Body, res.Header.Get("Content-Type"))
	})
}
