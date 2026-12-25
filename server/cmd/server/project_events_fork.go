package main

import (
	"github.com/multica-ai/multica/server/internal/extension"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// Fork events about the project named by their payload's project_id. Without
// the declaration, one about a private project would reach the whole workspace.
func init() {
	extension.RegisterProjectEvent(protocol.EventProjectIssueOrderChanged)
}
