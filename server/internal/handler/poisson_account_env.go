package handler

// Mirrors a user's Poisson domain account into the execution settings of the
// agents that user owns.
//
// The service skills shipped to a private runtime (ones-mcp, confluence-mcp,
// sonarqube-mcp) do not read personal settings: their launcher takes
// VERTEX_DOMAIN_USER and VERTEX_DOMAIN_PASSWORD from the environment of the
// run. Personal settings keep the same account sealed for the server-side
// query gateway, but a run on the user's own Windows runtime cannot open that
// row, so until now the user had to type the credentials a second time into
// each agent's execution settings — and forgetting to do so is what made the
// ONES query fail with "set VERTEX_DOMAIN_USER and VERTEX_DOMAIN_PASSWORD".
// These helpers keep the two stores in step, so saving (or revoking) the
// account in personal settings is enough.

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

const (
	// The variable names are fixed by the shipped skill scripts; renaming one
	// here would silently stop the skills from finding the account.
	poissonDomainUserEnv     = "VERTEX_DOMAIN_USER"
	poissonDomainPasswordEnv = "VERTEX_DOMAIN_PASSWORD"

	// poissonAccountEnvActivity is the activity_log action for a mirrored
	// write. Rows record key names only, never values.
	poissonAccountEnvActivity = "poisson_account_env_synced"
)

// ownedPrivateAgents returns the agents whose execution settings belong to
// this user alone.
//
// The permission_mode = 'private' filter is a security boundary, not a
// convenience. custom_env is delivered to every run an agent accepts, so
// writing a personal domain password into an agent other members may invoke
// would hand those members this user's identity on their next run — and the
// last save would win. Deny-by-default agents owned by the caller are both the
// only safe target and the only ones whose runs are the caller's own.
//
// A user with no private agent is not an error: it just means nothing is
// mirrored, and shared agents are never touched.
func (h *Handler) ownedPrivateAgents(ctx context.Context, userID string) ([]db.Agent, error) {
	owner, err := util.ParseUUID(userID)
	if err != nil {
		return nil, err
	}
	rows, err := h.DB.Query(ctx, `SELECT id, workspace_id, name, custom_env, custom_env_sealed
		FROM agent
		WHERE owner_id = $1 AND kind = 'user' AND archived_at IS NULL AND permission_mode = 'private'
		ORDER BY created_at ASC`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var agents []db.Agent
	for rows.Next() {
		var a db.Agent
		if err := rows.Scan(&a.ID, &a.WorkspaceID, &a.Name, &a.CustomEnv, &a.CustomEnvSealed); err != nil {
			return nil, err
		}
		agents = append(agents, a)
	}
	return agents, rows.Err()
}

// writePoissonAccountEnv sets the two variables on one agent, or removes them
// when username and password are both empty. It reports whether the stored env
// actually changed, so a no-op save does not rewrite sealed bytes or add an
// audit row.
func (h *Handler) writePoissonAccountEnv(ctx context.Context, agent db.Agent, userID, username, password string) (bool, error) {
	existing, err := h.agentCustomEnv(agent)
	if err != nil {
		return false, err
	}

	merged := make(map[string]string, len(existing)+2)
	for key, value := range existing {
		merged[key] = value
	}

	clearing := username == "" && password == ""
	if clearing {
		_, hadUser := merged[poissonDomainUserEnv]
		_, hadPassword := merged[poissonDomainPasswordEnv]
		if !hadUser && !hadPassword {
			return false, nil
		}
		delete(merged, poissonDomainUserEnv)
		delete(merged, poissonDomainPasswordEnv)
	} else {
		if merged[poissonDomainUserEnv] == username && merged[poissonDomainPasswordEnv] == password {
			return false, nil
		}
		merged[poissonDomainUserEnv] = username
		merged[poissonDomainPasswordEnv] = password
	}

	envBytes, err := json.Marshal(merged)
	if err != nil {
		return false, err
	}
	envBytes, envSealed, err := h.sealAgentCustomEnv(agent.WorkspaceID, envBytes)
	if err != nil {
		return false, err
	}
	updated, err := h.Queries.UpdateAgentCustomEnv(ctx, db.UpdateAgentCustomEnvParams{
		ID:              agent.ID,
		CustomEnv:       envBytes,
		CustomEnvSealed: envSealed,
	})
	if err != nil {
		return false, err
	}

	// Audit trail: which keys moved, never their values. A failed audit write
	// is logged but does not undo the mirror — the row exists so an operator
	// can reconstruct who changed what, not to gate a credential the user
	// already supplied.
	action := "set"
	if clearing {
		action = "cleared"
	}
	details, _ := json.Marshal(map[string]any{
		"agent_id":   uuidToString(agent.ID),
		"agent_name": agent.Name,
		"keys":       []string{poissonDomainUserEnv, poissonDomainPasswordEnv},
		"action":     action,
	})
	if _, err := h.Queries.CreateActivity(ctx, db.CreateActivityParams{
		ID:          dbid.NewV7(),
		WorkspaceID: updated.WorkspaceID,
		IssueID:     pgtype.UUID{},
		ActorType:   pgtype.Text{String: "member", Valid: true},
		ActorID:     parseUUID(userID),
		Action:      poissonAccountEnvActivity,
		Details:     details,
	}); err != nil {
		slog.Warn("poisson account env: audit write failed",
			"agent_id", uuidToString(agent.ID), "error", err)
	}
	return true, nil
}

// syncPoissonAccountEnv mirrors a saved account onto every agent the user owns
// and reports the first failure while still updating the rest: one agent whose
// sealed env cannot be opened must not prevent the others from syncing, and
// the account itself is already stored by the time this runs.
func (h *Handler) syncPoissonAccountEnv(ctx context.Context, userID, username, password string) error {
	agents, err := h.ownedPrivateAgents(ctx, userID)
	if err != nil {
		return err
	}
	var failures []error
	for _, agent := range agents {
		changed, err := h.writePoissonAccountEnv(ctx, agent, userID, username, password)
		if err != nil {
			slog.Error("poisson account env: agent update failed",
				"agent_id", uuidToString(agent.ID), "error", err)
			failures = append(failures, err)
			continue
		}
		if changed {
			slog.Info("poisson account env: mirrored account into agent settings",
				"agent_id", uuidToString(agent.ID))
		}
	}
	return errors.Join(failures...)
}

// clearPoissonAccountEnv removes the mirrored variables from every agent the
// user owns, so revoking the account in personal settings also withdraws it
// from the runs that were reading it.
func (h *Handler) clearPoissonAccountEnv(ctx context.Context, userID string) error {
	return h.syncPoissonAccountEnv(ctx, userID, "", "")
}
