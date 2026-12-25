package relay

import (
	"encoding/json"
	"testing"
)

func TestConfigIncludesBrokerMCP(t *testing.T) {
	if ConfigIncludesBrokerMCP(nil) || ConfigIncludesBrokerMCP(json.RawMessage(`null`)) {
		t.Fatal("expected empty config to be false")
	}
	if !ConfigIncludesBrokerMCP(json.RawMessage(`{"mcpServers":{"ones":{"type":"http","url":"https://x/api/relay/mcp/id?task=t"}}}`)) {
		t.Fatal("expected relay broker url to match")
	}
	if ConfigIncludesBrokerMCP(json.RawMessage(`{"mcpServers":{"x":{"url":"https://example.com/mcp"}}}`)) {
		t.Fatal("expected unrelated url to be false")
	}
}