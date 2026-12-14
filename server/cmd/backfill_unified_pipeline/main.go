// backfill_unified_pipeline migrates existing workspaces onto the unified
// full-chain pipeline. It seeds the unified workflow when it is missing, then
// moves issues off the two retired pipelines (nine-station and five-stage) onto
// the unified project, mapping each old status to its unified column and
// keeping the issue tree intact. It can be re-run safely: moved issues are no
// longer found under a legacy project, so a second pass writes nothing.
//
// Each workspace is migrated in its own transaction, so a failure leaves the
// workspaces before it committed and names the one that broke.
package main

import (
	"log/slog"
	"os"

	"github.com/multica-ai/multica/server/internal/custom/unifiedpipeline"
	"github.com/multica-ai/multica/server/internal/logger"
)

func main() {
	logger.Init()
	if err := unifiedpipeline.RunBackfillCommand(); err != nil {
		slog.Error("unified pipeline backfill failed", "error", err)
		os.Exit(1)
	}
}
