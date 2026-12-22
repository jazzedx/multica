package handler

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"slices"

	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type mcpRelayCall struct {
	user, method, tool string
	payload            []byte
	claims             *relayMCPClaims
}

// Only known reads can be repeated after transport failure. Tool names on a
// custom HTTP server, client annotations and naming conventions are untrusted.
var relayMCPReads = map[string][]string{
	"ones":       {"ones_search_tasks", "who_am_i", "get_onesql_grammar_help", "query_issues_by_onesql", "get_issue_details"},
	"ones-wiki":  {"wiki_tool_info", "wiki_list_spaces", "wiki_read_page", "wiki_read_page_tree"},
	"confluence": {"confluence_search", "confluence_search_pages", "confluence_get_page", "confluence_sync_spaces", "confluence_sync_pages", "confluence_sync_page", "confluence_sync_attachment"},
	"sonarqube": {
		"sonarqube_search_projects", "sonarqube_get_quality_gate", "search_my_sonarqube_projects",
		"list_branches", "list_pull_requests", "search_sonar_issues_in_projects", "search_security_hotspots",
		"show_security_hotspot", "get_project_quality_gate_status", "list_quality_gates", "show_rule",
		"get_component_measures", "search_metrics", "search_files_by_coverage", "get_file_coverage_details",
		"search_duplicated_files", "get_duplications",
	},
	"devops": {
		"devops_list_apps", "devops_get_options", "devops_list_logs", "devops_get_build", "devops_get_ai_review",
	},
	"rbt": {
		"reviewboard_get_review", "reviewboard_search_reviews", "reviewboard_list_reviews",
	},
	"nexus": {
		"list_repositories", "search_components", "search_assets", "get_npm_package",
		"get_maven_metadata", "download_asset",
	},
}

func (call mcpRelayCall) readOnly(adapter string) bool {
	switch call.method {
	case "initialize", "tools/list":
		return true
	case "notifications/initialized":
		return adapter != ""
	case "tools/call":
		return slices.Contains(relayMCPReads[adapter], call.tool)
	}
	return false
}

// A personal ONES grant belongs to the configured station and this resource.
// Resolve it before choosing a route, including when that station is offline.
func (h *Handler) mcpPersonalAuth(ctx context.Context, primary, user string, request relay.Request) (relay.Auth, error) {
	if !h.relayPersonalAllowed(primary, request.Target, request.Adapter) {
		return relay.Auth{}, errProbePersonalUnauthorized
	}
	username, secret, err := h.PoissonAccounts.Get(ctx, user)
	if err != nil {
		return relay.Auth{}, err
	}
	if request.Adapter == "ones" {
		token, err := h.PoissonAccounts.StrictToken(ctx, user, onesService(primary, request.ResourceID), username)
		if err != nil {
			return relay.Auth{}, err
		}
		if token != "" {
			return relay.Auth{Mode: "personal", PAT: token}, nil
		}
	}
	return relay.Auth{Mode: "personal", Username: username, Secret: secret}, nil
}

func (h *Handler) mcpCallerActive(ctx context.Context, server db.WorkspaceMcpServer, call mcpRelayCall) bool {
	if call.claims != nil {
		current, err := h.activeRelayMCP(ctx, *call.claims)
		return err == nil && current.ID == server.ID && current.UpdatedAt.Time.Equal(server.UpdatedAt.Time)
	}
	member, err := h.getWorkspaceMember(ctx, call.user, server.WorkspaceID.String())
	if err != nil || projectaccess.IsGuestRole(member.Role) {
		return false
	}
	return call.method == "tools/list" || roleAllowed(member.Role, "owner", "admin")
}

func (h *Handler) dispatchMCPRelay(ctx context.Context, server db.WorkspaceMcpServer, request relay.Request, call mcpRelayCall) (*http.Response, error) {
	primary := server.RelayID.String()
	if server.PersonalAuth {
		auth, err := h.mcpPersonalAuth(ctx, primary, call.user, request)
		if err != nil {
			return nil, err
		}
		request.Auth = auth
	}
	request.ContentLength = int64(len(call.payload))
	route := relayRoute{
		Workspace: server.WorkspaceID.String(), Kind: "mcp", Resource: server.ID.String(), Primary: primary,
		UpdatedAt: server.UpdatedAt.Time, Fallbacks: server.RelayFallbackIds,
		ReadOnly: call.readOnly(request.Adapter),
		Allowed: func(station string) bool {
			return h.relayPersonalAllowed(station, request.Target, request.Adapter)
		},
	}

	// A fixed credential may live in the local manifest. Wiki write receipts
	// and the operations which resume them also live on the configured station.
	pinned := !server.PersonalAuth || request.Auth.PAT != "" || request.Adapter == "ones-wiki" && !route.ReadOnly
	attempted := false
	send := func(attempt context.Context, station string) (*http.Response, error) {
		if attempted || station != primary {
			if !h.mcpCallerActive(attempt, server, call) {
				return nil, errRelayMCPDenied
			}
			if server.PersonalAuth {
				current, err := h.mcpPersonalAuth(attempt, primary, call.user, request)
				if err != nil {
					return nil, err
				}
				if current.Username != request.Auth.Username || current.Secret != request.Auth.Secret || current.PAT != request.Auth.PAT {
					return nil, errRelayMCPDenied
				}
			}
		}
		attempted = true
		req := request
		if server.PersonalAuth && req.Auth.PAT == "" {
			// Never send the previous station's service token to a new station.
			attempt = h.withRelayToken(attempt, station, call.user, &req)
		}
		return h.RelaySessions.Dispatch(attempt, route.Workspace, station, req, io.NopCloser(bytes.NewReader(call.payload)))
	}
	if pinned || len(route.Fallbacks) == 0 {
		return h.dispatchPinned(ctx, route, func() (*http.Response, error) {
			return dispatchRelayMCP(ctx, call.method, func() (*http.Response, error) {
				return send(ctx, primary)
			})
		})
	}
	return h.dispatchRouted(ctx, route, send)
}
