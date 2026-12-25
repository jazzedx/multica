package main

import (
	"context"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// serviceAccountAccessExemption lets workspace service accounts through
// ACCESS_ALLOWED_EMAILS: their placeholder address matches no allowed
// domain, and they only ever authenticate with tokens an admin issued.
func serviceAccountAccessExemption(queries *db.Queries) auth.AccessExemption {
	return func(ctx context.Context, userID string) (bool, error) {
		id, err := util.ParseUUID(userID)
		if err != nil {
			return false, nil
		}
		return queries.IsServiceAccountUser(ctx, id)
	}
}
