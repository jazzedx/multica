package main

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
)

// startWelinkPush starts the WeLink push consumer (VTX-409 A-2).
//
// The upstream gate is explicit (MULTICA_WELINK_UPSTREAM): the default is the
// mock, which is inert — messages are recorded in welink_delivery_log but
// nothing leaves the process. Choosing "real" without a wired real upstream
// disables the consumer and never falls back to the mock. An invalid
// configuration also leaves the consumer off.
func startWelinkPush(ctx context.Context, pool *pgxpool.Pool, h *handler.Handler) {
	cfg, err := welink.ConfigFromEnv()
	if err != nil {
		slog.Error("weLink push consumer disabled: invalid configuration", "error", err)
		h.WelinkConfig = welink.Config{UpstreamMode: "disabled"}
		return
	}
	sender, err := welink.NewSenderFromConfig(cfg, nil)
	if err != nil {
		slog.Warn("weLink push consumer disabled by the upstream gate", "mode", cfg.UpstreamMode, "error", err)
		h.WelinkConfig = welink.Config{UpstreamMode: "disabled"}
		return
	}
	h.WelinkConfig = cfg
	worker := &welink.Worker{DB: pool, Sender: sender}
	slog.Info("weLink push consumer started",
		"upstream", cfg.UpstreamMode,
		"alert_ttl", cfg.TTLFor(welink.EventOpsAlert).String(),
		"blocked_ttl", cfg.TTLFor(welink.EventBlockedTask).String())
	go worker.Run(ctx, 5*time.Second)
}
