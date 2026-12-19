// backfill_linear_pipeline seeds the six-stage linear pipeline into existing
// workspaces. It can be re-run safely: a workflow, project, agent or status a
// workspace already has is left untouched.
//
// Each workspace is handled in its own transaction, so a failure leaves the
// workspaces before it committed and names the one that broke.
package main

import (
	"log/slog"
	"os"

	"github.com/multica-ai/multica/server/internal/custom/linearflow"
	"github.com/multica-ai/multica/server/internal/logger"
)

func main() {
	logger.Init()
	if err := linearflow.RunBackfillCommand(); err != nil {
		slog.Error("linear pipeline backfill failed", "error", err)
		os.Exit(1)
	}
}
