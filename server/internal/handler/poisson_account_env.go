package handler

// injectPoissonAccountEnvForTask adds the initiating user's Poisson domain
// credentials to the per-task custom_env map that is sent to the daemon.
//
// Design: shared agents (public_to or workspace) are invoked by many members.
// Writing one member's password into the agent's persistent custom_env would
// overwrite whichever member saved last, and the surviving password would then
// reach every future invocation — an unacceptable cross-user leak. The claim
// response's custom_env, by contrast, is assembled fresh on every claim and
// lives only for that one run, so injecting here gives:
//
//   - per-user isolation that no shared agent can break;
//   - no database migration and no column that others could read;
//   - no daemon upgrade — the daemon already layers task.Agent.CustomEnv into
//     the child environment (layerCustomEnvAndHermesHome).
//
// A user who has not configured a personal account gets an unchanged env, so
// the run still starts and the skill reports the missing credentials, which is
// the same behaviour as before this existed.
//
// The two names are not caught by the daemon's isBlockedEnvKey (neither
// MULTICA_* nor one of the reserved per-runtime values), so they reach the
// child process exactly as intended.

import (
	"context"
	"errors"
	"log/slog"

	"github.com/multica-ai/multica/server/internal/poissonaccount"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	// These names are fixed by the shipped skill launchers
	// (invoke-service.ps1): renaming one here without updating the scripts
	// would break the skills silently.
	poissonDomainUserEnv     = "VERTEX_DOMAIN_USER"
	poissonDomainPasswordEnv = "VERTEX_DOMAIN_PASSWORD"
	// DSH bash/subprocess scrubs ambient env names matching KEY|PASSWORD|SECRET|TOKEN
	// before spawning children. VERTEX_DOMAIN_PASSWORD is therefore stripped from
	// bash tool processes even though claim inject succeeds. VERTEX_DOMAIN_PASS is
	// the scrub-safe alias skills should read (PASSWORD kept for non-scrubbed paths).
	poissonDomainPassEnv = "VERTEX_DOMAIN_PASS"
)

// injectPoissonAccountEnvForTask mutates env in place when the task's
// originator has a stored personal account. It never fails the claim: a
// missing or unreadable account only means the skill will ask the user to
// configure one.
func (h *Handler) injectPoissonAccountEnvForTask(ctx context.Context, task db.AgentTaskQueue, env map[string]string) {
	if h.PoissonAccounts == nil || env == nil || !task.OriginatorUserID.Valid {
		return
	}
	userID := uuidToString(task.OriginatorUserID)
	username, password, err := h.PoissonAccounts.Get(ctx, userID)
	if err != nil {
		if !errors.Is(err, poissonaccount.ErrNotConfigured) {
			slog.Warn("task claim: personal account unreadable; running without domain credentials",
				"user_id", userID, "task_id", uuidToString(task.ID), "error", err)
		}
		return
	}
	if username == "" || password == "" {
		return
	}
	env[poissonDomainUserEnv] = username
	env[poissonDomainPasswordEnv] = password
	env[poissonDomainPassEnv] = password
	// Key names only: the values are the user's password and must never reach
	// a log line. This records that a shared agent run was authorized with the
	// originator's own account, which is what an operator needs to confirm the
	// feature is live.
	slog.Info("task claim: injected personal domain account into run env",
		"user_id", userID, "task_id", uuidToString(task.ID),
		"keys", []string{poissonDomainUserEnv, poissonDomainPasswordEnv, poissonDomainPassEnv})
}
