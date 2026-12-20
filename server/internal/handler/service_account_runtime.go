package handler

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// publishServiceAccountRuntime makes a runtime a service account registers
// for the first time visible to every member: the machine is a workspace
// asset, not one person's computer. Later changes by an admin are kept
// because only a newly inserted runtime is touched.
func publishServiceAccountRuntime(ctx context.Context, qtx *db.Queries, rt db.AgentRuntime, inserted bool) (db.AgentRuntime, error) {
	if !inserted || !rt.OwnerID.Valid || rt.Visibility == "public" {
		return rt, nil
	}
	isService, err := qtx.IsServiceAccountUser(ctx, rt.OwnerID)
	if err != nil || !isService {
		return rt, err
	}
	updated, err := qtx.UpdateAgentRuntimeVisibility(ctx, db.UpdateAgentRuntimeVisibilityParams{
		ID: rt.ID, Visibility: "public", SharedWith: []pgtype.UUID{},
	})
	if err != nil {
		return rt, err
	}
	rt.Visibility = updated.Visibility
	rt.SharedWith = updated.SharedWith
	rt.UpdatedAt = updated.UpdatedAt
	return rt, nil
}

// adoptRetiredServiceAccountRuntimes lets the workspace's current service
// account take over the runtimes a machine registered under a service account
// that has since been retired (the setting turned off and on again), so the
// machine reconnects with a new bootstrap token instead of hitting the
// ownership fence. A member whose own credential runs a machine the retired
// account still names takes it back when no current account claims it. It
// changes nothing for any other caller. The updates lock the runtime rows
// FOR NO KEY UPDATE, the same lock the upserts after them take.
func adoptRetiredServiceAccountRuntimes(ctx context.Context, qtx *db.Queries, workspaceID pgtype.UUID, daemonID string, ownerID pgtype.UUID) error {
	if daemonID == "" {
		return nil
	}
	if _, err := qtx.AdoptRetiredServiceAccountRuntimes(ctx, db.AdoptRetiredServiceAccountRuntimesParams{
		OwnerID: ownerID, WorkspaceID: workspaceID, DaemonID: strToText(daemonID),
	}); err != nil {
		return err
	}
	_, err := qtx.ReclaimRetiredServiceAccountRuntimesForCredentialOwner(ctx, db.ReclaimRetiredServiceAccountRuntimesForCredentialOwnerParams{
		OwnerID: ownerID, WorkspaceID: workspaceID, DaemonID: strToText(daemonID),
	})
	return err
}

type revokeBeforeRuntimeSelectionKey struct{}

// withRevokeBeforeRuntimeSelection makes revokeMember run fn on its own
// transaction, after its locks and before it selects the runtimes to take
// down. A step that changes which runtimes the revoked user owns then commits
// or rolls back with the revocation, and no concurrent write can land between
// the two.
func withRevokeBeforeRuntimeSelection(ctx context.Context, fn func(context.Context, *db.Queries) error) context.Context {
	return context.WithValue(ctx, revokeBeforeRuntimeSelectionKey{}, fn)
}

func runRevokeBeforeRuntimeSelection(ctx context.Context, qtx *db.Queries) error {
	fn, _ := ctx.Value(revokeBeforeRuntimeSelectionKey{}).(func(context.Context, *db.Queries) error)
	if fn == nil {
		return nil
	}
	return fn(ctx, qtx)
}

type userGetter interface {
	GetUser(ctx context.Context, id pgtype.UUID) (db.User, error)
}

// briefRequester returns who the task brief names as the requesting user. A
// runtime owned by a service account is a shared machine, so the brief names
// the person who started the task, or failing that the person answerable for
// it; with neither it names nobody.
func briefRequester(ctx context.Context, q userGetter, owner db.User, task *db.AgentTaskQueue) db.User {
	if owner.Kind != userKindService {
		return owner
	}
	if task != nil {
		for _, id := range []pgtype.UUID{task.OriginatorUserID, task.AccountableUserID} {
			if !id.Valid {
				continue
			}
			if person, err := q.GetUser(ctx, id); err == nil && person.Kind != userKindService {
				return person
			}
		}
	}
	return db.User{}
}
