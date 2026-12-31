package main

import (
	"context"
	"crypto/sha256"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/multica-ai/multica/server/internal/custom/welinkapp"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

// welinkSecretKeyEnv seals the instance-wide WeLink app secret
// (welink_installation.app_secret_encrypted) and signs the binding state
// tokens.
const welinkSecretKeyEnv = "MULTICA_WELINK_SECRET_KEY"

// startWelinkPush starts the WeLink push consumer and wires the real
// credential/binding handlers (VTX-409 A-2, VTX-410 B).
//
// The upstream gate is explicit (MULTICA_WELINK_UPSTREAM): the default is the
// mock, which is inert — messages are recorded in welink_delivery_log but
// nothing leaves the process. Choosing "real" needs both the master key and
// stored app credentials; without them the consumer is disabled and never
// falls back to the mock. An invalid configuration also leaves the consumer
// off.
func startWelinkPush(ctx context.Context, pool *pgxpool.Pool, h *handler.Handler) {
	cfg, err := welink.ConfigFromEnv()
	if err != nil {
		slog.Error("weLink push consumer disabled: invalid configuration", "error", err)
		h.WelinkConfig = welink.Config{UpstreamMode: "disabled"}
		attachWeLinkApp(pool, h)
		return
	}

	// The master key is optional while the sender stays on the mock gate; it
	// only enables the credential/binding endpoints. Without it those
	// endpoints answer with a clear "not configured" error.
	var box *secretbox.Box
	if raw := strings.TrimSpace(os.Getenv(welinkSecretKeyEnv)); raw != "" {
		key, keyErr := secretbox.LoadKey(welinkSecretKeyEnv)
		if keyErr == nil {
			previous, prevErr := secretbox.LoadPreviousKey(welinkSecretKeyEnv)
			if prevErr != nil {
				slog.Error("weLink credential endpoints disabled: previous key is invalid", "error", prevErr)
			} else if previous != nil {
				box, keyErr = secretbox.New(key, previous)
			} else {
				box, keyErr = secretbox.New(key)
			}
		}
		if keyErr != nil {
			slog.Error("weLink credential endpoints disabled: invalid master key", "env", welinkSecretKeyEnv, "error", keyErr)
		} else {
			state, stateErr := welink.NewStateMachine(stateSigningSecret(key), 10*time.Minute)
			if stateErr != nil {
				slog.Error("weLink binding disabled: state machine init failed", "error", stateErr)
				box = nil
			} else {
				h.WelinkState = state
			}
			h.WelinkBox = box
		}
	} else {
		slog.Info("weLink credential endpoints disabled (" + welinkSecretKeyEnv + " not set)")
	}

	var real welink.Upstream
	if cfg.UpstreamMode == welink.ModeReal {
		if h.WelinkBox == nil || pool == nil {
			slog.Warn("weLink push consumer disabled by the upstream gate", "mode", cfg.UpstreamMode, "error", welink.ErrRealUpstreamNotConfigured)
			h.WelinkConfig = welink.Config{UpstreamMode: "disabled"}
			attachWeLinkApp(pool, h)
			return
		}
		real = welink.NewRealUpstream(welink.RealConfig{
			Credentials: func(ctx context.Context) (string, string, error) {
				inst, loadErr := welink.LoadInstallation(ctx, pool, h.WelinkBox)
				if loadErr != nil {
					return "", "", loadErr
				}
				if inst == nil || inst.AppID == "" || inst.AppSecret == "" {
					return "", "", welink.ErrRealUpstreamNotConfigured
				}
				return inst.AppID, inst.AppSecret, nil
			},
		})
		h.WelinkReal = real.(*welink.RealUpstream)
	}

	sender, err := welink.NewSenderFromConfig(cfg, real)
	if err != nil {
		slog.Warn("weLink push consumer disabled by the upstream gate", "mode", cfg.UpstreamMode, "error", err)
		h.WelinkConfig = welink.Config{UpstreamMode: "disabled"}
		attachWeLinkApp(pool, h)
		return
	}
	h.WelinkConfig = cfg
	attachWeLinkApp(pool, h)
	worker := &welink.Worker{DB: pool, Sender: sender}
	slog.Info("weLink push consumer started",
		"upstream", cfg.UpstreamMode,
		"alert_ttl", cfg.TTLFor(welink.EventOpsAlert).String(),
		"blocked_ttl", cfg.TTLFor(welink.EventBlockedTask).String())
	go worker.Run(ctx, 5*time.Second)
}

// stateSigningSecret derives a dedicated signing key for the OAuth state
// tokens from the master key, so the same secret is never reused for two
// cryptographic purposes.
func stateSigningSecret(key []byte) []byte {
	sum := sha256.Sum256(append([]byte("multica-welink-state:"), key...))
	return sum[:]
}

// attachWeLinkApp wires the native WeLink Connected App (VTX-577) to the
// Connected Apps service once the push consumer has read its configuration.
// Without Connected Apps it stays off; the binding endpoints keep working.
func attachWeLinkApp(pool *pgxpool.Pool, h *handler.Handler) {
	if h == nil || h.ConnectedApps == nil || pool == nil {
		return
	}
	h.ConnectedApps.SetWeLink(welinkapp.New(welinkapp.Config{
		DB:           pool,
		Tx:           pool,
		Box:          h.WelinkBox,
		SenderConfig: h.WelinkConfig,
		Issues:       h,
		AppURL:       appURLFromEnv(),
	}))
}
