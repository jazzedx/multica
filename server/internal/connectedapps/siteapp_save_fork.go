package connectedapps

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// saveSiteAppConnection stores an account only while its owner is still a
// member who may have one. The sign-in before it can take over a minute, and a
// removal or a change to guest in that time has already deleted the person's
// accounts; saving then would leave the sealed password behind.
//
// Lock order: the member row, then the connection row, as in the member
// revocation. Call it after the sign-in, never around it.
func (s *Service) saveSiteAppConnection(ctx context.Context, params db.UpsertSiteAppConnectionParams) (db.SiteAppConnection, error) {
	tx, err := s.site.db.Begin(ctx)
	if err != nil {
		return db.SiteAppConnection{}, fmt.Errorf("connectedapps: save site app connection: %w", err)
	}
	defer tx.Rollback(ctx)
	qtx := s.q.WithTx(tx)
	role, err := qtx.LockMemberRoleForAppConnection(ctx, db.LockMemberRoleForAppConnectionParams{
		WorkspaceID: params.WorkspaceID, UserID: params.OwnerID,
	})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && role == "guest") {
		return db.SiteAppConnection{}, ErrSiteAppMembershipRequired
	}
	if err != nil {
		return db.SiteAppConnection{}, fmt.Errorf("connectedapps: check site app member: %w", err)
	}
	row, err := qtx.UpsertSiteAppConnection(ctx, params)
	if err != nil {
		return db.SiteAppConnection{}, fmt.Errorf("connectedapps: save site app connection: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return db.SiteAppConnection{}, fmt.Errorf("connectedapps: save site app connection: %w", err)
	}
	return row, nil
}
