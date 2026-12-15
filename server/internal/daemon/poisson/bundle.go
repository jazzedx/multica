// Package poisson carries the relay station's MCP adapter bundle so a relay
// upgrade also upgrades the adapters.
package poisson

import "embed"

//go:embed relay_mcp.py query_tools.py adapters/*.py
var Bundle embed.FS
