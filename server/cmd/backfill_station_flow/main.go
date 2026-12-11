// backfill_station_flow seeds the nine-station pipeline into every workspace
// that already exists. New workspaces get it at creation time; this command
// covers the ones created before that, and can be re-run safely because seeding
// only fills what a workspace is still missing.
//
// Each workspace is seeded in its own transaction, so a failure leaves the
// workspaces before it committed and names the one that broke.
package main

import (
	"log/slog"
	"os"

	"github.com/multica-ai/multica/server/internal/custom/stationflow"
	"github.com/multica-ai/multica/server/internal/logger"
)

func main() {
	logger.Init()
	if err := stationflow.RunBackfillCommand(); err != nil {
		slog.Error("nine-station pipeline backfill failed", "error", err)
		os.Exit(1)
	}
}
