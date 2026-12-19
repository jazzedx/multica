package handler

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
)

type activityArchive struct {
	db         dbExecutor
	ws, member pgtype.UUID
	repo       string
}

func (s activityArchive) Load(ctx context.Context) (repoactivity.CommitWindow, error) {
	var window repoactivity.CommitWindow
	err := s.db.QueryRow(ctx, `SELECT history FROM repository_activity_history
        WHERE workspace_id=$1 AND repository_id=$2 AND user_id=$3`, s.ws, s.repo, s.member).Scan(&window)
	return window, err
}

func (s activityArchive) Save(ctx context.Context, window repoactivity.CommitWindow) error {
	_, err := s.db.Exec(ctx, `INSERT INTO repository_activity_history(workspace_id,repository_id,user_id,history)
        SELECT workspace.id,$2,member.user_id,$4 FROM workspace JOIN member ON member.workspace_id=workspace.id
        WHERE workspace.id=$1 AND member.user_id=$3 FOR KEY SHARE OF workspace, member
        ON CONFLICT (workspace_id,repository_id,user_id) DO UPDATE SET history=excluded.history,updated_at=now()`,
		s.ws, s.repo, s.member, window)
	return err
}

// The import list is computed from a trusted upstream ref. A subject, author
// name or second parent alone cannot distinguish a feature branch from upstream.
func (s activityArchive) markUpstream(ctx context.Context, commits []repoactivity.Commit) error {
	if len(commits) == 0 {
		return nil
	}
	var revisions []string
	err := s.db.QueryRow(ctx, `SELECT commit_shas FROM repository_upstream
        WHERE workspace_id=$1 AND repository_id=$2`, s.ws, s.repo).Scan(&revisions)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	upstream := make(map[string]bool, len(revisions))
	for _, sha := range revisions {
		upstream[sha] = true
	}
	for i := range commits {
		commits[i].Upstream = upstream[commits[i].SHA]
	}
	return nil
}
