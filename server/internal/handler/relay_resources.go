package handler

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"net/http"
	"net/url"
	"strings"
)

// An omitted ID preserves the binding. JSON null selects direct access.
func resourceRelayID(w http.ResponseWriter, raw json.RawMessage, previous pgtype.UUID) (pgtype.UUID, bool) {
	if len(raw) == 0 {
		return previous, true
	}
	var text *string
	if json.Unmarshal(raw, &text) != nil {
		writeError(w, 400, "invalid relay_id")
		return pgtype.UUID{}, false
	}
	if text == nil {
		return pgtype.UUID{}, true
	}
	return parseUUIDOrBadRequest(w, *text, "relay_id")
}
func checkRelayBinding(w http.ResponseWriter, ctx context.Context, q *db.Queries, workspace, id pgtype.UUID) bool {
	if !id.Valid {
		return true
	}
	_, err := q.LockWorkspaceRelayForBinding(ctx, db.LockWorkspaceRelayForBindingParams{ID: id, WorkspaceID: workspace})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 400, "relay is unavailable in this workspace")
		return false
	}
	if err != nil {
		writeError(w, 503, "relay binding unavailable")
		return false
	}
	return true
}
func relayHTTPS(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" && u.RawQuery == "" && !u.ForceQuery && !strings.ContainsAny(raw, "\\\r\n")
}

func relayGitProvider(provider string) bool {
	switch provider {
	case "gitlab", "gitea", "forgejo":
		return true
	default:
		return false
	}
}

// relayVCSInstanceURL validates a code host URL; stations reach instances
// only over HTTPS, while the server itself also proxies plain HTTP.
func relayVCSInstanceURL(provider, raw string, relayed bool) bool {
	if !relayGitProvider(provider) {
		return false
	}
	if relayed {
		return relayHTTPS(raw)
	}
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil && u.Fragment == "" && u.RawQuery == "" && !u.ForceQuery && !strings.ContainsAny(raw, "\\\r\n")
}

// vcsRelayHTTPS reports whether a code host instance address can be reached
// through a relay station, which requires an HTTPS URL.
func vcsRelayHTTPS(raw string) bool {
	return relayHTTPS(strings.TrimRight(strings.TrimSpace(raw), "/"))
}

func checkRelayMCPConfig(w http.ResponseWriter, config json.RawMessage, id pgtype.UUID, personal bool) bool {
	transport := mcpTransportOf(config)
	if transport == welinkMCPTransport {
		if !id.Valid && welinkMCPConfigValid(config) && !personal {
			return true
		}
		writeError(w, 400, `the built-in WeLink server takes only {"type":"welink"}, no relay, and no personal authentication`)
		return false
	}
	if !id.Valid {
		if personal || transport == "relay-adapter" {
			writeError(w, 400, "MCP adapter and personal authentication require a relay")
			return false
		}
		return true
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(config, &fields) != nil {
		writeError(w, 400, "invalid relay MCP config")
		return false
	}
	switch transport {
	case "relay-adapter":
		var adapter, typ string
		if len(fields) == 2 && json.Unmarshal(fields["type"], &typ) == nil && typ == "relay-adapter" && json.Unmarshal(fields["adapter"], &adapter) == nil {
			switch adapter {
			case "ones", "ones-wiki", "confluence", "sonarqube", "devops", "rbt", "nexus":
				return true
			}
		}
		writeError(w, 400, "invalid relay MCP adapter")
		return false
	case "http":
		var target string
		for key := range fields {
			switch key {
			case "url", "type", "headers":
			default:
				writeError(w, 400, "unsupported relay MCP field")
				return false
			}
		}
		if json.Unmarshal(fields["url"], &target) == nil && relayHTTPS(target) {
			if raw, ok := fields["headers"]; ok {
				var headers map[string]string
				if personal || json.Unmarshal(raw, &headers) != nil {
					writeError(w, 400, "invalid relay MCP headers")
					return false
				}
			}
			return true
		}
	}
	writeError(w, 400, "relay MCP requires an HTTPS endpoint or built-in adapter")
	return false
}
