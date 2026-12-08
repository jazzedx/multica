package handler

import (
	"encoding/json"
	"github.com/google/uuid"
	"os"
	"slices"
)

// A workspace writer may bind resources, but only the deployment operator can
// authorize a station and destination to receive a member's personal secret.
func (h *Handler) relayPersonalAllowed(relayID, target, adapter string) bool {
	id, err := uuid.Parse(relayID)
	if err != nil {
		return false
	}
	if adapter != "" {
		if target != "" {
			return false
		}
		switch adapter {
		case "ones", "ones-wiki", "confluence", "sonarqube":
			target = "adapter:" + adapter
		default:
			return false
		}
	} else if !relayHTTPS(target) {
		return false
	}
	var bindings map[string][]string
	return json.Unmarshal([]byte(os.Getenv("MULTICA_RELAY_PERSONAL_TARGETS")), &bindings) == nil && slices.Contains(bindings[id.String()], target)
}
