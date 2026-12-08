package relay

import (
	"bytes"
	"encoding/json"
)

// ConfigIncludesBrokerMCP reports whether an mcp_config JSON blob carries
// workspace-relay MCP entries minted per task (task query on the broker URL).
func ConfigIncludesBrokerMCP(raw json.RawMessage) bool {
	return bytes.Contains(raw, []byte("/api/relay/mcp/"))
}