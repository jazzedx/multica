package handler

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// selfHostedRuntimeOwners keeps the logical owner (the workspace service
// account) separate from the credential owner (the account that can still
// authenticate the existing daemon). Personal machines return the credential
// owner as-is and leave the transport owner empty.
type selfHostedRuntimeOwners struct {
	logical   pgtype.UUID
	transport pgtype.UUID
}

func (h *Handler) resolveSelfHostedRuntimeOwners(ctx context.Context, workspaceID pgtype.UUID, daemonID string, credentialOwner pgtype.UUID) (selfHostedRuntimeOwners, error) {
	return resolveSelfHostedRuntimeOwners(ctx, h.Queries, workspaceID, daemonID, credentialOwner)
}

func resolveSelfHostedRuntimeOwners(ctx context.Context, q *db.Queries, workspaceID pgtype.UUID, daemonID string, credentialOwner pgtype.UUID) (selfHostedRuntimeOwners, error) {
	owners := selfHostedRuntimeOwners{logical: credentialOwner}
	if !credentialOwner.Valid || daemonID == "" {
		return owners, nil
	}

	kind, err := q.GetWorkspaceMachineKind(ctx, db.GetWorkspaceMachineKindParams{
		WorkspaceID: workspaceID,
		DaemonID:    daemonID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return owners, nil
	}
	if err != nil {
		return owners, err
	}
	if !kind.Valid || kind.String != machineKindSelfHosted {
		return owners, nil
	}

	serviceOwner, err := q.GetWorkspaceServiceAccountUserID(ctx, workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		// An administrator has marked the machine self-hosted before enabling
		// the workspace service account. Keep the human owner until the setting
		// exists rather than creating credentials as a side effect of register.
		return owners, nil
	}
	if err != nil {
		return owners, err
	}
	owners.logical = serviceOwner
	if serviceOwner != credentialOwner {
		owners.transport = credentialOwner
	}
	return owners, nil
}
