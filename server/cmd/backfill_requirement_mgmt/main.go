// backfill_requirement_mgmt seeds the requirement-management defaults into
// every workspace that already exists. New workspaces get them at creation
// time; this command covers the ones created before that, and can be re-run
// safely because seeding only fills what a workspace is still missing.
//
// Each workspace is seeded in its own transaction, so a failure leaves the
// workspaces before it committed and names the one that broke.
package main

import (
	"log/slog"
	"os"

	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/logger"
)

func main() {
	logger.Init()
	if err := requirementmgmt.RunBackfillCommand(); err != nil {
		slog.Error("requirement management backfill failed", "error", err)
		os.Exit(1)
	}
}
