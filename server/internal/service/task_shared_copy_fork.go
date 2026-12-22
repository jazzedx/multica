package service

import (
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// guardCopyRunsForOwner refuses a run on a personal copy of a shared agent for
// anybody but the copy's owner. The claim refuses such a run anyway, so queueing
// it would report a start that can only fail. The error matches
// ErrAttributionFailClosed: the run has no person it may be charged to.
func guardCopyRunsForOwner(agent db.Agent, originator pgtype.UUID) error {
	if agent.DefinitionSourceID.Valid && (!originator.Valid || originator != agent.OwnerID) {
		return fmt.Errorf("%w: a personal copy runs only for its owner", ErrAttributionFailClosed)
	}
	return nil
}
