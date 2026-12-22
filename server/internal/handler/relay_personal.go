package handler

import (
	"encoding/json"
	"os"
	"slices"

	"github.com/google/uuid"
)

// relayPersonalAllowAll is the key a deployment uses to authorize a
// destination once for every station it has registered. Without it, a new
// workspace would have to add its own key before an MCP server bound to its
// station could use a member's account.
const relayPersonalAllowAll = "*"

// builtinRelayAdapters are the adapters the station carries itself. Each one
// reaches the site its own bundle names, so a workspace writer chooses which
// adapter runs, never where the member's credential lands.
var builtinRelayAdapters = []string{"ones", "ones-wiki", "confluence", "sonarqube", "devops", "rbt", "nexus"}

// A workspace writer may bind resources, but only the deployment operator can
// authorize a station and destination to receive a member's personal secret.
//
// A station registered in this deployment may run its own built-in adapters
// without a per-station entry: the adapter's site does not come from a
// workspace setting, and registration already required an operator-issued code.
// A destination taken from a workspace setting — a GitLab instance or an MCP
// URL — still needs the operator to list it, here or under "*". An entry for
// one station is the operator's decision for that station even when it lists
// nothing, which is how a single station opts out.
func (h *Handler) relayPersonalAllowed(relayID, target, adapter string) bool {
	id, err := uuid.Parse(relayID)
	if err != nil {
		return false
	}
	if adapter != "" {
		if target != "" || !slices.Contains(builtinRelayAdapters, adapter) {
			return false
		}
		target = "adapter:" + adapter
	} else if !relayHTTPS(target) {
		return false
	}
	var bindings map[string][]string
	_ = json.Unmarshal([]byte(os.Getenv("MULTICA_RELAY_PERSONAL_TARGETS")), &bindings)
	listed, explicit := bindings[id.String()]
	if slices.Contains(listed, target) || slices.Contains(bindings[relayPersonalAllowAll], target) {
		return true
	}
	return adapter != "" && !explicit
}

// A host token can be approved for one backup without granting that station
// access to domain passwords or enabling a custom MCP destination. This list
// deliberately has no wildcard. Both the resource grant and this policy apply.
func (h *Handler) relayGitTokenAllowed(station, provider, target string) bool {
	if h.relayPersonalAllowed(station, target, "") {
		return true
	}
	if provider != "gitea" && provider != "forgejo" || !relayHTTPS(target) {
		return false
	}
	id, err := uuid.Parse(station)
	if err != nil {
		return false
	}
	var targets map[string][]string
	if json.Unmarshal([]byte(os.Getenv("MULTICA_RELAY_GIT_TOKEN_TARGETS")), &targets) != nil {
		return false
	}
	return slices.Contains(targets[id.String()], target)
}
